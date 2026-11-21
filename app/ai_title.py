"""할 일 메모 내용 → 짧은 제목 (제목을 비워 두고 닫았을 때).

무료 사용량 안에서 쓰는 방법:
- 가벼운 모델(flash-lite)을 먼저 쓴다. 무료 등급에서 하루 요청 수가 가장 넉넉하다.
- 내용은 앞 1500자만 보낸다. 생각(thinking)은 낮게, 답은 제목 한 줄 → 요청 하나가 아주 작다.
- 붐빌 때(503)는 다른 모델로 넘어가고, 모두 붐비면 3초 쉬고 한 번만 더 해 본다.
- 이 프로그램이 스스로 1분에 6번, 하루 120번까지만 부른다 (무료 한도보다 훨씬 적게).
  넘으면 API 를 부르지 않고 첫 줄로 제목을 만든다.
- 같은 내용은 한 번만 요약한다 (최근 결과를 기억).
- 429(한도 초과)를 받으면 10분 동안 쉬고, 그동안은 첫 줄로 제목을 만든다.
- 내용이 너무 짧으면(12자 미만) API 없이 그대로 제목으로 쓴다.
쓴 횟수는 data/ai_usage.json 에 남는다 (날짜가 바뀌면 0부터).
"""
import hashlib
import json
import os
import re
import threading
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import niquests

KST = ZoneInfo("Asia/Seoul")
MODELS = ["gemini-3.5-flash-lite", "gemini-3.6-flash"]   # 무료 등급 (2026-11 기준), 가벼운 것부터
PER_MIN, PER_DAY = 6, 120
COOLDOWN = 10 * 60
MAX_IN = 1500
MIN_LEN = 12
MAX_TITLE = 50

PROMPT = """다음 메모를 읽고 JSON 으로 답하라: {{"title": 제목, "person": 상대}}
- title: 메모의 핵심 용건만 짧은 명사형 한 줄 (40자 이내). 예: 내년 정보화 사업비 감액 요청 및 우선순위 자료 제출
  상대 이름 · 소속 · '통화' · '면담' 같은 말, 날짜 · 요일 · 시각은 넣지 않는다.
- person: 통화 · 면담 · 회의 상대가 적혀 있으면 '이름 직급' (예: 김철수 주무관). 소속은 짧을 때만 앞에. 없으면 빈 문자열.
- 메모에 없는 내용은 지어내지 않는다. title 에는 따옴표 · 마침표 · 이모지 · 마크다운 기호 · 콜론(:) · 슬래시(/)를 쓰지 않는다.
메모:
{text}"""

def clean(t: str) -> str:
    """파일 이름으로 쓸 수 있게: 시각의 ':' 는 '시 분', 나머지 금지 글자는 빼고 길이를 줄인다."""
    t = re.sub(r"(\d{1,2})\s*:\s*(\d{2})", lambda m: f"{int(m.group(1))}시{m.group(2)}분" if m.group(2) != "00" else f"{int(m.group(1))}시", t)
    t = re.sub(r'[\\/:*?"<>|#\[\]^`]', " ", t)
    t = re.sub(r"^[\s>*\-+•·■□○●◆◇=]+", "", t)
    t = re.sub(r"\s+", " ", t).strip(" .,'\"“”‘’")
    if len(t) > MAX_TITLE:
        t = t[:MAX_TITLE].rstrip() + "…"
    return t


# 제목 앞뒤의 날짜 · 시각 (예: 11-21 14시50분, 11월 21일 오후 2시, 14시30분, (금)) 은 뺀다: 카드 만든 시각으로 알 수 있다
_DATE = r"(?:\d{2,4}\s*[-.년]\s*)?\d{1,2}\s*[-.월]\s*\d{1,2}일?(?:\s*\(?[월화수목금토일]\)?(?:요일)?)?"
_TIME = r"(?:오전|오후)?\s*\d{1,2}시(?:\s*\d{1,2}분)?|(?:오전|오후)"
_WHEN = re.compile(rf"^\s*(?:(?:{_DATE}|{_TIME})\s*)+|\s*(?:(?:{_DATE}|{_TIME})\s*)+$")


def drop_when(title: str) -> str:
    t = _WHEN.sub("", title).strip(" -–·,")
    return t or title


SCHEMA = {"type": "OBJECT", "properties": {"title": {"type": "STRING"}, "person": {"type": "STRING"}}, "required": ["title", "person"]}


def drop_person(title: str, person: str) -> str:
    """제목 앞에 상대 · '통화' 가 붙어 오면 뗀다 (상대는 속성으로 따로 넣는다)."""
    t = title
    if person:
        for name in (person, person.split()[0]):
            if t.startswith(name):
                t = t[len(name):]
                break
    t = re.sub(r"^\s*(?:주무관|팀장|과장|국장|님)?\s*(?:와|과|랑)?\s*(?:전화\s*)?(?:통화|면담|회의|미팅)\s*[-–·,]?\s*", "", t) if t != title else t
    t = t.strip(" -–·,")
    return t or title


