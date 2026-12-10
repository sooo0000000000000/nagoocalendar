"""구글 개별 일정 색상과 오프라인 저장본 회귀 검사."""
from unittest.mock import Mock

import pytest

from app.google_cal import Google
from app.store import Store


@pytest.fixture
def google(tmp_path):
    g = Google(tmp_path, Store(tmp_path / "test.db"))
    service = Mock()
    service.colors.return_value.get.return_value.execute.return_value = {
        "event": {"11": {"background": "#dc2127"}},
        "calendar": {"11": {"background": "#abcdef"}},
    }
    g._service = Mock(return_value=service)
    return g


def event(google, color_id=None):
    cal = {"id": "work", "name": "업무", "color": "#123456", "defaultAlarms": [], "writable": True}
    ev = {"id": "meeting", "start": {"date": "2026-12-08"}, "end": {"date": "2026-12-09"}}
    if color_id is not None:
        ev["colorId"] = color_id
    return google._ev_json(cal, ev, set())


def test_event_color_matches_upstream_palette_without_network(google):
    for _ in range(3):
        result = event(google, "11")
        assert result["eventColor"] == "#d50000"
        assert result["color"] == "#123456"
        assert result["colorId"] == "11"
        assert result["category"] is None  # 네이버 범주와 분리
    google._service.assert_not_called()


@pytest.mark.parametrize("color_id", [None, "0", "unknown"])
def test_default_or_unknown_color_falls_back_to_calendar(google, color_id):
    result = event(google, color_id)
    assert result["color"] == "#123456"
    assert result["eventColor"] is None


def test_offline_palette_survives_restart(google):
    assert google._event_colors()["11"] == "#dc2127"
    google._colors_cache = (0, {})
    google._service.side_effect = OSError("offline")
    assert google._event_colors()["11"] == "#dc2127"
    assert event(google, "11")["eventColor"] == "#d50000"


def test_palette_failure_does_not_hide_events_or_retry_per_event(google):
    google._service.side_effect = OSError("offline")
    for _ in range(3):
        assert event(google, "unknown")["color"] == "#123456"
    google._service.assert_called_once()
