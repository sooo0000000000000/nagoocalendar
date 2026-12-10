"""한 캘린더 창의 큰 화면/미니 화면 모드와 크기를 관리한다."""
import json
import logging
import threading
from datetime import date


def _taskbar_button(hwnd, show):
    """작업표시줄 단추만 빼거나 다시 넣는다 (ITaskbarList). ShowInTaskbar 와 달리 창을 다시 만들지 않아 빠르고 깜빡이지 않는다."""
    import ctypes
    from ctypes import wintypes, c_void_p, byref, POINTER, WINFUNCTYPE, HRESULT

    class GUID(ctypes.Structure):
        _fields_ = [("a", ctypes.c_ulong), ("b", ctypes.c_ushort), ("c", ctypes.c_ushort), ("d", ctypes.c_ubyte * 8)]

    def guid(s):
        g = GUID()
        ctypes.oledll.ole32.CLSIDFromString(ctypes.c_wchar_p(s), byref(g))
        return g

    ctypes.windll.ole32.CoInitializeEx(None, 2)   # UI 스레드는 이미 초기화돼 있다 (결과 무시)
    p = c_void_p()
    ctypes.oledll.ole32.CoCreateInstance(byref(guid("{56FDF344-FD6D-11d0-958A-006097C9A090}")), None, 1,
                                        byref(guid("{56FDF342-FD6D-11d0-958A-006097C9A090}")), byref(p))
    vt = ctypes.cast(p, POINTER(POINTER(c_void_p)))[0]
    try:
        WINFUNCTYPE(HRESULT, c_void_p)(vt[3])(p)                                   # HrInit
        WINFUNCTYPE(HRESULT, c_void_p, wintypes.HWND)(vt[4 if show else 5])(p, hwnd)   # AddTab / DeleteTab
    finally:
        WINFUNCTYPE(ctypes.c_ulong, c_void_p)(vt[2])(p)                            # Release


def window_settings(value):
    value = value if isinstance(value, dict) else {}
    out = {"width": 360, "height": 312, "x": None, "y": None,
           "pinned": True, "visible": True, "mini_mode": False, "agenda_open": False}
    for key in ("width", "height", "x", "y"):
        n = value.get(key)
        if type(n) is int:
            out[key] = n
    out["width"] = max(280, min(out["width"], 1200))
    out["height"] = max(292, min(out["height"], 1600))
    for key in ("pinned", "visible", "mini_mode", "agenda_open"):
        if type(value.get(key)) is bool:
            out[key] = value[key]
    if "agenda_open" not in value:
        out["height"] = 312
    elif value.get("layout_version") != 2:
        out["height"] = max(452 if out["agenda_open"] else 292, out["height"] - 28)
    out["close_to"] = value.get("close_to") if value.get("close_to") in ("tray", "mini") else "mini"   # 큰 창을 닫을 때
    for key in ("transparency_main", "transparency_mini"):
        n = value.get(key, 0)
        out[key] = max(0, min(n, 70)) if type(n) is int else 0
    out["layout_version"] = 2
    return out


