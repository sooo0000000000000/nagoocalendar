"""네이버+구글 캘린더 통합 대시보드 서버. http://127.0.0.1:8765 (이 PC에서만 접속 가능)."""
import os
import sys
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
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import updater
from .accounts import Accounts
from .google_cal import Google
from .holidays import Holidays
from .naver import Naver
from .store import Store

KST = ZoneInfo("Asia/Seoul")
from .paths import API_VERSION, ROOT, STATIC  # noqa: E402  (폴더 위치 · 판 번호)
load_dotenv(ROOT / ".env")

store = Store(ROOT / "data" / "cache.db")
accounts = Accounts(ROOT)
naver = None
if accounts.naver():
    naver = Naver(*accounts.naver(), store)
if accounts.gemini():
    os.environ["GEMINI_API_KEY"] = accounts.gemini()   # AI 기능(ai_parse · ai_title)이 이 값을 읽는다
google = Google(ROOT, store)
holidays = Holidays(ROOT / "data" / "holidays.json", os.getenv("DATA_GO_KR_KEY"))

app = FastAPI(title="캘린더 대시보드")

# ---------- 보안: 이 PC 의 이 화면에서 온 요청만 받는다 ----------
# - Host 가 localhost 가 아니면 거절 (DNS 리바인딩: 다른 사이트가 이 서버를 자기 주소처럼 쓰는 것 막기)
# - 바꾸는 요청(POST·PUT·PATCH·DELETE)은 다른 사이트에서 보낸 것이면 거절 (CSRF)
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


def _hostname(value: str) -> str:
    value = value.strip().lower()
    if value.startswith("["):
        return value[1:].split("]")[0]
    return value.split(":")[0]


# ---------- 보안: 내부 API 접근 토큰 ----------
# 서버를 켤 때마다 새 비밀 값. 캘린더 화면은 첫 페이지(/)에서 쿠키로 받고,
# 이 프로그램의 도우미(다시 실행 · 끄기)는 data/.api_token 파일에서 읽는다.
# 그 밖의 프로그램이 127.0.0.1 로 바로 부르는 API 는 거절한다 (401).
import secrets  # noqa: E402

API_TOKEN = secrets.token_urlsafe(32)
TOKEN_FILE = ROOT / "data" / ".api_token"


def write_token_file():
    """서버가 실제로 켜질 때만 남긴다 (코드를 불러오기만 해서는 덮어쓰지 않게)."""
    try:
        TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
        TOKEN_FILE.write_text(API_TOKEN, encoding="utf-8")
    except OSError:
        pass
OPEN_API = {"/api/status"}   # 판 번호 확인용 (다시 실행했을 때 같은 판인지)


def _has_token(request) -> bool:
    given = request.cookies.get("cal_token") or request.headers.get("x-cal-token") or ""
    return secrets.compare_digest(given, API_TOKEN)


@app.middleware("http")
async def local_only(request, call_next):
    from fastapi.responses import JSONResponse
    from urllib.parse import urlsplit
    if _hostname(request.headers.get("host", "")) not in LOCAL_HOSTS:
        return JSONResponse({"detail": "이 PC 에서만 쓸 수 있습니다."}, status_code=403)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        origin = request.headers.get("origin")
        site = request.headers.get("sec-fetch-site", "")
        if (origin and (urlsplit(origin).hostname or "") not in LOCAL_HOSTS) or site == "cross-site":
            return JSONResponse({"detail": "다른 사이트에서 보낸 요청은 받지 않습니다."}, status_code=403)
    if request.url.path.startswith("/api/") and request.url.path not in OPEN_API and not _has_token(request):
        return JSONResponse({"detail": "접근 토큰이 없습니다. 캘린더 화면을 새로고침해 주세요."}, status_code=401)
    resp = await call_next(request)
    # 일정을 고치거나(시각 · 완료 · 지우기) 알림 설정을 바꾸면 알림 시각 목록을 곧바로 다시 만든다 (예전 시각에 울리지 않게)
    if request.method not in ("GET", "HEAD", "OPTIONS") and request.url.path.startswith(("/api/events", "/api/settings", "/api/done", "/api/naver/sync", "/api/ai/event")):
        alarms.poke()
    if request.url.path.endswith((".html", ".js", ".css")):   # 화면 · 스크립트는 늘 새 판인지 확인 (업데이트 뒤 예전 판을 기억해 쓰지 않게)
        resp.headers["Cache-Control"] = "no-cache"
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "SAMEORIGIN" if request.url.path == "/mini" else "DENY")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    return resp
app.mount("/static", StaticFiles(directory=STATIC), name="static")


def warmup():
    """켜자마자 첫 화면에 쓸 것을 미리 준비: 네이버 일정 해석(처음 한 번이 느림) · 구글 캘린더 목록."""
    try:
        today = datetime.now(KST).date()
        start = datetime.combine(today.replace(day=1) - timedelta(days=45), datetime.min.time(), KST)
        if naver:
            naver.events(start, start + timedelta(days=150))
    except Exception:
        pass
    try:
        google.calendars()
    except Exception:
        pass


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
            quit_app()


