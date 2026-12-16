"""행사 개요 문장 → 일정 정보 (제목·날짜·시간·장소).

1순위: Google Gemini API (.env 의 GEMINI_API_KEY, 모델은 GEMINI_MODEL, 기본 gemini-3.6-flash → 실패 시 3.5-flash-lite)
2순위: 키가 없거나 실패하면 규칙 기반 해석기 (예: "… / 11.27.(금) 15:30~16:00 / 시민문화센터 대강당")
"""
import json
import os
import re
from datetime import date, timedelta

import niquests

SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "title": {"type": "STRING", "description": "행사명"},
        "date": {"type": "STRING", "description": "시작 날짜 YYYY-MM-DD"},
        "endDate": {"type": "STRING", "description": "끝 날짜 YYYY-MM-DD (하루짜리면 date 와 같게)"},
        "allDay": {"type": "BOOLEAN"},
        "startTime": {"type": "STRING", "description": "HH:MM 24시간제, 없으면 빈 문자열"},
        "endTime": {"type": "STRING", "description": "HH:MM 24시간제, 없으면 빈 문자열"},
        "location": {"type": "STRING", "description": "장소, 없으면 빈 문자열"},
    },
    "required": ["title", "date", "endDate", "allDay", "startTime", "endTime", "location"],
}

PROMPT = """너는 한국어 행사 안내 문장에서 캘린더 일정 정보를 뽑는 도우미다.
오늘은 {today} 이다. '다음 주 화요일', '모레' 같은 말은 아래 달력으로 날짜를 정한다.
{calendar} 날짜 바로 앞에 연도가 붙어 있지 않으면 오늘 이후 가장 가까운 그 날짜로 정한다(오늘보다 두 달 넘게 지난 날짜면 내년).
본문 속 '2027년 예산안', '2026 연말 결산' 처럼 사업·회계 연도를 가리키는 연도는 일정 날짜의 연도가 아니다.
규칙:
- title: 행사명. 맨 앞의 기호(■, ○, - 등), 날짜·시간·장소는 빼고, 원문 표현을 그대로 살린다.
  지역·부서 표기만 있는 괄호(예: (본관), (기획팀))는 빼되, 행사 성격을 설명하는 괄호는 남긴다.
- 시간이 하나만 있으면 끝 시간은 시작 1시간 뒤. 시간이 전혀 없으면 allDay=true, 시간 칸은 빈 문자열.
- '~' 로 날짜 범위가 있으면 endDate 를 그 끝 날짜로.
- location: 장소. '/' 로 구분된 마지막 부분에 있는 경우가 많다.
행사 개요:
{text}"""


WEEK = "월화수목금토일"


def prompt_for(text: str, today: date) -> str:
    """오늘 요일과 앞으로 3주 달력을 같이 주면 '다음 주 화요일' 같은 말을 덜 틀린다."""
    days = [today + timedelta(days=i) for i in range(22)]
    cal = " ".join(f"{d:%m-%d}({WEEK[d.weekday()]})" for d in days)
    return PROMPT.format(today=f"{today.isoformat()}({WEEK[today.weekday()]})", calendar="달력: " + cal, text=text)


# 무료 등급 모델 (2026-11 기준). 앞에서부터 쓰고, 바쁘거나(503) 느리면 다음 모델로 넘어간다.
# gemini-2.5-flash 는 2026-12-01 부터 지원 종료라 쓰지 않는다.
DEFAULT_MODELS = ["gemini-3.6-flash", "gemini-3.5-flash-lite"]


def _call(model: str, key: str, text: str, today: date) -> dict:
    gc = {"responseMimeType": "application/json", "responseSchema": SCHEMA, "temperature": 0}
    if not model.startswith("gemini-2"):
        gc["thinkingConfig"] = {"thinkingLevel": "low"}   # 오래 생각하면 수십 초 걸린다
    r = niquests.post(
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        headers={"x-goog-api-key": key, "Content-Type": "application/json"},
        json={"contents": [{"parts": [{"text": prompt_for(text, today)}]}], "generationConfig": gc},
        timeout=30,
    )
    if r.status_code != 200:
        try:
            msg = r.json().get("error", {}).get("message", "")
        except Exception:
            msg = r.text[:200]
        raise RuntimeError(f"{model} 오류 {r.status_code}: {msg[:160]}")
    out = json.loads(r.json()["candidates"][0]["content"]["parts"][0]["text"])
    return normalize(fix_year(out, text, today), today)


def parse_gemini(text: str, today: date) -> dict:
    key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not key:
        raise RuntimeError("GEMINI_API_KEY 없음")
    chosen = (os.getenv("GEMINI_MODEL") or "").strip()
    models = [chosen] + [m for m in DEFAULT_MODELS if m != chosen] if chosen else DEFAULT_MODELS
    errors = []
    for m in models:
        try:
            return {**_call(m, key, text, today), "model": m}
        except Exception as e:
            errors.append(str(e)[:200])
    raise RuntimeError(" / ".join(errors))


