"""네이버+구글 캘린더 통합 대시보드 서버. http://127.0.0.1:8765 (이 PC에서만 접속 가능)."""
import os
import threading
import time
from datetime import date, datetime, timedelta, timezone
import json
import re
import uuid
from pathlib import Path
from urllib.parse import quote
from zoneinfo import ZoneInfo

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .google_cal import Google
from .holidays import Holidays
from .naver import Naver
from .store import Store

KST = ZoneInfo("Asia/Seoul")
ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")

store = Store(ROOT / "data" / "cache.db")
naver = None
if os.getenv("NAVER_ID") and os.getenv("NAVER_APP_PASSWORD"):
    naver = Naver(os.getenv("NAVER_ID").strip(), os.getenv("NAVER_APP_PASSWORD").strip(), store)
google = Google(ROOT, store)
holidays = Holidays(ROOT / "data" / "holidays.json", os.getenv("DATA_GO_KR_KEY"))

app = FastAPI(title="캘린더 대시보드")
app.mount("/static", StaticFiles(directory=ROOT / "app" / "static"), name="static")


def sync_loop():
    if naver:
        naver.backfill()
    while True:
        if naver:
            naver.sync()
        time.sleep(300)


# ---------- 브라우저를 닫으면 서버도 끄기 ('캘린더 켜기.pyw' 로 켰을 때만) ----------
AUTO_EXIT = os.getenv("CAL_AUTO_EXIT") == "1"
_last_seen = {"t": time.time(), "grace": 180.0}


@app.post("/api/heartbeat")
def heartbeat():
    _last_seen.update(t=time.time(), grace=180.0)   # 숨은 탭은 1분에 한 번만 깨어나므로 넉넉히
    return {"ok": True}


@app.post("/api/bye")
def bye():
    _last_seen.update(t=time.time(), grace=20.0)    # 탭을 닫음: 새로고침이면 20초 안에 다시 신호가 온다
    return {"ok": True}


def watchdog():
    while True:
        time.sleep(5)
        if time.time() - _last_seen["t"] > _last_seen["grace"]:
            os._exit(0)


@app.on_event("startup")
def _start():
    if AUTO_EXIT:
        threading.Thread(target=watchdog, daemon=True).start()
    threading.Thread(target=sync_loop, daemon=True).start()
    threading.Thread(target=holidays.loop, daemon=True).start()


@app.get("/api/holidays")
def get_holidays(start: str, end: str):
    return {"days": holidays.between(start, end), "status": holidays.status}


@app.get("/")
def index():
    return FileResponse(ROOT / "app" / "static" / "index.html")


API_VERSION = 15  # 화면(app.js)과 맞춰 올린다. 다르면 화면이 '서버를 다시 시작하세요'를 띄운다


@app.get("/api/status")
def status():
    if google.status["state"] == "no_credentials" and google.cred_file.exists():
        google.status["state"] = "disconnected"
    return {
        "naver": naver.status if naver else {"state": "no_credentials"},
        "google": google.status,
        "version": API_VERSION,
    }


@app.post("/api/naver/sync")
def naver_sync():
    if not naver:
        raise HTTPException(400, ".env 에 네이버 계정이 없습니다.")
    threading.Thread(target=naver.sync, daemon=True).start()
    return {"ok": True}


@app.post("/api/google/connect")
def google_connect():
    threading.Thread(target=google.connect, daemon=True).start()
    return {"ok": True}


@app.get("/api/calendars")
def calendars():
    out = []
    if naver:
        out += [{"source": "naver", "id": c["url"], "name": c["name"], "color": c["color"], "writable": True}
                for c in naver.calendars()]
    try:
        out += [{"source": "google", **c} for c in google.calendars()]
    except Exception as e:
        google.status.update(error=f"{type(e).__name__}: {e}")
    return out


def parse_day(s: str) -> datetime:
    return datetime.combine(date.fromisoformat(s), datetime.min.time(), KST)


@app.get("/api/events")
def events(start: str, end: str, sources: str = "naver,google", fresh: bool = False):
    """sources=naver 는 이 PC 의 저장본이라 바로 온다. google 은 구글에서 받아 온다(60초 캐시, fresh=1 이면 새로)."""
    s, e = parse_day(start), parse_day(end)
    want = set(sources.split(","))
    out, errors = [], []
    if naver and "naver" in want:
        out += naver.events(s, e)
    if "google" in want:
        try:
            out += google.events(s, e, fresh=fresh)
        except Exception as ex:
            errors.append(f"구글: {type(ex).__name__}: {ex}")
    out.sort(key=lambda x: (x["start"][:10], not x["allDay"], x["start"]))
    return {"events": out, "errors": errors}