@app.on_event("startup")
def _start():
    if AUTO_EXIT:
        threading.Thread(target=watchdog, daemon=True).start()
    threading.Thread(target=sync_loop, daemon=True).start()
    threading.Thread(target=holidays.loop, daemon=True).start()
    threading.Thread(target=updater.loop, daemon=True).start()
    threading.Thread(target=warmup, daemon=True).start()
    write_token_file()


@app.get("/api/holidays")
def get_holidays(start: str, end: str):
    return {"days": holidays.between(start, end), "status": holidays.status}


@app.get("/mini")
def mini_index():
    html = (STATIC / "mini.html").read_text(encoding="utf-8")
    html = re.sub(r'(/static/[\w.\-]+\.(?:css|js))\?v=\d+', lambda m: f"{m.group(1)}?v={_static_ver(m.group(1))}", html)
    resp = Response(html, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-cache"})
    resp.set_cookie("cal_token", API_TOKEN, httponly=True, samesite="strict", path="/")
    return resp


@app.get("/")
def index():
    # 화면 파일 주소 뒤 ?v= 를 '파일이 바뀐 시각'으로 바꿔 준다 → 고친 css·js 를 창이 예전 것으로 기억해 쓰지 않는다
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    html = re.sub(r'(/static/[\w.\-]+\.(?:css|js|svg|png))\?v=\d+', lambda m: f"{m.group(1)}?v={_static_ver(m.group(1))}", html)
    resp = Response(html, media_type="text/html; charset=utf-8", headers={"Cache-Control": "no-cache"})
    # 이 화면만 아는 접근 토큰 (스크립트에서 읽을 수 없고, 다른 사이트로는 보내지지 않는다)
    resp.set_cookie("cal_token", API_TOKEN, httponly=True, samesite="strict", path="/")
    return resp


def _static_ver(url: str) -> str:
    try:
        return str(int((STATIC / url.rsplit("/", 1)[1]).stat().st_mtime))
    except OSError:
        return "0"


@app.get("/favicon.ico")
def favicon():
    return FileResponse(STATIC / "icon.svg", media_type="image/svg+xml", headers={"Cache-Control": "max-age=86400"})




@app.get("/api/status")
def status():
    if google.status["state"] == "no_credentials" and google.cred_file:
        google.status["state"] = "disconnected"
    return {
        "naver": naver.status if naver else {"state": "no_credentials"},
        "google": {**google.status, "ownClient": google.user_cred_file.is_file(), "hasClient": bool(google.cred_file)},
        "feeds": google.feeds.public(),
        "naverId": accounts.naver()[0] if accounts.naver() else "",
        "version": API_VERSION,
        "appAlarms": alarms.on_new is not None,   # 프로그램이 알림을 맡고 있으면 화면은 알림을 띄우지 않는다
    }


@app.post("/api/naver/sync")
def naver_sync():
    if not naver:
        raise HTTPException(400, "네이버 계정이 연결되어 있지 않습니다.")
    threading.Thread(target=naver.sync, daemon=True).start()
    return {"ok": True}


class NaverLogin(BaseModel):
    id: str
    password: str


@app.post("/api/naver/login")
def naver_login(req: NaverLogin):
    """네이버 아이디 + 앱 비밀번호를 확인(CalDAV 로 캘린더 목록 읽기)하고, 되면 저장해서 바로 동기화."""
    global naver
    uid = req.id.strip().removesuffix("@naver.com")
    pw = req.password.replace(" ", "").strip()
    if not uid or not pw:
        raise HTTPException(400, "아이디와 앱 비밀번호를 모두 넣어 주세요.")
    probe = Naver(uid, pw, store)
    try:
        probe.discover()
    except Exception as e:
        code = getattr(getattr(e, "response", None), "status_code", None)
        if code in (401, 403):
            raise HTTPException(400, "로그인되지 않았어요. 네이버 로그인 비밀번호가 아니라 '애플리케이션 비밀번호'를 넣었는지, "
                                     "아이디가 맞는지 확인해 주세요.")
        raise HTTPException(502, f"네이버에 연결하지 못했어요 ({type(e).__name__}). 인터넷 연결을 확인하고 다시 해 보세요.")
    if naver and naver.s.auth[0] != uid:   # 다른 계정으로 바꾸면 이전 계정의 저장본을 비운다
        _clear_naver_cache()
    accounts.save_naver(uid, pw)
    naver = probe
    threading.Thread(target=naver.sync, daemon=True).start()
    return {"ok": True, "id": uid}


def _clear_naver_cache():
    for t in ("naver_event", "naver_cal", "naver_done"):
        store.x(f"DELETE FROM {t}")


@app.post("/api/naver/logout")
def naver_logout():
    global naver
    accounts.forget_naver()
    naver = None
    _clear_naver_cache()
    return {"ok": True}


class GeminiKey(BaseModel):
    key: str = ""


@app.get("/api/ai/key")
def ai_key_get():
    k = accounts.gemini()
    return {"set": bool(k), "hint": ("…" + k[-4:]) if k else ""}


@app.post("/api/ai/key")
def ai_key_set(req: GeminiKey):
    key = req.key.strip()
    if key and not re.fullmatch(r"[A-Za-z0-9_.\-]{20,500}", key):   # 새 키는 'AQ.…' 처럼 점이 있고 더 길 수 있다
        raise HTTPException(400, "API 키 모양이 아니에요. Google AI Studio 에서 만든 키를 그대로 붙여 넣어 주세요.")
    accounts.save_gemini(key)
    if key:
        os.environ["GEMINI_API_KEY"] = key
    else:
        os.environ.pop("GEMINI_API_KEY", None)
    return {"ok": True}


@app.get("/api/update")
def update_state():
    return updater.state


@app.post("/api/update/check")
def update_check():
    return updater.check()


@app.post("/api/update/install")
def update_install():
    try:
        updater.install()
    except Exception as e:
        raise HTTPException(400, f"업데이트하지 못했어요: {e}")
    return {"ok": True}


@app.post("/api/google/connect")
def google_connect():
    if not google.cred_file:
        raise HTTPException(400, "구글 연결 파일(credentials.json)이 없습니다.")
    threading.Thread(target=google.connect, daemon=True).start()
    return {"ok": True}


class FeedAdd(BaseModel):
    url: str


@app.post("/api/google/feeds")
def feed_add(req: FeedAdd):
    """공유 링크 · iCal 주소로 읽기 전용 캘린더 추가 (로그인 필요 없음)."""
    try:
        return google.feeds.add(req.url)
    except ValueError as e:
        raise HTTPException(400, str(e))


@app.delete("/api/google/feeds/{fid}")
def feed_remove(fid: str):
    google.feeds.remove(fid)
    return {"ok": True}


class GoogleClient(BaseModel):
    json: str


@app.post("/api/google/client")
def google_client(req: GoogleClient):
    """직접 만든 OAuth 클라이언트(credentials.json) 내용을 저장 — 프로그램에 기본 클라이언트가 없을 때."""
    try:
        google.save_client(req.json)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return {"ok": True}


@app.post("/api/google/disconnect")
def google_disconnect():
    google.disconnect()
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
    out += boards.calendars()   # 할 일 카드 (날짜 속성)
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
    if "kanban" in want:   # 날짜 속성(마감일 등)이 있는 할 일 카드
        try:
            out += boards.dated(s, e)
        except Exception as ex:
            errors.append(f"할 일 카드: {type(ex).__name__}: {ex}")
    if "google" in want:
        try:
            out += google.events(s, e, fresh=fresh)
            if google.offline:   # 인터넷이 안 되거나 로그인이 만료돼서 저장본을 보여 줌
                at = datetime.fromtimestamp(google.offline, KST)
                why = "구글 로그인이 만료돼" if google.status["state"] == "expired" else "구글에 연결하지 못해"
                errors.append(f"{why} 저장해 둔 일정을 보여 줘요 ({at.month}/{at.day} {at:%H:%M} 저장)")
        except Exception as ex:
            errors.append(f"구글: {type(ex).__name__}: {ex}")
    out.sort(key=lambda x: (x["start"][:10], not x["allDay"], x["start"]))
    return {"events": out, "errors": errors}


class DoneReq(BaseModel):
    id: str
    done: bool
    scope: str | None = None   # 반복 일정: 'this'(이 날짜만) / 'all'(반복 전체). 이 프로그램에만 기록한다


@app.post("/api/done")
def set_done(req: DoneReq):
    source, _, rest = req.id.partition("|")
    try:
        scope = req.scope if req.scope in ("this", "all") else None
        if source == "naver" and naver:
            href, _, occ = rest.partition("|")   # 반복 일정 회차 id: 'href|시작(UTC)'
            ok = naver.set_recurring_done(href, occ, req.done, scope or "this") if occ else naver.set_done(rest, req.done)
        elif source == "google":
            ok = google.set_done(rest, req.done, scope)
        else:
            raise ValueError("알 수 없는 일정입니다.")
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(502, f"{type(e).__name__}: {e}")
    return {"ok": bool(ok), "local": ok == "local"}   # local: 네이버가 막아서 대시보드에만 기록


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
    colorId: str | None = None       # 구글 일정 색 (1~11, 없으면 캘린더 색)
    setColor: bool = False           # 수정 때 구글 일정 색을 바꾸는지
    addAttachments: list[Attachment] = []
    repeat: str | None = None          # DAILY / WEEKLY / MONTHLY / YEARLY
    series: bool = False               # 반복 일정 전체 수정
    occurrence: bool = False           # 반복 일정의 이 회차만 수정 (옮기기 등)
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


def default_alarms() -> list[int]:
    """알림을 안 정한 새 일정의 기본 알림: 설정 '새 일정에 정시 알림 넣기'가 꺼져 있으면 없음."""
    try:
        on = json.loads(SETTINGS.read_text(encoding="utf-8")).get("defaultAlarm", True)
    except Exception:
        on = True
    return [0] if on is not False else []


def alarms_of(req: "EventReq") -> list[int]:
    if req.alarms is not None:
        return req.alarms
    return [req.alarmMin] if req.alarmMin is not None else default_alarms()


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
                          req.memo or "", rrule_of(req, start), req.colorId)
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
    if req.setColor and source == "google":
        changes["color"] = req.colorId

    def go():
        if source == "naver" and naver:
            href, _, occ = rest.partition("|")
            if req.occurrence:
                if not occ or req.setRepeat or "category" in changes or "addAttachments" in changes:
                    raise ValueError("이 날짜만 바꿀 때는 날짜·시간·제목·장소·메모·알림만 바꿀 수 있습니다.")
                naver.update_occurrence(href, occ, changes)
            else:
                naver.update(href, changes, series=req.series)
        elif source == "google":
            if "addAttachments" in changes:
                raise ValueError("구글 일정에는 파일 첨부를 지원하지 않습니다.")
            # 회차 id(원본id_날짜)를 그대로 고치면 구글이 그 회차만 바꾼다
            google.update(google.series(rest)["masterKey"] if req.series and not req.occurrence else rest, changes)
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
            google.create(tcal, title, start, end, req.allDay, req.location or "", alarms_of(req), req.memo or "",
                          color_id=req.colorId)
        backup = naver.delete(rest, "all") if source == "naver" else google.delete(rest, "all")
    token = f"{datetime.now(KST):%Y%m%d-%H%M%S}-{uuid.uuid4().hex[:8]}"
    TRASH.mkdir(parents=True, exist_ok=True)
    (TRASH / f"{token}.json").write_text(json.dumps({"source": source, "why": "move", **backup}, ensure_ascii=False), encoding="utf-8")
    return token


