"""어디서든 누르는 단축키 (윈도 전역 단축키, RegisterHotKey).

- 단축키 글자: "Ctrl+Alt+C", "Win+Shift+K", "Ctrl+Alt+F5" 처럼 '+' 로 잇는다.
- 등록은 전용 스레드의 메시지 루프에서 한다 (윈도 규칙: 등록한 스레드가 WM_HOTKEY 를 받는다).
- 설정은 data/desktop.json 에 이름별로: {"hotkey": {"enabled": true, "keys": "Ctrl+Alt+C"},
  "quickAdd": {"enabled": true, "keys": "Ctrl+Alt+N", "board": "main", "folder": "…"}}
- 단축키 하나마다 Hotkey 하나 (각자 스레드). 단축키 말고 다른 설정(board · folder 등)도 함께 저장한다.
"""
import ctypes
import json
import threading
from ctypes import wintypes
from pathlib import Path

MODS = {"ctrl": 0x2, "alt": 0x1, "shift": 0x4, "win": 0x8}
MOD_NOREPEAT = 0x4000
WM_HOTKEY, WM_APP = 0x0312, 0x8000
SPECIAL = {
    "space": 0x20, "enter": 0x0D, "tab": 0x09, "esc": 0x1B, "backspace": 0x08, "delete": 0x2E, "insert": 0x2D,
    "home": 0x24, "end": 0x23, "pageup": 0x21, "pagedown": 0x22, "up": 0x26, "down": 0x28, "left": 0x25, "right": 0x27,
    "`": 0xC0, "-": 0xBD, "=": 0xBB, "[": 0xDB, "]": 0xDD, "\\": 0xDC, ";": 0xBA, "'": 0xDE, ",": 0xBC, ".": 0xBE, "/": 0xBF,
}
DEFAULT = {"enabled": True, "keys": "Ctrl+Alt+C"}   # 창 열기
_lock = threading.Lock()   # desktop.json 을 여러 단축키가 같이 쓴다


def parse(keys: str):
    """'Ctrl+Alt+C' → (mods, vk). 잘못되면 ValueError."""
    parts = [p.strip() for p in str(keys or "").split("+") if p.strip()]
    if not parts:
        raise ValueError("단축키를 눌러 정해 주세요.")
    mods, vk = 0, None
    for p in parts:
        low = p.lower()
        if low in MODS:
            mods |= MODS[low]
        elif vk is not None:
            raise ValueError("글쇠는 하나만 쓸 수 있습니다 (예: Ctrl+Alt+C).")
        elif len(p) == 1 and p.isalnum():
            vk = ord(p.upper())
        elif low.startswith("f") and low[1:].isdigit() and 1 <= int(low[1:]) <= 24:
            vk = 0x70 + int(low[1:]) - 1
        elif low in SPECIAL:
            vk = SPECIAL[low]
        else:
            raise ValueError(f"쓸 수 없는 글쇠입니다: {p}")
    if vk is None:
        raise ValueError("Ctrl·Alt·Shift·Win 말고 글쇠 하나가 더 있어야 합니다 (예: Ctrl+Alt+C).")
    if not (mods & (MODS["ctrl"] | MODS["alt"] | MODS["win"])) and not (0x70 <= vk <= 0x87):
        raise ValueError("다른 프로그램에서 글자를 칠 때 겹치지 않게 Ctrl · Alt · Win 중 하나를 함께 눌러 주세요 (F1~F24 는 혼자 써도 됩니다).")
    return mods, vk


class Hotkey:
    def __init__(self, cfg_path: Path, callback, name: str = "hotkey", default: dict | None = None):
        self.path = cfg_path
        self.callback = callback
        self.name = name
        self.cfg = dict(default or DEFAULT)
        try:
            self.cfg.update(json.loads(self.path.read_text(encoding="utf-8")).get(name, {}))
        except Exception:
            pass
        self.error = ""
        self._active = None   # 지금 윈도에 실제로 등록된 (켜짐, 단축키). 시작할 때는 아직 없음
        self._tid = None
        self._pending = None
        self._done = threading.Event()
        self._ready = threading.Event()
        threading.Thread(target=self._loop, daemon=True).start()
        self._ready.wait(3)
        try:
            self.apply(self.cfg, save=False)
        except ValueError as e:   # 켤 때 다른 프로그램이 이미 쓰고 있으면: 알려만 주고 계속
            self.error = str(e)

    # ---------- 바깥에서 ----------
    def status(self):
        return {"available": True, **self.cfg, "error": self.error}

    def apply(self, cfg: dict, save=True):
        """켜기/끄기·단축키 바꾸기. 다른 프로그램이 쓰고 있으면 ValueError."""
        extra = {k: v for k, v in cfg.items() if k not in ("enabled", "keys", "name")}   # board · folder 같은 다른 설정
        new = {**self.cfg, **extra, "enabled": bool(cfg.get("enabled", self.cfg.get("enabled"))),
               "keys": str(cfg.get("keys", self.cfg.get("keys")) or "").strip()}
        if (new["enabled"], new["keys"]) == self._active:
            self.cfg = new   # 단축키는 그대로: 다시 등록하지 않고 다른 설정만 저장
            if save:
                self._save()
            return
        if new["enabled"]:
            parse(new["keys"])   # 형식 먼저 확인
        self._pending, self._result = new, None
        self._done.clear()
        ctypes.windll.user32.PostThreadMessageW(self._tid, WM_APP + 1, 0, 0)
        self._done.wait(3)
        if self._result:   # 등록 실패 → 예전 것 그대로
            raise ValueError(self._result)
        self.cfg = new
        self.error = ""
        self._active = (new["enabled"], new["keys"])
        if save:
            self._save()

    def _save(self):
        with _lock:
            data = {}
            try:
                data = json.loads(self.path.read_text(encoding="utf-8"))
            except Exception:
                pass
            data[self.name] = self.cfg
            self.path.parent.mkdir(parents=True, exist_ok=True)
            self.path.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")

    def stop(self):
        if self._tid:
            ctypes.windll.user32.PostThreadMessageW(self._tid, 0x0012, 0, 0)   # WM_QUIT

    # ---------- 메시지 루프 스레드 ----------
    def _loop(self):
        u = ctypes.windll.user32
        self._tid = ctypes.windll.kernel32.GetCurrentThreadId()
        msg = wintypes.MSG()
        u.PeekMessageW(ctypes.byref(msg), None, 0, 0, 0)   # 이 스레드의 메시지 큐 만들기
        self._ready.set()
        registered = False
        while u.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            if msg.message == WM_HOTKEY and msg.wParam == 1:
                try:
                    threading.Thread(target=self.callback, daemon=True).start()
                except Exception:
                    pass
            elif msg.message == WM_APP + 1 and self._pending is not None:
                new, self._pending = self._pending, None
                old = dict(self.cfg)
                if registered:
                    u.UnregisterHotKey(None, 1)
                    registered = False
                if new["enabled"]:
                    mods, vk = parse(new["keys"])
                    if u.RegisterHotKey(None, 1, mods | MOD_NOREPEAT, vk):
                        registered = True
                    else:
                        self._result = f"'{new['keys']}' 는 다른 프로그램이 이미 쓰고 있습니다. 다른 조합을 골라 주세요."
                        if old.get("enabled") and old.get("keys"):   # 예전 단축키로 되돌림
                            try:
                                m2, v2 = parse(old["keys"])
                                registered = bool(u.RegisterHotKey(None, 1, m2 | MOD_NOREPEAT, v2))
                            except ValueError:
                                pass
                self._done.set()
        if registered:
            u.UnregisterHotKey(None, 1)
