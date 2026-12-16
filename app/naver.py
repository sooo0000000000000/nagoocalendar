"""네이버 캘린더 (CalDAV).

네이버 CalDAV 특성 (2026-11 실측):
- REPORT calendar-query 가 calendar-data 와 time-range 를 무시하고 href+etag 만 준다.
  → PROPFIND 로 목록(etag)을 받고, 바뀐 일정만 하나씩 GET 해서 로컬 캐시에 둔다.
- 완료 표시 = VEVENT 안의 `X-NAVER-COMPLETED:TRUE` 한 줄 (미완료면 줄 없음).

- GET 응답에 ETag 가 없고 If-Match 를 무시한다 → 쓰기 직전에 항상 최신 원문을 다시 받는다.
- 범주 = X-NAVER-CATEGORY-COLOR(색 번호, 0=없음) + X-NAVER-CATEGORY-ID. 범주 이름은 CalDAV 로 오지 않는다.
- 첨부 = ATTACH;X-NAVER-FNAME=..;X-NAVER-FSIZE=..:https://cloudstorage.naver.com/... (인라인 BASE64 도 저장은 됨)

안전 원칙: 일정을 삭제하는 기능은 없다. 수정은 사용자가 바꾼 속성 줄만 바꾸고 나머지 줄은 그대로 둔다.
저장 뒤 원래 있던 줄이 사라졌으면 원래 원문으로 되돌린다.
"""
import base64
import re
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time as dtime, timedelta, timezone
from urllib.parse import quote, urljoin
from zoneinfo import ZoneInfo

import niquests
import recurring_ical_events
from icalendar import Calendar
from lxml import etree

from .store import series_done, set_series_done

KST = ZoneInfo("Asia/Seoul")
BASE = "https://caldav.calendar.naver.com/"
NS = {"d": "DAV:", "c": "urn:ietf:params:xml:ns:caldav", "cs": "http://calendarserver.org/ns/",
      "ical": "http://apple.com/ns/ical/"}
DONE_LINE = "X-NAVER-COMPLETED:TRUE"


def unfold(text: str) -> str:
    return re.sub(r"\r?\n[ \t]", "", text)


def fold(line: str) -> str:
    """RFC 5545: 75바이트마다 줄을 접는다 (UTF-8 글자를 자르지 않음)."""
    out, cur, size = [], "", 0
    for ch in line:
        n = len(ch.encode("utf-8"))
        if size + n > (75 if not out else 74):
            out.append(cur)
            cur, size = "", 0
        cur += ch
        size += n
    out.append(cur)
    return "\r\n ".join(out)


def ical_escape(t: str) -> str:
    t = t.replace("\r\n", "\n").replace("\r", "\n")   # 홀로 남은 CR 이 있으면 네이버가 500 으로 거절한다
    return t.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")


def keep_overrides(cal):
    """네이버는 '이 날짜만' 고친 회차(RECURRENCE-ID)의 원래 날짜를 원본의 EXDATE 에도 적는다.
    그대로 펼치면 고친 회차까지 사라지므로, 고친 블록이 있는 날짜는 EXDATE 에서 뺀다
    (지운 회차는 고친 블록 없이 EXDATE 만 남는다)."""
    events = list(cal.walk("VEVENT"))
    moved = [e["RECURRENCE-ID"].dt for e in events if "RECURRENCE-ID" in e]
    if moved:
        for e in events:
            if "RECURRENCE-ID" not in e and "EXDATE" in e:
                ex = e["EXDATE"]
                for prop in ex if isinstance(ex, list) else [ex]:
                    prop.dts = [d for d in prop.dts if d.dt not in moved]
    return cal


def valarm_lines(mins) -> list[str]:
    """알림(시작 몇 분 전 목록) → VALARM 블록들. 0 은 정각."""
    out = []
    for m in sorted({int(x) for x in mins if int(x) >= 0}):
        trig = "TRIGGER:PT0S" if m == 0 else (f"TRIGGER:-P{m // 1440}D" if m % 1440 == 0 else f"TRIGGER:-PT{m}M")
        out += ["BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:알림", trig, "END:VALARM"]
    return out


def dt_line(name: str, v, all_day: bool) -> str:
    if all_day:
        return f"{name};VALUE=DATE:{v:%Y%m%d}"
    return f"{name};TZID=Asia/Seoul:{v.astimezone(KST):%Y%m%dT%H%M%S}"


def comp_attachments(comp) -> list[dict]:
    atts = comp.get("ATTACH")
    atts = atts if isinstance(atts, list) else ([atts] if atts is not None else [])
    out = []
    for i, a in enumerate(atts):
        params = getattr(a, "params", {})
        out.append({"index": i, "name": str(params.get("X-NAVER-FNAME", f"첨부 {i + 1}")),
                    "size": int(params.get("X-NAVER-FSIZE", 0) or 0)})
    return out


def prop_key(line: str):
    """속성 줄을 (이름, 값) 으로. 매개변수 순서·따옴표 차이는 무시한다."""
    name = re.split(r"[;:]", line, 1)[0].upper()
    in_q, val = False, ""
    for i, ch in enumerate(line):
        if ch == '"':
            in_q = not in_q
        elif ch == ":" and not in_q:
            val = line[i + 1:]
            break
    return name, val


def to_dt(v) -> datetime:
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=KST)
    return datetime.combine(v, dtime(), KST)