@app.get("/api/search")
def search(q: str = "", fields: str = "title,memo,location", start: str | None = None, end: str | None = None,
           cals: str | None = None, local: bool = False):
    """local=1: 이 PC 에 받아 둔 것에서만 찾는다(바로 온다). 화면은 이것을 먼저 보여 주고 local 없이 다시 불러 채운다."""
    f = set(fields.split(",")) if fields else set()
    s = parse_day(start) if start else None
    e = parse_day(end) + timedelta(days=1) if end else None
    keys = set(k for k in cals.split(",") if k) if cals is not None else None
    nav = {k.split("|", 1)[1] for k in keys if k.startswith("naver|")} if keys is not None else None
    goo = {k.split("|", 1)[1] for k in keys if k.startswith("google|")} if keys is not None else None
    # 할 일 카드(날짜 속성)는 캘린더를 골라 찾을 때만: 통합 검색(Ctrl+K)은 메모를 따로 찾는다
    kb = {k.split("|", 1)[1] for k in keys if k.startswith("kanban|")} if keys is not None else set()
    out, errors = [], []
    if kb:
        try:
            now = datetime.now(KST)
            ql = q.strip().lower()
            for j in boards.dated(s or now - timedelta(days=730), e or now + timedelta(days=730)):
                if j["calendarId"] not in kb:
                    continue
                if ql and not any(ql in j[x].lower() for x in f if x in ("title", "memo", "location")):
                    continue
                out.append(j)
        except Exception as ex:
            errors.append(f"할 일 카드: {type(ex).__name__}: {ex}")
    if naver:
        out += naver.search(q.strip(), f, s, e, nav)
    try:
        now = datetime.now(KST)
        find = google.search_local if local else google.search
        out += find(q.strip(), f, s or now - timedelta(days=730), e or now + timedelta(days=730), goo)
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
def quit_app():
    """서버를 끈다. 끌 때 백업을 켜 두었으면 먼저 백업한다."""
    try:
        save_windows = getattr(app.state, "save_windows", None)
        if save_windows:
            save_windows()
        backup.on_exit()
    finally:
        os._exit(0)


