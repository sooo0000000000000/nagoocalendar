"""일정 검색 창에서 할 일 캘린더를 골랐을 때."""


def test_search_with_kanban_calendar(client, server, monkeypatch):
    card = {"id": "kanban|b1|c1|마감일", "source": "kanban", "calendarId": "b1", "title": "보고서 마감",
            "memo": "", "location": "", "start": "2026-12-20", "end": "2026-12-21", "allDay": True}
    other = {**card, "id": "kanban|b2|c2|마감일", "calendarId": "b2"}
    monkeypatch.setattr(server.boards, "dated", lambda s, e: [card, other])
    r = client.get("/api/search", params={"q": "보고서", "fields": "title", "cals": "kanban|b1", "local": 1}).json()
    assert [j["id"] for j in r["events"]] == [card["id"]]
    r = client.get("/api/search", params={"q": "없는말", "fields": "title", "cals": "kanban|b1"}).json()
    assert r["events"] == []
    r = client.get("/api/search", params={"q": "보고서", "fields": "title"}).json()   # Ctrl+K: 할 일은 따로 찾는다
    assert all(j["source"] != "kanban" for j in r["events"])