def iso_utc(v) -> str:
    return to_dt(v).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def comp_alarms(comp, start) -> list[int]:
    """VALARM → '시작 몇 분 전' 목록."""
    out = []
    for a in comp.walk("VALARM"):
        trig = a.get("TRIGGER")
        if trig is None:
            continue
        v = trig.dt
        if isinstance(v, timedelta):
            out.append(int(-v.total_seconds() // 60))
        elif isinstance(v, datetime):
            out.append(int((to_dt(start) - to_dt(v)).total_seconds() // 60))
    return sorted(set(m for m in out if m >= 0))


def comp_times(comp):
    s = comp.get("DTSTART").dt
    allday = not isinstance(s, datetime)
    if comp.get("DTEND") is not None:
        e = comp.get("DTEND").dt
    elif comp.get("DURATION") is not None:
        e = s + comp.get("DURATION").dt
    else:
        e = s + timedelta(days=1) if allday else s
    return s, e, allday


class Naver:
    def __init__(self, user: str, password: str, store):
        self.s = niquests.Session()
        self.s.auth = (user, password)
        self.store = store
        self.status = {"state": "idle", "done": 0, "total": 0, "error": None, "last": None}
        self._sync_lock = threading.Lock()
        self._parsed: dict[tuple[str, str], Calendar] = {}

    # ---------- 저수준 ----------
    def _propfind(self, url, body, depth):
        r = self.s.request("PROPFIND", url, data=body.encode("utf-8"), timeout=60,
                           headers={"Depth": str(depth), "Content-Type": "application/xml; charset=utf-8"})
        r.raise_for_status()
        return etree.fromstring(r.content)

    def _get(self, url):
        # 주의: 네이버는 GET 응답에 ETag 를 주지 않고, If-Match 도 무시한다(실측).
        r = self.s.get(url, timeout=60)
        r.raise_for_status()
        return r.content.decode("utf-8", "replace"), r.headers.get("ETag")

    def _etag(self, url):
        t = self._propfind(url, '<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>', 0)
        return t.findtext(".//d:getetag", namespaces=NS) or ""

    def _put(self, url, text, *, if_match=None, create=False):
        h = {"Content-Type": "text/calendar; charset=utf-8"}
        if create:
            h["If-None-Match"] = "*"
        if if_match:
            h["If-Match"] = if_match
        r = self.s.put(url, data=text.encode("utf-8"), headers=h, timeout=60)
        if r.status_code == 507:   # 저장 공간이 아니라 글자 수 한도다 (실측: 제목 약 500자, 메모 약 1만 자)
            raise ValueError("네이버에 저장할 수 없어요. 제목은 500자, 메모는 1만 자를 넘으면 거절됩니다. 내용을 줄여 주세요.")
        r.raise_for_status()

    # ---------- 캘린더 목록 ----------
    def discover(self):
        t = self._propfind(BASE, '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>', 0)
        principal = urljoin(BASE, t.findtext(".//d:current-user-principal/d:href", namespaces=NS))
        t = self._propfind(principal, '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">'
                                      '<d:prop><c:calendar-home-set/></d:prop></d:propfind>', 0)
        home = urljoin(BASE, t.findtext(".//c:calendar-home-set/d:href", namespaces=NS))
        t = self._propfind(home, '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" '
                                 'xmlns:cs="http://calendarserver.org/ns/" xmlns:ical="http://apple.com/ns/ical/">'
                                 '<d:prop><d:displayname/><d:resourcetype/><cs:getctag/><ical:calendar-color/>'
                                 '<c:supported-calendar-component-set/></d:prop></d:propfind>', 1)
        cals = []
        for resp in t.findall("d:response", NS):
            if resp.find(".//d:resourcetype/c:calendar", NS) is None:
                continue
            comps = [c.get("name") for c in resp.findall(".//c:supported-calendar-component-set/c:comp", NS)]
            if comps and "VEVENT" not in comps:
                continue  # 할 일(VTODO) 전용 캘린더는 제외
            cals.append({
                "url": urljoin(BASE, resp.findtext("d:href", namespaces=NS)),
                "name": resp.findtext(".//d:displayname", namespaces=NS) or "(이름 없음)",
                "color": (resp.findtext(".//ical:calendar-color", namespaces=NS) or "#03c75a")[:7],
                "ctag": resp.findtext(".//cs:getctag", namespaces=NS) or "",
            })
        return cals

    def calendars(self):
        return [dict(r) for r in self.store.q("SELECT url, name, color FROM naver_cal ORDER BY rowid")]

    # ---------- 동기화 ----------
    def sync(self):
        if not self._sync_lock.acquire(blocking=False):
            return
        try:
            self.status.update(state="syncing", error=None, done=0, total=0)
            cals = self.discover()
            known = {r["url"]: r["ctag"] for r in self.store.q("SELECT url, ctag FROM naver_cal")}
            live_urls = {c["url"] for c in cals}
            for url in set(known) - live_urls:  # 네이버에서 사라진 캘린더는 캐시에서만 지움
                self.store.x("DELETE FROM naver_event WHERE cal_url=?", (url,))
                self.store.x("DELETE FROM naver_cal WHERE url=?", (url,))
            for c in cals:
                self.store.x("INSERT INTO naver_cal(url,name,color,ctag) VALUES(?,?,?,'') "
                             "ON CONFLICT(url) DO UPDATE SET name=excluded.name, color=excluded.color",
                             (c["url"], c["name"], c["color"]))

            jobs = []  # (cal_url, href, etag)
            for c in cals:
                if c["ctag"] and known.get(c["url"]) == c["ctag"]:
                    continue
                t = self._propfind(c["url"], '<d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>', 1)
                remote = {}
                for resp in t.findall("d:response", NS):
                    href = resp.findtext("d:href", namespaces=NS)
                    if href and href.endswith(".ics"):
                        remote[urljoin(BASE, href)] = resp.findtext(".//d:getetag", namespaces=NS) or ""
                local = {r["href"]: r["etag"] for r in self.store.q("SELECT href, etag FROM naver_event WHERE cal_url=?", (c["url"],))}
                gone = [(h,) for h in set(local) - set(remote)]
                if gone:
                    self.store.xmany("DELETE FROM naver_event WHERE href=?", gone)
                jobs += [(c["url"], h, e) for h, e in remote.items() if local.get(h) != e]
            self.status["total"] = len(jobs)

            def fetch(job):
                cal_url, href, _ = job
                for attempt in range(3):
                    try:
                        raw, etag = self._get(href)
                        return cal_url, href, etag or job[2], raw
                    except Exception:
                        time.sleep(1 + attempt * 2)
                return None

            batch, failed_cals = [], set()
            with ThreadPoolExecutor(max_workers=6) as ex:
                for job, res in zip(jobs, ex.map(fetch, jobs)):
                    self.status["done"] += 1
                    if res:
                        batch.append(self._row(*res))
                    else:
                        failed_cals.add(job[0])
                    if len(batch) >= 200:
                        self._save(batch)
                        batch = []
            self._save(batch)
            for c in cals:  # 모든 일정을 받은 캘린더만 ctag 갱신 (실패분은 다음 동기화 때 재시도)
                if c["ctag"] and c["url"] not in failed_cals:
                    self.store.x("UPDATE naver_cal SET ctag=? WHERE url=?", (c["ctag"], c["url"]))
            self.status.update(state="idle", last=datetime.now(KST).isoformat(timespec="seconds"))
        except Exception as e:
            self.status.update(state="error", error=f"{type(e).__name__}: {e}")
        finally:
            self._sync_lock.release()

    def _row(self, cal_url, href, etag, raw):
        uid, start, end, rec = "", "", "", 0
        summary = description = location = ""
        cat_id = cat_color = ""
        try:
            cal = Calendar.from_ical(raw)
            evs = [c for c in cal.walk("VEVENT")]
            master = next((c for c in evs if c.get("RECURRENCE-ID") is None), evs[0] if evs else None)
            if master is not None:
                uid = str(master.get("UID", ""))
                rec = 1 if (master.get("RRULE") is not None or len(evs) > 1) else 0
                s, e, _ = comp_times(master)
                start, end = iso_utc(s), iso_utc(e)
                if e == s:
                    end = iso_utc(to_dt(s) + timedelta(minutes=1))
                summary = str(master.get("SUMMARY", ""))
                description = str(master.get("DESCRIPTION", ""))
                location = str(master.get("LOCATION", ""))
                cat_id = str(master.get("X-NAVER-CATEGORY-ID", "") or "")
                cat_color = str(master.get("X-NAVER-CATEGORY-COLOR", "") or "")
        except Exception:
            pass
        return (href, cal_url, etag, raw, uid, start, end, rec, summary, description, location, cat_id, cat_color)

    def _save(self, rows):
        if rows:
            self.store.xmany(
                "INSERT OR REPLACE INTO naver_event(href,cal_url,etag,raw,uid,start,end,recurring,"
                "summary,description,location,cat_id,cat_color) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)

    def backfill(self):
        """검색용 칸이 비어 있는 예전 캐시 행을 채운다 (한 번만)."""
        rows = self.store.q("SELECT href, cal_url, etag, raw FROM naver_event WHERE summary IS NULL")
        if rows:
            self._save([self._row(r["cal_url"], r["href"], r["etag"], r["raw"]) for r in rows])

    # ---------- 조회 ----------
    def _cal_obj(self, href, etag, raw):
        key = (href, hash(raw))
        if key not in self._parsed:
            if len(self._parsed) > 5000:
                self._parsed.clear()
            self._parsed[key] = keep_overrides(Calendar.from_ical(raw))
        return self._parsed[key]

    def _event_json(self, r, comp, cals, recurring):
        c = cals.get(r["cal_url"], {"name": "?", "color": "#03c75a"})
        s, e, allday = comp_times(comp)
        cat_color = str(comp.get("X-NAVER-CATEGORY-COLOR", "") or "")
        local = getattr(self, "_local_done", set())
        local_done = series_done(local, f"{r['href']}|{iso_utc(s)}", r["href"]) if recurring else r["href"] in local
        return {
            "id": "naver|" + r["href"] + ("|" + iso_utc(s) if recurring else ""),
            "source": "naver",
            "calendarId": r["cal_url"],
            "calendarName": c["name"],
            "color": c["color"],
            "category": cat_color if cat_color not in ("", "0") else None,
            "title": str(comp.get("SUMMARY", "")) or "(제목 없음)",
            "location": str(comp.get("LOCATION", "")),
            "start": s.isoformat() if allday else to_dt(s).isoformat(),
            "end": e.isoformat() if allday else to_dt(e).isoformat(),
            "allDay": allday,
            "done": str(comp.get("X-NAVER-COMPLETED", "")).upper() == "TRUE" or local_done,
            "doneLocal": local_done and not recurring,   # 대시보드에서만 완료 (네이버가 막는 일정)
            "canToggle": True,            # 반복 일정은 이 프로그램에서만 완료 표시 ('이 날짜만' / '반복 전체')
            "canEdit": True,              # 반복 일정은 '반복 전체'를 고친다
            "canDelete": True,            # 반복 일정은 '이 날짜만' / '반복 전체' 를 골라 지운다
            "recurring": bool(recurring),
            "alarms": comp_alarms(comp, s),
            "memo": str(comp.get("DESCRIPTION", "")).strip(),
            "attachments": comp_attachments(comp),
        }

    def events(self, start: datetime, end: datetime):
        cals = {c["url"]: c for c in self.calendars()}
        self._local_done = {r["href"] for r in self.store.q("SELECT href FROM naver_done")}
        s_iso, e_iso = iso_utc(start), iso_utc(end)
        rows = self.store.q("SELECT href, cal_url, etag, raw, recurring FROM naver_event "
                            "WHERE recurring=1 OR (start < ? AND end > ?)", (e_iso, s_iso))
        out = []
        for r in rows:
            try:
                cal = self._cal_obj(r["href"], r["etag"], r["raw"])
                occs = recurring_ical_events.of(cal).between(start, end)
            except Exception:
                continue
            for comp in occs:
                out.append(self._event_json(r, comp, cals, r["recurring"]))
        return out

    def search(self, q: str, fields: set[str], start: datetime | None, end: datetime | None,
               cal_urls: set[str] | None, limit: int = 300):
        cols = {"title": "summary", "memo": "description", "location": "location"}
        where, args = [], []
        if q:
            ors = [f"{cols[f]} LIKE ?" for f in fields if f in cols]
            if not ors:
                return []
            where.append("(" + " OR ".join(ors) + ")")
            args += [f"%{q}%"] * len(ors)
        if start:
            where.append("(recurring=1 OR end > ?)"); args.append(iso_utc(start))
        if end:
            where.append("start < ?"); args.append(iso_utc(end))
        if cal_urls is not None:
            if not cal_urls:
                return []
            where.append("cal_url IN (%s)" % ",".join("?" * len(cal_urls))); args += list(cal_urls)
        sql = "SELECT href, cal_url, etag, raw, recurring FROM naver_event"
        if where:
            sql += " WHERE " + " AND ".join(where)
        sql += " ORDER BY start DESC LIMIT ?"
        cals = {c["url"]: c for c in self.calendars()}
        out = []
        for r in self.store.q(sql, (*args, limit)):
            try:
                cal = self._cal_obj(r["href"], r["etag"], r["raw"])
                evs = list(cal.walk("VEVENT"))
                master = next((c for c in evs if c.get("RECURRENCE-ID") is None), evs[0])
                ev = self._event_json(r, master, cals, r["recurring"])
                ev["id"] = "naver|" + r["href"]
                if r["recurring"]:   # 검색 결과는 반복 원본 하나: 회차를 모르므로 여기서는 완료 표시를 못 바꾼다
                    ev["canToggle"] = False
                out.append(ev)
            except Exception:
                continue
        return out

    def categories(self):
        """일정에 쓰인 범주(색 번호), 개수, 캘린더별 범주 ID.
        범주 ID 는 캘린더마다 따로라서(다른 캘린더 ID 를 넣으면 네이버가 지운다) 캘린더별로 모은다."""
        rows = self.store.q("SELECT cat_color, cat_id, cal_url, COUNT(*) n FROM naver_event "
                            "WHERE cat_color NOT IN ('', '0') AND cat_color IS NOT NULL GROUP BY cat_color, cat_id, cal_url")
        cats: dict[str, dict] = {}
        for r in rows:
            c = cats.setdefault(r["cat_color"], {"color": r["cat_color"], "count": 0, "cals": {}})
            c["count"] += r["n"]
            ids = c["cals"].setdefault(r["cal_url"], [])
            if r["cat_id"] and r["cat_id"] != "0" and r["cat_id"] not in ids:
                ids.append(r["cat_id"])
        return sorted(cats.values(), key=lambda c: -c["count"])

    def category_id(self, cal_url: str, color: str) -> str | None:
        """그 캘린더에서 이 색 번호에 쓰인 범주 ID (없으면 색 번호만 쓴다)."""
        r = self.store.q("SELECT cat_id, COUNT(*) n FROM naver_event WHERE cal_url=? AND cat_color=? "
                         "AND cat_id NOT IN ('', '0') AND cat_id IS NOT NULL GROUP BY cat_id ORDER BY n DESC LIMIT 1",
                         (cal_url, color))
        return r[0]["cat_id"] if r else None

    # ---------- 쓰기 ----------
    def _fresh_single(self, href, series: bool = False):
        """수정 전에 최신 원문을 받고, 단일 일정인지 확인한다. series=True 면 반복 일정(전체 수정)도 허용."""
        row = self.store.q("SELECT uid, recurring, cal_url FROM naver_event WHERE href=?", (href,))
        if not row:
            raise ValueError("캐시에 없는 일정입니다. 동기화 후 다시 시도하세요.")
        if row[0]["recurring"] and not series:
            raise ValueError("반복 일정은 반복 전체를 고치는 방식으로만 바꿀 수 있습니다.")
        raw, _ = self._get(href)
        if f"UID:{row[0]['uid']}" not in unfold(raw):
            raise ValueError("일정 식별자가 캐시와 달라 중단했습니다.")
        if raw.count("BEGIN:VEVENT") != 1 and not series:
            raise ValueError("여러 일정이 묶인 항목이라 수정하지 않았습니다.")
        return raw, row[0]["cal_url"]

    def series(self, href: str) -> dict:
        """반복 일정의 원본(첫 회차 시각과 반복 규칙)."""
        row = self.store.q("SELECT raw FROM naver_event WHERE href=?", (href,))
        if not row:
            raise ValueError("캐시에 없는 일정입니다.")
        cal = Calendar.from_ical(row[0]["raw"])
        evs = list(cal.walk("VEVENT"))
        m = next((c for c in evs if c.get("RECURRENCE-ID") is None), evs[0])
        s, e, allday = comp_times(m)
        rr = m.get("RRULE")
        return {"start": s.isoformat() if allday else to_dt(s).isoformat(),
                "end": e.isoformat() if allday else to_dt(e).isoformat(),
                "allDay": allday, "rrule": rr.to_ical().decode() if rr is not None else ""}

    @staticmethod
    def _parse_ical_dt(line):
        params, val = line.split(":", 1)
        return params, val

    def _shift_exceptions(self, out, old_start_line, removed_lines):
        new_start_line = next((x for x in out if re.match(r"^DTSTART[;:]", x)), None)
        if not new_start_line or new_start_line == old_start_line:
            return out

        def to_dt_any(params, val):
            if "T" not in val:
                return datetime.strptime(val, "%Y%m%d"), "date", None
            if val.endswith("Z"):
                return datetime.strptime(val, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc), "utc", None
            tz = re.search(r"TZID=([^;:]+)", params)
            zone = ZoneInfo(tz.group(1)) if tz else KST
            return datetime.strptime(val, "%Y%m%dT%H%M%S").replace(tzinfo=zone), "local", zone

        op, ov = old_start_line.split(":", 1)
        np_, nv = new_start_line.split(":", 1)
        a, ka, _ = to_dt_any(op, ov)
        b, kb, _ = to_dt_any(np_, nv)
        if ka != kb and "date" in (ka, kb):
            return out   # 종일↔시간 일정으로 바뀌면 옮기지 않는다
        delta = (b.replace(tzinfo=None) - a.replace(tzinfo=None)) if ka == "date" else (b - a)

        def fmt(dt, kind, zone):
            if kind == "date":
                return dt.strftime("%Y%m%d")
            if kind == "utc":
                return dt.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            return dt.astimezone(zone).strftime("%Y%m%dT%H%M%S")

        res = []
        for ln in out:
            m = re.match(r"^(RRULE:.*UNTIL=)(\d{8}(?:T\d{6}Z?)?)(.*)$", ln)
            if m:   # 반복 끝(UNTIL)도 같은 만큼 옮긴다 (안 옮기면 마지막 회차가 빠질 수 있다)
                u = m.group(2)
                if "T" in u:
                    dt = datetime.strptime(u, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc) if u.endswith("Z")                         else datetime.strptime(u, "%Y%m%dT%H%M%S").replace(tzinfo=KST)
                    nu = (dt + delta).astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ") if u.endswith("Z")                         else (dt + delta).strftime("%Y%m%dT%H%M%S")
                else:
                    nu = (datetime.strptime(u, "%Y%m%d") + timedelta(days=delta.days)).strftime("%Y%m%d")
                removed_lines.add(ln)
                ln = m.group(1) + nu + m.group(3)
            if re.match(r"^(EXDATE|RECURRENCE-ID)[;:]", ln):
                params, vals = ln.split(":", 1)
                moved = []
                for v in vals.split(","):
                    dt, kind, zone = to_dt_any(params, v)
                    moved.append(fmt(dt + delta, kind, zone))
                removed_lines.add(ln)
                ln = params + ":" + ",".join(moved)
            res.append(ln)
        return res

    def set_recurring_done(self, href: str, occ: str, done: bool, scope: str):
        """반복 일정 완료: 네이버에는 쓰지 않고 이 프로그램에만 기록 (occ = 회차 시작 UTC)."""
        set_series_done(self.store, "naver_done", "href", f"{href}|{occ}", href, done, scope)
        return True

    def set_done(self, href: str, done: bool):
        """네이버에 완료 표시를 쓴다. 네이버가 막는 일정(예: 네이버 예약이 넣은 일정 · 403)은
        이 대시보드에만 완료로 기록한다 (구글 일정처럼)."""
        try:
            ok = self._set_done_remote(href, done)
        except niquests.exceptions.HTTPError as e:
            code = getattr(e.response, "status_code", None)
            if code not in (401, 403, 405):
                raise
            ok = None
        if ok is None or self.store.q("SELECT 1 FROM naver_done WHERE href=?", (href,)):
            if done and ok is None:
                self.store.x("INSERT OR IGNORE INTO naver_done(href) VALUES(?)", (href,))
            else:
                self.store.x("DELETE FROM naver_done WHERE href=?", (href,))
            return "local" if ok is None else True
        return ok

    def _set_done_remote(self, href: str, done: bool):
        raw, cal_url = self._fresh_single(href)
        nl = "\r\n" if "\r\n" in raw else "\n"
        lines = [ln for ln in raw.split(nl) if not ln.upper().startswith("X-NAVER-COMPLETED")]
        if done:
            lines.insert(lines.index("END:VEVENT"), DONE_LINE)
        new = nl.join(lines)
        if new != raw:
            self._put(href, new)
        raw2, _ = self._get(href)
        self._save([self._row(cal_url, href, self._etag(href), raw2)])
        return (DONE_LINE in raw2) == done

    def update(self, href: str, changes: dict, series: bool = False):
        """바뀐 항목만 고친다. 다른 줄(알림, 첨부, 네이버 속성 등)은 그대로 둔다.
        저장 뒤 원래 줄이 하나라도 사라졌으면 원래 원문으로 되돌린다.
        series=True: 반복 일정 원본(전체)을 고친다. 시작 시각이 바뀌면 빠진 날짜(EXDATE)와
        따로 고친 회차(RECURRENCE-ID)도 같은 만큼 옮겨서 어긋나지 않게 한다."""
        raw, cal_url = self._fresh_single(href, series)
        lines = unfold(raw).splitlines()
        # 원본(마스터) 블록: RECURRENCE-ID 가 없는 VEVENT
        vstart = vend = None
        i = 0
        while i < len(lines):
            if lines[i] == "BEGIN:VEVENT":
                j = lines.index("END:VEVENT", i)
                if not any(x.startswith("RECURRENCE-ID") for x in lines[i:j]):
                    vstart, vend = i, j
                    break
                i = j
            i += 1
        if vstart is None:
            raise ValueError("반복 일정의 원본을 찾지 못했습니다.")
        old_start_line = next((x for x in lines[vstart:vend] if re.match(r"^DTSTART[;:]", x)), None)
        lines[vend] = "\x00MEND\x00"

        def top_level_idx(name):
            """VEVENT 바로 아래(VALARM 안이 아닌) 속성 줄 위치들."""
            out, depth = [], 0
            for i in range(vstart + 1, vend):
                ln = lines[i]
                if ln.startswith("BEGIN:"):
                    depth += 1
                elif ln.startswith("END:"):
                    depth -= 1
                elif depth == 0 and re.match(rf"^{name}[;:]", ln, re.I):
                    out.append(i)
            return out

        new_props: dict[str, list[str] | None] = {}
        if "title" in changes:
            new_props["SUMMARY"] = [f"SUMMARY:{ical_escape(changes['title'])}"]
        if "location" in changes:
            new_props["LOCATION"] = [f"LOCATION:{ical_escape(changes['location'])}"] if changes["location"] else None
        if "memo" in changes:
            new_props["DESCRIPTION"] = [f"DESCRIPTION:{ical_escape(changes['memo'])}"] if changes["memo"] else None
        if "start" in changes:
            s, e, all_day = changes["start"], changes["end"], changes["allDay"]
            new_props["DTSTART"] = [dt_line("DTSTART", s, all_day)]
            new_props["DTEND"] = [dt_line("DTEND", e, all_day)]
            new_props["DURATION"] = None
        if "category" in changes:
            cat = changes["category"]  # {"color": "22"} 또는 None. ID 는 이 캘린더에서 쓰던 값으로 찾는다
            cat_id = self.category_id(cal_url, cat["color"]) if cat else None
            new_props["X-NAVER-CATEGORY-COLOR"] = [f"X-NAVER-CATEGORY-COLOR:{cat['color']}"] if cat else ["X-NAVER-CATEGORY-COLOR:0"]
            new_props["X-NAVER-CATEGORY-ID"] = [f"X-NAVER-CATEGORY-ID:{cat_id}"] if cat_id else None
        if "rrule" in changes:   # 반복 규칙 바꾸기 ('' 이면 반복 해제)
            new_props["RRULE"] = [f"RRULE:{changes['rrule']}"] if changes["rrule"] else None
        # 파일 첨부는 하지 않는다: 일정 안에 파일을 직접 넣으면(BASE64) 네이버 웹 화면이 그 일정을 표시하지 못했다(실측).

        removed_lines = set()
        for name, repl in new_props.items():
            if name == "+ATTACH":
                continue
            idx = top_level_idx(name)
            for i in idx:
                removed_lines.add(lines[i])
            if idx:
                lines[idx[0]] = "\x00REPL\x00" + name
                for i in idx[1:]:
                    lines[i] = "\x00DEL\x00"
            elif repl:
                lines.insert(lines.index("\x00MEND\x00"), "\x00REPL\x00" + name)
        out = []
        for ln in lines:
            if ln == "\x00DEL\x00":
                continue
            if ln.startswith("\x00REPL\x00"):
                out += new_props[ln[6:]] or []
                continue
            if ln == "\x00MEND\x00":
                out.append("END:VEVENT")
                continue
            out.append(ln)
        if series and "start" in changes and old_start_line:
            out = self._shift_exceptions(out, old_start_line, removed_lines)
        if "alarms" in changes:  # 알림은 통째로 바꾼다: 기존 VALARM 블록을 빼고 새로 넣는다
            res, in_alarm = [], False
            for ln in out:
                if ln == "BEGIN:VALARM":
                    in_alarm = True
                if in_alarm:
                    removed_lines.add(ln)
                    if ln == "END:VALARM":
                        in_alarm = False
                    continue
                if ln == "END:VEVENT":
                    res += valarm_lines(changes["alarms"])
                res.append(ln)
            out = res
        new = "\r\n".join(fold(ln) for ln in out) + "\r\n"

        keep = [ln for ln in unfold(raw).splitlines() if ln and ln not in removed_lines
                and not ln.startswith(("LAST-MODIFIED", "DTSTAMP", "SEQUENCE", "X-NAVER-LAST-MODIFIER",
                                       "X-NAVER-REGISTERER", "CREATED"))]
        self._put(href, new)
        if series and "start" in changes and re.search(r"^(EXDATE|RECURRENCE-ID)", new, re.M):
            # 네이버는 시작 시각이 바뀌는 저장에서 예외(EXDATE·따로 고친 회차)를 지운다(실측).
            # 시작 시각이 이미 같은 상태에서 한 번 더 올리면 그대로 남는다.
            self._put(href, new)
        raw2, _ = self._get(href)
        after = {prop_key(ln) for ln in unfold(raw2).splitlines()}
        expected = [ln for ln in unfold(new).splitlines() if re.match(r"^(EXDATE|RRULE|DTSTART)[;:]", ln)]
        lost_new = [ln for ln in expected if prop_key(ln) not in after]
        if lost_new:
            self._put(href, raw)  # 되돌리기
            raw2, _ = self._get(href)
            self._save([self._row(cal_url, href, self._etag(href), raw2)])
            raise RuntimeError("반복 일정 저장이 완전하지 않아 원래대로 되돌렸습니다: " + lost_new[0][:60])
        lost = [ln for ln in keep if prop_key(ln) not in after]
        if lost:
            self._put(href, raw)  # 되돌리기
            raw2, _ = self._get(href)
            self._save([self._row(cal_url, href, self._etag(href), raw2)])
            raise RuntimeError("저장 후 기존 내용 일부가 바뀌어 원래대로 되돌렸습니다: " + lost[0][:60])
        self._save([self._row(cal_url, href, self._etag(href), raw2)])

    def create(self, cal_url: str, title: str, start: datetime | date, end: datetime | date,
               all_day: bool, location: str = "", alarms: list[int] | None = None, memo: str = "",
               category: dict | None = None, rrule: str | None = None):
        if cal_url not in {c["url"] for c in self.calendars()}:
            raise ValueError("알 수 없는 네이버 캘린더입니다.")
        uid = f"{uuid.uuid4()}@calendar-dashboard"
        # 네이버는 주소의 '@' 를 '%40' 으로 돌려준다. 같은 꼴로 저장해야 동기화 때 '없어진 일정'으로 지워지지 않는다
        # (그러면 방금 만든 일정을 고칠 때 '캐시에 없는 일정입니다')
        url = cal_url.rstrip("/") + f"/{quote(uid, safe='')}.ics"
        lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//calendar-dashboard//KO", "BEGIN:VEVENT",
                 f"UID:{uid}", f"DTSTAMP:{datetime.now(timezone.utc):%Y%m%dT%H%M%SZ}",
                 dt_line("DTSTART", start, all_day), dt_line("DTEND", end, all_day),
                 f"SUMMARY:{ical_escape(title)}"]
        if rrule:
            lines.append(f"RRULE:{rrule}")
        if location:
            lines.append(f"LOCATION:{ical_escape(location)}")
        if memo:
            lines.append(f"DESCRIPTION:{ical_escape(memo)}")
        if category:
            lines.append(f"X-NAVER-CATEGORY-COLOR:{category['color']}")
            cat_id = self.category_id(cal_url, category["color"])
            if cat_id:
                lines.append(f"X-NAVER-CATEGORY-ID:{cat_id}")
        lines += valarm_lines(alarms or [])
        lines += ["END:VEVENT", "END:VCALENDAR"]
        self._put(url, "\r\n".join(fold(ln) for ln in lines) + "\r\n", create=True)
        raw, _ = self._get(url)
        self._save([self._row(cal_url, url, self._etag(url), raw)])
        return url

    # ---------- 반복 일정의 한 회차만 고치기 (옮기기 등) ----------
    @staticmethod
    def _vevent_spans(lines):
        """맨 위 VEVENT 블록들의 (BEGIN 줄, END 줄) 위치."""
        out, i = [], 0
        while i < len(lines):
            if lines[i] == "BEGIN:VEVENT":
                j = lines.index("END:VEVENT", i)
                out.append((i, j))
                i = j
            i += 1
        return out

    @staticmethod
    def _top_props(block):
        """블록 안 VEVENT 바로 아래 속성 줄들 (VALARM 안은 빼고)."""
        out, depth = [], 0
        for ln in block[1:-1]:
            if ln.startswith("BEGIN:"):
                depth += 1
            elif ln.startswith("END:"):
                depth -= 1
            elif depth == 0:
                out.append(ln)
        return out

    @staticmethod
    def _line_instant(line):
        """DTSTART·RECURRENCE-ID 같은 날짜 줄의 순간 (UTC datetime, 종일이면 date)."""
        cut = re.search(r"[;:]", line)
        if not cut:
            return None
        try:
            cal = Calendar.from_ical("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART" + line[cut.start():]
                                     + "\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
            v = next(iter(cal.walk("VEVENT"))).get("DTSTART").dt
        except Exception:
            return None
        return to_dt(v).astimezone(timezone.utc) if isinstance(v, datetime) else v

    @classmethod
    def _is_occ(cls, line, occ: datetime) -> bool:
        v = cls._line_instant(line)
        if isinstance(v, datetime):
            return v == occ
        return v is not None and v == occ.astimezone(KST).date()

    @staticmethod
    def _occ_line(name: str, dts_line: str, occ: datetime) -> str:
        """원본 DTSTART 와 같은 꼴로 그 회차 시각을 적은 줄 (EXDATE·RECURRENCE-ID)."""
        params, val = dts_line.split(":", 1)
        if "VALUE=DATE" in params.upper() and "T" not in val:
            return f"{name};VALUE=DATE:{occ.astimezone(KST):%Y%m%d}"
        if val.endswith("Z"):
            return f"{name}:{occ:%Y%m%dT%H%M%SZ}"
        tz = re.search(r"TZID=([^;:]+)", params)
        zone = ZoneInfo(tz.group(1)) if tz else KST
        return f"{name};TZID={tz.group(1) if tz else 'Asia/Seoul'}:{occ.astimezone(zone):%Y%m%dT%H%M%S}"

    @staticmethod
    def _set_props(block, new_props: dict, alarms=None):
        """블록의 속성을 바꾼다 (None 이면 지움). alarms 가 있으면 VALARM 을 통째로 바꾼다."""
        out, depth, placed, in_alarm = [], 0, set(), False
        for k, ln in enumerate(block):
            if 0 < k < len(block) - 1:
                if ln == "BEGIN:VALARM" and depth == 0 and alarms is not None:
                    in_alarm = True
                if in_alarm:
                    if ln == "END:VALARM":
                        in_alarm = False
                    continue
                if ln.startswith("BEGIN:"):
                    depth += 1
                elif ln.startswith("END:"):
                    depth -= 1
                elif depth == 0:
                    name = re.split(r"[;:]", ln, maxsplit=1)[0].upper()
                    if name in new_props:
                        if name not in placed:
                            out += new_props[name] or []
                            placed.add(name)
                        continue
            out.append(ln)
        missing = [x for n, v in new_props.items() if n not in placed for x in (v or [])]
        at = next((k for k, ln in enumerate(out) if k > 0 and ln.startswith("BEGIN:")), len(out) - 1)
        out[at:at] = missing
        if alarms is not None:
            out[-1:-1] = valarm_lines(alarms)
        return out

    def update_occurrence(self, href: str, occ_utc: str, changes: dict):
        """반복 일정의 한 회차만 고친다. 원본(반복 전체)은 그대로 두고, 그 회차를 따로 고친 블록
        (RECURRENCE-ID) 으로 둔다. 이미 따로 고친 회차면 그 블록을 고친다."""
        raw, cal_url = self._fresh_single(href, series=True)
        occ = datetime.strptime(occ_utc, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        lines = unfold(raw).splitlines()
        spans = self._vevent_spans(lines)
        master = exc = None
        for i, j in spans:
            props = self._top_props(lines[i:j + 1])
            rid = next((x for x in props if x.startswith("RECURRENCE-ID")), None)
            if rid is None:
                master = master or (i, j)
            elif exc is None:
                dts = next((x for x in props if re.match(r"^DTSTART[;:]", x)), "")
                if self._is_occ(rid, occ) or (dts and self._is_occ(dts, occ)):
                    exc = (i, j)
        if master is None:
            raise ValueError("반복 일정의 원본을 찾지 못했습니다.")
        new_props: dict[str, list[str] | None] = {}
        if "title" in changes:
            new_props["SUMMARY"] = [f"SUMMARY:{ical_escape(changes['title'])}"]
        if "location" in changes:
            new_props["LOCATION"] = [f"LOCATION:{ical_escape(changes['location'])}"] if changes["location"] else None
        if "memo" in changes:
            new_props["DESCRIPTION"] = [f"DESCRIPTION:{ical_escape(changes['memo'])}"] if changes["memo"] else None
        if "start" in changes:
            s, e, all_day = changes["start"], changes["end"], changes["allDay"]
            new_props["DTSTART"] = [dt_line("DTSTART", s, all_day)]
            new_props["DTEND"] = [dt_line("DTEND", e, all_day)]
            new_props["DURATION"] = None
        alarms = changes.get("alarms")
        if exc is not None:
            i, j = exc
            block = self._set_props(lines[i:j + 1], new_props, alarms)
            out = lines[:i] + block + lines[j + 1:]
        else:
            if "start" not in changes:
                raise ValueError("옮길 날짜가 없습니다.")
            i, j = master
            mprops = self._top_props(lines[i:j + 1])
            dts = next(x for x in mprops if re.match(r"^DTSTART[;:]", x))
            # 원본을 본떠 그 회차 블록을 만든다: 반복 규칙·빠진 날짜는 빼고, 어느 회차인지(RECURRENCE-ID) 적는다
            drop = {n: None for n in ("RRULE", "RDATE", "EXDATE", "EXRULE", "CREATED", "LAST-MODIFIED", "SEQUENCE")}
            block = self._set_props(lines[i:j + 1], {**drop, **new_props, "RECURRENCE-ID": [self._occ_line("RECURRENCE-ID", dts, occ)]}, alarms)
            out = lines[:j + 1] + block + lines[j + 1:]
        new = "\r\n".join(fold(ln) for ln in out) + "\r\n"
        self._put(href, new)
        raw2, _ = self._get(href)
        # 네이버가 받은 결과 확인: 원본의 반복 규칙과 이 회차 블록이 그대로 있어야 한다
        after = {prop_key(ln) for ln in unfold(raw2).splitlines()}
        want = [ln for ln in unfold(new).splitlines() if re.match(r"^(RRULE|RECURRENCE-ID|DTSTART)[;:]", ln)]
        lost = [ln for ln in want if prop_key(ln) not in after]
        if lost:
            self._put(href, raw)  # 되돌리기
            raw2, _ = self._get(href)
            self._save([self._row(cal_url, href, self._etag(href), raw2)])
            raise RuntimeError("네이버가 이 날짜만 바꾸기를 받지 않아 원래대로 되돌렸습니다: " + lost[0][:60])
        self._save([self._row(cal_url, href, self._etag(href), raw2)])

    def delete(self, ref: str, scope: str = "this") -> dict:
        """사용자가 확인한 삭제. 지우기 직전 원문을 돌려줘서 서버가 백업해 두고 되돌릴 수 있게 한다.
        ref = href 또는 href|회차시작(UTC). 반복 일정은 scope='this'(이 날짜만, EXDATE) 또는 'all'(반복 전체)."""
        href, _, occ = ref.partition("|")
        row = self.store.q("SELECT uid, recurring, cal_url FROM naver_event WHERE href=?", (href,))
        if not row:
            raise ValueError("캐시에 없는 일정입니다. 동기화 후 다시 시도하세요.")
        raw, _ = self._get(href)
        if f"UID:{row[0]['uid']}" not in unfold(raw):
            raise ValueError("일정 식별자가 캐시와 달라 중단했습니다.")
        cal_url = row[0]["cal_url"]
        if row[0]["recurring"] and scope == "this":
            if not occ:
                raise ValueError("어느 날짜의 일정인지 알 수 없습니다.")
            self._exclude(href, raw, occ)
            raw2, _ = self._get(href)
            self._save([self._row(cal_url, href, self._etag(href), raw2)])
            return {"href": href, "cal_url": cal_url, "raw": raw, "mode": "replace"}
        r = self.s.delete(href, timeout=60)
        r.raise_for_status()
        self.store.x("DELETE FROM naver_event WHERE href=?", (href,))
        return {"href": href, "cal_url": cal_url, "raw": raw, "mode": "create"}

    def _exclude(self, href: str, raw: str, occ_utc: str):
        """반복 일정에서 한 회차만 빼기: 원본(마스터)에 EXDATE 를 더하고, 그 회차를 따로 고친 블록이 있으면 뺀다."""
        occ = datetime.strptime(occ_utc, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        lines = unfold(raw).splitlines()
        # 따로 옮겨 둔 회차면 지금 시각이 아니라 원래 회차(RECURRENCE-ID)를 뺀다
        for i, j in self._vevent_spans(lines):
            props = self._top_props(lines[i:j + 1])
            rid = next((x for x in props if x.startswith("RECURRENCE-ID")), None)
            dts = next((x for x in props if re.match(r"^DTSTART[;:]", x)), None)
            if rid and dts and self._is_occ(dts, occ) and not self._is_occ(rid, occ):
                v = self._line_instant(rid)
                if v is not None:
                    occ = v if isinstance(v, datetime) else datetime.combine(v, dtime(), KST).astimezone(timezone.utc)
                break
        out, block, in_ev = [], [], False
        master_done = False
        for ln in lines:
            if ln == "BEGIN:VEVENT":
                in_ev, block = True, [ln]
                continue
            if in_ev:
                block.append(ln)
                if ln == "END:VEVENT":
                    in_ev = False
                    rid = next((x for x in block if x.startswith("RECURRENCE-ID")), None)
                    if rid:
                        if self._same_instant(rid, occ):
                            continue  # 이 회차를 따로 고친 블록은 버린다
                        out += block
                        continue
                    dts = next(x for x in block if re.match(r"^DTSTART[;:]", x))
                    params, val = dts.split(":", 1)[0], dts.split(":", 1)[1]
                    if "VALUE=DATE" in params.upper() and "T" not in val:
                        ex = f"EXDATE;VALUE=DATE:{occ.astimezone(KST):%Y%m%d}"
                    elif val.endswith("Z"):
                        ex = f"EXDATE:{occ:%Y%m%dT%H%M%SZ}"
                    else:
                        tz = re.search(r"TZID=([^;:]+)", params)
                        zone = ZoneInfo(tz.group(1)) if tz else KST
                        ex = f"EXDATE;TZID={tz.group(1) if tz else 'Asia/Seoul'}:{occ.astimezone(zone):%Y%m%dT%H%M%S}"
                    block.insert(block.index(dts) + 1, ex)
                    master_done = True
                    out += block
                continue
            out.append(ln)
        if not master_done:
            raise ValueError("반복 일정의 원본을 찾지 못했습니다.")
        self._put(href, "\r\n".join(fold(x) for x in out) + "\r\n")

    @staticmethod
    def _same_instant(rid_line: str, occ: datetime) -> bool:
        try:
            cal = Calendar.from_ical("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n" + rid_line + "\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
            v = next(iter(cal.walk("VEVENT"))).get("RECURRENCE-ID").dt
            return to_dt(v).astimezone(timezone.utc) == occ or (not isinstance(v, datetime) and v == occ.astimezone(KST).date())
        except Exception:
            return False

    def move(self, href: str, target_cal: str) -> dict:
        """다른 네이버 캘린더로 옮긴다. 원문(알림·첨부·완료 표시 포함)을 그대로 새 캘린더에 올리고,
        올라간 것을 확인한 뒤에만 원래 것을 지운다. 범주 ID 는 캘린더마다 달라서 뺀다(색 번호는 유지)."""
        if target_cal not in {c["url"] for c in self.calendars()}:
            raise ValueError("알 수 없는 네이버 캘린더입니다.")
        row = self.store.q("SELECT uid, cal_url FROM naver_event WHERE href=?", (href,))
        if not row:
            raise ValueError("캐시에 없는 일정입니다. 동기화 후 다시 시도하세요.")
        raw, _ = self._get(href)
        uid = row[0]["uid"]
        if f"UID:{uid}" not in unfold(raw):
            raise ValueError("일정 식별자가 캐시와 달라 중단했습니다.")
        if row[0]["cal_url"] == target_cal:
            return {"href": href, "cal_url": target_cal, "raw": raw, "mode": "none"}
        body = "\r\n".join(fold(ln) for ln in unfold(raw).splitlines() if not ln.startswith("X-NAVER-CATEGORY-ID")) + "\r\n"
        new_href = target_cal.rstrip("/") + "/" + href.rsplit("/", 1)[1]
        self._put(new_href, body, create=True)
        check, _ = self._get(new_href)
        if f"UID:{uid}" not in unfold(check):
            raise RuntimeError("새 캘린더에 올라가지 않아 원래 일정은 그대로 두었습니다.")
        r = self.s.delete(href, timeout=60)
        r.raise_for_status()
        self.store.x("DELETE FROM naver_event WHERE href=?", (href,))
        self._save([self._row(target_cal, new_href, self._etag(new_href), check)])
        return {"href": href, "cal_url": row[0]["cal_url"], "raw": raw, "mode": "create", "new_href": new_href}

    def restore(self, backup: dict):
        """삭제 되돌리기: 같은 주소에 지우기 전 원문을 다시 올린다."""
        self._put(backup["href"], backup["raw"], create=backup.get("mode", "create") == "create")
        raw, _ = self._get(backup["href"])
        self._save([self._row(backup["cal_url"], backup["href"], self._etag(backup["href"]), raw)])

    def attachment(self, href: str, index: int):
        """첨부 파일 하나를 (이름, 형식, 바이트 또는 URL) 로 돌려준다. 원문 줄을 직접 읽는다."""
        row = self.store.q("SELECT raw FROM naver_event WHERE href=?", (href,))
        if not row:
            raise ValueError("일정을 찾을 수 없습니다.")
        att_lines = [ln for ln in unfold(row[0]["raw"]).splitlines() if re.match(r"^ATTACH[;:]", ln, re.I)]
        ln = att_lines[index]
        _, value = prop_key(ln)
        head = ln[: len(ln) - len(value) - 1]
        m = re.search(r'X-NAVER-FNAME="?([^";:]*)"?', head)
        name = m.group(1) if m else f"file{index}"
        if re.search(r"VALUE=BINARY", head, re.I):
            t = re.search(r"FMTTYPE=([^;:]+)", head)
            return name, (t.group(1) if t else "application/octet-stream"), base64.b64decode(value), None
        return name, None, None, value