@app.on_event("shutdown")
def _on_shutdown():   # 프로그램 창을 닫을 때 (uvicorn 이 정상 종료)
    backup.on_exit()


@app.post("/api/app/activate")
def app_activate():
    """프로그램 창(캘린더.exe)이 켜져 있으면 앞으로 가져온다. 다시 실행했을 때 새로 켜지 않고 이것을 부른다."""
    fn = getattr(app.state, "activate", None)
    if not fn:
        raise HTTPException(404, "켜져 있는 프로그램 창이 없습니다.")
    threading.Thread(target=fn, daemon=True).start()
    return {"ok": True}


@app.post("/api/app/mini")
def app_mini():
    fn = getattr(app.state, "open_mini", None)
    if not fn:
        raise HTTPException(404, "프로그램 창에서 사용할 수 있습니다.")
    threading.Thread(target=fn, daemon=True).start()
    return {"ok": True}


@app.get("/api/app/autostart")
def app_autostart():
    """윈도를 켜면 트레이로 자동 실행 (프로그램 창으로 실행 중일 때만 바꿀 수 있다)."""
    if not getattr(app.state, "activate", None):
        return {"available": False}
    from .autostart import status
    return {"available": True, **status()}


@app.put("/api/app/autostart")
def app_autostart_set(body: dict):
    if not getattr(app.state, "activate", None):
        raise HTTPException(400, "캘린더 프로그램(캘린더.exe)으로 열었을 때만 쓸 수 있습니다.")
    from .autostart import set_enabled
    run(lambda: set_enabled(bool(body.get("enabled"))))
    return app_autostart()


