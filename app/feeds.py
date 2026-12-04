"""주소(iCal)로 연결하는 읽기 전용 캘린더.
- 구글 캘린더 '공유 링크'(…calendar?cid=…), iCal 주소(…/basic.ics), webcal:// 주소, 캘린더 ID(…@group.calendar.google.com)를 받는다.
- 로그인 없이 읽을 수 있는 공개 캘린더, 또는 '비공개 iCal 주소'가 있는 캘린더만 된다. 수정·삭제·추가는 하지 않는다.
- 일정은 구글 캘린더처럼 보이게 'google' 출처로 내보낸다 (캘린더 id 는 'ical-…').
"""
import base64
import binascii
import hashlib
import html
import json
import re
import threading
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse
from zoneinfo import ZoneInfo

import niquests

KST = ZoneInfo("Asia/Seoul")
COLORS = ["#0b8043", "#8e24aa", "#e67c73", "#f4511e", "#039be5", "#616161", "#d50000", "#7986cb"]
CACHE_SEC = 300


def normalize(text: str) -> tuple[str, bool]:
    """사용자가 붙여 넣은 것 → (읽을 .ics 주소, 구글 공개 주소로 추측한 것인지)."""
    s = text.strip().strip("<>\"'")
    if not s:
        raise ValueError("주소를 붙여 넣어 주세요.")
    if s.lower().startswith("webcal://"):
        s = "https://" + s[9:]
    if re.fullmatch(r"[\w.+\-]+@[\w.\-]+", s):   # 캘린더 ID
        return f"https://calendar.google.com/calendar/ical/{quote(s)}/public/basic.ics", True
    u = urlparse(s if "://" in s else "https://" + s)
    if u.scheme not in ("http", "https") or not u.netloc:
        raise ValueError("주소 모양이 아니에요. 구글 캘린더의 공유 링크를 그대로 붙여 넣어 주세요.")
    if "google.com" in u.netloc and u.path.startswith("/calendar") and "/ical/" not in u.path:
        q = parse_qs(u.query)
        cid = (q.get("cid") or q.get("src") or [""])[0]
        if not cid:
            raise ValueError("이 주소에서 캘린더를 찾지 못했어요. '캘린더 공유 링크'(…calendar?cid=…)나 iCal 주소를 붙여 넣어 주세요.")
        try:   # cid 는 캘린더 ID 를 base64 로 감싼 것 (src 는 그냥 ID)
            cal_id = base64.b64decode(cid + "=" * (-len(cid) % 4), validate=False).decode("utf-8")
            if "@" not in cal_id:
                raise ValueError
        except (binascii.Error, UnicodeDecodeError, ValueError):
            cal_id = cid
        return f"https://calendar.google.com/calendar/ical/{quote(cal_id)}/public/basic.ics", True
    return u.geturl(), False


def _parse(text: str):
    from icalendar import Calendar
    cal = Calendar.from_ical(text)
    if cal.get("PRODID") is None and not list(cal.walk("VEVENT")):
        raise ValueError("캘린더 파일이 아니에요.")
    return cal