class DoneReq(BaseModel):
    id: str
    done: bool


@app.post("/api/done")
def set_done(req: DoneReq):
    source, _, rest = req.id.partition("|")
    try:
        if source == "naver" and naver:
            ok = naver.set_done(rest, req.done)
        elif source == "google":
            ok = google.set_done(rest, req.done)
        else:
            raise ValueError("알 수 없는 일정입니다.")
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(502, f"{type(e).__name__}: {e}")
    return {"ok": ok}


class Attachment(BaseModel):
    name: str
    type: str = ""
    size: int
    data: str  # base64


class Category(BaseModel):
    color: str
    id: str | None = None


class EventReq(BaseModel):
    source: str | None = None
    calendarId: str | None = None
    title: str | None = None
    date: str | None = None          # YYYY-MM-DD
    endDate: str | None = None
    allDay: bool = False
    startTime: str | None = None     # HH:MM
    endTime: str | None = None
    location: str | None = None
    memo: str | None = None
    alarmMin: int | None = None       # (예전 화면 호환) 알림 하나
    alarms: list[int] | None = None   # 알림 여러 개: 시작 몇 분 전 (0 = 정각)
    category: Category | None = None
    setCategory: bool = False        # 수정 때 범주를 바꾸는지 (None 으로 지우는 경우 포함)
    addAttachments: list[Attachment] = []
    repeat: str | None = None          # DAILY / WEEKLY / MONTHLY / YEARLY
    series: bool = False               # 반복 일정 전체 수정
    setRepeat: bool = False            # 반복 규칙을 바꾸는지 (repeat 가 비면 반복 해제)
    moveTo: str | None = None          # 수정 때 옮길 캘린더 'naver|url' / 'google|id'
    repeatInterval: int = 1
    repeatDays: list[str] | None = None      # 매주: ["MO","TH"]
    repeatMode: str = "date"                 # 매월·매년: date(12일) / nth(2번째 목요일)
    repeatUntil: str | None = None     # YYYY-MM-DD
    repeatCount: int | None = None


MAX_ATTACH = 5 * 1024 * 1024


def times_of(req: EventReq):
    d = date.fromisoformat(req.date)
    if req.allDay:
        last = date.fromisoformat(req.endDate) if req.endDate else d
        if last < d:
            raise HTTPException(400, "종료 날짜가 시작 날짜보다 빠릅니다.")
        return d, last + timedelta(days=1)
    st = datetime.combine(d, datetime.strptime(req.startTime or "09:00", "%H:%M").time(), KST)
    ed = datetime.combine(date.fromisoformat(req.endDate) if req.endDate else d,
                          datetime.strptime(req.endTime, "%H:%M").time(), KST) if req.endTime else st + timedelta(hours=1)
    if ed <= st:
        raise HTTPException(400, "종료 시간이 시작 시간보다 늦어야 합니다.")
    return st, ed


WD = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"]