def first_line(text: str) -> str:
    """API 없이: 내용의 첫 줄(속성 · 빈 줄 · 마크다운 기호 빼고)."""
    for line in text.splitlines():
        line = re.sub(r"!\[[^\]]*\]\([^)]*\)|\[\[([^\]|]*)(?:\|[^\]]*)?\]\]", r"\1", line)
        line = re.sub(r"^\s*(#+|[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s*", "", line)
        line = clean(line)
        if line:
            return line
    return ""


class TitleAI:
    def __init__(self, data_dir: Path):
        self.path = data_dir / "ai_usage.json"
        self.lock = threading.Lock()
        self.recent = []          # 최근 1분 호출 시각
        self.cache = {}           # 내용 해시 → 제목
        self.rest_until = 0.0
        try:
            self.usage = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception:
            self.usage = {}

    @staticmethod
    def key() -> str:
        return (os.getenv("GEMINI_API_KEY") or "").strip()

    def _today(self) -> str:
        return datetime.now(KST).date().isoformat()

    def used_today(self) -> int:
        return int(self.usage.get(self._today(), 0))

    def status(self) -> dict:
        return {"hasKey": bool(self.key()), "usedToday": self.used_today(), "perDay": PER_DAY,
                "resting": max(0, int(self.rest_until - time.time()))}

    def _count(self):
        d = self._today()
        self.usage = {d: self.used_today() + 1}      # 오늘 것만 남긴다
        try:
            self.path.write_text(json.dumps(self.usage), encoding="utf-8")
        except OSError:
            pass

    def _allowed(self) -> str | None:
        """API 를 불러도 되면 None, 아니면 이유."""
        now = time.time()
        if not self.key():
            return "API 키 없음"
        if now < self.rest_until:
            return "무료 한도에 걸려 잠시 쉬는 중"
        self.recent = [t for t in self.recent if now - t < 60]
        if len(self.recent) >= PER_MIN:
            return "1분 사용량을 다 씀"
        if self.used_today() >= PER_DAY:
            return "오늘 사용량을 다 씀"
        return None

    def title(self, text: str) -> dict:
        body = text.strip()
        short = first_line(body)
        if len(re.sub(r"\s", "", body)) < MIN_LEN:
            return {"title": short, "person": "", "via": "short"}
        h = hashlib.sha1(body[:MAX_IN].encode("utf-8")).hexdigest()
        if h in self.cache:
            return {**self.cache[h], "via": "cache"}
        with self.lock:
            why = self._allowed()
            if why:
                return {"title": short, "person": "", "via": "rules", "note": why}
            self.recent.append(time.time())
            self._count()
        errors = []
        # 붐빌 때(503)는 다른 모델로, 그래도 안 되면 잠깐 쉬고 한 번 더 (요청 수는 이 한 번으로 센다)
        for attempt in range(2):
            busy = False
            for m in MODELS:
                try:
                    got = self._call(m, body[:MAX_IN])
                    if isinstance(got, str):
                        got = {"title": got}
                    person = clean(str(got.get("person") or ""))[:30]
                    t = drop_person(drop_when(clean(str(got.get("title") or ""))), person)
                    if t:
                        self.cache[h] = {"title": t, "person": person}
                        if len(self.cache) > 200:
                            self.cache.pop(next(iter(self.cache)))
                        return {"title": t, "person": person, "via": "gemini", "model": m}
                except RateLimited as e:
                    self.rest_until = time.time() + COOLDOWN
                    return {"title": short, "person": "", "via": "rules", "note": str(e)}
                except Busy as e:
                    busy = True
                    errors.append(str(e))
                except Exception as e:
                    errors.append(str(e)[:160])
            if not busy:
                break
            time.sleep(3)
        return {"title": short, "person": "", "via": "rules", "note": " / ".join(errors)[:300]}

    def _call(self, model: str, text: str) -> dict:
        # 생각(thinking)도 출력 토큰에 들어가므로 넉넉히. 그래도 한 번에 수백 토큰이라 무료 한도에는 거의 영향이 없다
        gc = {"temperature": 0.2, "maxOutputTokens": 600, "responseMimeType": "application/json", "responseSchema": SCHEMA}
        if not model.startswith("gemini-2"):
            gc["thinkingConfig"] = {"thinkingLevel": "low"}
        r = niquests.post(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            headers={"x-goog-api-key": self.key(), "Content-Type": "application/json"},
            json={"contents": [{"parts": [{"text": PROMPT.format(text=text)}]}], "generationConfig": gc},
            timeout=30,
        )
        if r.status_code == 429:
            raise RateLimited(f"{model} 무료 한도 초과(429)")
        if r.status_code in (500, 503):
            raise Busy(f"{model} 붐빔({r.status_code})")
        if r.status_code != 200:
            try:
                msg = r.json().get("error", {}).get("message", "")
            except Exception:
                msg = r.text[:200]
            raise RuntimeError(f"{model} 오류 {r.status_code}: {msg[:120]}")
        parts = r.json()["candidates"][0]["content"].get("parts") or []
        text = "".join(p.get("text", "") for p in parts if not p.get("thought"))
        try:
            return json.loads(text)
        except ValueError:
            return {"title": next((ln for ln in text.splitlines() if ln.strip()), "")}


class RateLimited(Exception):
    pass


class Busy(Exception):
    pass
