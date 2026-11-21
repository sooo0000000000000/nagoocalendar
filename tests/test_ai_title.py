"""할 일 자동 제목: 파일 이름에 쓸 수 있게 다듬기 · 무료 한도 지키기 · 같은 내용은 한 번만 · 429면 쉬기."""
from app import ai_title as A


def test_clean_makes_safe_file_name():
    assert A.clean("11/21 14:30 김철수 통화: 예산") == "11 21 14시30분 김철수 통화 예산"
    assert A.clean("  ## 제목 \"따옴표\" ") == "제목 따옴표"
    assert len(A.clean("가" * 80)) == A.MAX_TITLE + 1


def test_first_line_skips_markdown_and_blank():
    assert A.first_line("\n\n- [ ] 보고서 제출하기\n둘째 줄") == "보고서 제출하기"
    assert A.first_line("# 회의 메모\n내용") == "회의 메모"


def make(tmp_path, monkeypatch, reply="김철수 통화 – 예산 조정"):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key")
    t = A.TitleAI(tmp_path)
    calls = []
    t._call = lambda m, text: calls.append(m) or reply
    return t, calls


LONG = "오늘 오후 2시 김철수 주무관과 통화. 내년 예산 조정 건 협의, 다음 주까지 자료 보내기로 함."


def test_uses_ai_once_per_content(tmp_path, monkeypatch):
    t, calls = make(tmp_path, monkeypatch)
    r = t.title(LONG)
    assert r == {"title": "김철수 통화 – 예산 조정", "person": "", "via": "gemini", "model": A.MODELS[0]}
    assert t.title(LONG)["via"] == "cache" and len(calls) == 1
    assert t.used_today() == 1


def test_short_text_skips_api(tmp_path, monkeypatch):
    t, calls = make(tmp_path, monkeypatch)
    assert t.title("우유 사기") == {"title": "우유 사기", "person": "", "via": "short"} and calls == []


def test_limits_fall_back_to_first_line(tmp_path, monkeypatch):
    t, calls = make(tmp_path, monkeypatch)
    for i in range(A.PER_MIN):
        assert t.title(f"{LONG} {i}")["via"] == "gemini"
    r = t.title(LONG + " 끝")                                 # 1분 한도
    assert r["via"] == "rules" and r["title"].startswith("오늘 오후 2시") and len(calls) == A.PER_MIN
    t.recent = []
    t.usage = {t._today(): A.PER_DAY}                           # 하루 한도
    assert t.title(LONG + " 하루")["via"] == "rules"


def test_rate_limited_rests(tmp_path, monkeypatch):
    t, _ = make(tmp_path, monkeypatch)

    def boom(m, text):
        raise A.RateLimited("429")
    t._call = boom
    assert t.title(LONG)["via"] == "rules"
    assert t.status()["resting"] > 0
    t._call = lambda m, text: "다시 됨"
    assert t.title(LONG + " 2")["via"] == "rules"             # 쉬는 동안은 부르지 않는다


def test_no_key(tmp_path, monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    t = A.TitleAI(tmp_path)
    r = t.title(LONG)
    assert r["via"] == "rules" and t.status()["hasKey"] is False


def test_date_and_time_are_dropped():
    assert A.drop_when("11-21 14시50분 김철수 주무관 통화 - 예산") == "김철수 주무관 통화 - 예산"
    assert A.drop_when("04-20 12시00분 디버그용 메모") == "디버그용 메모"
    assert A.drop_when("11월 21일(금) 오후 2시 박영희 팀장 면담") == "박영희 팀장 면담"
    assert A.drop_when("박영희 팀장 면담 11-21") == "박영희 팀장 면담"
    assert A.drop_when("2026년 예산 편성 회의") == "2026년 예산 편성 회의"     # 날짜가 아닌 숫자는 둔다
    assert A.drop_when("3시") == "3시"                                       # 다 지우면 빈 제목이라 그대로


def test_person_goes_apart(tmp_path, monkeypatch):
    t, _ = make(tmp_path, monkeypatch)
    t._call = lambda m, text: {"title": "김철수 주무관 통화 - 정보화 사업비 감액 요청", "person": "김철수 주무관"}
    assert t.title(LONG) == {"title": "정보화 사업비 감액 요청", "person": "김철수 주무관", "via": "gemini", "model": A.MODELS[0]}
    assert t.title(LONG)["person"] == "김철수 주무관"                       # 기억한 결과에도 상대가 남는다
    assert A.drop_person("예산 감액 요청", "김철수 주무관") == "예산 감액 요청"
