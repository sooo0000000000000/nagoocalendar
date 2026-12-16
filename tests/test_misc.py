"""단축키 해석 · 네이버 완료 표시(막히면 대시보드에만) · 구글 저장본 · 기록 파일 넘기기."""
import logging

import pytest

from app.hotkey import parse


@pytest.mark.parametrize("keys,ok", [("Ctrl+Alt+C", True), ("Win+Shift+K", True), ("F9", True),
                                      ("Shift+A", False), ("A", False), ("Ctrl+Alt", False), ("Ctrl+Alt+?", False)])
def test_hotkey_parse(keys, ok):
    if ok:
        assert parse(keys)[1]
    else:
        with pytest.raises(ValueError):
            parse(keys)


def test_naver_done_falls_back_to_local(tmp_path):
    import niquests
    from app.naver import Naver
    from app.store import Store
    n = Naver.__new__(Naver)
    n.store = Store(tmp_path / "t.db")

    class R:
        status_code = 403

    def forbidden(href, done):
        e = niquests.exceptions.HTTPError("403")
        e.response = R()
        raise e
    n._set_done_remote = forbidden
    assert n.set_done("/a.ics", True) == "local"
    assert [r["href"] for r in n.store.q("SELECT href FROM naver_done")] == ["/a.ics"]
    assert n.set_done("/a.ics", False) == "local"
    assert n.store.q("SELECT href FROM naver_done") == []


def test_google_offline_copy(tmp_path):
    from datetime import datetime
    from zoneinfo import ZoneInfo
    from app.google_cal import Google
    from app.store import Store
    g = Google.__new__(Google)
    g.store, g._creds, g._cals_cache, g._cache = Store(tmp_path / "t.db"), object(), (0, None), {}
    cal = {"id": "c1", "name": "시험", "color": "#123456", "writable": True, "defaultAlarms": []}
    g._api_calendars = lambda: [cal]
    g.feeds = type("F", (), {"events": lambda *a, **k: []})()
    item = {"id": "e1", "summary": "회의", "start": {"date": "2026-11-20"}, "end": {"date": "2026-11-21"}}
    g._list = lambda c, **kw: iter([item])
    a = datetime(2026, 11, 1, tzinfo=ZoneInfo("Asia/Seoul")); b = datetime(2026, 12, 1, tzinfo=ZoneInfo("Asia/Seoul"))
    online = g.events(a, b, fresh=True)
    assert g.offline is None and [e["title"] for e in online] == ["회의"]

    def boom(*a, **k):
        raise OSError("인터넷 끊김")
    g._list = boom
    offline = g.events(a, b, fresh=True)
    assert [e["title"] for e in offline] == ["회의"] and g.offline


def test_log_rotation(tmp_path):
    from logging.handlers import RotatingFileHandler
    from app.logs import setup
    root = logging.getLogger()
    for h in [h for h in root.handlers if isinstance(h, RotatingFileHandler)]:
        root.removeHandler(h)
    setup(tmp_path / "server.log")
    for _ in range(25000):
        logging.getLogger("t").info("x" * 60)
    assert "server.log.1" in {p.name for p in tmp_path.iterdir()}
    assert all(p.stat().st_size <= 1_100_000 for p in tmp_path.iterdir())
    for h in [h for h in root.handlers if isinstance(h, RotatingFileHandler)]:
        root.removeHandler(h)
        h.close()


def test_recurring_done_this_and_all(tmp_path):
    """반복 일정 완료: '이 날짜만' / '반복 전체', 전체 완료 중 한 회차만 해제."""
    from app.store import Store, series_done, set_series_done
    st = Store(tmp_path / "c.db")
    T, C = "naver_done", "href"
    done = lambda: {r[0] for r in st.q(f"SELECT {C} FROM {T}")}
    a, b = "/r.ics|2026-11-25T00:00:00Z", "/r.ics|2026-11-26T00:00:00Z"
    set_series_done(st, T, C, a, "/r.ics", True, "this")
    assert series_done(done(), a, "/r.ics") and not series_done(done(), b, "/r.ics")
    set_series_done(st, T, C, a, "/r.ics", True, "all")
    assert series_done(done(), a, "/r.ics") and series_done(done(), b, "/r.ics")
    set_series_done(st, T, C, b, "/r.ics", False, "this")
    assert series_done(done(), a, "/r.ics") and not series_done(done(), b, "/r.ics")
    set_series_done(st, T, C, a, "/r.ics", False, "all")
    assert done() == set()


