"""구글 캘린더 (Calendar API, OAuth).

- credentials.json : Google Cloud 콘솔에서 받은 'OAuth 클라이언트 ID (데스크톱 앱)' 파일. 사용자가 직접 넣는다.
- token.json       : 최초 로그인 후 자동 생성.
완료 표시는 구글에 쓰지 않고 로컬 DB(google_done)에만 저장한다 → 팀원에게 보이지 않음.
기존 구글 일정은 수정/삭제하지 않는다. 쓰기는 새 일정 추가뿐.
"""
import html
import re
import threading
import json
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from google.auth.exceptions import RefreshError
from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from google_auth_oauthlib.flow import InstalledAppFlow, WSGITimeoutError
from googleapiclient.discovery import build

from .feeds import Feeds
from .paths import BUNDLED_GOOGLE_CLIENT
from .store import series_done, set_series_done

KST = ZoneInfo("Asia/Seoul")
# 일정 색: 구글 API 의 colorId 1~11. 색 값은 구글 캘린더 웹 화면에 보이는 것 (API 의 colors() 값은 옛 연한 색)
EVENT_COLORS = {"1": "#7986cb", "2": "#33b679", "3": "#8e24aa", "4": "#e67c73", "5": "#f6bf26", "6": "#f4511e",
                "7": "#039be5", "8": "#616161", "9": "#3f51b5", "10": "#0b8043", "11": "#d50000"}
LOGIN_TIMEOUT = 300   # 초. 브라우저 로그인을 기다리는 시간
SCOPES = [
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.events",
]


def html_to_text(s: str) -> str:
    """구글 일정 설명은 HTML 이라 글자만 남긴다 (줄바꿈 유지)."""
    if not s:
        return ""
    s = re.sub(r"(?i)<br\s*/?>", "\n", s)
    s = re.sub(r"(?i)</(p|div|li|h\d)>", "\n", s)
    s = re.sub(r"(?i)<li[^>]*>", "• ", s)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s).replace("\xa0", " ")
    return re.sub(r"\n{3,}", "\n\n", s).strip()


