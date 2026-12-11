"""옵시디언 폴더 → 칸반 보드.

- 보드 폴더(root) 바로 아래 하위 폴더 = 열, 그 안의 .md 파일 = 카드.
- 카드를 다른 열로 옮기면 파일을 그 폴더로 옮긴다(같은 이름이 있으면 덮어쓰지 않는다).
- 메모 맨 위 속성(frontmatter, YAML)을 읽고, 고칠 때는 바뀐 키의 줄만 바꾼다.
- 고치거나 지우기 전에는 원본을 data/kanban_trash 에 남겨 되돌릴 수 있게 한다.
- 열 안 카드 순서(직접 정렬)와 보드 폴더 경로는 data/kanban.json 에 둔다.
"""
import hashlib
import json
import os
import re
import shutil
import time
import uuid
from datetime import datetime
from pathlib import Path

import yaml

FM_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.S)
TAG_RE = re.compile(r"(?<![\w&/#])#([0-9A-Za-z가-힣_\-/]*[A-Za-z가-힣_\-/][0-9A-Za-z가-힣_\-/]*)")
TASK_RE = re.compile(r"^\s*[-*+]\s+\[( |x|X)\]", re.M)
BAD_NAME = re.compile(r'[\\/:*?"<>|]')
CREATED, MODIFIED = "생성일", "수정일"     # 파일 정보 대신 메모 속성으로 남기는 날짜
KEEP_DAYS = 30                           # 백업·휴지통 보관 기간
IMG_EXT = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif"}
IMG_MAX = 25 * 1024 * 1024               # 이미지 하나 최대 25MB
# 읽은 카드 기억: (파일 경로, 폴더) → (수정 시각, 크기, 카드). 파일이 그대로면 다시 읽지 않는다
# (메모가 수천 개인 큰 보관함도 처음 한 번만 오래 걸리고, 그 뒤 새로 고침 · 달력은 바로)
_CARDS: dict = {}
_CARDS_MAX = 60000


def now_str() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M")


def _plain(v):
    """YAML 값 → JSON 으로 보낼 수 있는 값."""
    if isinstance(v, (list, tuple)):
        return [_plain(x) for x in v]
    if isinstance(v, dict):
        return {str(k): _plain(x) for k, x in v.items()}
    if v is None or isinstance(v, (bool, int, float, str)):
        return v
    return str(v)


def split_fm(text: str):
    m = FM_RE.match(text)
    if not m:
        return {}, "", text
    try:
        props = yaml.safe_load(m.group(1)) or {}
        if not isinstance(props, dict):
            props = {}
    except Exception:
        props = {}
    return {str(k): _plain(v) for k, v in props.items()}, m.group(1), text[m.end():]


def yaml_scalar(v) -> str:
    if v is None or v == "":
        return ""
    if isinstance(v, list):
        return ""   # 목록은 아래 줄로 쓴다
    if isinstance(v, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}(?:[ T]\d{1,2}:\d{2}(?::\d{2})?)?", v.strip()):
        return v.strip()   # 날짜는 따옴표 없이 (옵시디언 날짜 속성처럼)
    s = yaml.safe_dump(v, allow_unicode=True, default_flow_style=True).strip()
    return s[:-4].strip() if s.endswith("\n...") or s.endswith(" ...") else s.replace("\n...", "").strip()


def set_props(text: str, changes: dict) -> str:
    """frontmatter 에서 바뀐 키만 줄 단위로 고친다. 값이 None 이면 그 키를 지운다."""
    m = FM_RE.match(text)
    if m:
        lines = m.group(1).splitlines()
        body = text[m.end():]
    else:
        lines, body = [], text
    for key, val in changes.items():
        # 기존 키 블록(키 줄 + 들여쓴 이어지는 줄) 찾기
        start = next((i for i, ln in enumerate(lines) if re.match(rf"^{re.escape(key)}\s*:", ln)), None)
        end = start
        if start is not None:
            end = start + 1
            while end < len(lines) and (lines[end].startswith((" ", "\t", "- ")) and not re.match(r"^\S+\s*:", lines[end])):
                end += 1
        new = []
        if val is not None:
            if isinstance(val, list):
                new = [f"{key}:"] + [f"  - {yaml_scalar(x)}" for x in val if str(x).strip()]
            else:
                sv = yaml_scalar(val)
                new = [f"{key}: {sv}" if sv else f"{key}:"]
        if start is None:
            lines += new
        else:
            lines[start:end] = new
    nl = "\r\n" if "\r\n" in text else "\n"
    if not lines and not m:
        return body
    return "---" + nl + nl.join(lines) + nl + "---" + nl + body.lstrip("\r\n") if not m else \
        "---" + nl + nl.join(lines) + nl + "---" + nl + body


def _iso(v) -> str | None:
    """'2026-11-20 10:51' 같은 속성 값 → '2026-11-20T10:51'"""
    if not v:
        return None
    m = re.match(r"(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?", str(v))
    if not m:
        return None
    y, mo, d, h, mi = m.groups()
    return f"{y}-{int(mo):02d}-{int(d):02d}T{int(h or 0):02d}:{mi or '00'}"


def _natural(name: str):
    """'✔ 1. 미분류' … '99. 보류' 처럼 이름 속 번호 순으로"""
    m = re.search(r"\d+", name)
    return (int(m.group()) if m else 10**9, name)