def rrule_of(req: "EventReq", start=None) -> str | None:
    """반복 입력 → 네이버 캘린더가 직접 만드는 것과 같은 모양의 RRULE.
    네이버는 INTERVAL 과 BYDAY/BYMONTHDAY/BYMONTH 를 늘 적고, 횟수 대신 UNTIL(마지막 회차 시각)을 쓴다."""
    if not req.repeat:
        return None
    if req.repeat not in ("DAILY", "WEEKLY", "MONTHLY", "YEARLY"):
        raise HTTPException(400, "알 수 없는 반복 방식입니다.")
    if start is None:
        start, _ = times_of(req)
    d = start if isinstance(start, date) and not isinstance(start, datetime) else start.date()
    wd = WD[d.weekday()]
    nth = (d.day - 1) // 7 + 1
    by = []
    if req.repeat == "WEEKLY":
        days = [x for x in (req.repeatDays or []) if x in WD] or [wd]
        by.append("BYDAY=" + ",".join(sorted(days, key=WD.index)))
    elif req.repeat == "MONTHLY":
        by.append(f"BYDAY={nth}{wd}" if req.repeatMode == "nth" else f"BYMONTHDAY={d.day}")
    elif req.repeat == "YEARLY":
        by += [f"BYMONTH={d.month}", f"BYDAY={nth}{wd}" if req.repeatMode == "nth" else f"BYMONTHDAY={d.day}"]
    interval = f"INTERVAL={max(1, min(int(req.repeatInterval or 1), 99))}"
    base = ";".join([f"FREQ={req.repeat}", interval, *by])
    until = None
    if req.repeatUntil:
        u = date.fromisoformat(req.repeatUntil)
        until = datetime.combine(u, start.timetz() if isinstance(start, datetime) else datetime.min.time(), KST) \
            if isinstance(start, datetime) else datetime.combine(u, datetime.min.time(), KST)
    elif req.repeatCount:
        from dateutil.rrule import rrulestr
        dt0 = start if isinstance(start, datetime) else datetime.combine(start, datetime.min.time(), KST)
        occ = list(rrulestr(base + f";COUNT={max(1, min(int(req.repeatCount), 999))}", dtstart=dt0))
        until = occ[-1]
    if until is None:
        return base
    return ";".join([f"FREQ={req.repeat}", f"UNTIL={until.astimezone(timezone.utc):%Y%m%dT%H%M%SZ}", interval, *by])


def alarms_of(req: "EventReq") -> list[int]:
    if req.alarms is not None:
        return req.alarms
    return [req.alarmMin] if req.alarmMin is not None else [0]


def check_attach(atts):
    if atts:
        raise HTTPException(400, "네이버는 외부 프로그램의 파일 업로드를 막아 두었습니다. 첨부는 네이버 캘린더에서 해 주세요.")


def run(fn):
    try:
        return fn()
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(502, f"{type(e).__name__}: {e}")


@app.post("/api/events")
def create(req: EventReq):
    title = (req.title or "").strip()
    if not title:
        raise HTTPException(400, "제목을 입력하세요.")
    start, end = times_of(req)
    check_attach(req.addAttachments)

    def go():
        if req.source == "naver" and naver:
            return "naver|" + naver.create(req.calendarId, title, start, end, req.allDay, req.location or "", alarms_of(req),
                         req.memo or "", req.category.model_dump() if req.category else None, rrule_of(req, start))
        elif req.source == "google":
            if req.addAttachments:
                raise ValueError("구글 일정에는 파일 첨부를 지원하지 않습니다.")
            return f"google|{req.calendarId}|" + google.create(req.calendarId, title, start, end, req.allDay, req.location or "", alarms_of(req),
                          req.memo or "", rrule_of(req, start))
        else:
            raise ValueError("캘린더를 선택하세요.")
    new_id = run(go)
    return {"ok": True, "id": new_id}


@app.patch("/api/events")
def update(id: str, req: EventReq):
    """바뀐 항목만 보낸다. 보내지 않은 항목은 손대지 않는다."""
    changes: dict = {}
    if req.title is not None:
        if not req.title.strip():
            raise HTTPException(400, "제목을 입력하세요.")
        changes["title"] = req.title.strip()
    if req.location is not None:
        changes["location"] = req.location
    if req.memo is not None:
        changes["memo"] = req.memo
    if req.date is not None:
        changes["start"], changes["end"] = times_of(req)
        changes["allDay"] = req.allDay
    if req.alarms is not None:
        changes["alarms"] = req.alarms
    if req.setRepeat:
        start_for_rule = changes.get("start") or times_of(req)[0]
        changes["rrule"] = rrule_of(req, start_for_rule) or ""
    if req.setCategory:
        changes["category"] = req.category.model_dump() if req.category else None
    if req.addAttachments:
        check_attach(req.addAttachments)
        changes["addAttachments"] = [a.model_dump() for a in req.addAttachments]
    source, _, rest = id.partition("|")

    def go():
        if source == "naver" and naver:
            naver.update(rest.split("|")[0], changes, series=req.series)
        elif source == "google":
            if "addAttachments" in changes:
                raise ValueError("구글 일정에는 파일 첨부를 지원하지 않습니다.")
            google.update(google.series(rest)["masterKey"] if req.series else rest, changes)
        else:
            raise ValueError("알 수 없는 일정입니다.")
    if changes:
        run(go)
    moved = None
    if req.moveTo:   # 다른 캘린더로 옮기기: 같은 쪽이면 그대로 옮기고, 네이버↔구글이면 새로 만들고 원래 것을 지운다
        tsrc, _, tcal = req.moveTo.partition("|")
        moved = run(lambda: move_event(source, rest, tsrc, tcal, req))
    return {"ok": True, **({"token": moved} if moved else {})}


