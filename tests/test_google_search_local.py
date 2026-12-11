"""일정 검색: 받아 둔 구글 일정 저장본에서 먼저 찾기."""
from datetime import datetime, timedelta

from app.google_cal import KST, Google
from app.store import Store

CAL = {"id": "c", "name": "회사", "color": "#111111", "writable": True, "defaultAlarms": []}


def _ev(i, title, day, memo=""):
    return {"id": i, "summary": title, "description": memo,
            "start": {"dateTime": f"{day}T10:00:00+09:00"}, "end": {"dateTime": f"{day}T11:00:00+09:00"}}


def _google(tmp_path):
    g = Google.__new__(Google)
    g.store = Store(tmp_path / "t.db")
    g._creds = object()
    g.feeds = type("F", (), {"search": lambda *a, **k: []})()
    g._event_colors = lambda: {}
    return g


def _range():
    now = datetime(2026, 12, 11, tzinfo=KST)
    return now - timedelta(days=730), now + timedelta(days=730)


def test_finds_in_saved_copies_newest_wins(tmp_path):
    g = _google(tmp_path)
    g._save_copy("a|b", [[CAL, _ev("e1", "예전 회의", "2026-12-01")], [CAL, _ev("e2", "점심", "2026-12-02")]])
    g._save_copy("c|d", [[CAL, _ev("e1", "주간 회의", "2026-12-01")]])   # 나중에 받은 같은 일정
    g.store.x("UPDATE google_cache SET ts = ts - 100 WHERE key='a|b'")
    g._save_copy("__calendars__", [CAL])                                 # 일정이 아닌 저장본은 건너뛴다
    s, e = _range()
    got = g.search_local("회의", {"title"}, s, e, None)
    assert [j["title"] for j in got] == ["주간 회의"]


def test_filters_fields_range_and_calendars(tmp_path):
    g = _google(tmp_path)
    g._save_copy("a|b", [[CAL, _ev("e1", "점심", "2026-12-01", memo="회의실 예약")],
                         [CAL, _ev("e2", "회의", "2020-01-01")]])
    s, e = _range()
    assert [j["id"] for j in g.search_local("회의", {"memo"}, s, e, None)] == ["google|c|e1"]
    assert g.search_local("회의", {"title"}, s, e, None) == []           # 2020년 일정은 기간 밖
    assert g.search_local("회의", {"memo"}, s, e, {"other"}) == []