class Feeds:
    def __init__(self, file: Path):
        self.file = file
        self.lock = threading.Lock()
        self._cal: dict[str, tuple[float, object]] = {}   # id -> (받은 시각, 파싱본)
        self.items: list[dict] = []
        try:
            self.items = json.loads(file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass

    def _save(self):
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(self.items, ensure_ascii=False), encoding="utf-8")

    def public(self):
        return [{"id": f["id"], "name": f["name"]} for f in self.items]

    def _fetch(self, url: str):
        r = niquests.get(url, timeout=30, headers={"User-Agent": "calendar-dashboard"})
        if r.status_code in (401, 403, 404):
            raise PermissionError(r.status_code)
        r.raise_for_status()
        return _parse(r.content.decode("utf-8", "replace"))

    def add(self, text: str) -> dict:
        url, guessed = normalize(text)
        if any(f["url"] == url for f in self.items):
            raise ValueError("이미 추가한 캘린더예요.")
        try:
            cal = self._fetch(url)
        except PermissionError:
            if guessed:
                raise ValueError("이 캘린더는 공개되어 있지 않아 주소만으로는 읽을 수 없어요.\n"
                                 "· 캘린더 주인에게 '공개'로 바꿔 달라고 하거나, 구글 캘린더 설정의 'iCal 형식의 비공개 주소'를 대신 받아 붙여 넣으세요.\n"
                                 "· 또는 이 링크를 브라우저(구글 로그인 상태)에서 열어 내 캘린더에 추가한 뒤, 위의 '구글 연결'로 로그인하면 보여요.")
            raise ValueError("이 주소는 열 수 없어요(권한 없음 또는 주소 오류). 'iCal 형식의 비공개 주소'가 맞는지 확인해 주세요.")
        except ValueError:
            raise
        except Exception as e:
            raise ValueError(f"주소를 읽지 못했어요 ({type(e).__name__}). 인터넷 연결과 주소를 확인해 주세요.")
        name = str(cal.get("X-WR-CALNAME") or "").strip() or "공유 캘린더"
        item = {"id": "ical-" + hashlib.sha1(url.encode()).hexdigest()[:10], "name": name, "url": url,
                "color": COLORS[len(self.items) % len(COLORS)]}
        with self.lock:
            self.items.append(item)
            self._save()
        self._cal[item["id"]] = (time.time(), cal)
        return {"id": item["id"], "name": name}

    def remove(self, fid: str):
        with self.lock:
            self.items = [f for f in self.items if f["id"] != fid]
            self._save()
        self._cal.pop(fid, None)

    def calendars(self):
        return [{"id": f["id"], "name": f["name"], "color": f["color"], "writable": False, "primary": False,
                 "defaultAlarms": []} for f in self.items]

    def _get(self, f):
        hit = self._cal.get(f["id"])
        if hit and time.time() - hit[0] < CACHE_SEC:
            return hit[1]
        try:
            cal = self._fetch(f["url"])
        except Exception:
            if hit:   # 못 받으면 마지막으로 받은 것
                return hit[1]
            raise
        self._cal[f["id"]] = (time.time(), cal)
        return cal

    @staticmethod
    def _iso(v, end=False):
        if isinstance(v, datetime):
            return (v.astimezone(KST) if v.tzinfo else v.replace(tzinfo=KST)).isoformat()
        return v.isoformat()

    def events(self, start: datetime, end: datetime, ids: set[str] | None, done: set[str]) -> list[dict]:
        import recurring_ical_events
        from .google_cal import html_to_text
        out = []
        for f in self.items:
            if ids is not None and f["id"] not in ids:
                continue
            try:
                cal = self._get(f)
                occ = recurring_ical_events.of(cal).between(start, end)
            except Exception:
                continue   # 한 캘린더가 안 읽혀도 나머지는 보인다
            for ev in occ:
                s, e = ev.get("DTSTART").dt, (ev.get("DTEND").dt if ev.get("DTEND") else None)
                all_day = not isinstance(s, datetime)
                if e is None:
                    e = s + timedelta(days=1) if all_day else s
                uid = str(ev.get("UID", "")).replace("|", "_")
                evid = f"{uid}_{self._iso(s)}"
                key = f"{f['id']}|{evid}"
                rec = ev.get("RRULE") is not None
                out.append({
                    "id": "google|" + key, "source": "google", "calendarId": f["id"], "calendarName": f["name"],
                    "color": f["color"], "category": None,
                    "title": str(ev.get("SUMMARY", "(제목 없음)")), "location": str(ev.get("LOCATION", "") or ""),
                    "start": self._iso(s), "end": self._iso(e), "allDay": all_day,
                    "done": key in done, "canToggle": True, "canEdit": False, "canDelete": False,
                    "recurring": rec, "link": str(ev.get("URL", "") or "") or None, "alarms": [],
                    "memo": html_to_text(html.unescape(str(ev.get("DESCRIPTION", "") or ""))), "attachments": [],
                })
        return out

    def search(self, q: str, fields: set[str], start, end, ids, done, limit: int = 300):
        out = []
        for j in self.events(start, end, ids, done):
            hay = {"title": j["title"], "memo": j["memo"], "location": j["location"]}
            if q and not any(q.lower() in hay[x].lower() for x in fields if x in hay):
                continue
            out.append(j)
            if len(out) >= limit:
                break
        return out
