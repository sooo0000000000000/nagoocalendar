"""일정 알림 (프로그램이 맡는 경우): 때가 되면 띄우고, 같은 알림은 한 번만, 숨긴 캘린더도 알림, 완료 · 너무 늦은 것은 빼기, 10분 뒤 다시."""
import json
import time
from datetime import datetime, timedelta

import pytest

from app import alarms as A


def ev(eid, start, alarms=(0,), cal="c1", done=False, source="naver"):
    return {"id": eid, "source": source, "calendarId": cal, "calendarName": "시험", "title": eid, "start": start.isoformat(),
            "end": (start + timedelta(hours=1)).isoformat(), "allDay": False, "done": done, "alarms": list(alarms), "color": "#123456"}


@pytest.fixture()
def center(tmp_path):
    (tmp_path / "settings.json").write_text(json.dumps({"notifyNaver": True, "notifyGoogle": False, "hiddenCals": ["naver|숨김"]}), encoding="utf-8")
    box = {"events": []}
    c = A.AlarmCenter(tmp_path, lambda want, s, e: [x for x in box["events"] if x["source"] in want], tmp_path / "settings.json")
    fired = []
    c.on_new = lambda n: fired.append(n)
    return c, box, fired


def test_fires_once_and_filters(center):
    c, box, fired = center
    now = datetime.now(A.KST)
    box["events"] = [
        ev("지금", now - timedelta(seconds=30)),                       # 30초 전에 시작 · 정시 알림 → 띄움
        ev("10분전알림", now + timedelta(minutes=10), alarms=(10,)),   # 10분 전 알림 → 지금 띄움
        ev("나중", now + timedelta(hours=2)),                          # 아직
        ev("숨김", now, cal="숨김"),                                   # 달력에서 숨긴 캘린더도 알린다
        ev("완료", now, done=True),                                    # 완료한 일정
        ev("너무늦음", now - timedelta(minutes=20)),                   # 15분 넘게 지남
        ev("구글", now, source="google"),                              # 구글 알림은 꺼 둠
    ]
    c.tick()
    assert sorted(a["title"] for a in c.queue()) == ["10분전알림", "숨김", "지금"]
    assert fired == [3]
    c.next_refresh = 0
    c.tick()                                                           # 같은 알림은 다시 띄우지 않는다
    assert len(c.queue()) == 3 and fired == [3]
    assert {a["when"] for a in c.queue()} == {"지금", "10분 전"}


def test_dismiss_and_snooze(center, monkeypatch):
    c, box, fired = center
    now = datetime.now(A.KST)
    box["events"] = [ev("회의", now), ev("보고", now)]
    c.tick()
    keys = [a["key"] for a in c.queue()]
    c.dismiss(keys[0])
    c.snooze(keys[1], 10)
    assert c.queue() == []
    later = time.time() + 11 * 60                                       # 10분 뒤
    monkeypatch.setattr(A.time, "time", lambda: later)
    c.tick()
    assert [a["title"] for a in c.queue()] == ["보고"] and c.queue()[0]["when"] == ""
    c.dismiss(None)                                                     # 모두 닫기
    assert c.queue() == []


def test_state_survives_restart(center, tmp_path):
    c, box, _ = center
    box["events"] = [ev("회의", datetime.now(A.KST))]
    c.tick()
    c2 = A.AlarmCenter(tmp_path, lambda want, s, e: box["events"], tmp_path / "settings.json")
    c2.on_new = lambda n: None
    c2.tick()                                                           # 다시 켜도 같은 알림을 또 넣지 않는다
    assert len(c2.queue()) == 1


def test_moved_event_uses_new_time(center):
    """일정 시각을 옮기면(poke) 예전 시각에 울리지 않고, 이미 뜬 예전 알림도 목록에서 빠진다."""
    c, box, fired = center
    now = datetime.now(A.KST)
    box["events"] = [ev("회의", now + timedelta(minutes=5))]
    c.tick()
    assert c.queue() == []
    box["events"] = [ev("회의", now - timedelta(seconds=10))]          # 예전 시각: 지금 울릴 때
    box["events"][0]["start"] = (now + timedelta(minutes=2)).isoformat()  # 사용자가 2분 뒤로 옮김
    c.poke()
    c.tick()
    assert c.queue() == [] and fired == []
    box["events"] = [ev("보고", now - timedelta(seconds=10))]
    c.poke(); c.tick()
    assert [a["title"] for a in c.queue()] == ["보고"]
    box["events"] = [ev("보고", now + timedelta(minutes=3))]           # 뜬 뒤에 옮김 → 예전 알림은 뺀다
    c.poke(); c.tick()
    assert c.queue() == []


def test_server_pokes_alarms_on_change(client, server):
    """일정 · 설정을 바꾸는 요청이 오면 서버가 알림 시각 목록을 곧바로 다시 만들게 한다."""
    server.alarms.next_refresh = 9e18
    client.post("/api/done", json={})
    assert server.alarms.next_refresh == 0
