"""네이버 캘린더 CalDAV 탐색 (읽기 전용). 캘린더별 최근 수정 일정 10개 원문을 tools/probe_output.txt 에 저장.
네이버는 REPORT 에서 calendar-data 와 time-range 를 무시하므로 PROPFIND 로 목록을 받고 하나씩 GET 한다."""
import os
import caldav
from dotenv import load_dotenv
from lxml import etree

load_dotenv(".env")
c = caldav.DAVClient(url="https://caldav.calendar.naver.com/", username=os.getenv("NAVER_ID").strip(),
                     password=os.getenv("NAVER_APP_PASSWORD").strip(), timeout=60)
body = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>'
out = open("tools/probe_output.txt", "w", encoding="utf-8")
for cal in c.principal().calendars():
    name = cal.get_display_name()
    r = c.propfind(str(cal.url), body, depth=1)
    raw = r.raw if isinstance(r.raw, bytes) else r.raw.encode()
    t = etree.fromstring(raw)
    items = []
    for resp in t.iter("{DAV:}response"):
        href = resp.findtext("{DAV:}href")
        et = resp.findtext(".//{DAV:}getetag") or ""
        if href and href.endswith(".ics"):
            items.append((et.strip('"'), href))
    items.sort(reverse=True)
    out.write(f"\n{'=' * 70}\n[{name}] 총 {len(items)}개, 최근 10개\n")
    print(name, len(items), flush=True)
    for et, href in items[:10]:
        try:
            ev = caldav.Event(client=c, url=c.url.join(href), parent=cal)
            ev.load(only_if_unloaded=False)
            data = ev.data
        except Exception as e:
            data = f"(GET 실패: {type(e).__name__}: {e})"
        out.write(f"{'-' * 70}\netag {et}  {href}\n{data}\n")
        out.flush()
out.close()
