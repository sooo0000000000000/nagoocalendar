"""일정 알림 (프로그램 창으로 실행할 때): 화면이 트레이에 숨어 있어도 서버가 직접 시각을 보고 알림 창을 띄운다.

- 앞으로 9일 일정의 '알림 시각' 목록을 2분마다 새로 만들고, 20초마다는 시각만 비교한다 (가볍게).
- 늦어도 15분 안이면 알린다 (PC 절전에서 깨어났거나 동기화가 늦은 경우).
- 알린 것 · 띄울 알림 · '10분 뒤 다시'는 data/alarms.json 에 남는다 (다시 켜도 같은 알림을 또 띄우지 않게).
- 설정(네이버/구글 알림 켜기 · 숨긴 캘린더 · 캘린더 색)은 화면 설정(data/settings.json)을 그대로 쓴다.
"""
import json
import threading
import time
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

KST = ZoneInfo("Asia/Seoul")
LATE_LIMIT = 15 * 60       # 이만큼 늦은 알림까지는 띄운다 (초)
REFRESH_SEC = 120          # 알림 시각 목록을 다시 만드는 간격
TICK_SEC = 20
PRESETS = {0: "정시", 5: "5분 전", 10: "10분 전", 15: "15분 전", 30: "30분 전", 60: "1시간 전", 120: "2시간 전",
           180: "3시간 전", 720: "12시간 전", 1440: "1일(24시간) 전", 2880: "2일(48시간) 전", 10080: "1주일(168시간) 전"}


def alarm_label(m: int) -> str:
    if m in PRESETS:
        return "지금" if m == 0 else PRESETS[m]
    if m % 1440 == 0:
        return f"{m // 1440}일 전"
    if m % 60 == 0:
        return f"{m // 60}시간 전"
    return f"{m}분 전"


def start_of(ev) -> datetime:
    if ev.get("allDay"):
        return datetime.combine(date.fromisoformat(ev["start"][:10]), datetime.min.time(), KST)
    return datetime.fromisoformat(ev["start"]).astimezone(KST)


class AlarmCenter:
    def __init__(self, data_dir: Path, get_events, settings_path: Path):
        self.path = data_dir / "alarms.json"
        self.get_events = get_events            # (want: set[str], start, end) -> 일정 목록
        self.settings_path = settings_path
        self.state = {"notified": [], "queue": [], "snoozes": []}
        try:
            self.state.update(json.loads(self.path.read_text(encoding="utf-8")))
        except Exception:
            pass
        self.triggers = []      # [(알림 시각 timestamp, key, 알림 내용)]
        self.next_refresh = 0.0
        self.on_new = None      # 프로그램 창이 정해 준다: 새 알림이 생기면 부른다 (없으면 꺼져 있음 = 브라우저 화면이 알림을 맡음)
        self.lock = threading.Lock()
        self.wake = threading.Event()

    # ---------- 저장 ----------
    def _save(self):
        self.state["notified"] = self.state["notified"][-800:]
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self.path)

    def _settings(self):
        try:
            return json.loads(self.settings_path.read_text(encoding="utf-8"))
        except Exception:
            return {}

    # ---------- 알림 시각 목록 ----------
    def refresh(self):
        st = self._settings()
        want = {k for k, on in (("naver", st.get("notifyNaver", st.get("notify", False))), ("google", st.get("notifyGoogle", st.get("notify", False)))) if on}
        hidden, colors = set(st.get("hiddenCals") or []), st.get("calColors") or {}
        now = datetime.now(KST)
        triggers = []
        if want:
            for ev in self.get_events(want, now - timedelta(days=1), now + timedelta(days=9)):
                key_cal = f"{ev.get('source')}|{ev.get('calendarId')}"
                if ev.get("source") not in want or ev.get("done") or key_cal in hidden or not ev.get("alarms"):
                    continue
                try:
                    s = start_of(ev)
                except Exception:
                    continue
                for m in ev["alarms"]:
                    at = s - timedelta(minutes=int(m))
                    key = f"{ev['id']}|{ev['start']}|{m}"
                    triggers.append((at.timestamp(), key, {
                        "key": key, "title": ev.get("title") or "(제목 없음)", "time": s.strftime("%H:%M"), "allDay": bool(ev.get("allDay")),
                        "calendar": ev.get("calendarName", ""), "color": colors.get(key_cal) or ev.get("color") or "",
                        "when": alarm_label(int(m)), "date": s.date().isoformat(),
                    }))
        self.triggers = triggers
        self.next_refresh = time.time() + REFRESH_SEC

    def poke(self):
        """일정이 바뀌었다: 알림 시각 목록을 곧바로 다시 만든다."""
        self.next_refresh = 0
        self.wake.set()

    def tick(self):
        """20초마다: 때가 된 알림 · '10분 뒤 다시'를 띄울 목록에 넣는다."""
        now = time.time()
        if now >= self.next_refresh:
            try:
                self.refresh()
            except Exception:
                self.next_refresh = now + 30
        new = 0
        with self.lock:
            notified = set(self.state["notified"])
            for at, key, a in self.triggers:
                if 0 <= now - at < LATE_LIMIT and key not in notified:
                    notified.add(key)
                    self.state["notified"].append(key)
                    self._push(a)
                    new += 1
            due = [s for s in self.state["snoozes"] if s["at"] <= now * 1000]
            if due:
                self.state["snoozes"] = [s for s in self.state["snoozes"] if s["at"] > now * 1000]
                for s in due:
                    self._push({k: v for k, v in s.items() if k != "at"})
                    new += 1
            # 일정이 바뀌어 더는 없는 알림(시각을 옮겼거나 지웠거나 완료)은 아직 확인 안 했어도 목록에서 뺀다
            live = {k for _, k, _ in self.triggers}
            stale = [x for x in self.state["queue"] if "|z" not in x["key"] and x["key"] not in live]
            if stale:
                self.state["queue"] = [x for x in self.state["queue"] if x not in stale]
            if new or stale:
                self._save()
        if new and self.on_new:
            self.on_new(len(self.state["queue"]))

    def _push(self, a):
        self.state["queue"] = [x for x in self.state["queue"] if x["key"] != a["key"]] + [a]

    def loop(self):
        while True:
            try:
                if self.on_new:
                    self.tick()
            except Exception:
                pass
            self.wake.wait(TICK_SEC)
            self.wake.clear()

    def start(self):
        threading.Thread(target=self.loop, daemon=True).start()

    # ---------- 알림 창에서 ----------
    def queue(self):
        return list(self.state["queue"])

    def dismiss(self, key: str | None = None):
        with self.lock:
            self.state["queue"] = [x for x in self.state["queue"] if key is not None and x["key"] != key]
            self._save()

    def snooze(self, key: str, minutes: int = 10):
        with self.lock:
            a = next((x for x in self.state["queue"] if x["key"] == key), None)
            if a:
                self.state["snoozes"].append({**a, "key": f"{a['key']}|z{int(time.time() * 1000)}", "when": "",
                                              "at": int((time.time() + minutes * 60) * 1000)})
            self.state["queue"] = [x for x in self.state["queue"] if x["key"] != key]
            self._save()