# ---------- 일정 알림 (프로그램 창으로 실행할 때는 서버가 맡는다) ----------
from .alarms import AlarmCenter  # noqa: E402


def _alarm_events(want, start, end):
    out = []
    if "naver" in want and naver:
        out += naver.events(start, end)
    if "google" in want:
        try:
            out += google.events(start, end)
        except Exception:
            pass
    return out


alarms = AlarmCenter(ROOT / "data", _alarm_events, ROOT / "data" / "settings.json")
alarms.start()


@app.get("/api/alarms")
def alarms_queue():
    return {"queue": alarms.queue(), "byApp": alarms.on_new is not None}


@app.post("/api/alarms/dismiss")
def alarms_dismiss(body: dict):
    alarms.dismiss(None if body.get("all") else str(body.get("key", "")))
    return {"queue": alarms.queue()}


@app.post("/api/alarms/snooze")
def alarms_snooze(body: dict):
    alarms.snooze(str(body.get("key", "")), int(body.get("minutes") or 10))
    return {"queue": alarms.queue()}


HOTKEY_NAMES = {"open": "큰 창 열기", "mini": "미니 창 열기", "quick": "할 일 빠른 추가"}


@app.get("/api/app/hotkey")
def app_hotkey():
    """어디서든 누르는 단축키들 (프로그램으로 실행했을 때만). open: 창 열기 · quick: 할 일 빠른 추가."""
    hks = getattr(app.state, "hotkeys", None)
    if not hks:
        return {"available": False}
    return {"available": True, **{n: h.status() for n, h in hks.items()}}


@app.put("/api/app/hotkey")
def app_hotkey_set(body: dict):
    hks = getattr(app.state, "hotkeys", None)
    if not hks:
        raise HTTPException(400, "캘린더 프로그램(캘린더.exe)으로 열었을 때만 쓸 수 있습니다.")
    name = body.get("name", "open")
    if name not in hks:
        raise HTTPException(400, "모르는 단축키입니다.")
    keys = str(body.get("keys", hks[name].cfg.get("keys")) or "").replace(" ", "").lower()
    if body.get("enabled", hks[name].cfg.get("enabled")):
        for other, h in hks.items():   # 두 단축키가 같으면 하나만 동작하므로 막는다
            if other != name and h.cfg.get("enabled") and str(h.cfg.get("keys", "")).replace(" ", "").lower() == keys:
                raise HTTPException(400, f"'{HOTKEY_NAMES[other]}' 단축키와 같습니다. 다른 조합을 골라 주세요.")
    run(lambda: hks[name].apply(body))
    return app_hotkey()


@app.post("/api/shutdown")
def shutdown():
    threading.Timer(0.3, quit_app).start()
    return {"ok": True}


# ---------- 옵시디언 보관함 Git 백업 ----------
from .backup import Backup, GitError  # noqa: E402

backup = Backup(ROOT / "data")
backup.start()


def _bk(fn):
    try:
        return fn()
    except GitError as e:
        raise HTTPException(400, str(e))


@app.get("/api/backup")
def backup_status():
    st = _bk(backup.status)
    try:   # 처음 정할 때 권할 폴더: 첫 번째로 연결한 할 일 폴더의 옵시디언 보관함
        st["suggest"] = str(boards.first().img_base)
    except Exception:
        st["suggest"] = ""
    return st


@app.put("/api/backup")
def backup_settings(body: dict):
    run(lambda: backup.set_cfg(body))
    return _bk(backup.status)


class BConnect(BaseModel):
    remote: str


@app.post("/api/backup/connect")
def backup_connect(req: BConnect):
    item = _bk(lambda: backup.connect(req.remote))
    return {"result": item, **_bk(backup.status)}


@app.post("/api/backup/run")
def backup_run():
    item = _bk(lambda: backup.backup("backup"))
    return {"result": item, **_bk(backup.status)}


@app.post("/api/backup/pull")
def backup_pull():
    item = _bk(lambda: backup.pull("pull"))
    return {"result": item, **_bk(backup.status)}


@app.post("/api/backup/pickdir")
def backup_pickdir(body: dict):
    path = _ask("dir", str(body.get("start") or ""), "백업할 옵시디언 보관함 폴더")
    return {"path": str(Path(path)) if path else ""}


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
    memo, cut = text, False
    if req.source == "naver":   # 네이버 메모 한도(약 1만 자). 넘으면 앞부분만 넣는다 (이모지는 2자로 쳐서 여유 있게)
        wide = text.encode("utf-16-le")
        if len(wide) > 9900 * 2:
            memo, cut = wide[:9900 * 2].decode("utf-16-le", "ignore") + "\n…(이하 생략)", True
    ev = EventReq(source=req.source, calendarId=req.calendarId, title=info["title"], date=info["date"],
                  endDate=info["endDate"], allDay=info["allDay"], startTime=info["startTime"] or None,
                  endTime=info["endTime"] or None, location=info["location"], memo=memo, alarms=default_alarms())
    made = create(ev)
    return {"ok": True, "id": made["id"], "parsed": info, "memoCut": cut}