class MiniWindow:
    def __init__(self, desk, path):
        self.desk, self.path = desk, path
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            value = {}
        self.settings = window_settings(value)
        self.lock = threading.RLock()
        self.timer = None
        self.ready = True
        self.active = False
        self.large = None
        self.start_mini = self.settings["mini_mode"]
        self.tracking = False
        self.win = None

    def save(self):
        with self.lock:
            if self.timer:
                self.timer.cancel()
                self.timer = None
            try:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                tmp = self.path.with_suffix(".tmp")
                tmp.write_text(json.dumps(self.settings), encoding="utf-8")
                tmp.replace(self.path)
            except OSError:
                logging.exception("미니 창 설정 저장 실패")

    def geometry(self, *_):
        if not self.active or not self.tracking or self.desk.quitting:
            return
        from .desktop import _invoke
        bounds = {}
        def read():
            f = self.win.native
            if str(f.WindowState) != "Normal":
                return
            scale = float(getattr(f, "_scale", 1))
            bounds.update(x=int(f.Left / scale), y=int(f.Top / scale),
                          width=int(f.Width / scale), height=int(f.Height / scale))
        try:
            _invoke(self.win, read)
            with self.lock:
                self.settings.update(bounds)
                if self.timer:
                    self.timer.cancel()
                self.timer = threading.Timer(0.5, self.save)
                self.timer.daemon = True
                self.timer.start()
        except Exception:
            logging.exception("미니 창 위치 확인 실패")

    def attach(self):
        # 새 창을 만들지 않고 원래 캘린더 창에 연결한다.
        self.win = self.desk.win
        self.win.events.moved += self.geometry
        self.win.events.resized += self.geometry
        self.win.events.minimized += lambda: self.visibility(False)
        self.win.events.restored += lambda: self.visibility(not self.desk.hidden)

    def visibility(self, visible):
        if self.active:
            self.win.evaluate_js(f"window.setMiniVisible?.({str(visible).lower()})")

    def capture_large(self):
        from .desktop import _invoke
        def capture():
            f = self.win.native
            maximized = str(f.WindowState) == "Maximized"
            rect = f.RestoreBounds if maximized else f.Bounds
            scale = float(getattr(f, "_scale", 1))
            self.large = dict(x=int(rect.X / scale), y=int(rect.Y / scale),
                              width=int(rect.Width / scale), height=int(rect.Height / scale),
                              maximized=maximized)
        _invoke(self.win, capture)

    def apply_bounds(self, bounds, small):
        from .desktop import _invoke
        # 최대화 해제를 별도 UI 작업으로 완료한 뒤 크기를 적용한다.
        # 같은 작업에서 Bounds까지 바꾸면 Windows의 복원 크기에 덮일 수 있다.
        self.win.restore()
        def apply():
            from System.Drawing import Rectangle, Size
            from System.Windows.Forms import FormWindowState, FormBorderStyle, Screen
            f = self.win.native
            scale = float(getattr(f, "_scale", 1))
            self._set_taskbar(f, not small)
            f.FormBorderStyle = getattr(FormBorderStyle, "None") if small else FormBorderStyle.Sizable
            f.MinimumSize = Size(int((280 if small else 900) * scale),
                                 int(((400 if self.settings["agenda_open"] else 292) if small else 600) * scale))
            x = bounds.get("x")
            y = bounds.get("y")
            rect = Rectangle(int(x * scale) if x is not None else f.Left,
                             int(y * scale) if y is not None else f.Top,
                             int(bounds["width"] * scale), int(bounds["height"] * scale))
            area = Screen.FromRectangle(rect).WorkingArea
            rect.Width = min(rect.Width, area.Width)
            rect.Height = min(rect.Height, area.Height)
            rect.X = max(area.Left, min(rect.X, area.Right - rect.Width))
            rect.Y = max(area.Top, min(rect.Y, area.Bottom - rect.Height))
            f.Bounds = rect
            f.TopMost = self.settings["pinned"] if small else False
            if not small and bounds.get("maximized"):
                f.WindowState = FormWindowState.Maximized
            logging.info("Calendar mode=%s taskbar=%s", "mini" if small else "main", f.ShowInTaskbar)
        _invoke(self.win, apply)

    def _set_taskbar(self, f, show):
        try:
            if not f.ShowInTaskbar:
                f.ShowInTaskbar = True   # 예전 판이 꺼 둔 경우 한 번만 되돌린다
            _taskbar_button(f.Handle.ToInt64(), show)
        except Exception:
            f.ShowInTaskbar = show       # 안 되면 예전 방식 (느리지만 확실)

    def refresh_taskbar(self):
        """미니 모드에서 창을 다시 보일 때 작업표시줄 단추가 되살아나지 않게."""
        if not self.active:
            return
        from .desktop import _invoke
        try:
            _invoke(self.win, lambda: self._set_taskbar(self.win.native, False))
        except Exception:
            pass

    # ---- 큰 창 ↔ 미니 전환: 바꾸는 동안만 창을 감추고(수십 ms), 다 바뀌면 바로 보인 뒤 화면 안에서 확대 애니메이션 ----
    def _target(self, small):
        return 1 - self.settings["transparency_mini" if small else "transparency_main"] / 100

    def _set_opacity(self, value):
        from .desktop import _invoke
        try:
            _invoke(self.win, lambda: setattr(self.win.native, "Opacity", value))
        except Exception:
            pass

    def _hide_for_switch(self, small_now):
        self._set_opacity(0.0)

    def _reveal(self, small):
        self._set_opacity(self._target(small))
        try:   # 화면 안 애니메이션 (GPU 합성만 써서 가볍다). 기다리지 않는다
            self.win.run_js(f"window.playEnter?.({json.dumps('mini' if small else 'main')})")
        except Exception:
            pass

    def show(self):
        if self.active:
            self.desk.show()
            return
        self.capture_large()
        self.tracking = False
        self._hide_for_switch(False)
        self.win.evaluate_js("window.setMiniMode(true)")   # 큰 화면을 먼저 감춰 작은 크기로 다시 그리지 않게
        self.apply_bounds(self.settings, True)
        self.active = True
        self.settings["mini_mode"] = True
        self.tracking = True
        self.desk.show()
        self._reveal(True)
        self.geometry()
        self.save()

    def open_main(self, day=None, event_id=None):
        if day:
            day = date.fromisoformat(day).isoformat()
        switched = False
        if self.active:
            self.geometry()
            self.tracking = False
            self.active = False
            self.settings["mini_mode"] = False
            self.save()
            self._hide_for_switch(True)
            self.apply_bounds(self.large or dict(width=1440, height=920, maximized=True), False)
            self.win.evaluate_js("window.setMiniMode(false)")
            switched = True
        self.desk.show()
        if day:
            args = json.dumps(day) + (", " + json.dumps(str(event_id)) if event_id else "")
            self.win.evaluate_js(f"window.openMiniDay?.({args})")
        if switched:
            self._reveal(False)

    def apply_pin(self, on):
        from .desktop import _invoke
        _invoke(self.win, lambda: setattr(self.win.native, "TopMost", on))

    def pin(self, on):
        if self.active:
            self.apply_pin(on)
        self.settings["pinned"] = on
        self.save()

    def agenda(self, opened, delta=None):
        opened = bool(opened)
        if not self.active or opened == self.settings["agenda_open"]:
            return self.settings
        self.geometry()
        self.tracking = False
        bounds = dict(self.settings)
        # delta: 화면이 계산한 일정 칸 높이 (없으면 160)
        step = int(delta) if type(delta) in (int, float) and 60 <= abs(delta) <= 900 else (160 if opened else -160)
        step = abs(step) if opened else -abs(step)
        bounds["height"] = max(400 if opened else 292, bounds["height"] + step)
        self.settings["agenda_open"] = opened
        self.apply_bounds(bounds, True)
        self.tracking = True
        self.geometry()
        self.save()
        return self.settings

    def frame_action(self, action):
        if not self.active:
            return
        if action == "minimize":
            self.win.minimize()
        elif action == "close":
            self.desk.on_closing()


    def drag_bounds(self, action, dx, dy, initial=None):
        if not self.active:
            return None
        from .desktop import _invoke
        result = {}
        def apply():
            from System.Drawing import Rectangle
            f = self.win.native
            if initial is None:
                result.update(x=f.Left, y=f.Top, width=f.Width, height=f.Height)
                return
            x, y, w, h = (int(initial[k]) for k in ("x", "y", "width", "height"))
            mx, my = int(dx), int(dy)
            if action == "move":
                x += mx
                y += my
            else:
                if "left" in action:
                    mx = min(mx, w - f.MinimumSize.Width)
                    x += mx
                    w -= mx
                if "right" in action:
                    w = max(f.MinimumSize.Width, w + mx)
                if "top" in action:
                    my = min(my, h - f.MinimumSize.Height)
                    y += my
                    h -= my
                if "bottom" in action:
                    h = max(f.MinimumSize.Height, h + my)
            f.Bounds = Rectangle(x, y, w, h)
            result.update(x=x, y=y, width=w, height=h)
        _invoke(self.win, apply)
        return result

    def apply_opacity(self):
        from .desktop import _invoke
        key = "transparency_mini" if self.active else "transparency_main"
        _invoke(self.win, lambda: setattr(self.win.native, "Opacity", 1 - self.settings[key] / 100))

    def set_close_to(self, value):
        if value not in ("tray", "mini"):
            raise ValueError("tray 또는 mini 여야 합니다")
        self.settings["close_to"] = value
        self.save()
        return self.settings.copy()

    def set_transparency(self, mode, value):
        if mode not in ("main", "mini") or type(value) is not int or not 0 <= value <= 70:
            raise ValueError("투명도는 0~70 사이의 정수여야 합니다")
        with self.lock:
            self.settings["transparency_" + mode] = value
            if (mode == "mini") == self.active:
                self.apply_opacity()
            self.save()
        return self.settings.copy()