class Google:
    _attempt = 0   # 몇 번째 로그인 시도인지

    def __init__(self, root: Path, store):
        self.user_cred_file = root / "credentials.json"   # 사용자가 직접 만든 클라이언트 (있으면 우선)
        self.token_file = root / "data" / "token.json"
        self.store = store
        self.feeds = Feeds(root / "data" / "feeds.json")   # 주소로 추가한 읽기 전용 캘린더
        self.status = {"state": "disconnected", "error": None}
        self._lock = threading.Lock()
        self._creds = None
        self._cals_cache = (0.0, [])
        self._colors_cache = (0.0, {})
        if self.token_file.exists():
            try:
                self._creds = Credentials.from_authorized_user_file(str(self.token_file), SCOPES)
                self.status["state"] = "connected"
            except Exception as e:
                self.status.update(state="error", error=str(e))
        elif not self.cred_file:
            self.status["state"] = "no_credentials"

    @property
    def cred_file(self) -> Path | None:
        """로그인에 쓸 OAuth 클라이언트 파일: 사용자 것 > 프로그램에 들어 있는 것."""
        for f in (self.user_cred_file, BUNDLED_GOOGLE_CLIENT):
            if f.is_file():
                return f
        return None

    def save_client(self, text: str):
        """사용자가 가져온 credentials.json 내용을 검사해 저장."""
        try:
            d = json.loads(text)
            c = d.get("installed")
            if not (c and c.get("client_id") and c.get("client_secret")):
                raise ValueError
        except Exception:
            raise ValueError("데스크톱 앱용 OAuth 클라이언트 파일(credentials.json)이 아닙니다. 유형을 '데스크톱 앱'으로 만들었는지 확인해 주세요.")
        self.user_cred_file.write_text(json.dumps(d), encoding="utf-8")
        if self.status["state"] == "no_credentials":
            self.status.update(state="disconnected", error=None)

    def disconnect(self):
        """이 PC 에서 구글 로그인 정보를 지운다 (구글 계정과 일정은 그대로)."""
        self._attempt += 1
        with self._lock:
            self._creds = None
        self.token_file.unlink(missing_ok=True)
        self._cals_cache = (0.0, [])
        self.invalidate()
        self.status.update(state="disconnected" if self.cred_file else "no_credentials", error=None)

    def _service(self):
        with self._lock:
            c = self._creds
            if c is None:
                raise RuntimeError("구글이 연결되지 않았습니다.")
            if not c.valid and c.expired and c.refresh_token:
                try:
                    c.refresh(Request())
                except RefreshError as e:
                    # 로그인이 만료·취소됨 (동의 화면이 '테스트' 상태면 7일마다). 다시 연결해야 한다 → 화면에 '구글 연결' 버튼
                    if "invalid_grant" in str(e):
                        self.status.update(state="expired", error=None)
                    raise
                self.token_file.write_text(c.to_json(), encoding="utf-8")
        return build("calendar", "v3", credentials=c, cache_discovery=False)

    def connect(self):
        """브라우저를 열어 구글 로그인 → token.json 저장. 백그라운드 스레드에서 호출."""
        if not self.cred_file:
            self.status.update(state="no_credentials", error=None)
            return
        self._attempt += 1
        mine = self._attempt   # 다시 시도하면 앞선 시도의 결과는 버린다
        before = self.status["state"]
        if before == "connecting":
            before = "connected" if self._creds is not None else "disconnected"
        try:
            self.status.update(state="connecting", error=None)
            flow = InstalledAppFlow.from_client_secrets_file(str(self.cred_file), SCOPES)
            # 구글이 차단 화면을 보여 주거나 창을 닫으면 아무 응답도 오지 않는다 → 기다리는 시간을 정해 둔다
            creds = flow.run_local_server(port=0, open_browser=True, prompt="consent", timeout_seconds=LOGIN_TIMEOUT,
                                          success_message="연결되었습니다. 이 창을 닫고 대시보드로 돌아가세요.")
            if mine != self._attempt:
                return
            self.token_file.parent.mkdir(parents=True, exist_ok=True)
            self.token_file.write_text(creds.to_json(), encoding="utf-8")
            with self._lock:
                self._creds = creds
            self._cals_cache = (0.0, [])
            self.status.update(state="connected", error=None)
        except Exception as e:
            if mine != self._attempt:
                return
            if self._creds is not None:   # 이미 로그인돼 있었다면 그 상태 그대로
                self.status.update(state=before, error=None)
            elif isinstance(e, WSGITimeoutError):
                self.status.update(state="error", error="구글 로그인이 끝나지 않았어요. 다시 연결해 주세요")
            else:
                self.status.update(state="error", error=f"{type(e).__name__}: {e}")

    # ---------- 저장본: 인터넷이 안 될 때 보여 줄 마지막으로 받은 것 ----------
    offline = None   # 저장본을 보여 줬으면 그 저장 시각 (timestamp)

    def _save_copy(self, key: str, data):
        try:
            self.store.x("INSERT OR REPLACE INTO google_cache(key, ts, data) VALUES(?,?,?)", (key, time.time(), json.dumps(data, ensure_ascii=False)))
        except Exception:
            pass

    def _load_copy(self, key: str):
        rows = self.store.q("SELECT ts, data FROM google_cache WHERE key=?", (key,))
        return (json.loads(rows[0]["data"]), rows[0]["ts"]) if rows else None

    def calendars(self):
        return self._api_calendars() + self.feeds.calendars()

    def _api_calendars(self):
        if self._creds is None:
            return []
        ts, cached = self._cals_cache
        if cached and datetime.now().timestamp() - ts < 600:
            return cached
        items, token = [], None
        try:
            svc = self._service()
            while True:
                r = svc.calendarList().list(pageToken=token).execute()
                items += r.get("items", [])
                token = r.get("nextPageToken")
                if not token:
                    break
            self._save_copy("__calendars__", items)
        except Exception:
            saved = self._load_copy("__calendars__")
            if saved is None:
                raise
            items, self.offline = saved
        # 공휴일 캘린더는 날짜 칸에 직접 표시하므로 일정 목록에서는 뺀다
        items = [c for c in items if "#holiday@group.v.calendar.google.com" not in c["id"]]
        cals = [{
            "id": c["id"],
            "name": c.get("summaryOverride") or c.get("summary", c["id"]),
            "color": c.get("backgroundColor", "#4285f4"),
            "writable": c.get("accessRole") in ("owner", "writer"),
            "primary": c.get("primary", False),
            "defaultAlarms": sorted({r["minutes"] for r in c.get("defaultReminders", []) if r.get("method") == "popup"}),
        } for c in items]
        self._cals_cache = (datetime.now().timestamp(), cals)
        return cals

    def _ev_json(self, c, ev, done):
        allday = "date" in ev["start"]
        key = f"{c['id']}|{ev['id']}"
        rem = ev.get("reminders", {})
        alarms = c["defaultAlarms"] if rem.get("useDefault", True) else sorted(
            {r["minutes"] for r in rem.get("overrides", []) if r.get("method") == "popup"})
        color_id = str(ev.get("colorId") or "")
        event_color = EVENT_COLORS.get(color_id)
        if color_id and event_color is None:
            event_color = self._event_colors().get(color_id)
        return {
            "id": "google|" + key,
            "source": "google",
            "calendarId": c["id"],
            "calendarName": c["name"],
            "color": c["color"],
            "colorId": ev.get("colorId") if ev.get("colorId") in EVENT_COLORS else None,
            "eventColor": event_color,
            "category": None,
            "title": ev.get("summary", "(제목 없음)"),
            "location": ev.get("location", ""),
            "start": ev["start"].get("date") or ev["start"].get("dateTime"),
            "end": ev["end"].get("date") or ev["end"].get("dateTime"),
            "allDay": allday,
            "done": series_done(done, key, f"{c['id']}|{ev['recurringEventId']}") if ev.get("recurringEventId") else key in done,
            "canToggle": True,
            "canEdit": c["writable"],
            "canDelete": c["writable"],   # 반복 일정이면 이 회차만 지워진다
            "recurring": bool(ev.get("recurringEventId")),
            "link": ev.get("htmlLink"),
            "alarms": alarms,
            "memo": html_to_text(ev.get("description", "")),
            "attachments": [{"index": i, "name": a.get("title", "첨부"), "url": a.get("fileUrl")}
                            for i, a in enumerate(ev.get("attachments", []))],
        }

    def _event_colors(self):
        """일정 색상표를 재사용하고, 연결 실패 시 마지막 저장본을 쓴다."""
        ts, cached = getattr(self, "_colors_cache", (0.0, {}))
        if time.time() - ts < 600:
            return cached
        try:
            palette = self._service().colors().get().execute().get("event", {})
            colors = {str(k): v["background"] for k, v in palette.items() if v.get("background")}
            self._save_copy("__event_colors__", colors)
        except Exception:
            saved = self._load_copy("__event_colors__")
            colors = saved[0] if saved else cached
        self._colors_cache = (time.time(), colors)
        return colors

    def _list(self, c, **kw):
        svc = self._service()
        token = None
        while True:
            r = svc.events().list(calendarId=c["id"], singleEvents=True, orderBy="startTime", maxResults=2500,
                                  pageToken=token, **kw).execute()
            for ev in r.get("items", []):
                if ev.get("status") != "cancelled":
                    yield ev
            token = r.get("nextPageToken")
            if not token:
                break

    _cache: dict = {}          # (기간) -> (받은 시각, 원본 목록)  짧게만 쓴다
    CACHE_SEC = 60

    def invalidate(self):
        self._cache.clear()

    def events(self, start: datetime, end: datetime, calendar_ids: set[str] | None = None, fresh: bool = False):
        done = {r["key"] for r in self.store.q("SELECT key FROM google_done")}
        return self._api_events(start, end, calendar_ids, fresh) + self.feeds.events(start, end, calendar_ids, done)

    def _api_events(self, start, end, calendar_ids=None, fresh=False):
        if self._creds is None:
            return []
        done = {r["key"] for r in self.store.q("SELECT key FROM google_done")}
        cals = [c for c in self._api_calendars() if calendar_ids is None or c["id"] in calendar_ids]
        key = (start.isoformat(), end.isoformat())
        hit = self._cache.get(key)
        if hit and not fresh and time.time() - hit[0] < self.CACHE_SEC:
            raw = hit[1]
        else:
            def one(c):   # 캘린더마다 따로 (서비스 객체는 스레드마다 새로)
                return [(c, ev) for ev in self._list(c, timeMin=start.isoformat(), timeMax=end.isoformat())]
            skey = f"{key[0]}|{key[1]}"
            try:
                with ThreadPoolExecutor(max_workers=6) as ex:
                    raw = [x for part in ex.map(one, cals) for x in part]
                self._save_copy(skey, raw)   # 받을 때마다 저장본을 새로
                self.offline = None
            except Exception:   # 인터넷이 안 되거나 구글이 답하지 않으면: 마지막 저장본
                saved = self._load_copy(skey)
                if saved is None:
                    raise
                raw, self.offline = [tuple(x) for x in saved[0]], saved[1]
                return [self._ev_json(c, ev, done) for c, ev in raw if calendar_ids is None or c["id"] in calendar_ids]
            self._cache[key] = (time.time(), raw)
            if len(self._cache) > 24:
                self._cache.pop(next(iter(self._cache)))
        return [self._ev_json(c, ev, done) for c, ev in raw if calendar_ids is None or c["id"] in calendar_ids]

    @staticmethod
    def _matches(j, q: str, fields: set[str]) -> bool:
        if not q:
            return True
        hay = {"title": j["title"], "memo": j["memo"], "location": j["location"]}
        return any(q.lower() in hay[f].lower() for f in fields if f in hay)

    @staticmethod
    def _when(s: str) -> datetime:
        if len(s) == 10:   # 종일 일정: 'YYYY-MM-DD'
            return datetime.combine(date.fromisoformat(s), datetime.min.time(), KST)
        return datetime.fromisoformat(s.replace("Z", "+00:00"))

    def search_local(self, q: str, fields: set[str], start: datetime, end: datetime, calendar_ids: set[str] | None,
                     limit: int = 300):
        """받아 둔 것에서만 찾는다 (인터넷을 쓰지 않아 바로 온다): 구독 캘린더 + 달력을 넘기며 저장한 구글 일정.
        저장본은 열어 본 달만 있어서 빠진 일정이 있을 수 있다 → 화면은 search() 결과로 다시 채운다."""
        done = {r["key"] for r in self.store.q("SELECT key FROM google_done")}
        out = self.feeds.search(q, fields, start, end, calendar_ids, done, limit)
        if self._creds is None:
            return out
        seen = set()
        # 같은 일정이 여러 저장본에 있으면 가장 최근에 받은 것을 쓴다
        for row in self.store.q("SELECT key, data FROM google_cache WHERE key NOT LIKE '\\_\\_%' ESCAPE '\\' ORDER BY ts DESC"):
            try:
                items = json.loads(row["data"])
            except Exception:
                continue
            for item in items:
                try:
                    c, ev = item
                    if calendar_ids is not None and c["id"] not in calendar_ids:
                        continue
                    j = self._ev_json(c, ev, done)
                    if j["id"] in seen:
                        continue
                    seen.add(j["id"])
                    if not self._matches(j, q, fields):
                        continue
                    if self._when(j["end"]) <= start or self._when(j["start"]) >= end:
                        continue
                except Exception:
                    continue
                out.append(j)
                if len(out) >= limit:
                    return out
        return out

    def search(self, q: str, fields: set[str], start: datetime, end: datetime, calendar_ids: set[str] | None,
               limit: int = 300):
        done = {r["key"] for r in self.store.q("SELECT key FROM google_done")}
        out = self.feeds.search(q, fields, start, end, calendar_ids, done, limit)
        if self._creds is None:
            return out
        cals = [c for c in self._api_calendars() if calendar_ids is None or c["id"] in calendar_ids]
        kw = {"timeMin": start.isoformat(), "timeMax": end.isoformat()}
        if q:
            kw["q"] = q

        def one(c):   # 캘린더마다 따로, 한꺼번에 묻는다
            return [self._ev_json(c, ev, done) for ev in self._list(c, **kw)]
        with ThreadPoolExecutor(max_workers=6) as ex:
            for part in ex.map(one, cals):
                for j in part:
                    if self._matches(j, q, fields):
                        out.append(j)
                        if len(out) >= limit:
                            return out
        return out

    def set_done(self, key: str, done: bool, scope: str | None = None):
        """scope: 반복 일정 회차일 때만 'this'(이 날짜만) / 'all'(반복 전체)."""
        cal_id, _, ev_id = key.partition("|")
        if scope and "_" in ev_id:   # 반복 일정 회차 id: '<원본 id>_<날짜>'
            set_series_done(self.store, "google_done", "key", key, f"{cal_id}|{ev_id.rsplit('_', 1)[0]}", done, scope)
            return True
        if done:
            self.store.x("INSERT OR IGNORE INTO google_done(key) VALUES(?)", (key,))
        else:
            self.store.x("DELETE FROM google_done WHERE key=?", (key,))
        return True

    @staticmethod
    def _time_body(start, end, all_day):
        if all_day:
            return {"start": {"date": start.isoformat()}, "end": {"date": end.isoformat()}}
        return {"start": {"dateTime": start.isoformat(), "timeZone": "Asia/Seoul"},
                "end": {"dateTime": end.isoformat(), "timeZone": "Asia/Seoul"}}

    @staticmethod
    def _reminders(alarms):
        mins = sorted({int(m) for m in alarms if int(m) >= 0})[:5]   # 구글은 알림 5개까지
        return {"useDefault": False, "overrides": [{"method": "popup", "minutes": m} for m in mins]}

    def create(self, cal_id: str, title: str, start, end, all_day: bool, location: str = "",
               alarms: list[int] | None = None, memo: str = "", rrule: str | None = None, color_id: str | None = None):
        cal = next((c for c in self.calendars() if c["id"] == cal_id), None)
        if cal is None or not cal["writable"]:
            raise ValueError("쓰기 권한이 없는 구글 캘린더입니다.")
        body = self._time_body(start, end, all_day)
        body["summary"] = title
        if location:
            body["location"] = location
        if memo:
            body["description"] = memo
        body["reminders"] = self._reminders(alarms or [])
        if color_id:
            body["colorId"] = self._color(color_id)
        if rrule:
            body["recurrence"] = [f"RRULE:{rrule}"]
        ev = self._service().events().insert(calendarId=cal_id, body=body).execute()
        self.invalidate()
        return ev["id"]

    @staticmethod
    def _color(color_id: str) -> str:
        if color_id not in EVENT_COLORS:
            raise ValueError("알 수 없는 일정 색입니다.")
        return color_id

    def update(self, key: str, changes: dict):
        """바뀐 항목만 patch 한다 (나머지 필드는 구글에 그대로)."""
        cal_id, _, ev_id = key.partition("|")
        cal = next((c for c in self.calendars() if c["id"] == cal_id), None)
        if cal is None or not cal["writable"]:
            raise ValueError("쓰기 권한이 없는 구글 캘린더입니다.")
        body = {}
        if "title" in changes:
            body["summary"] = changes["title"]
        if "location" in changes:
            body["location"] = changes["location"]
        if "memo" in changes:
            body["description"] = changes["memo"]
        if "start" in changes:
            tb = self._time_body(changes["start"], changes["end"], changes["allDay"])
            # patch 는 원래 값에 덧쓰므로, 종일 ↔ 시간 지정으로 바꾸면 반대쪽 칸(date / dateTime)이 남아
            # 구글이 "Invalid start time" 으로 거절한다 → 반대쪽 칸을 null 로 지운다
            for k in ("start", "end"):
                if changes["allDay"]:
                    tb[k].update(dateTime=None, timeZone=None)
                else:
                    tb[k]["date"] = None
            body.update(tb)
        if "alarms" in changes:
            body["reminders"] = self._reminders(changes["alarms"])
        if "rrule" in changes:
            body["recurrence"] = [f"RRULE:{changes['rrule']}"] if changes["rrule"] else []
        clear_color = "color" in changes and not changes["color"]
        if "color" in changes:
            body["colorId"] = self._color(changes["color"]) if changes["color"] else None
        if body:
            events = self._service().events()
            events.patch(calendarId=cal_id, eventId=ev_id, body=body).execute()
            if clear_color:   # 구글 웹에서 색(라벨)을 정한 일정은 라벨도 떼어야 '기본'으로 돌아간다
                events.patch(calendarId=cal_id, eventId=ev_id, body={"eventLabelId": ""}, eventLabelVersion=1).execute()
            self.invalidate()

    def delete(self, key: str, scope: str = "this") -> dict:
        """사용자가 확인한 삭제. 지우기 전 일정 내용을 돌려줘서 되돌릴 수 있게 한다.
        반복 일정의 한 회차: scope='this' 는 그 회차만, 'all' 은 반복 전체(원본 일정)를 지운다."""
        cal_id, _, ev_id = key.partition("|")
        cal = next((c for c in self.calendars() if c["id"] == cal_id), None)
        if cal is None or not cal["writable"]:
            raise ValueError("쓰기 권한이 없는 구글 캘린더입니다.")
        svc = self._service()
        ev = svc.events().get(calendarId=cal_id, eventId=ev_id).execute()
        if scope == "all" and ev.get("recurringEventId"):
            ev_id = ev["recurringEventId"]
            ev = svc.events().get(calendarId=cal_id, eventId=ev_id).execute()
        svc.events().delete(calendarId=cal_id, eventId=ev_id).execute()
        self.invalidate()
        self.store.x("DELETE FROM google_done WHERE key=?", (key,))
        return {"cal_id": cal_id, "event": ev}

    def series(self, key: str) -> dict:
        """반복 일정 한 회차의 원본(첫 회차 시각과 반복 규칙)."""
        cal_id, _, ev_id = key.partition("|")
        svc = self._service()
        ev = svc.events().get(calendarId=cal_id, eventId=ev_id).execute()
        master_id = ev.get("recurringEventId") or ev_id
        m = svc.events().get(calendarId=cal_id, eventId=master_id).execute()
        rr = next((r[6:] for r in m.get("recurrence", []) if r.startswith("RRULE:")), "")
        return {"start": m["start"].get("date") or m["start"].get("dateTime"),
                "end": m["end"].get("date") or m["end"].get("dateTime"),
                "allDay": "date" in m["start"], "rrule": rr, "masterKey": f"{cal_id}|{master_id}"}

    def move(self, key: str, target_cal: str):
        cal_id, _, ev_id = key.partition("|")
        cals = {c["id"]: c for c in self.calendars()}
        if not cals.get(target_cal, {}).get("writable") or not cals.get(cal_id, {}).get("writable"):
            raise ValueError("쓰기 권한이 있는 구글 캘린더끼리만 옮길 수 있습니다.")
        svc = self._service()
        ev = svc.events().get(calendarId=cal_id, eventId=ev_id).execute()
        if ev.get("recurringEventId"):
            raise ValueError("반복 일정의 한 회차는 다른 캘린더로 옮길 수 없습니다.")
        svc.events().move(calendarId=cal_id, eventId=ev_id, destination=target_cal).execute()
        if self.store.q("SELECT 1 FROM google_done WHERE key=?", (key,)):
            self.store.x("DELETE FROM google_done WHERE key=?", (key,))
            self.store.x("INSERT OR IGNORE INTO google_done(key) VALUES(?)", (f"{target_cal}|{ev_id}",))
        self.invalidate()

    def restore(self, backup: dict):
        """삭제 되돌리기: 지운 일정을 같은 내용으로 다시 만든다 (구글이 새 ID 를 붙인다)."""
        ev = backup["event"]
        keep = ("summary", "description", "location", "start", "end", "reminders", "colorId", "transparency",
                "visibility", "attendees", "recurrence")
        body = {k: ev[k] for k in keep if k in ev}
        if ev.get("recurringEventId"):  # 반복 일정의 한 회차였다면 그 날짜만 단독 일정으로 되살린다
            body.pop("recurrence", None)
        self._service().events().insert(calendarId=backup["cal_id"], body=body).execute()