def move_event(source, rest, tsrc, tcal, req: "EventReq"):
    if source == "naver" and tsrc == "naver":
        backup = naver.move(rest.split("|")[0], tcal)
    elif source == "google" and tsrc == "google":
        google.move(rest, tcal)
        return None
    else:
        title = (req.title or "").strip()
        if not title or not req.date:
            raise ValueError("다른 쪽 캘린더로 옮기려면 일정 내용이 모두 필요합니다.")
        start, end = times_of(req)
        if tsrc == "naver":
            naver.create(tcal, title, start, end, req.allDay, req.location or "", alarms_of(req), req.memo or "",
                         req.category.model_dump() if req.category else None)
        else:
            google.create(tcal, title, start, end, req.allDay, req.location or "", alarms_of(req), req.memo or "")
        backup = naver.delete(rest, "all") if source == "naver" else google.delete(rest, "all")
    token = f"{datetime.now(KST):%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:8]}"
    TRASH.mkdir(parents=True, exist_ok=True)
    (TRASH / f"{token}.json").write_text(json.dumps({"source": source, "why": "move", **backup}, ensure_ascii=False), encoding="utf-8")
    return token


@app.get("/api/search")
def search(q: str = "", fields: str = "title,memo,location", start: str | None = None, end: str | None = None,
           cals: str | None = None):
    f = set(fields.split(",")) if fields else set()
    s = parse_day(start) if start else None
    e = parse_day(end) + timedelta(days=1) if end else None
    keys = set(k for k in cals.split(",") if k) if cals is not None else None
    nav = {k.split("|", 1)[1] for k in keys if k.startswith("naver|")} if keys is not None else None
    goo = {k.split("|", 1)[1] for k in keys if k.startswith("google|")} if keys is not None else None
    out, errors = [], []
    if naver:
        out += naver.search(q.strip(), f, s, e, nav)
    try:
        now = datetime.now(KST)
        out += google.search(q.strip(), f, s or now - timedelta(days=730), e or now + timedelta(days=730), goo)
    except Exception as ex:
        errors.append(f"구글: {type(ex).__name__}: {ex}")
    out.sort(key=lambda x: x["start"], reverse=True)
    return {"events": out[:400], "errors": errors}


@app.get("/api/series")
def series(id: str):
    """반복 일정의 원본(첫 회차 시각, 반복 규칙)."""
    source, _, rest = id.partition("|")
    if source == "naver" and naver:
        return run(lambda: naver.series(rest.split("|")[0]))
    if source == "google":
        return run(lambda: google.series(rest))
    raise HTTPException(404)


@app.get("/api/naver/categories")
def naver_categories():
    return naver.categories() if naver else []