def _tree(root: Path, d: Path, depth: int = 0):
    """사이드바용 폴더·메모 목록 (파일 내용은 읽지 않는다)."""
    folders, pages = [], []
    try:
        items = sorted(d.iterdir(), key=lambda x: _natural(x.name))
    except OSError:
        items = []
    for x in items:
        if x.name.startswith("."):
            continue
        if x.is_dir():
            if depth < 8:
                folders.append({"name": x.name, "path": x.relative_to(root).as_posix(), **_tree(root, x, depth + 1)})
        elif x.suffix.lower() == ".md":
            pages.append({"id": x.relative_to(root).as_posix(), "title": x.stem})
    return {"folders": folders, "pages": pages}


VIEWS = ("kanban", "table", "memo")   # 보기 형식: 칸반(하위 폴더 = 열) · 표(노션 DB 처럼) · 메모(폴더 페이지, 노션 대시보드처럼)
OPENS = ("page", "popup")              # 메모 여는 방식: 전체 페이지 · 팝업 창


def default_open(view: str) -> str:
    return "page" if view == "memo" else "popup"


class Boards:
    """연결한 옵시디언 폴더(보드) 목록. data/kanban.json 에 보드마다 폴더·보기 형식·순서·속성 종류를 둔다."""

    def __init__(self, data_dir: Path, default_root: Path):
        self.path = data_dir / "kanban.json"
        self.trash = data_dir / "kanban_trash"
        self.default_root = default_root
        raw = {}
        if self.path.exists():
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
            except Exception:
                raw = {}
        if not isinstance(raw.get("boards"), list) or not raw["boards"]:
            # 예전 설정(보드 하나) → 첫 보드로 옮긴다
            b = {k: raw[k] for k in ("root", "vault", "order", "schema", "propOrder") if k in raw}
            b.setdefault("root", str(default_root))
            b.update(id="main", name=Path(b["root"]).name or "할 일", view="kanban")
            raw = {"boards": [b]}
        self.data = raw

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.path)

    def _find(self, bid: str | None) -> dict:
        boards = self.data["boards"]
        if not bid:
            return boards[0]
        for b in boards:
            if b["id"] == bid:
                return b
        raise ValueError("연결한 폴더를 찾을 수 없습니다. 새로고침해 주세요.")

    def get(self, bid: str | None = None) -> "Kanban":
        return Kanban(self._find(bid), self.save, self.trash, self.default_root)

    def first(self) -> "Kanban":
        return self.get(None)

    def tree(self):
        out = []
        for b in self.data["boards"]:
            root = Path(b["root"])
            ok = root.is_dir()
            out.append({"id": b["id"], "name": b.get("name") or root.name, "view": b.get("view", "kanban"),
                        "exists": ok, **(_tree(root, root) if ok else {"folders": [], "pages": []})})
        return out

    def dated(self, start, end):
        """날짜 속성(마감일 · 날짜 …)이 있는 카드를 달력 일정 모양으로. 생성일·수정일은 뺀다.
        속성 종류를 '날짜'로 정했거나, 정하지 않았어도 값이 모두 날짜인 속성만 쓴다."""
        from datetime import date as _date, datetime as _dt, timedelta as _td
        s_day, e_day = start.date(), end.date()
        out = []
        for b in self.data["boards"]:
            k = Kanban(b, self.save, self.trash, self.default_root)
            try:
                bd = k.board()
            except Exception:
                continue
            if not bd.get("exists"):
                continue
            schema, cards = bd.get("schema", {}), bd["cards"]
            vals = {}   # 속성마다 값 모으기 (카드를 한 번만 훑는다: 속성이 수백 개인 큰 보관함)
            for c in cards:
                for key, v in c["props"].items():
                    if v not in (None, "", []):
                        vals.setdefault(key, []).append(v)
            keys = []
            for key in bd.get("propKeys", []):
                t = (schema.get(key) or {}).get("type")
                vs = vals.get(key)
                if t == "date" or (t is None and vs and all(_iso(v) for v in vs)):
                    keys.append(key)
            if not keys:
                continue
            done_folder = next((c["key"] for c in bd["columns"] if re.search(r"완료|done", c["key"], re.I)), None) if b.get("view", "kanban") == "kanban" else None
            for c in cards:
                for key in keys:
                    iso = _iso(c["props"].get(key))
                    if not iso:
                        continue
                    d = _date.fromisoformat(iso[:10])
                    if not (s_day <= d < e_day):
                        continue
                    timed = len(str(c["props"].get(key)).strip()) > 10 and iso[11:] != "00:00"
                    ev = {"id": f"kanban|{b['id']}|{c['id']}|{key}", "source": "kanban", "calendarId": b["id"],
                          "calendarName": f"{b.get('name') or Path(b['root']).name} · {key}", "color": "#8a6fd6",
                          "title": c["title"], "location": "", "memo": c.get("preview", "")[:300], "allDay": not timed,
                          "done": bool(done_folder and c["folder"] == done_folder), "canToggle": False, "canEdit": False,
                          "canDelete": False, "recurring": False, "alarms": [], "attachments": [],
                          "kanban": {"board": b["id"], "id": c["id"]}}
                    if timed:
                        st = _dt.fromisoformat(iso)
                        ev.update(start=st.isoformat() + "+09:00", end=(st + _td(minutes=30)).isoformat() + "+09:00")
                    else:
                        ev.update(start=d.isoformat(), end=(d + _td(days=1)).isoformat())
                    out.append(ev)
        return out

    def calendars(self):
        """달력 설정의 '할 일 카드' 목록 (연결한 폴더마다 하나, 켜고 끄기 · 색)."""
        return [{"source": "kanban", "id": b["id"], "name": b.get("name") or Path(b["root"]).name, "color": "#8a6fd6", "writable": False}
                for b in self.data["boards"]]

    def search(self, q: str, limit: int = 40):
        """연결한 모든 폴더의 메모에서 찾기 (제목 · 본문 · 속성). 낱말을 모두 담은 메모만, 제목에 있으면 앞으로."""
        words = [w.lower() for w in q.split() if w.strip()]
        if not words:
            return []
        out = []
        for b in self.data["boards"]:
            root = Path(b["root"])
            if not root.is_dir():
                continue
            for dirpath, dirnames, files in os.walk(root):
                dirnames[:] = [d for d in dirnames if not d.startswith(".")]
                for f in files:
                    if not f.lower().endswith(".md"):
                        continue
                    p = Path(dirpath) / f
                    try:
                        text = p.read_text(encoding="utf-8", errors="replace")[:200_000]
                    except OSError:
                        continue
                    title, low = p.stem, text.lower()
                    hay = title.lower() + " " + low
                    if not all(w in hay for w in words):
                        continue
                    _, _, body = split_fm(text)
                    i = body.lower().find(words[0])
                    part = body[max(0, i - 30): i + 90] if i >= 0 else body[:100]
                    snippet = " ".join(part.split())
                    rel_dir = Path(dirpath).relative_to(root).as_posix()
                    out.append({"board": b["id"], "boardName": b.get("name") or root.name, "id": p.relative_to(root).as_posix(),
                                "title": title, "folder": "" if rel_dir == "." else rel_dir, "snippet": snippet[:140],
                                "inTitle": all(w in title.lower() for w in words), "mtime": p.stat().st_mtime})
        out.sort(key=lambda x: (not x["inTitle"], -x["mtime"]))
        return out[:limit]

    def list(self):
        return [{"id": b["id"], "name": b.get("name") or Path(b["root"]).name, "root": b["root"],
                 "view": b.get("view", "kanban"), "open": b.get("open") or default_open(b.get("view", "kanban")),
                 "exists": Path(b["root"]).is_dir()} for b in self.data["boards"]]

    @staticmethod
    def _dir(path: str) -> str:
        p = Path(path.strip().strip('"'))
        if not p.is_dir():
            raise ValueError("폴더를 찾을 수 없습니다: " + str(p))
        return str(p)

    def add(self, name: str, root: str, view: str = "kanban", open_: str | None = None):
        root = self._dir(root)
        if view not in VIEWS:
            raise ValueError("모르는 보기 형식입니다: " + view)
        if any(Path(b["root"]).resolve() == Path(root).resolve() for b in self.data["boards"]):
            raise ValueError("이미 연결한 폴더입니다.")
        bid = uuid.uuid4().hex[:8]
        if open_ is not None and open_ not in OPENS:
            raise ValueError("모르는 여는 방식입니다: " + open_)
        self.data["boards"].append({"id": bid, "name": (name or "").strip() or Path(root).name,
                                    "root": root, "view": view, "open": open_ or default_open(view), "order": {}})
        self.save()
        return bid

    def edit(self, bid: str, name: str | None = None, root: str | None = None, view: str | None = None, open_: str | None = None):
        b = self._find(bid)
        if name is not None and name.strip():
            b["name"] = name.strip()
        if root is not None and root.strip():
            new_root = self._dir(root)
            if new_root != b["root"]:
                b["root"] = new_root
                b["order"] = {}   # 다른 폴더의 카드 순서는 맞지 않는다
        if view is not None:
            if view not in VIEWS:
                raise ValueError("모르는 보기 형식입니다: " + view)
            b["view"] = view
        if open_ is not None:
            if open_ not in OPENS:
                raise ValueError("모르는 여는 방식입니다: " + open_)
            b["open"] = open_
        self.save()

    def remove(self, bid: str):
        """연결만 끊는다 (폴더·메모 파일은 그대로)."""
        if len(self.data["boards"]) <= 1:
            raise ValueError("연결한 폴더가 하나뿐이라 끊을 수 없습니다.")
        b = self._find(bid)
        self.data["boards"].remove(b)
        self.save()

    def move(self, bid: str, index: int):
        b = self._find(bid)
        boards = self.data["boards"]
        boards.remove(b)
        boards.insert(max(0, min(index, len(boards))), b)
        self.save()