# ---------- 할 일 메모 → 자동 제목 (제미나이, 무료 사용량 안에서) ----------
from .ai_title import TitleAI  # noqa: E402

title_ai = TitleAI(ROOT / "data")


class AiTitleReq(BaseModel):
    text: str


@app.post("/api/ai/title")
def ai_title(req: AiTitleReq):
    """제목을 비워 두고 닫은 메모: 내용을 요약해 제목을 만든다. 한도를 넘거나 실패하면 첫 줄로."""
    return run(lambda: title_ai.title(req.text[:20000]))


@app.get("/api/ai/title/status")
def ai_title_status():
    return title_ai.status()


# ---------- 할 일 칸반 (옵시디언 폴더) ----------
# 폴더를 여러 개 연결할 수 있다. 요청마다 ?board=<id> (없으면 첫 보드)
from .kanban import Boards  # noqa: E402

boards = Boards(ROOT / "data", ROOT / "obsidian data" / "할 일 목록")


def kb(board: str | None):
    return run(lambda: boards.get(board))


@app.get("/api/kanban/boards")
def kanban_boards():
    return {"boards": boards.list()}


@app.get("/api/kanban/search")
def kanban_search(q: str = ""):
    """통합 검색(Ctrl+K)용: 연결한 모든 폴더의 메모."""
    return {"results": run(lambda: boards.search(q))}


@app.get("/api/kanban/tree")
def kanban_tree():
    return {"boards": run(boards.tree)}


class KBoard(BaseModel):
    name: str | None = None
    root: str | None = None
    view: str | None = None
    open: str | None = None


@app.post("/api/kanban/boards")
def kanban_board_add(req: KBoard):
    bid = run(lambda: boards.add(req.name or "", req.root or "", req.view or "kanban", req.open))
    return {"id": bid, "boards": boards.list()}


@app.patch("/api/kanban/boards/{bid}")
def kanban_board_edit(bid: str, req: KBoard):
    run(lambda: boards.edit(bid, req.name, req.root, req.view, req.open))
    return {"boards": boards.list()}


@app.delete("/api/kanban/boards/{bid}")
def kanban_board_remove(bid: str):
    run(lambda: boards.remove(bid))
    return {"boards": boards.list()}


class KBoardMove(BaseModel):
    index: int


@app.post("/api/kanban/boards/{bid}/move")
def kanban_board_move(bid: str, req: KBoardMove):
    run(lambda: boards.move(bid, req.index))
    return {"boards": boards.list()}


@app.post("/api/kanban/image")
async def kanban_image_upload(request: Request, board: str | None = None, folder: str | None = None, name: str = "image.png"):
    """편집기에 붙여 넣은·끌어 놓은 이미지를 옵시디언 첨부 위치에 저장하고 파일 이름을 돌려준다."""
    from .kanban import IMG_MAX
    if int(request.headers.get("content-length") or 0) > IMG_MAX:
        raise HTTPException(413, "이미지가 너무 큽니다 (25MB 까지).")
    data = bytearray()
    async for chunk in request.stream():   # 크기를 넘으면 다 읽기 전에 멈춘다
        data += chunk
        if len(data) > IMG_MAX:
            raise HTTPException(413, "이미지가 너무 큽니다 (25MB 까지).")
    k = kb(board)
    return {"name": run(lambda: k.save_image(folder, name, bytes(data)))}


@app.get("/api/kanban/image")
def kanban_image(name: str, board: str | None = None, folder: str | None = None):
    k = kb(board)
    p = run(lambda: k.find_image(name, folder))
    # 그림 파일 안의 스크립트(SVG)가 이 화면 권한으로 돌지 않게 막는다
    return FileResponse(p, headers={"Cache-Control": "max-age=3600",
                                    "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"})


class KPick(BaseModel):
    start: str = ""


_dialog_lock = threading.Lock()


def _app_window():
    """프로그램 창(pywebview)으로 실행 중이면 그 창."""
    wv = sys.modules.get("webview")
    try:
        return wv.windows[0] if wv and wv.windows else None
    except Exception:
        return None


def _ask_webview(win, kind: str, start: str, title: str):
    import webview
    FD = getattr(webview, "FileDialog", None)
    folder_t = FD.FOLDER if FD else webview.FOLDER_DIALOG
    open_t = FD.OPEN if FD else webview.OPEN_DIALOG
    init = start if start and Path(start).exists() else ""
    if init and Path(init).is_file():
        init = str(Path(init).parent)
    if kind == "dir":
        r = win.create_file_dialog(folder_t, directory=init)
        return (r[0] if r else "") if not isinstance(r, str) else r
    r = win.create_file_dialog(open_t, directory=init, allow_multiple=True)
    return list(r or [])


