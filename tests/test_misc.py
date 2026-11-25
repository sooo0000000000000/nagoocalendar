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
    g.calendars = lambda: [cal]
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
