import pytest

from app.google_cal import Google


class _Events:
    def __init__(self):
        self.calls = []

    def patch(self, **kw):
        self.calls.append(kw)
        return type("R", (), {"execute": lambda s: {}})()


def _google():
    g = Google.__new__(Google)
    events = _Events()
    g.calendars = lambda: [{"id": "c", "writable": True}]
    g._service = lambda: type("S", (), {"events": lambda s: events})()
    g.invalidate = lambda: None
    return g, events


def test_set_color():
    g, ev = _google()
    g.update("c|e", {"color": "7"})
    assert [c["body"] for c in ev.calls] == [{"colorId": "7"}]


def test_clear_color_also_removes_label():
    g, ev = _google()
    g.update("c|e", {"color": None})
    assert ev.calls[0]["body"] == {"colorId": None}
    assert ev.calls[1]["body"] == {"eventLabelId": ""} and ev.calls[1]["eventLabelVersion"] == 1


def test_title_only_does_not_touch_color():
    g, ev = _google()
    g.update("c|e", {"title": "x"})
    assert [c["body"] for c in ev.calls] == [{"summary": "x"}]


def test_unknown_color():
    g, _ = _google()
    with pytest.raises(ValueError):
        g.update("c|e", {"color": "99"})


def test_event_json_color():
    g = Google.__new__(Google)
    cal = {"id": "c", "name": "n", "color": "#111111", "writable": True, "defaultAlarms": []}
    ev = {"id": "e", "start": {"date": "2026-12-09"}, "end": {"date": "2026-12-10"}, "colorId": "11"}
    j = g._ev_json(cal, ev, set())
    assert j["eventColor"] == "#d50000" and j["color"] == "#111111" and j["colorId"] == "11"