def _ask(kind: str, start: str = "", title: str = ""):
    """이 PC 의 폴더·파일 고르기 창 (윈도 기본 창). 한 번에 하나만 띄운다.
    tkinter 창은 만든 스레드 안에서 열고 닫는다 (exe 로 묶여도 그대로 동작)."""
    if not _dialog_lock.acquire(blocking=False):
        raise HTTPException(409, "이미 고르기 창이 열려 있습니다.")
    try:
        win = _app_window()
        if win is not None:
            return _ask_webview(win, kind, start, title)
        import tkinter
        from tkinter import filedialog
        root = tkinter.Tk()
        root.withdraw()
        root.attributes("-topmost", True)
        try:
            init = start if start and Path(start).exists() else None
            if init and Path(init).is_file():
                init = str(Path(init).parent)
            if kind == "dir":
                return filedialog.askdirectory(parent=root, initialdir=init, title=title) or ""
            return list(filedialog.askopenfilenames(parent=root, initialdir=init, title=title) or [])
        finally:
            root.destroy()
    finally:
        _dialog_lock.release()


@app.post("/api/kanban/pickdir")
def kanban_pickdir(req: KPick):
    """연결할 폴더 고르기 창."""
    path = _ask("dir", req.start, "연결할 옵시디언 폴더")
    return {"path": str(Path(path)) if path else ""}


# ---------- PC 안의 파일: 고르기 · 기본 프로그램으로 열기 ----------
# 메모에서 누르는 링크라서, 실행 파일·스크립트(누르면 프로그램이 돌아가는 것)와 네트워크 경로는 열지 않는다
BLOCKED_EXT = {
    ".exe", ".com", ".bat", ".cmd", ".msi", ".msp", ".mst", ".ps1", ".psm1", ".psd1", ".ps1xml", ".psc1", ".vb", ".vbs", ".vbe",
    ".js", ".jse", ".ws", ".wsf", ".wsh", ".wsc", ".hta", ".scr", ".pif", ".cpl", ".lnk", ".url", ".reg", ".jar", ".dll", ".sys",
    ".application", ".appref-ms", ".gadget", ".msc", ".inf", ".scf", ".chm", ".settingcontent-ms", ".library-ms", ".appx",
    ".appxbundle", ".msix", ".msixbundle", ".iso", ".img", ".vhd", ".vhdx", ".py", ".pyw", ".sh", ".xll", ".diagcab", ".search-ms",
}


def _local_path(raw: str) -> Path:
    """file:///C:/… · C:\… → 이 PC 의 경로. 네트워크(\\서버\…) 경로는 막는다."""
    from urllib.parse import unquote, urlsplit
    s = (raw or "").strip()
    if s.lower().startswith("file:"):
        u = urlsplit(s)
        if u.netloc and u.netloc.lower() not in ("", "localhost"):
            raise HTTPException(400, "네트워크 경로는 열 수 없습니다.")
        s = unquote(u.path)
        if re.match(r"^/[A-Za-z]:", s):
            s = s[1:]
    s = s.replace("/", "\\")
    if s.startswith("\\\\") or not re.match(r"^[A-Za-z]:\\", s):
        raise HTTPException(400, "이 PC 의 드라이브 경로(C:\\…)만 열 수 있습니다.")
    return Path(s)


class KOpen(BaseModel):
    path: str | None = None     # file:///C:/… 또는 C:\…
    name: str | None = None     # [[보고서.hwpx]] — 보관함에서 이름으로 찾기
    folder: str | None = None   # name 을 찾을 때 기준 폴더
    reveal: bool = False        # 파일 대신 들어 있는 폴더를 탐색기로


@app.post("/api/files/open")
def files_open(req: KOpen, board: str | None = None):
    if req.name and re.match(r"^[A-Za-z]:[\\/]", req.name.strip()):
        p = _local_path(req.name.split("|")[0].strip())
    elif req.name:
        k = kb(board)
        p = run(lambda: k.find_file(req.name, req.folder))
    else:
        p = _local_path(req.path or "")
    if not p.exists():
        raise HTTPException(404, f"파일이 없습니다: {p}")
    if req.reveal:
        import subprocess
        subprocess.Popen(["explorer", "/select,", str(p)])
        return {"ok": True, "path": str(p)}
    if p.is_file() and p.suffix.lower() in BLOCKED_EXT:
        raise HTTPException(400, f"실행 파일·스크립트({p.suffix})는 메모 링크로 열지 않습니다. 탐색기에서 직접 열어 주세요.")
    try:
        os.startfile(str(p))   # 확장자에 연결된 기본 프로그램 (한글·엑셀 …)
    except OSError as e:
        raise HTTPException(500, f"열지 못했습니다: {e}")
    return {"ok": True, "path": str(p)}


@app.post("/api/files/pick")
def files_pick(req: KPick):
    """메모에 링크로 넣을 파일 고르기 (여러 개)."""
    return {"paths": [str(Path(x)) for x in _ask("files", req.start, "링크로 넣을 파일")]}


@app.get("/api/kanban")
def kanban_board(board: str | None = None, sig: str | None = None):
    """sig: 화면이 가진 보드 지문. 그대로면 목록을 다시 보내지 않는다 (메모가 많은 폴더)."""
    k = kb(board)
    bd = run(k.board)
    if sig and bd.get("sig") == sig:
        return {"unchanged": True, "sig": sig}
    return bd


@app.get("/api/kanban/card")
def kanban_card(id: str, board: str | None = None):
    k = kb(board)
    return run(lambda: k.get(id))


class KCreate(BaseModel):
    folder: str = ""
    title: str
    templateKeys: list[str] | None = None
    props: dict | None = None
    content: str = ""


