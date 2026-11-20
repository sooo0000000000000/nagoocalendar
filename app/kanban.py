"""옵시디언 폴더 → 칸반 보드.

- 보드 폴더(root) 바로 아래 하위 폴더 = 열, 그 안의 .md 파일 = 카드.
- 카드를 다른 열로 옮기면 파일을 그 폴더로 옮긴다(같은 이름이 있으면 덮어쓰지 않는다).
- 메모 맨 위 속성(frontmatter, YAML)을 읽고, 고칠 때는 바뀐 키의 줄만 바꾼다.
- 고치거나 지우기 전에는 원본을 data/kanban_trash 에 남겨 되돌릴 수 있게 한다.
- 열 안 카드 순서(직접 정렬)와 보드 폴더 경로는 data/kanban.json 에 둔다.
"""
import json
import os
import re
import shutil
import time
from datetime import datetime
from pathlib import Path

import yaml

FM_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.S)
TAG_RE = re.compile(r"(?<![\w&/#])#([0-9A-Za-z가-힣_\-/]*[A-Za-z가-힣_\-/][0-9A-Za-z가-힣_\-/]*)")
TASK_RE = re.compile(r"^\s*[-*+]\s+\[( |x|X)\]", re.M)
BAD_NAME = re.compile(r'[\\/:*?"<>|]')
CREATED, MODIFIED = "생성일", "수정일"     # 파일 정보 대신 메모 속성으로 남기는 날짜
KEEP_DAYS = 30                           # 백업·휴지통 보관 기간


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


class Kanban:
    def __init__(self, data_dir: Path, default_root: Path):
        self.cfg_path = data_dir / "kanban.json"
        self.trash = data_dir / "kanban_trash"
        self.default_root = default_root
        self.cfg = {"root": str(default_root), "order": {}}
        if self.cfg_path.exists():
            try:
                self.cfg.update(json.loads(self.cfg_path.read_text(encoding="utf-8")))
            except Exception:
                pass

    # ---------- 설정 ----------
    def save_cfg(self):
        self.cfg_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.cfg_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.cfg, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.cfg_path)

    @property
    def root(self) -> Path:
        return Path(self.cfg.get("root") or self.default_root)

    def set_root(self, path: str):
        p = Path(path.strip().strip('"'))
        if not p.is_dir():
            raise ValueError("폴더를 찾을 수 없습니다: " + str(p))
        self.cfg["root"] = str(p)
        self.save_cfg()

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
        """보관함 안 모든 메모 (제목 검색·[[링크]] 용). 숨김 폴더(.obsidian, .trash 등)는 뺀다."""
        base = self.vault
        out = []
        if not base.is_dir():
            return out
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]
            for f in filenames:
                if f.lower().endswith(".md"):
                    p = Path(dirpath) / f
                    rel_dir = Path(dirpath).relative_to(base).as_posix()
                    out.append({"title": p.stem, "path": (base.name + "/" + ("" if rel_dir == "." else rel_dir + "/")),
                                "id": self.id_of(p), "inBoard": self.root.resolve() in p.resolve().parents})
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
        cols = [d.name for d in sorted(root.iterdir(), key=lambda x: natural(x.name)) if d.is_dir() and not d.name.startswith(".")]
        if any(f.suffix.lower() == ".md" for f in root.iterdir() if f.is_file()):
            cols.insert(0, "")   # 보드 폴더 바로 아래 메모
        return cols

    def card(self, path: Path, folder: str, full: bool = False):
        st = path.stat()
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
        return out

    def board(self):
        root = self.root
        if not root.is_dir():
            return {"root": str(root), "exists": False, "columns": [], "cards": [], "order": {}, "propKeys": []}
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
        return {"root": str(root), "exists": True, "vault": str(vault) if vault else None,
                "columns": [{"key": c, "name": c or "(분류 없음)", "count": sum(1 for x in cards if x["folder"] == c)} for c in cols],
                "cards": cards, "order": self.cfg.get("order", {}), "propKeys": keys, "schema": self.cfg.get("schema", {}),
                "stamp": max([x["mtime"] for x in cards] + [""])}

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
        token = f"{datetime.now():%Y%m%d-%H%M%S}-{int(time.time() * 1000) % 100000:05d}"
        dst = self.trash / token
        dst.mkdir(parents=True, exist_ok=True)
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
        return self.id_of(target)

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

    def add_column(self, name: str):
        name = name.strip()
        if not name or BAD_NAME.search(name):
            raise ValueError('열 이름에 \\ / : * ? " < > | 는 쓸 수 없습니다.')
        p = self.root / name
        if p.exists():
            raise ValueError("같은 이름의 열(폴더)이 있습니다.")
        p.mkdir()
        return name