class Kanban:
    """보드 하나 (옵시디언 폴더 하나). 설정은 Boards 가 들고 있는 dict 를 그대로 고친다."""

    def __init__(self, cfg: dict, save, trash: Path, default_root: Path):
        self.cfg = cfg
        self._save = save
        self.trash = trash
        self.default_root = default_root
        self.cfg.setdefault("order", {})

    # ---------- 설정 ----------
    def save_cfg(self):
        self._save()

    @property
    def view(self) -> str:
        return self.cfg.get("view", "kanban")

    @property
    def root(self) -> Path:
        return Path(self.cfg.get("root") or self.default_root)

    def _safe(self, rel: str) -> Path:
        """보드 폴더 밖으로 나가는 경로는 막는다."""
        p = (self.root / rel).resolve()
        if p != self.root.resolve() and self.root.resolve() not in p.parents:
            raise ValueError("보드 폴더 밖의 파일입니다.")
        return p

    VAULT = "@vault/"   # 보드 밖(보관함 안) 메모의 id 앞머리

    @property
    def vault(self) -> Path:
        """옵시디언 보관함: 지정한 폴더 → .obsidian 이 있는 위 폴더 → 보드 폴더의 상위 폴더."""
        v = self.cfg.get("vault")
        if v and Path(v).is_dir():
            return Path(v)
        return self.vault_of(self.root) or self.root.parent

    def set_vault(self, path: str):
        path = path.strip().strip('"')
        if path and not Path(path).is_dir():
            raise ValueError("폴더를 찾을 수 없습니다: " + path)
        self.cfg["vault"] = path
        self.save_cfg()

    def _resolve(self, rel: str) -> Path:
        """id → 파일 경로. 보드 안은 보드 기준, @vault/ 는 보관함 기준 (밖으로는 못 나간다)."""
        if rel.startswith(self.VAULT):
            base = self.vault.resolve()
            p = (base / rel[len(self.VAULT):]).resolve()
            if p != base and base not in p.parents:
                raise ValueError("보관함 밖의 파일입니다.")
            return p
        return self._safe(rel)

    def id_of(self, p: Path) -> str:
        p = p.resolve()
        r = self.root.resolve()
        if r in p.parents:
            return p.relative_to(r).as_posix()
        return self.VAULT + p.relative_to(self.vault.resolve()).as_posix()

    def pages(self):
        """보관함 안 모든 메모 (제목 검색·[[링크]] 용). 숨김 폴더(.obsidian, .trash 등)는 뺀다.
        파일마다 경로를 풀지(resolve) 않고 폴더 단위로 한 번만 계산한다 (메모가 많으면 그게 대부분의 시간)."""
        base = self.vault
        out = []
        if not base.is_dir():
            return out
        base = base.resolve()
        r = self.root.resolve()
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]
            d = Path(dirpath)
            rel_dir = d.relative_to(base).as_posix()
            in_board = r == d or r in d.parents
            pre = (d.relative_to(r).as_posix() if in_board else self.VAULT + rel_dir) if d != (r if in_board else base) else ("" if in_board else self.VAULT)
            if pre and not pre.endswith("/"):
                pre += "/"
            for f in filenames:
                if f.lower().endswith(".md"):
                    out.append({"title": f[:-3], "path": (base.name + "/" + ("" if rel_dir == "." else rel_dir + "/")),
                                "id": pre + f, "inBoard": in_board})
        return out

    def vault_of(self, p: Path):
        for d in [p, *p.parents]:
            if (d / ".obsidian").is_dir():
                return d
        return None

    # ---------- 읽기 ----------
    def columns(self):
        root = self.root
        def natural(name):   # '✔ 1. 미분류' … '99. 보류' 처럼 이름 속 번호 순으로
            m = re.search(r"\d+", name)
            return (int(m.group()) if m else 10**9, name)
        if self.view in ("table", "memo"):
            # 표: 하위 폴더를 모두 (깊이 상관없이). 보드 폴더 자신("")이 맨 앞
            cols = [""]
            for dirpath, dirnames, _ in os.walk(root):
                dirnames[:] = sorted((d for d in dirnames if not d.startswith(".")), key=natural)
                rel = Path(dirpath).relative_to(root).as_posix()
                if rel != ".":
                    cols.append(rel)
            return cols
        cols = [d.name for d in sorted(root.iterdir(), key=lambda x: natural(x.name)) if d.is_dir() and not d.name.startswith(".")]
        if any(f.suffix.lower() == ".md" for f in root.iterdir() if f.is_file()):
            cols.insert(0, "")   # 보드 폴더 바로 아래 메모
        return cols

    def card(self, path: Path, folder: str, full: bool = False):
        st = path.stat()
        key, sig = (str(path), folder), (st.st_mtime_ns, st.st_size)
        if not full:
            hit = _CARDS.get(key)
            if hit and hit[0] == sig:
                return hit[1]
        text = path.read_text(encoding="utf-8", errors="replace")
        props, _, body = split_fm(text)
        tags = props.get("tags") or props.get("tag") or []
        if isinstance(tags, str):
            tags = [t.strip() for t in re.split(r"[,\s]+", tags) if t.strip()]
        tags = [str(t).lstrip("#") for t in tags] + TAG_RE.findall(body)
        tasks = TASK_RE.findall(body)
        rel = (folder + "/" if folder else "") + path.name
        out = {
            "id": rel, "folder": folder, "file": path.name, "title": path.stem,
            "props": {k: v for k, v in props.items() if k not in ("tags", "tag")},
            "tags": list(dict.fromkeys(t for t in tags if t)),
            "tasks": {"done": sum(1 for t in tasks if t.lower() == "x"), "total": len(tasks)},
            "ctime": datetime.fromtimestamp(st.st_ctime).isoformat(timespec="seconds"),
            "mtime": datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds"),
            "created": _iso(props.get(CREATED)) or datetime.fromtimestamp(st.st_ctime).isoformat(timespec="minutes"),
            "modified": _iso(props.get(MODIFIED)) or datetime.fromtimestamp(st.st_mtime).isoformat(timespec="minutes"),
            "size": st.st_size,
            "preview": body.strip()[:1500],
        }
        if full:
            out["content"] = text
            out["body"] = body
        else:
            if len(_CARDS) > _CARDS_MAX:
                _CARDS.clear()
            _CARDS[key] = (sig, out)
        return out

    def board(self):
        root = self.root
        info = {"id": self.cfg.get("id"), "name": self.cfg.get("name"), "view": self.view,
                "unlinked": not self.cfg.get("root") or Path(self.cfg["root"]) == self.default_root,   # 아직 폴더를 연결한 적 없음
                "open": self.cfg.get("open") or default_open(self.view)}
        if not root.is_dir():
            return {**info, "root": str(root), "exists": False, "columns": [], "cards": [], "order": {}, "propKeys": [], "schema": {}}
        cols, cards = self.columns(), []
        for c in cols:
            d = root / c if c else root
            for f in sorted(d.iterdir(), key=lambda x: x.name):
                if f.is_file() and f.suffix.lower() == ".md":
                    try:
                        cards.append(self.card(f, c))
                    except Exception:
                        continue
        keys = [k for k in dict.fromkeys(k for cd in cards for k in cd["props"]) if k not in (CREATED, MODIFIED)]
        order = self.cfg.get("propOrder", [])   # 사용자가 끌어서 정한 속성 순서
        keys.sort(key=lambda k: order.index(k) if k in order else len(order))
        vault = self.vault_of(root)
        return {**info, "root": str(root), "exists": True, "vault": str(vault) if vault else None,
                "columns": [{"key": c, "name": c or "(분류 없음)", "count": sum(1 for x in cards if x["folder"] == c)} for c in cols],
                "cards": cards, "order": self.cfg.get("order", {}), "propKeys": keys, "schema": self.cfg.get("schema", {}),
                "stamp": max([x["mtime"] for x in cards] + [""]), "sig": self._sig(cols, cards)}

    def _sig(self, cols, cards) -> str:
        """보드 내용 지문: 15초마다 새로 볼 때 바뀐 게 없으면 큰 목록을 다시 보내지 않는다."""
        h = hashlib.md5()
        h.update(json.dumps([self.cfg.get(k) for k in ("name", "view", "open", "order", "schema", "propOrder", "vault")],
                            ensure_ascii=False, sort_keys=True).encode())
        h.update("|".join(cols).encode())
        for c in cards:
            h.update(f"|{c['id']}|{c['mtime']}|{c['size']}".encode())
        return h.hexdigest()

    def get(self, rel: str):
        p = self._resolve(rel)
        if not p.is_file():
            raise ValueError("메모 파일이 없습니다.")
        if rel.startswith(self.VAULT):
            out = self.card(p, "", full=True)
            folder = p.parent.relative_to(self.vault.resolve()).as_posix()
            out.update(id=rel, folder=None, vaultPath=(self.vault.name + "/" + ("" if folder == "." else folder + "/")))
            return out
        folder = p.parent.relative_to(self.root.resolve()).as_posix()
        return self.card(p, "" if folder == "." else folder, full=True)

    # ---------- 쓰기 ----------
    def _backup(self, p: Path, why: str) -> str:
        base = f"{datetime.now():%Y%m%d-%H%M%S}-{int(time.time() * 1000) % 100000:05d}"
        self.trash.mkdir(parents=True, exist_ok=True)
        token, n = base, 1
        while True:   # 같은 순간에 두 번 저장해도 앞의 백업을 덮어쓰지 않게 (이름 뒤에 -1, -2 …)
            dst = self.trash / token
            try:
                dst.mkdir()
                break
            except FileExistsError:
                token, n = f"{base}-{n}", n + 1
        shutil.copy2(p, dst / p.name)
        (dst / "_meta.json").write_text(json.dumps({"path": str(p), "why": why}, ensure_ascii=False), encoding="utf-8")
        return token

    def _order_replace(self, old_id: str, new_id: str | None, new_folder: str | None = None, index: int | None = None):
        order = self.cfg.setdefault("order", {})
        for k, ids in order.items():
            if old_id in ids:
                ids.remove(old_id)
        if new_id is not None and new_folder is not None:
            ids = order.setdefault(new_folder, [])
            if new_id in ids:
                ids.remove(new_id)
            ids.insert(len(ids) if index is None else max(0, min(index, len(ids))), new_id)
        self.save_cfg()

    PROP_TYPES = ("text", "number", "select", "multi", "checkbox", "date", "url")

    def set_schema(self, key: str, type_: str | None, options: list[str] | None = None, colors: dict | None = None):
        """속성 종류(노션의 속성 유형). 파일 값은 그대로 두고, 보기·편집 방식만 바꾼다."""
        key = key.strip()
        if not key:
            raise ValueError("속성 이름이 비었습니다.")
        schema = self.cfg.setdefault("schema", {})
        if type_ is None:
            schema.pop(key, None)
        else:
            if type_ not in self.PROP_TYPES:
                raise ValueError("모르는 속성 종류입니다: " + type_)
            entry = schema.setdefault(key, {})
            entry["type"] = type_
            if options is not None:
                entry["options"] = [str(o) for o in dict.fromkeys(o for o in options if str(o).strip())]
            if colors is not None:   # 선택지별 색 (사용자가 고른 것만)
                entry["colors"] = {str(k): str(v) for k, v in colors.items() if v}
        self.save_cfg()
        return schema

    def rename_prop(self, old: str, new: str) -> int:
        """속성 이름 바꾸기 (노션처럼 이 보드의 모든 메모에서). 고치기 전 원본은 휴지통에 남는다. 바꾼 메모 수를 돌려준다."""
        old, new = old.strip(), new.strip()
        if not old or not new:
            raise ValueError("속성 이름이 비었습니다.")
        if old == new:
            return 0
        if new in (CREATED, MODIFIED) or ":" in new or new.startswith(("-", "#")):
            raise ValueError("그 이름은 속성 이름으로 쓸 수 없습니다.")
        cards = self.board()["cards"]
        if any(new in c["props"] for c in cards) or new in self.cfg.get("schema", {}):
            raise ValueError(f"'{new}' 속성이 이미 있습니다. 다른 이름을 쓰세요.")
        n = 0
        for c in cards:
            if old not in c["props"]:
                continue
            p = self._resolve(c["id"])
            text = p.read_text(encoding="utf-8", errors="replace")
            m = FM_RE.match(text)
            if not m:
                continue
            self._backup(p, "update")
            # 키 줄만 바꾼다 (값 · 순서는 그대로)
            fm = re.sub(rf"(?m)^{re.escape(old)}(\s*:)", lambda x: new + x.group(1), m.group(1), count=1)
            tmp = p.with_name(p.name + ".tmp-kanban")
            tmp.write_text(text[:m.start(1)] + fm + text[m.end(1):], encoding="utf-8", newline="")
            tmp.replace(p)
            n += 1
        schema = self.cfg.get("schema", {})
        if old in schema:
            schema[new] = schema.pop(old)
        self.cfg["propOrder"] = [new if k == old else k for k in self.cfg.get("propOrder", [])]
        self.save_cfg()
        return n

    def set_prop_order(self, keys: list[str]):
        self.cfg["propOrder"] = [str(k) for k in dict.fromkeys(keys) if str(k).strip()]
        self.save_cfg()

    def set_order(self, folder: str, ids: list[str]):
        self.cfg.setdefault("order", {})[folder] = ids
        self.save_cfg()

    def move(self, rel: str, to_folder: str, index: int | None = None):
        src = self._safe(rel)
        if not src.is_file():
            raise ValueError("카드 파일이 없습니다.")
        dst_dir = self._safe(to_folder) if to_folder else self.root
        if not dst_dir.is_dir():
            raise ValueError("옮길 열(폴더)이 없습니다.")
        dst = dst_dir / src.name
        new_id = (to_folder + "/" if to_folder else "") + src.name
        if dst.resolve() != src.resolve():
            if dst.exists():
                raise ValueError(f"'{to_folder or '(분류 없음)'}'에 같은 이름의 메모가 있어 옮기지 않았습니다.")
            os.rename(src, dst)   # 같은 디스크 안에서 이동 (내용·만든 날짜 유지)
            self._touch(dst)
        self._order_replace(rel, new_id, to_folder, index)
        return new_id

    def _touch(self, p: Path):
        """속성 '수정일' 을 지금으로."""
        text = p.read_text(encoding="utf-8", errors="replace")
        p.write_text(set_props(text, {MODIFIED: now_str()}), encoding="utf-8", newline="")

    def create(self, folder: str, title: str, template_keys: list[str] | None = None, props: dict | None = None, content: str = ""):
        title = title.strip()
        if not title or BAD_NAME.search(title):
            raise ValueError('제목에 \\ / : * ? " < > | 는 쓸 수 없습니다.')
        d = self._safe(folder) if folder else self.root
        p = d / f"{title}.md"
        if p.exists():
            raise ValueError("같은 이름의 메모가 이미 있습니다.")
        keys = [k for k in (template_keys or []) if k not in (CREATED, MODIFIED)]
        stamp = now_str()
        head = "---\n" + "".join(f"{k}:\n" for k in keys) + f"{CREATED}: {stamp}\n{MODIFIED}: {stamp}\n---\n"
        vals = {str(k): v for k, v in (props or {}).items() if k not in (CREATED, MODIFIED) and v not in (None, "", [])}
        if vals:   # 만들 때 정한 속성값 (예: 업무구분 = 교육 업무)
            head = set_props(head, vals)
        if content:
            head += content if content.endswith("\n") else content + "\n"
        p.write_text(head, encoding="utf-8")
        new_id = (folder + "/" if folder else "") + p.name
        self._order_replace(new_id, new_id, folder, 0)
        return new_id

    def update(self, rel: str, title: str | None = None, content: str | None = None, props: dict | None = None):
        p = self._resolve(rel)
        if not p.is_file():
            raise ValueError("카드 파일이 없습니다.")
        token = self._backup(p, "update")
        text = p.read_text(encoding="utf-8", errors="replace")
        if content is not None:
            text = content
        if props:
            text = set_props(text, props)
        if content is not None or props:
            text = set_props(text, {MODIFIED: now_str()})
            tmp = p.with_name(p.name + ".tmp-kanban")
            tmp.write_text(text, encoding="utf-8", newline="")
            tmp.replace(p)
        new_id = rel
        if title is not None and title.strip() and title.strip() != p.stem:
            t = title.strip()
            if BAD_NAME.search(t):
                raise ValueError('제목에 \\ / : * ? " < > | 는 쓸 수 없습니다.')
            np = p.with_name(f"{t}.md")
            if np.exists():
                raise ValueError("같은 이름의 메모가 이미 있습니다.")
            os.rename(p, np)
            meta_p = self.trash / token / "_meta.json"
            meta = json.loads(meta_p.read_text(encoding="utf-8")); meta["newPath"] = str(np)
            meta_p.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
            folder = rel.rsplit("/", 1)[0] if "/" in rel else ""
            new_id = self.id_of(np) if rel.startswith(self.VAULT) else (folder + "/" if folder else "") + np.name
            order = self.cfg.setdefault("order", {}).get(folder, [])
            if rel in order:
                order[order.index(rel)] = new_id
                self.save_cfg()
        return new_id, token

    def delete(self, rel: str) -> str:
        p = self._resolve(rel)
        if not p.is_file():
            raise ValueError("카드 파일이 없습니다.")
        token = self._backup(p, "delete")
        p.unlink()
        self._order_replace(rel, None)
        return token

    # ---------- 메모 이전 버전 (고칠 때마다 남긴 백업, 30일) ----------
    def versions(self, rel: str):
        """이 메모의 이전 버전들 (새것이 앞). 이름을 바꾼 메모는 바뀐 이름으로 남은 것도 함께."""
        p = self._resolve(rel).resolve()
        out = []
        if not self.trash.is_dir():
            return out
        for d in sorted(self.trash.iterdir(), reverse=True):
            try:
                meta = json.loads((d / "_meta.json").read_text(encoding="utf-8"))
            except Exception:
                continue
            if meta.get("why") != "update":
                continue
            paths = {Path(meta.get("path", "")).resolve()} | ({Path(meta["newPath"]).resolve()} if meta.get("newPath") else set())
            if p not in paths:
                continue
            f = next((x for x in d.iterdir() if x.name != "_meta.json"), None)
            if not f:
                continue
            text = f.read_text(encoding="utf-8", errors="replace")
            _, _, body = split_fm(text)
            m = re.match(r"(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})", d.name)
            at = f"{m[1]}-{m[2]}-{m[3]} {m[4]}:{m[5]}:{m[6]}" if m else ""
            out.append({"token": d.name, "at": at, "size": len(text), "preview": " ".join(body.split())[:160]})
        return out

    def version(self, token: str) -> str:
        if not re.fullmatch(r"[0-9\-]+", token):
            raise ValueError("잘못된 버전입니다.")
        d = self.trash / token
        f = next((x for x in d.iterdir() if x.name != "_meta.json"), None) if d.is_dir() else None
        if not f:
            raise ValueError("그 버전을 찾을 수 없습니다 (30일이 지나 지워졌을 수 있어요).")
        return f.read_text(encoding="utf-8", errors="replace")

    def restore_version(self, rel: str, token: str):
        """지금 이름은 그대로 두고 내용만 그 버전으로. 지금 내용은 먼저 백업 → 되돌리기도 되돌릴 수 있다."""
        p = self._resolve(rel)
        if not p.is_file():
            raise ValueError("메모 파일이 없습니다.")
        text = self.version(token)
        back = self._backup(p, "update")
        tmp = p.with_name(p.name + ".tmp-kanban")
        tmp.write_text(text, encoding="utf-8", newline="")
        tmp.replace(p)
        return back

    def restore(self, token: str):
        if not re.fullmatch(r"[0-9\-]+", token):
            raise ValueError("잘못된 되돌리기 정보입니다.")
        d = self.trash / token
        meta = json.loads((d / "_meta.json").read_text(encoding="utf-8"))
        target = Path(meta["path"])
        src = next(x for x in d.iterdir() if x.name != "_meta.json")
        if target.exists() and meta["why"] == "delete":
            raise ValueError("같은 자리에 이미 파일이 있어 되돌리지 않았습니다.")
        newp = Path(meta["newPath"]) if meta.get("newPath") else None
        if meta["why"] == "update" and newp and newp != target and newp.exists():
            if target.exists():
                raise ValueError("원래 이름의 파일이 이미 있어 되돌리지 않았습니다.")
            newp.unlink()
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, target)
        if meta["why"] == "delete":
            shutil.rmtree(d, ignore_errors=True)   # 휴지통에서 꺼냄
        try:
            return self.id_of(target)
        except ValueError:   # 다른 보드(폴더)의 메모
            return ""

    # ---------- 휴지통 ----------
    def trash_list(self):
        out = []
        if not self.trash.is_dir():
            return out
        for d in sorted(self.trash.iterdir(), reverse=True):
            try:
                meta = json.loads((d / "_meta.json").read_text(encoding="utf-8"))
            except Exception:
                continue
            if meta.get("why") != "delete":
                continue
            f = next((x for x in d.iterdir() if x.name != "_meta.json"), None)
            if not f:
                continue
            text = f.read_text(encoding="utf-8", errors="replace")
            _, _, body = split_fm(text)
            p = Path(meta["path"])
            out.append({"token": d.name, "title": p.stem, "folder": p.parent.name, "preview": body.strip()[:300],
                        "deletedAt": datetime.fromtimestamp(d.stat().st_mtime).isoformat(timespec="minutes")})
        return out

    def trash_forget(self, token: str):
        if not re.fullmatch(r"[0-9\-]+", token):
            raise ValueError("잘못된 휴지통 항목입니다.")
        shutil.rmtree(self.trash / token, ignore_errors=True)

    def purge(self, days: int = KEEP_DAYS):
        """보관 기간이 지난 백업·휴지통 항목을 지운다."""
        if not self.trash.is_dir():
            return 0
        limit, n = time.time() - days * 86400, 0
        for d in self.trash.iterdir():
            if d.is_dir() and d.stat().st_mtime < limit:
                shutil.rmtree(d, ignore_errors=True); n += 1
        return n

    # ---------- 이미지 (옵시디언 첨부 파일처럼) ----------
    @property
    def img_base(self) -> Path:
        """첨부 기준 보관함: 지정한 보관함 → .obsidian 이 있는 폴더 → 보드 폴더."""
        v = self.cfg.get("vault")
        if v and Path(v).is_dir():
            return Path(v)
        return self.vault_of(self.root) or self.root

    def _note_dir(self, folder: str | None) -> Path:
        if folder is None or folder == "@vault":
            return self.img_base
        return self._safe(folder) if folder else self.root

    def attach_dir(self, folder: str | None) -> Path:
        """옵시디언 설정(첨부 파일 위치)을 따른다: / 보관함 맨 위 · ./ 메모와 같은 폴더 · ./이름 메모 폴더 아래 · 이름 보관함 아래."""
        base = self.img_base
        try:
            loc = str(json.loads((base / ".obsidian" / "app.json").read_text(encoding="utf-8")).get("attachmentFolderPath") or "/")
        except Exception:
            loc = "/"
        loc = loc.strip().replace("\\", "/")
        if loc in ("", "/"):
            return base
        if loc in (".", "./"):
            return self._note_dir(folder)
        if loc.startswith("./"):
            return self._note_dir(folder) / loc[2:]
        return base / loc.strip("/")

    def save_image(self, folder: str | None, name: str, data: bytes) -> str:
        name = BAD_NAME.sub("_", Path(name or "").name).strip() or "image.png"
        ext = Path(name).suffix.lower()
        if ext not in IMG_EXT:
            raise ValueError("이미지 파일(png, jpg, gif, webp, svg …)만 넣을 수 있습니다.")
        if not data:
            raise ValueError("빈 파일입니다.")
        if len(data) > IMG_MAX:
            raise ValueError("이미지가 너무 큽니다 (25MB 까지).")
        d = self.attach_dir(folder)
        d.mkdir(parents=True, exist_ok=True)
        stem, p, n = Path(name).stem, d / name, 1
        while p.exists():   # 같은 이름이 있으면 ' 1', ' 2' … (옵시디언처럼)
            p = d / f"{stem} {n}{ext}"; n += 1
        p.write_bytes(data)
        return p.name

    def find_image(self, name: str, folder: str | None) -> Path:
        """![[이름]] · ![](경로) 의 그림 파일."""
        return self.find_file(name, folder, images_only=True)

    def find_file(self, name: str, folder: str | None, images_only: bool = False) -> Path:
        """[[보고서.hwpx]] · ![[그림.png]] 의 실제 파일 (옵시디언처럼 보관함에서 이름으로 찾는다). 보관함 밖으로는 나가지 않는다."""
        base = self.img_base.resolve()
        name = name.split("|")[0].split("#")[0].strip().replace("\\", "/")
        from urllib.parse import unquote
        name = unquote(name)
        if images_only and Path(name).suffix.lower() not in IMG_EXT:
            raise ValueError("이미지가 아닙니다.")
        if not Path(name).suffix:
            raise ValueError("파일 이름에 확장자가 없습니다.")
        ok = lambda p: p.is_file() and (p == base or base in p.parents)
        note_dir = self._note_dir(folder).resolve()
        cands = [note_dir / name, base / name.lstrip("/"), self.attach_dir(folder) / Path(name).name]
        for c in cands:
            c = c.resolve()
            if ok(c):
                return c
        target = Path(name).name.lower()
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]
            for f in filenames:
                if f.lower() == target:
                    return (Path(dirpath) / f).resolve()
        raise ValueError(("이미지를" if images_only else "파일을") + " 찾을 수 없습니다: " + name)

    def add_folder(self, parent: str, name: str):
        """보드 안 아무 폴더 아래에 새 폴더."""
        name = name.strip()
        if not name or BAD_NAME.search(name) or name.startswith("."):
            raise ValueError('폴더 이름에 \\ / : * ? " < > | 는 쓸 수 없고 . 으로 시작할 수 없습니다.')
        d = self._safe(parent) if parent else self.root
        if not d.is_dir():
            raise ValueError("위 폴더가 없습니다.")
        p = d / name
        if p.exists():
            raise ValueError("같은 이름의 폴더가 있습니다.")
        p.mkdir()
        return (parent + "/" if parent else "") + name

    def add_column(self, name: str):
        name = name.strip()
        if not name or BAD_NAME.search(name):
            raise ValueError('열 이름에 \\ / : * ? " < > | 는 쓸 수 없습니다.')
        p = self.root / name
        if p.exists():
            raise ValueError("같은 이름의 열(폴더)이 있습니다.")
        p.mkdir()
        return name

    def rename_column(self, old: str, new: str):
        """열(보드 바로 아래 폴더) 이름 바꾸기. 안의 메모는 그대로 따라가고, 카드 순서도 새 이름으로 옮긴다."""
        new = new.strip()
        if not old or "/" in old:
            raise ValueError("이 열은 이름을 바꿀 수 없습니다.")
        if not new or BAD_NAME.search(new) or new.startswith("."):
            raise ValueError('열 이름에 \\ / : * ? " < > | 는 쓸 수 없고 . 으로 시작할 수 없습니다.')
        src = self._safe(old)
        if not src.is_dir() or src.parent.resolve() != self.root.resolve():
            raise ValueError("열(폴더)을 찾을 수 없습니다.")
        if new == old:
            return new
        dst = self.root / new
        if dst.exists() and dst.resolve() != src:   # 대소문자만 바꾸는 건 허용
            raise ValueError("같은 이름의 열(폴더)이 있습니다.")
        try:
            os.rename(src, dst)
        except OSError as e:
            raise ValueError(f"이름을 바꾸지 못했어요 (열려 있는 파일이 있는지 확인해 주세요): {e.strerror or e}")
        order = self.cfg.setdefault("order", {})
        pre = old + "/"
        fix = lambda i: new + "/" + i[len(pre):] if i.startswith(pre) else i
        for k in list(order):
            order[k] = [fix(i) for i in order[k]]
        if old in order:
            order[new] = order.pop(old)
        self.save_cfg()
        return new
