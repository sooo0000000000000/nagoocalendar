"""할 일: 카드 만들기/옮기기 · 이전 버전 · 검색 · 달력용 날짜 · 첨부 파일 찾기 · 폴더 연결."""
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from app.kanban import Boards

KST = ZoneInfo("Asia/Seoul")


@pytest.fixture()
def boards(tmp_path, vault):
    return Boards(tmp_path / "data", vault / "할 일")


def test_board_and_cards(boards):
    k = boards.first()
    bd = k.board()
    assert [c["key"] for c in bd["columns"]] == ["1. 진행중", "2. 완료"]
    new_id = k.create("1. 진행중", "새 카드", content="내용")
    assert k.get(new_id)["body"].strip() == "내용"
    assert k.move(new_id, "2. 완료") == "2. 완료/새 카드.md"
    with pytest.raises(ValueError):
        k.create("1. 진행중", "나쁜/이름")


def test_rename_column(boards):
    k = boards.first()
    k.set_order("1. 진행중", ["1. 진행중/보고서 쓰기.md"])
    assert k.rename_column("1. 진행중", " 1. 하는 중 ") == "1. 하는 중"
    assert [c["key"] for c in k.board()["columns"]] == ["1. 하는 중", "2. 완료"]
    assert k.cfg["order"]["1. 하는 중"] == ["1. 하는 중/보고서 쓰기.md"]
    assert "초안" in k.get("1. 하는 중/보고서 쓰기.md")["body"]
    for old, new in [("1. 하는 중", "2. 완료"), ("1. 하는 중", "나쁜/이름"), ("", "x"), ("없는 열", "x"), ("../밖", "x")]:
        with pytest.raises(ValueError):
            k.rename_column(old, new)


def test_versions_and_restore(boards):
    k = boards.first()
    cid = "1. 진행중/보고서 쓰기.md"
    k.update(cid, content="---\n마감일: 2026-11-25\n---\n두 번째\n")
    k.update(cid, content="---\n마감일: 2026-11-25\n---\n세 번째\n")
    vers = k.versions(cid)
    assert len(vers) == 2 and "두 번째" in vers[0]["preview"]
    back = k.restore_version(cid, vers[1]["token"])          # 처음 내용으로
    assert "초안" in k.get(cid)["body"]
    assert back in [v["token"] for v in k.versions(cid)]       # 되돌리기 전 내용도 남는다


def test_search(boards):
    assert [x["title"] for x in boards.search("초안")] == ["보고서 쓰기"]
    assert boards.search("없는말") == []


def test_dated_cards_for_calendar(boards):
    ev = boards.dated(datetime(2026, 11, 1, tzinfo=KST), datetime(2026, 12, 1, tzinfo=KST))
    by = {e["title"]: e for e in ev}
    assert by["보고서 쓰기"]["start"] == "2026-11-25" and by["보고서 쓰기"]["source"] == "kanban"
    assert by["끝난 일"]["done"] is True                      # '완료' 열의 카드


def test_find_file_stays_in_vault(boards):
    k = boards.first()
    assert k.find_file("보고서 (최종).hwpx", "").name == "보고서 (최종).hwpx"
    with pytest.raises(ValueError):
        k.find_file("../../Windows/win.ini", "")


def test_add_folder_and_board_order(boards, tmp_path):
    k = boards.first()
    assert k.add_folder("1. 진행중", "하위") == "1. 진행중/하위"
    other = tmp_path / "회의록"
    other.mkdir()
    bid = boards.add("회의록", str(other), "memo")
    assert [b["view"] for b in boards.list()] == ["kanban", "memo"]
    assert boards.list()[1]["open"] == "page"                 # 메모 보기는 전체 페이지로
    boards.move(bid, 0)
    assert boards.list()[0]["id"] == bid


def test_backups_never_overwrite(boards, vault):
    """같은 순간에 여러 번 저장해도 백업이 서로 덮어쓰지 않는다."""
    k = boards.first()
    f = vault / "할 일" / "1. 진행중" / "보고서 쓰기.md"
    tokens = [k._backup(f, "update") for _ in range(30)]
    assert len(set(tokens)) == 30


def test_rename_prop_everywhere(boards):
    """속성 이름 바꾸기: 보드의 모든 메모에서 키만 바뀌고 값 · 순서 · 종류는 그대로. 같은 이름이 있으면 거절."""
    k = boards.first()
    a = k.create("1. 진행중", "가", props={"담당": "김철수", "상태": "대기"}, content="본문")
    b = k.create("2. 완료", "나", props={"담당": ["박영희"]})
    k.set_schema("담당", "multi")
    k.set_prop_order(["상태", "담당"])
    assert k.rename_prop("담당", "담당자") == 2
    assert k.get(a)["props"]["담당자"] == "김철수" and "담당" not in k.get(a)["props"]
    assert k.get(b)["props"]["담당자"] == ["박영희"]
    assert k.get(a)["body"].strip() == "본문"
    assert k.board()["schema"]["담당자"]["type"] == "multi" and k.cfg["propOrder"] == ["상태", "담당자"]
    with pytest.raises(ValueError):
        k.rename_prop("담당자", "상태")
    assert len(k.versions(a)) >= 1                                   # 바꾸기 전 원본이 남는다