def test_naver_moved_occurrence_with_exdate_is_shown():
    """네이버는 옮긴 회차의 원래 날짜를 EXDATE 에도 적는다: 옮긴 날에는 보이고, 지운 회차는 안 보인다."""
    from datetime import datetime

    from app.naver import KST, Naver
    raw = ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:u2@x\r\n"
           "DTSTART;TZID=Asia/Seoul:20261021T093000\r\nDTEND;TZID=Asia/Seoul:20261021T103000\r\n"
           "RRULE:FREQ=MONTHLY;COUNT=4;BYDAY=3WE\r\n"
           "EXDATE;TZID=Asia/Seoul:20261118T093000\r\nEXDATE;TZID=Asia/Seoul:20261216T093000\r\n"
           "SUMMARY:월간\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:u2@x\r\n"
           "RECURRENCE-ID;TZID=Asia/Seoul:20261216T093000\r\n"
           "DTSTART;TZID=Asia/Seoul:20261224T093000\r\nDTEND;TZID=Asia/Seoul:20261224T103000\r\n"
           "SUMMARY:월간\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
    n = Naver.__new__(Naver)
    n._parsed = {}
    n.calendars = lambda: []
    n.store = type("S", (), {"q": lambda self, sql, args=(): [] if "naver_done" in sql else
                             [{"href": "/r.ics", "cal_url": "/cal/", "etag": "e", "raw": raw, "recurring": 1}]})()
    got = n.events(datetime(2026, 10, 1, tzinfo=KST), datetime(2027, 2, 1, tzinfo=KST))
    assert sorted(e["start"][:10] for e in got) == ["2026-10-21", "2026-12-24", "2027-01-20"]


def test_naver_move_one_occurrence():
    """반복 일정 '이 날짜만' 옮기기: 원본 규칙은 그대로, 그 회차만 RECURRENCE-ID 블록으로. 다시 옮기기 · 지우기도."""
    from datetime import datetime, timezone

    import recurring_ical_events
    from icalendar import Calendar

    from app.naver import KST, Naver
    raw = ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:u1@x\r\nDTSTAMP:20261101T000000Z\r\n"
           "DTSTART;TZID=Asia/Seoul:20261102T090000\r\nDTEND;TZID=Asia/Seoul:20261102T100000\r\n"
           "RRULE:FREQ=WEEKLY;COUNT=4\r\nSUMMARY:주간 회의\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\n"
           "DESCRIPTION:알림\r\nTRIGGER:-PT10M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
    box = {"raw": raw}
    n = Naver.__new__(Naver)
    n._fresh_single = lambda href, series=False: (box["raw"], "/cal/")
    n._get = lambda href: (box["raw"], "e")
    n._put = lambda href, text, **k: box.__setitem__("raw", text)
    n._etag = lambda href: "e"
    n._row = lambda *a: None
    n._save = lambda rows: None

    def starts():
        cal = Calendar.from_ical(box["raw"])
        evs = recurring_ical_events.of(cal).between(datetime(2026, 11, 1, tzinfo=KST), datetime(2026, 12, 31, tzinfo=KST))
        return sorted((e.get("DTSTART").dt.astimezone(KST).strftime("%m-%d %H:%M"), str(e.get("SUMMARY"))) for e in evs)

    k = lambda *a: datetime(*a, tzinfo=KST)
    # 11/9 회차만 11/11 14시로
    n.update_occurrence("/r.ics", "2026-11-09T00:00:00Z", {"start": k(2026, 11, 11, 14), "end": k(2026, 11, 11, 15), "allDay": False})
    assert starts() == [("11-02 09:00", "주간 회의"), ("11-11 14:00", "주간 회의"), ("11-16 09:00", "주간 회의"), ("11-23 09:00", "주간 회의")]
    assert box["raw"].count("RRULE:") == 1 and "RECURRENCE-ID;TZID=Asia/Seoul:20261109T090000" in box["raw"]
    assert box["raw"].count("TRIGGER:-PT10M") == 2   # 알림도 그 회차에 같이
    # 옮긴 회차를 한 번 더 (지금 시각으로 찾는다) + 제목도 그 회차만
    n.update_occurrence("/r.ics", "2026-11-11T05:00:00Z", {"start": k(2026, 11, 12, 8), "end": k(2026, 11, 12, 9), "allDay": False, "title": "옮긴 회의"})
    assert starts()[1] == ("11-12 08:00", "옮긴 회의") and box["raw"].count("BEGIN:VEVENT") == 2
    # 옮긴 회차를 '이 날짜만 삭제'
    n._exclude("/r.ics", box["raw"], "2026-11-11T23:00:00Z")
    assert [s for s, _ in starts()] == ["11-02 09:00", "11-16 09:00", "11-23 09:00"]
    assert box["raw"].count("BEGIN:VEVENT") == 1


def test_rules_title_never_whole_text():
    """제미나이가 실패해도 여러 줄 안내문 전체가 제목이 되지 않는다 (네이버는 긴 제목을 507 로 거절)."""
    from datetime import date
    from app.ai_parse import parse_rules
    body = "폐기 예정이니 준비해 주세요.\n\n<기록물 폐기 알림>\n○ 일 시 : 2026. 12. 16. (수) 10:00 ~ 16:00\n" + "안내 " * 200
    assert parse_rules(body, date(2026, 12, 16))["title"] == "기록물 폐기 알림"
    assert len(parse_rules("12월 20일 회의 " + "가" * 600, date(2026, 12, 16))["title"]) <= 50