@app.get("/api/attachment")
def attachment(id: str, index: int):
    source, _, href = id.partition("|")
    if source != "naver" or not naver:
        raise HTTPException(404)
    name, ctype, data, url = run(lambda: naver.attachment(href, index))
    if url:
        return RedirectResponse(url)
    return Response(data, media_type=ctype,
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"})


# ---------- 삭제 (사용자가 확인한 경우만) + 되돌리기 ----------
TRASH = ROOT / "data" / "trash"


@app.delete("/api/events")
def delete_event(id: str, scope: str = "this"):
    """지우기 직전 원본을 data/trash 에 백업하고 지운다. 돌려준 token 으로 되돌릴 수 있다.
    반복 일정: scope=this 는 그 날짜만, all 은 반복 전체."""
    source, _, rest = id.partition("|")
    if scope not in ("this", "all"):
        raise HTTPException(400, "scope 는 this 또는 all")

    def go():
        if source == "naver" and naver:
            return naver.delete(rest, scope)
        if source == "google":
            return google.delete(rest, scope)
        raise ValueError("알 수 없는 일정입니다.")
    backup = run(go)
    token = f"{datetime.now(KST):%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:8]}"
    TRASH.mkdir(parents=True, exist_ok=True)
    (TRASH / f"{token}.json").write_text(json.dumps({"source": source, "why": "delete", **backup}, ensure_ascii=False), encoding="utf-8")
    return {"ok": True, "token": token}


class RestoreReq(BaseModel):
    token: str


@app.post("/api/events/restore")
def restore_event(req: RestoreReq):
    path = TRASH / f"{req.token}.json"
    if not re.fullmatch(r"[0-9a-f-]+", req.token) or not path.exists():
        raise HTTPException(404, "되돌릴 백업을 찾을 수 없습니다.")
    backup = json.loads(path.read_text(encoding="utf-8"))

    def go():
        if backup["source"] == "naver" and naver:
            naver.restore(backup)
        elif backup["source"] == "google":
            google.restore(backup)
    run(go)
    path.rename(path.with_suffix(".restored"))
    return {"ok": True}


# ---------- 환경설정: 서버(data/settings.json)에 저장 → 다른 PC 에서도 이어 쓰기 ----------
SETTINGS = ROOT / "data" / "settings.json"


@app.get("/api/settings")
def get_settings():
    try:
        return json.loads(SETTINGS.read_text(encoding="utf-8"))
    except Exception:
        return {}


@app.put("/api/settings")
def put_settings(body: dict):
    SETTINGS.parent.mkdir(parents=True, exist_ok=True)
    tmp = SETTINGS.with_suffix(".tmp")
    tmp.write_text(json.dumps(body, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(SETTINGS)
    return {"ok": True}


# ---------- 끄기 ('캘린더 끄기.pyw' 가 부른다. 이 PC 에서만 접속 가능) ----------
@app.post("/api/shutdown")
def shutdown():
    threading.Timer(0.3, lambda: os._exit(0)).start()
    return {"ok": True}


# ---------- 행사 개요 → 일정 (제미나이) ----------
class AiReq(BaseModel):
    text: str
    source: str
    calendarId: str


@app.post("/api/ai/event")
def ai_event(req: AiReq):
    """행사 개요를 읽어 일정으로 바로 등록한다. 원문은 메모에 넣는다. 등록한 일정 id 를 돌려준다."""
    text = req.text.strip()
    if not text:
        raise HTTPException(400, "행사 개요를 입력하세요.")
    from .ai_parse import parse
    info = run(lambda: parse(text, datetime.now(KST).date()))
    ev = EventReq(source=req.source, calendarId=req.calendarId, title=info["title"], date=info["date"],
                  endDate=info["endDate"], allDay=info["allDay"], startTime=info["startTime"] or None,
                  endTime=info["endTime"] or None, location=info["location"], memo=text, alarms=[0])
    made = create(ev)
    return {"ok": True, "id": made["id"], "parsed": info}


# ---------- 할 일 칸반 (옵시디언 폴더) ----------
from .kanban import Kanban  # noqa: E402

kanban = Kanban(ROOT / "data", ROOT / "obsidian data" / "할 일 목록")


@app.get("/api/kanban")
def kanban_board():
    return run(kanban.board)


@app.get("/api/kanban/card")
def kanban_card(id: str):
    return run(lambda: kanban.get(id))


class KCreate(BaseModel):
    folder: str = ""
    title: str
    templateKeys: list[str] | None = None
    props: dict | None = None
    content: str = ""


@app.post("/api/kanban/card")
def kanban_create(req: KCreate):
    return {"id": run(lambda: kanban.create(req.folder, req.title, req.templateKeys, req.props, req.content))}


class KUpdate(BaseModel):
    title: str | None = None
    content: str | None = None
    props: dict | None = None


@app.patch("/api/kanban/card")
def kanban_update(id: str, req: KUpdate):
    new_id, token = run(lambda: kanban.update(id, req.title, req.content, req.props))
    return {"id": new_id, "token": token}


@app.delete("/api/kanban/card")
def kanban_delete(id: str):
    return {"token": run(lambda: kanban.delete(id))}


class KMove(BaseModel):
    id: str
    folder: str
    index: int | None = None


@app.post("/api/kanban/move")
def kanban_move(req: KMove):
    return {"id": run(lambda: kanban.move(req.id, req.folder, req.index))}


class KOrder(BaseModel):
    folder: str
    ids: list[str]


@app.post("/api/kanban/order")
def kanban_order(req: KOrder):
    run(lambda: kanban.set_order(req.folder, req.ids))
    return {"ok": True}


class KToken(BaseModel):
    token: str


@app.post("/api/kanban/restore")
def kanban_restore(req: KToken):
    return {"ok": True, "id": run(lambda: kanban.restore(req.token))}


class KPropOrder(BaseModel):
    keys: list[str]


@app.put("/api/kanban/proporder")
def kanban_prop_order(req: KPropOrder):
    run(lambda: kanban.set_prop_order(req.keys))
    return {"ok": True}


class KSchema(BaseModel):
    key: str
    type: str | None = None
    options: list[str] | None = None
    colors: dict | None = None


@app.put("/api/kanban/schema")
def kanban_schema(req: KSchema):
    return {"schema": run(lambda: kanban.set_schema(req.key, req.type, req.options, req.colors))}


@app.get("/api/kanban/pages")
def kanban_pages():
    return {"vault": str(kanban.vault), "pages": run(kanban.pages)}


class KVault(BaseModel):
    vault: str


@app.put("/api/kanban/vault")
def kanban_vault(req: KVault):
    run(lambda: kanban.set_vault(req.vault))
    return {"ok": True, "vault": str(kanban.vault)}


class KRoot(BaseModel):
    root: str


@app.put("/api/kanban/root")
def kanban_root(req: KRoot):
    run(lambda: kanban.set_root(req.root))
    return {"ok": True}


class KColumn(BaseModel):
    name: str


@app.post("/api/kanban/column")
def kanban_column(req: KColumn):
    return {"name": run(lambda: kanban.add_column(req.name))}


# ---------- 휴지통 (캘린더·할 일) + 30일 지난 백업 정리 ----------
def _cal_trash_item(path):
    b = json.loads(path.read_text(encoding="utf-8"))
    if b.get("why") == "move" or b.get("mode") == "none":
        return None
    title, when = "(제목 없음)", ""
    if b.get("source") == "naver":
        raw = re.sub(r"\r?\n[ \t]", "", b.get("raw", ""))
        m = re.search(r"^SUMMARY:(.*)$", raw, re.M); title = (m.group(1).strip() if m else title).replace("\\,", ",").replace("\\;", ";")
        m = re.search(r"^DTSTART[^:]*:(\d{8})(?:T(\d{4}))?", raw, re.M)
        if m:
            when = f"{m.group(1)[:4]}-{m.group(1)[4:6]}-{m.group(1)[6:]}" + (f" {m.group(2)[:2]}:{m.group(2)[2:]}" if m.group(2) else "")
        if b.get("mode") == "replace":
            title += " (반복 중 한 날짜)"
    else:
        ev = b.get("event", {})
        title = ev.get("summary", title)
        st = ev.get("start", {}); when = (st.get("dateTime") or st.get("date") or "")[:16].replace("T", " ")
    return {"token": path.stem, "source": b.get("source"), "title": title, "when": when,
            "deletedAt": datetime.fromtimestamp(path.stat().st_mtime).isoformat(timespec="minutes")}


@app.get("/api/trash")
def trash_list():
    cal = []
    if TRASH.is_dir():
        for p in sorted(TRASH.glob("*.json"), reverse=True):
            try:
                it = _cal_trash_item(p)
                if it:
                    cal.append(it)
            except Exception:
                continue
    return {"calendar": cal, "kanban": kanban.trash_list(), "keepDays": 30}


@app.delete("/api/trash")
def trash_forget(kind: str, token: str):
    if not re.fullmatch(r"[0-9a-f\-]+", token):
        raise HTTPException(400, "잘못된 휴지통 항목입니다.")
    if kind == "calendar":
        (TRASH / f"{token}.json").unlink(missing_ok=True)
    else:
        run(lambda: kanban.trash_forget(token))
    return {"ok": True}


def purge_loop():
    """하루에 한 번: 30일 지난 백업·휴지통 항목 지우기."""
    while True:
        try:
            limit = time.time() - 30 * 86400
            if TRASH.is_dir():
                for p in TRASH.iterdir():
                    if p.is_file() and p.stat().st_mtime < limit:
                        p.unlink(missing_ok=True)
            kanban.purge(30)
        except Exception:
            pass
        time.sleep(24 * 3600)


threading.Thread(target=purge_loop, daemon=True).start()