@app.post("/api/kanban/card")
def kanban_create(req: KCreate, board: str | None = None):
    k = kb(board)
    return {"id": run(lambda: k.create(req.folder, req.title, req.templateKeys, req.props, req.content))}


class KUpdate(BaseModel):
    title: str | None = None
    content: str | None = None
    props: dict | None = None


@app.patch("/api/kanban/card")
def kanban_update(id: str, req: KUpdate, board: str | None = None):
    k = kb(board)
    new_id, token = run(lambda: k.update(id, req.title, req.content, req.props))
    return {"id": new_id, "token": token}


@app.delete("/api/kanban/card")
def kanban_delete(id: str, board: str | None = None):
    k = kb(board)
    return {"token": run(lambda: k.delete(id))}


class KMove(BaseModel):
    id: str
    folder: str
    index: int | None = None


@app.post("/api/kanban/move")
def kanban_move(req: KMove, board: str | None = None):
    k = kb(board)
    return {"id": run(lambda: k.move(req.id, req.folder, req.index))}


class KOrder(BaseModel):
    folder: str
    ids: list[str]


@app.post("/api/kanban/order")
def kanban_order(req: KOrder, board: str | None = None):
    k = kb(board)
    run(lambda: k.set_order(req.folder, req.ids))
    return {"ok": True}


class KToken(BaseModel):
    token: str


@app.get("/api/kanban/versions")
def kanban_versions(id: str, board: str | None = None):
    """메모의 이전 버전 목록 (고칠 때마다 남긴 백업, 30일)."""
    k = kb(board)
    return {"versions": run(lambda: k.versions(id))}


@app.get("/api/kanban/version")
def kanban_version(token: str, board: str | None = None):
    k = kb(board)
    text = run(lambda: k.version(token))
    from .kanban import split_fm
    props, _, body = split_fm(text)
    return {"content": text, "body": body, "props": props}


class KVersion(BaseModel):
    token: str


@app.post("/api/kanban/version/restore")
def kanban_version_restore(req: KVersion, id: str, board: str | None = None):
    k = kb(board)
    return {"ok": True, "backup": run(lambda: k.restore_version(id, req.token))}


@app.post("/api/kanban/restore")
def kanban_restore(req: KToken, board: str | None = None):
    k = kb(board)
    return {"ok": True, "id": run(lambda: k.restore(req.token))}


class KPropOrder(BaseModel):
    keys: list[str]


@app.put("/api/kanban/proporder")
def kanban_prop_order(req: KPropOrder, board: str | None = None):
    k = kb(board)
    run(lambda: k.set_prop_order(req.keys))
    return {"ok": True}


class KPropRename(BaseModel):
    old: str
    new: str


@app.post("/api/kanban/prop/rename")
def kanban_prop_rename(req: KPropRename, board: str | None = None):
    """속성 이름 바꾸기: 이 보드의 모든 메모에서."""
    k = kb(board)
    return {"count": run(lambda: k.rename_prop(req.old, req.new))}


class KSchema(BaseModel):
    key: str
    type: str | None = None
    options: list[str] | None = None
    colors: dict | None = None


@app.put("/api/kanban/schema")
def kanban_schema(req: KSchema, board: str | None = None):
    k = kb(board)
    return {"schema": run(lambda: k.set_schema(req.key, req.type, req.options, req.colors))}


@app.get("/api/kanban/pages")
def kanban_pages(board: str | None = None):
    k = kb(board)
    return {"vault": str(k.vault), "pages": run(k.pages)}


class KVault(BaseModel):
    vault: str


@app.put("/api/kanban/vault")
def kanban_vault(req: KVault, board: str | None = None):
    k = kb(board)
    run(lambda: k.set_vault(req.vault))
    return {"ok": True, "vault": str(k.vault)}


class KColumn(BaseModel):
    name: str
    parent: str | None = None


@app.post("/api/kanban/column")
def kanban_column(req: KColumn, board: str | None = None):
    k = kb(board)
    if req.parent is not None:   # 사이드바: 아무 폴더 아래 새 폴더
        return {"name": run(lambda: k.add_folder(req.parent, req.name))}
    return {"name": run(lambda: k.add_column(req.name))}


class KColumnRename(BaseModel):
    old: str
    new: str


@app.post("/api/kanban/column/rename")
def kanban_column_rename(req: KColumnRename, board: str | None = None):
    k = kb(board)
    return {"name": run(lambda: k.rename_column(req.old, req.new))}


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
    return {"calendar": cal, "kanban": boards.first().trash_list(), "keepDays": 30}


@app.delete("/api/trash")
def trash_forget(kind: str, token: str):
    if not re.fullmatch(r"[0-9a-f\-]+", token):
        raise HTTPException(400, "잘못된 휴지통 항목입니다.")
    if kind == "calendar":
        (TRASH / f"{token}.json").unlink(missing_ok=True)
    else:
        run(lambda: boards.first().trash_forget(token))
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
            boards.first().purge(30)
        except Exception:
            pass
        time.sleep(24 * 3600)


threading.Thread(target=purge_loop, daemon=True).start()
