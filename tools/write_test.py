"""네이버 CalDAV 쓰기 테스트. 이 스크립트가 직접 만든 테스트 일정에만 작업한다.

    python tools/write_test.py create     # 테스트 일정 생성 (state 파일에 주소 기록)
    python tools/write_test.py done       # 테스트 일정 완료 체크
    python tools/write_test.py undone     # 테스트 일정 완료 해제
    python tools/write_test.py show       # 테스트 일정 원문 출력
    python tools/write_test.py delete     # 테스트 일정 삭제 (state 파일에 기록된 주소만)
"""
import json
import os
import sys
import uuid
from pathlib import Path

import caldav
import niquests
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")
USER = os.getenv("NAVER_ID").strip()
PW = os.getenv("NAVER_APP_PASSWORD").strip()
BASE = "https://caldav.calendar.naver.com"
STATE = ROOT / "tools" / "write_test_state.json"
TEST_TITLE = "[테스트] 대시보드 연동"

s = niquests.Session()
s.auth = (USER, PW)


def get(url):
    r = s.get(url, timeout=60)
    r.raise_for_status()
    return r.text, r.headers.get("ETag")


def put(url, text, etag=None, create=False):
    h = {"Content-Type": "text/calendar; charset=utf-8"}
    if create:
        h["If-None-Match"] = "*"
    elif etag:
        h["If-Match"] = etag
    r = s.put(url, data=text.encode("utf-8"), headers=h, timeout=60)
    print("PUT", r.status_code)
    r.raise_for_status()


def load_state():
    st = json.loads(STATE.read_text(encoding="utf-8"))
    return st["url"], st["uid"]


def check_is_test(text, uid):
    # 안전장치: 우리가 만든 테스트 일정이 아니면 절대 건드리지 않는다
    if f"UID:{uid}" not in text or TEST_TITLE not in text:
        sys.exit("테스트 일정이 아닙니다. 중단합니다.")


def set_completed(text, on):
    lines = [l for l in text.splitlines() if not l.startswith("X-NAVER-COMPLETED")]
    if on:
        i = lines.index("END:VEVENT")
        lines.insert(i, "X-NAVER-COMPLETED:TRUE")
    return "\r\n".join(lines) + "\r\n"


cmd = sys.argv[1]
if cmd == "create":
    c = caldav.DAVClient(url=BASE + "/", username=USER, password=PW, timeout=60)
    cal = next(x for x in c.principal().calendars() if x.get_display_name() == "내 캘린더")
    uid = f"{uuid.uuid4()}@calendar-dashboard"
    url = str(cal.url).rstrip("/") + f"/{uid}.ics"
    ics = "\r\n".join([
        "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//calendar-dashboard//KO",
        "BEGIN:VEVENT", f"UID:{uid}", "DTSTAMP:20261120T000000Z",
        "DTSTART;TZID=Asia/Seoul:20261120T230000", "DTEND;TZID=Asia/Seoul:20261120T233000",
        f"SUMMARY:{TEST_TITLE}", "END:VEVENT", "END:VCALENDAR", ""])
    put(url, ics, create=True)
    STATE.write_text(json.dumps({"url": url, "uid": uid}), encoding="utf-8")
    print("생성됨:", url)
elif cmd in ("done", "undone", "show", "delete"):
    url, uid = load_state()
    text, etag = get(url)
    check_is_test(text, uid)
    if cmd == "show":
        print(text)
    elif cmd == "delete":
        r = s.delete(url, headers={"If-Match": etag} if etag else {}, timeout=60)
        print("DELETE", r.status_code)
        r.raise_for_status()
        STATE.unlink()
    else:
        put(url, set_completed(text, cmd == "done"), etag)
        after, _ = get(url)
        print("완료 줄 있음:", "X-NAVER-COMPLETED:TRUE" in after)