def fix_year(o: dict, text: str, today: date) -> dict:
    """날짜 바로 앞에 그 연도가 적혀 있지 않으면 '오늘 이후 가장 가까운 날짜'의 연도로 바로잡는다.
    (예: '2027년 본예산 … 12월 3일' 을 2027-12-03 으로 읽는 실수)"""
    try:
        d = date.fromisoformat(str(o.get("date")))
    except ValueError:
        return o
    written = re.search(rf"{d.year}\s*[.\-/년]\s*0?{d.month}\s*[.\-/월]\s*0?{d.day}", text) or         re.search(rf"{str(d.year)[2:]}\s*[.\-/]\s*0?{d.month}\s*[.\-/]\s*0?{d.day}", text)
    if written:
        return o
    y = _year_for(d.month, d.day, today)
    if y == d.year:
        return o
    shift = y - d.year
    o = dict(o, date=d.replace(year=y).isoformat())
    try:
        e = date.fromisoformat(str(o.get("endDate")))
        o["endDate"] = e.replace(year=e.year + shift).isoformat()
    except ValueError:
        pass
    return o


def _year_for(m: int, d: int, today: date) -> int:
    y = today.year
    try:
        cand = date(y, m, d)
    except ValueError:
        return y
    return y + 1 if cand < today - timedelta(days=62) else y


def parse_rules(text: str, today: date) -> dict:
    """제미나이 없이 흔한 형식만 읽는다."""
    t = " ".join(text.split())
    dates = re.findall(r"(?:(\d{4})\s*[.\-/년]\s*)?(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[.일]?", t)
    if not dates:
        raise ValueError("날짜를 찾지 못했습니다")
    y0, m0, d0 = dates[0]
    start = date(int(y0) if y0 else _year_for(int(m0), int(d0), today), int(m0), int(d0))
    end = start
    rng = re.search(r"\d{1,2}\s*[.\-/월]\s*\d{1,2}\s*[.일]?\s*(?:\([^)]*\))?\s*~\s*(?:(\d{1,2})\s*[.\-/월]\s*)?(\d{1,2})\s*[.일]", t)
    if rng:
        em = int(rng.group(1)) if rng.group(1) else start.month
        end = date(start.year + (1 if em < start.month else 0), em, int(rng.group(2)))
    times = re.findall(r"(\d{1,2})\s*:\s*(\d{2})", t)
    st = et = ""
    if times:
        st = f"{int(times[0][0]):02d}:{times[0][1]}"
        et = f"{int(times[1][0]):02d}:{times[1][1]}" if len(times) > 1 else f"{min(int(times[0][0]) + 1, 23):02d}:{times[0][1]}"
    parts = [p.strip() for p in text.split("/")]
    location = ""
    if len(parts) >= 3:
        location = parts[-1]
    if len(parts) >= 2:
        title = parts[0]
    else:   # 여러 줄 안내문: <…> · 【…】 머리글, 없으면 첫 줄 (본문 전체를 제목으로 쓰지 않는다)
        head = re.search(r"^[ \t]*[<〈《【\[]\s*([^\n>〉》】\]]+?)\s*[>〉》】\]][ \t]*$", text, re.M)
        title = head.group(1) if head else next(ln for ln in text.splitlines() if ln.strip())[:50]
    title = re.sub(r"^[■□○●◆◇\-\*·•\s]+", "", title)
    title = re.sub(r"^(\s*\([^)]*\)\s*)+", "", title).strip()
    return normalize({"title": title or "새 일정", "date": start.isoformat(), "endDate": end.isoformat(),
                      "allDay": not times, "startTime": st, "endTime": et, "location": location}, today)


def normalize(o: dict, today: date) -> dict:
    title = re.sub(r"\s+", " ", str(o.get("title") or "")).strip() or "새 일정"
    title = re.sub(r"\(\s+", "(", re.sub(r"\s+\)", ")", title))
    title = title[:200]   # 해석에 실패하면 본문 전체가 제목이 되기도 한다. 네이버는 500자를 넘으면 거절
    d = date.fromisoformat(str(o.get("date")))
    try:
        e = date.fromisoformat(str(o.get("endDate") or o.get("date")))
    except ValueError:
        e = d
    if e < d:
        e = d
    st, et = str(o.get("startTime") or "").strip(), str(o.get("endTime") or "").strip()
    ok = re.compile(r"^\d{1,2}:\d{2}$")
    all_day = bool(o.get("allDay")) or not ok.match(st)
    if not all_day:
        st = f"{int(st.split(':')[0]):02d}:{st.split(':')[1]}"
        if not ok.match(et):
            h = int(st[:2]) + 1
            et = f"{min(h, 23):02d}:{st[3:]}"
        et = f"{int(et.split(':')[0]):02d}:{et.split(':')[1]}"
    return {"title": title, "date": d.isoformat(), "endDate": e.isoformat(), "allDay": all_day,
            "startTime": "" if all_day else st, "endTime": "" if all_day else et,
            "location": str(o.get("location") or "").strip()}


def parse(text: str, today: date) -> dict:
    """제미나이 → 실패하면 규칙 해석기. 어떤 방법을 썼는지도 돌려준다."""
    try:
        return {**parse_gemini(text, today), "via": "gemini"}
    except Exception as e:
        why = str(e)
    try:
        return {**parse_rules(text, today), "via": "rules", "note": why}
    except Exception as e2:
        raise ValueError(f"일정 정보를 읽지 못했습니다 ({why} / {e2})")
