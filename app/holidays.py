"""대한민국 공휴일.

출처 1 (기본, 키 불필요): 구글 공개 '대한민국의 휴일' 캘린더 ICS.
  DESCRIPTION 첫 줄이 '공휴일'이면 쉬는 날, '기념일'이면 쉬지 않는 날. 대체공휴일·선거일·임시공휴일 포함.
출처 2 (선택, 공식): 한국천문연구원 특일정보 API (공공데이터포털). .env 에 DATA_GO_KR_KEY 가 있으면 함께 사용.
  임시공휴일이 관보에 고시되면 가장 먼저 반영되는 곳이라, 두 출처를 합쳐 하나라도 공휴일이면 공휴일로 본다.
6시간마다 새로 받고, 받은 결과는 data/holidays.json 에 저장해 오프라인에서도 쓴다.
"""
import json
import threading
import time
from datetime import date, datetime
from pathlib import Path

import niquests
from icalendar import Calendar

GOOGLE_ICS = ("https://calendar.google.com/calendar/ical/"
              "ko.south_korea%23holiday%40group.v.calendar.google.com/public/basic.ics")
KASI = "https://apis.data.go.kr/B090041/openapi/service/SpcdeInfoService/getRestDeInfo"
REFRESH_SEC = 6 * 3600


class Holidays:
    def __init__(self, cache: Path, api_key: str | None):
        self.cache = cache
        self.key = (api_key or "").strip()
        self.days: dict[str, dict] = {}   # 'YYYY-MM-DD' -> {name, off, source}
        self.status = {"last": None, "error": None, "sources": []}
        self._lock = threading.Lock()
        if cache.exists():
            try:
                self.days = json.loads(cache.read_text(encoding="utf-8"))
            except Exception:
                pass

    def _google(self) -> dict:
        r = niquests.get(GOOGLE_ICS, timeout=30)
        r.raise_for_status()
        out = {}
        for ev in Calendar.from_ical(r.content).walk("VEVENT"):
            d = ev.get("DTSTART").dt
            d = d.date() if isinstance(d, datetime) else d
            kind = str(ev.get("DESCRIPTION", "")).strip().splitlines()[0] if ev.get("DESCRIPTION") else ""
            name = str(ev.get("SUMMARY", "")).replace("쉬는 날 ", "대체공휴일 ") if kind == "공휴일" else str(ev.get("SUMMARY", ""))
            prev = out.get(d.isoformat())
            off = kind == "공휴일"
            if prev:  # 같은 날 두 개면 이름을 합치고, 하나라도 쉬는 날이면 쉬는 날
                name = prev["name"] + " · " + name
                off = off or prev["off"]
            out[d.isoformat()] = {"name": name, "off": off, "source": "google"}
        return out

    def _kasi(self) -> dict:
        out = {}
        this = date.today().year
        for y in (this - 1, this, this + 1):
            r = niquests.get(KASI, params={"serviceKey": self.key, "solYear": y, "numOfRows": 100, "_type": "json"},
                             timeout=30)
            r.raise_for_status()
            items = (((r.json().get("response") or {}).get("body") or {}).get("items") or {})
            items = items.get("item", []) if isinstance(items, dict) else []
            if isinstance(items, dict):
                items = [items]
            for it in items:
                s = str(it["locdate"])
                out[f"{s[:4]}-{s[4:6]}-{s[6:]}"] = {"name": it["dateName"], "off": it.get("isHoliday") == "Y",
                                                    "source": "kasi"}
        return out

    def refresh(self):
        merged, sources, errors = {}, [], []
        try:
            merged.update(self._google()); sources.append("google")
        except Exception as e:
            errors.append(f"구글 휴일: {type(e).__name__}: {e}")
        if self.key:
            try:
                for d, v in self._kasi().items():
                    g = merged.get(d)
                    if v["off"] or not g:  # 공식 출처의 공휴일(임시공휴일 포함)이 우선
                        merged[d] = v
                sources.append("kasi")
            except Exception as e:
                errors.append(f"천문연 특일정보: {type(e).__name__}: {e}")
        with self._lock:
            if merged:
                self.days = merged
                self.cache.parent.mkdir(parents=True, exist_ok=True)
                self.cache.write_text(json.dumps(merged, ensure_ascii=False), encoding="utf-8")
            self.status.update(last=datetime.now().isoformat(timespec="seconds"),
                               error=" / ".join(errors) or None, sources=sources)

    def loop(self):
        while True:
            self.refresh()
            time.sleep(REFRESH_SEC)

    def between(self, start: str, end: str):
        with self._lock:
            return [{"date": d, **v} for d, v in sorted(self.days.items()) if start <= d < end]
