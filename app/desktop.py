"""캘린더 대시보드를 브라우저 없이 독립 창으로 띄운다 (윈도 Edge WebView2).

- 창을 열면 서버가 이 프로그램 안에서 같이 켜진다. 처음에는 최대화된 창으로 열린다.
- 창의 X 를 누르면 꺼지지 않고 트레이(작업 표시줄 오른쪽 아이콘)로 들어간다. 진짜 끄기는 트레이 메뉴의 '종료'.
- 이미 켜져 있을 때 다시 실행하면 새로 켜지 않고 켜져 있는 창을 앞으로 가져온다.
- 일정 알림은 화면 오른쪽 아래에 '항상 위' 작은 창으로 따로 뜬다 (창이 트레이에 있어도).
- 예전 판 서버('캘린더 켜기.pyw' 등)가 켜져 있으면 끄고 새로 켠다.
- 기록은 data/server.log, 창의 저장소(localStorage 등)는 data/webview 에 남는다.
"""
import json
import logging
import os
import sys
import threading
import time
import urllib.request
from pathlib import Path

HOST, PORT = "127.0.0.1", int(os.getenv("CAL_PORT", "8765"))   # 구글 로그인 주소가 8765 로 등록되어 있어 보통은 그대로
URL = f"http://{HOST}:{PORT}"


def port_in_use() -> bool:
    """그 포트를 누가 쓰고 있는지 바로 확인 (접속해 보는 방식은 꺼져 있을 때 윈도에서 2초쯤 걸린다)."""
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.setsockopt(socket.SOL_SOCKET, getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR), 1)
        s.bind((HOST, PORT))
        return False
    except OSError:
        return True
    finally:
        s.close()


def server_version():
    """켜져 있는 서버의 API 버전 (꺼져 있으면 None)."""
    if not port_in_use():
        return None
    try:
        with urllib.request.urlopen(URL + "/api/status", timeout=2) as r:
            return json.loads(r.read().decode("utf-8")).get("version", 0)
    except Exception:
        return None


def alive() -> bool:
    return server_version() is not None


def _token() -> str:
    """서버가 켤 때 남겨 둔 내부 API 접근 토큰 (data/.api_token)."""
    try:
        from app.paths import ROOT
        return (ROOT / "data" / ".api_token").read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def _post(path: str, timeout=3) -> bool:
    try:
        req = urllib.request.Request(URL + path, method="POST", headers={"X-Cal-Token": _token()})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status == 200
    except Exception:
        return False


def stop_old_server():
    """예전 코드로 켜 둔 서버를 끈다. 화면과 서버가 서로 다른 판이면 기능이 안 맞는다."""
    _post("/api/shutdown")
    for _ in range(40):
        if not alive():
            return True
        time.sleep(0.25)
    return False


def _message(title: str, text: str):
    """콘솔 없이 실행될 때도 보이는 알림 창."""
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, text, title, 0x10)
    except Exception:
        print(f"{title}: {text}", file=sys.stderr)


def _invoke(win, fn):
    """창(WinForms)의 UI 스레드에서 실행."""
    from System import Action
    form = win.native
    form.Invoke(Action(fn))


def set_window_icon(win, ico: Path):
    """소스(.pyw)로 실행할 때도 창·작업 표시줄에 파이썬 아이콘 대신 앱 아이콘."""
    try:
        from System.Drawing import Icon
        _invoke(win, lambda: setattr(win.native, "Icon", Icon(str(ico))))
    except Exception as e:
        logging.info("창 아이콘을 바꾸지 못함: %s", e)


def bring_to_front(win):
    """숨김·최소화된 창을 다시 보이고 맨 앞으로."""
    try:
        win.show()
    except Exception:
        pass
    try:
        def front():
            f = win.native
            if str(f.WindowState) == "Minimized":   # 최소화일 때만 되살린다 (최대화는 그대로)
                win.restore()
            f.TopMost = True
            f.Activate()
            f.TopMost = False
        _invoke(win, front)
    except Exception as e:
        logging.info("창을 앞으로 가져오지 못함: %s", e)


class MainApi:
    """메인 화면에서 부르는 기능 (window.pywebview.api.*)."""

    def __init__(self, desk):
        self._desk = desk

    def set_zoom(self, factor=1.0):
        """화면 크기 (Ctrl+휠 · Ctrl+＋/－). 0.5 ~ 2 배."""
        f = max(0.5, min(float(factor), 2.0))
        win = self._desk.win
        _invoke(win, lambda: setattr(win.native.webview, "ZoomFactor", f))
        return True

    def read_naver_categories(self):
        from .naver_import import read_categories
        win = self._desk.win
        result = []
        _invoke(win, lambda: result.append(read_categories(win.native)))
        return result[0]

    def ready(self):
        return {**self._desk.mini.settings, "visible": self._desk.mini.active and not self._desk.hidden}

    def window_ready(self):
        mini = self._desk.mini
        mini.apply_opacity()
        start = mini.start_mini
        mini.start_mini = False
        return start

    def set_close_to(self, value):
        return self._desk.mini.set_close_to(value)

    def set_transparency(self, mode, value):
        return self._desk.mini.set_transparency(mode, value)

    def pin(self, on):
        self._desk.mini.pin(bool(on))
        return self.ready()

    def open_main(self, day=None, event_id=None, action=None):
        self._desk.mini.open_main(day, event_id, action if action in ("add",) else None)
        return True

    def mini_agenda(self, opened, delta=None):
        return self._desk.mini.agenda(opened, delta)

    def mini_drag(self, action, dx=0, dy=0, initial=None):
        return self._desk.mini.drag_bounds(action, dx, dy, initial)

    def mini_frame(self, action):
        self._desk.mini.frame_action(action)
        return True

    def open_mini(self):
        self._desk.mini.show()
        return True

    def open_alarm(self, width=400, height=300):
        """일정 알림 창을 띄운다 (이미 있으면 앞으로 가져와 새로 그림)."""
        self._desk.open_alarm(int(width), int(height))
        return True


class AlarmApi:
    """알림 창에서 부르는 기능."""

    def __init__(self, desk):
        self._desk = desk

    def close(self):
        self._desk.close_alarm()
        return True

    def fit(self, delta):
        """알림 창 높이를 내용에 맞게: delta = (필요한 높이 - 지금 보이는 높이), 화면 픽셀."""
        self._desk.fit_alarm(float(delta))
        return True

    def pin(self, on=True):
        """알림 창을 다른 창들 위에 고정 / 고정 해제."""
        self._desk.pin_alarm(bool(on))
        return True


def _core(win):
    """창 안의 Edge(WebView2) 엔진."""
    return win.native.webview.CoreWebView2


def lighten(win):
    """pywebview 가 모든 요청·응답마다 파이썬을 부르는 처리기를 끊는다 (이 프로그램은 쓰지 않음 → 요청마다 드는 CPU 절약)."""
    def f():
        try:
            from Microsoft.Web.WebView2.Core import CoreWebView2WebResourceContext
            b, core = win.native.browser, _core(win)
            core.WebResourceRequested -= b.on_web_resource_request
            core.WebResourceResponseReceived -= b.on_web_resource_response
            core.RemoveWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All)
        except Exception as e:
            logging.info("요청 처리기를 끊지 못함: %s", e)
    try:
        _invoke(win, f)
    except Exception:
        pass


def no_native_zoom(win):
    """Edge 자체 확대(Ctrl+휠)는 끈다: 화면(zoom.js)이 맡아 단계를 맞추고 크기를 기억한다."""
    def f():
        try:
            _core(win).Settings.IsZoomControlEnabled = False
        except Exception as e:
            logging.info("기본 확대를 끄지 못함: %s", e)
    try:
        _invoke(win, f)
    except Exception:
        pass


def memory_level(win, low: bool):
    """숨었을 때 Edge 엔진에 '메모리를 적게 써라' (다시 보이면 보통으로)."""
    def f():
        try:
            from Microsoft.Web.WebView2.Core import CoreWebView2MemoryUsageTargetLevel as L
            _core(win).MemoryUsageTargetLevel = L.Low if low else L.Normal
        except Exception as e:
            logging.info("메모리 수준을 바꾸지 못함: %s", e)
    try:
        _invoke(win, f)
    except Exception:
        pass


class Desk:
    """창 · 트레이 · 알림 창을 묶어 관리."""

    def __init__(self, static: Path):
        self.static = static
        self.win = None
        self.alarm = None
        self.mini = None
        self.tray = None
        self.quitting = False
        self.alarm_pending = lambda: False   # 서버가 켜지면 남은 알림이 있는지 보는 함수로 바뀐다
        self.hidden = False   # 트레이에 숨어 있는지

    def set_hidden(self, h: bool):
        """숨김/보임을 화면에 알려 (숨으면 쉬게) 하고, Edge 엔진 메모리 수준을 바꾼다."""
        self.hidden = h
        mini_active = bool(self.mini and self.mini.active)
        if mini_active:
            self.mini.visibility(not h)
        paused = h or mini_active
        try:
            self.win.evaluate_js(f"window.setTrayHidden && window.setTrayHidden({'true' if paused else 'false'})")
        except Exception:
            pass
        memory_level(self.win, h)

    # ---------- 알림 창 ----------
    def make_alarm(self):
        """알림 창을 처음부터 (숨긴 채) 만들어 둔다.
        알림 때마다 뒤 스레드에서 새 창을 만들면 Edge(WebView2) 엔진이 초기화에 실패해 하얀 빈 창만 뜨는 일이 있어,
        프로그램을 켤 때 UI 스레드에서 한 번 만들고 그 뒤로는 보이기/숨기기만 한다."""
        import webview
        a = webview.create_window("일정 알림", html="<!doctype html><meta charset='utf-8'>", width=400, height=300,
                                  on_top=True, resizable=True, js_api=AlarmApi(self), focus=True, hidden=True)
        a.events.shown += lambda: set_window_icon(a, self.static / "icon.ico")
        a.events.closing += self.on_alarm_closing
        self.alarm = a

    def load_alarm(self):
        """서버가 준비되면 알림 창에 알림 화면을 불러 둔다 (숨긴 채)."""
        try:   # 파일이 바뀌면 주소도 바뀌게 (예전 판을 기억해 쓰지 않게)
            ver = int((self.static / "alarm.html").stat().st_mtime)
        except OSError:
            ver = 0
        try:
            self.alarm.load_url(f"{URL}/static/alarm.html?app=1&v={ver}")
        except Exception as e:
            logging.info("알림 창을 불러오지 못함: %s", e)

    def on_alarm_closing(self):
        """알림 창의 X · Alt+F4: 남은 알림이 있으면 닫지 않는다 (마우스로 '확인'을 눌러야 꺼진다).
        알림이 없으면 없애지 않고 숨긴다 (다음 알림에 다시 쓴다)."""
        if self.quitting:
            return True
        try:
            if self.alarm_pending():
                return False
        except Exception:
            pass
        threading.Thread(target=self.close_alarm, daemon=True).start()
        return False

    def open_alarm(self, w: int, h: int):
        import webview
        a = self.alarm
        if a is None:
            return
        w, h = max(320, min(w, 520)), max(200, min(h, 720))
        try:
            a.resize(w, h)
            scr = webview.screens[0]
            a.move(scr.width - w - 24, scr.height - h - 72)   # 작업 표시줄 위, 오른쪽 아래
        except Exception:
            pass
        try:
            a.evaluate_js("typeof setPinned === 'function' && setPinned(true); typeof render === 'function' && render(true)")
        except Exception as e:
            logging.info("알림 창을 새로 그리지 못함: %s", e)
        bring_to_front(a)
        self.pin_alarm(True)   # 새 알림은 늘 맨 위에 고정해서 띄운다 (bring_to_front 가 TopMost 를 풀어 두므로 그 뒤에)

    def pin_alarm(self, on: bool):
        a = self.alarm
        if a is None:
            return
        try:
            _invoke(a, lambda: setattr(a.native, "TopMost", on))
        except Exception as e:
            logging.info("알림 창 고정을 바꾸지 못함: %s", e)

    def fit_alarm(self, delta: float):
        a = self.alarm
        if a is None:
            return
        try:
            from webview.window import FixPoint
            h = max(140, min(int(a.height + delta), 720))
            a.resize(a.width, h, fix_point=FixPoint.SOUTH)   # 아래쪽 끝(작업 표시줄 쪽)은 그대로
        except Exception:
            pass

    def close_alarm(self):
        if self.alarm is not None:
            try:
                self.alarm.hide()
            except Exception:
                pass

    # ---------- 창 닫기 → 트레이 ----------
    def on_closing(self):
        if self.quitting or self.tray is None:
            self.quitting = True   # 진짜 종료: 숨겨 둔 알림 창도 같이 닫는다 (남아 있으면 프로그램이 안 꺼짐)
            if self.mini is not None:
                self.mini.save()
            a = self.alarm
            if a is not None:
                threading.Thread(target=a.destroy, daemon=True).start()
            return True
        if self.mini is not None and not self.mini.active and self.mini.settings.get("close_to") == "mini":
            # 설정 '닫으면 미니 창으로': 큰 창을 닫으면 트레이 대신 미니 달력으로 바꾼다
            threading.Thread(target=self.mini.show, daemon=True).start()
            return False
        def hide():
            self.win.hide()
            self.set_hidden(True)
        threading.Thread(target=hide, daemon=True).start()
        return False

    def show(self):
        bring_to_front(self.win)
        if self.mini and self.mini.active:
            self.mini.refresh_taskbar()
            self.mini.apply_pin(self.mini.settings["pinned"])
            self.mini.visibility(True)
        if self.hidden:
            self.set_hidden(False)

    def quick_add(self, cfg: dict):
        """단축키: 창을 꺼내고 할 일 → 정해 둔 폴더에 새 카드 편집 창."""
        self.mini.open_main()
        try:
            self.win.evaluate_js(f"KB.quickAdd({json.dumps(cfg.get('board') or '')}, {json.dumps(cfg.get('folder'))})")
        except Exception as e:
            logging.info("빠른 추가를 열지 못함: %s", e)

    def _in_front(self):
        """창이 보이고 맨 앞에 있는지."""
        try:
            import ctypes
            st = {}
            _invoke(self.win, lambda: st.update(v=bool(self.win.native.Visible), h=int(self.win.native.Handle.ToInt64())))
            return bool(st.get("v")) and ctypes.windll.user32.GetForegroundWindow() == st.get("h")
        except Exception:
            return False

    def _hide_to_tray(self):
        self.win.hide()
        self.set_hidden(True)

    def toggle(self):
        """단축키 '큰 창 열기': 큰 창이 맨 앞에 있으면 트레이로 숨기고, 아니면 큰 창으로 꺼낸다 (미니 모드였으면 큰 창으로 바꾼다)."""
        mini = bool(self.mini and self.mini.active)
        if not mini and self.tray is not None and self._in_front():
            self._hide_to_tray()
            return
        if mini:
            self.mini.open_main()
        else:
            self.show()

    def toggle_mini(self):
        """단축키 '미니 창 열기': 미니 창이 맨 앞에 있으면 트레이로 숨기고, 아니면 미니 창으로 꺼낸다."""
        if self.mini is None:
            return
        if self.mini.active and self.tray is not None and self._in_front():
            self._hide_to_tray()
            return
        self.mini.show()

    def quit(self):
        if self.mini:
            self.mini.save()
        self.quitting = True
        try:
            if self.tray:
                self.tray.stop()
        except Exception:
            pass
        import webview
        for w in list(webview.windows):
            try:
                w.destroy()
            except Exception:
                pass

    def start_tray(self):
        try:
            import pystray
            from PIL import Image
        except Exception as e:
            logging.info("트레이 아이콘을 쓸 수 없음 (창 닫기 = 종료): %s", e)
            return
        img = Image.open(self.static / "icon.ico")
        menu = pystray.Menu(
            pystray.MenuItem("캘린더 열기", lambda *_: self.show(), default=True),
            pystray.MenuItem("미니 버전으로 전환", lambda *_: self.mini.show()),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("종료", lambda *_: self.quit()),
        )
        self.tray = pystray.Icon("nagoo-calendar", img, "캘린더", menu)
        self.tray.run_detached()


SPLASH = """<!doctype html><html lang="ko"><head><meta charset="utf-8"><style>
html,body{height:100%;margin:0}body{display:grid;place-items:center;background:#f7f4ee;color:#8a8478;
font:14px "Malgun Gothic",system-ui,sans-serif}
@media (prefers-color-scheme:dark){body{background:#161513;color:#8f897e}}
.b{display:flex;flex-direction:column;align-items:center;gap:16px}.b svg{width:88px;height:88px;animation:f 1.6s ease-in-out infinite}
@keyframes f{50%{transform:translateY(-6px)}}</style></head><body><div class="b">%ICON%<div>캘린더를 여는 중…</div></div></body></html>"""


def start_server(desk, ready: threading.Event, box: dict):
    """서버 코드를 불러오고 켠다 (창과 동시에, 뒤에서). 다 되면 ready."""
    try:
        import uvicorn
        from app.server import app as fastapi_app
        box["app"] = fastapi_app
        fastapi_app.state.open_mini = lambda: desk.mini.show()
        fastapi_app.state.save_windows = lambda: desk.mini.save() if desk.mini else None
        fastapi_app.state.activate = desk.show   # 다시 실행했을 때 이 창을 앞으로
        from app.server import alarms
        # 일정 알림: 서버가 시각을 보고, 때가 되면 알림 창 (창이 트레이에 숨어 있어도)
        alarms.on_new = lambda n: desk.open_alarm(400, min(520, 180 + n * 96))
        desk.alarm_pending = lambda: bool(alarms.queue())
        try:   # 어디서든 누르는 단축키 (설정에서 바꾼다): 창 열기 · 할 일 빠른 추가
            from app.hotkey import Hotkey
            from app.paths import ROOT
            cfg = ROOT / "data" / "desktop.json"
            hks = box["hotkeys"] = {}
            hks["open"] = Hotkey(cfg, desk.toggle)
            hks["quick"] = Hotkey(cfg, lambda: desk.quick_add(hks["quick"].cfg), name="quickAdd",
                                  default={"enabled": True, "keys": "Ctrl+Alt+N", "board": "", "folder": ""})
            hks["mini"] = Hotkey(cfg, desk.toggle_mini, name="miniHotkey",
                                 default={"enabled": True, "keys": "Ctrl+Alt+M"})
            fastapi_app.state.hotkeys = hks
        except Exception as e:
            logging.info("단축키를 쓸 수 없음: %s", e)
        server = box["server"] = uvicorn.Server(uvicorn.Config(fastapi_app, host=HOST, port=PORT, log_config=None))
        threading.Thread(target=lambda: (_wait_alive(), ready.set()), daemon=True).start()
        server.run()
    except Exception as e:
        logging.exception("서버를 켜지 못함")
        box["error"] = f"{type(e).__name__}: {e}"
    ready.set()


def _wait_alive(limit=60.0):
    end = time.time() + limit
    while time.time() < end and not alive():
        time.sleep(0.1)


def main():
    from app.paths import ROOT, STATIC, API_VERSION   # 가벼운 모듈만 (서버 코드는 창을 띄우면서 뒤에서 불러온다)
    os.chdir(ROOT)
    (ROOT / "data").mkdir(exist_ok=True)
    log = ROOT / "data" / "server.log"
    from app.logs import setup as setup_log   # 1MB 마다 넘기고 3개까지만 (print 도 여기로)
    setup_log(log)

    mini_only = "--mini" in sys.argv
    tray_only = "--tray" in sys.argv   # 윈도를 켤 때 자동 실행: 창 없이 트레이로
    ver = server_version()
    if ver == API_VERSION and (
        _post("/api/app/mini") if mini_only else (tray_only or _post("/api/app/activate"))
    ):
        return   # 이미 켜져 있다 (다시 실행이면 그 창을 앞으로 가져왔다)
    if ver is not None and ver != API_VERSION:
        logging.info("예전 판 서버(%s)를 끄고 새로 켭니다 (%s)", ver, API_VERSION)
        if not stop_old_server():
            _message("캘린더", "예전에 켜 둔 서버를 끄지 못했습니다. '캘린더 끄기.pyw' 를 실행한 뒤 다시 열어 주세요.")
            return

    try:   # 작업 표시줄에서 파이썬과 따로 묶이고 앱 아이콘이 보이게
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("nagoo.calendar")
    except Exception:
        pass

    desk = Desk(STATIC)
    from .mini_window import MiniWindow
    desk.mini = MiniWindow(desk, ROOT / "data" / "mini-window.json")
    desk.mini.start_mini = mini_only or desk.mini.start_mini
    ready, box = threading.Event(), {}
    if alive():   # 브라우저용으로 켜 둔 같은 판 서버가 있으면 그것을 쓴다
        ready.set()
    else:         # 서버는 뒤에서 켜고, 그동안 창을 먼저 띄운다 (둘이 동시에 준비된다)
        threading.Thread(target=start_server, args=(desk, ready, box), daemon=True).start()

    import webview
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True   # 바깥 링크는 평소 브라우저로
    webview.settings["ALLOW_DOWNLOADS"] = True                  # 설정 내보내기 등
    try:
        icon_svg = (STATIC / "icon.svg").read_text(encoding="utf-8")
    except OSError:
        icon_svg = ""
    desk.win = webview.create_window("캘린더", html=SPLASH.replace("%ICON%", icon_svg), width=1440, height=920,
                                     min_size=(900, 600), text_select=True, maximized=True, js_api=MainApi(desk),
                                     hidden=tray_only)
    desk.win.events.shown += lambda: set_window_icon(desk.win, STATIC / "icon.ico")
    desk.win.events.closing += desk.on_closing
    desk.hidden = tray_only

    def on_loaded():
        lighten(desk.win)
        no_native_zoom(desk.win)
        if desk.hidden:
            desk.set_hidden(True)
    desk.win.events.loaded += on_loaded
    desk.make_alarm()
    desk.mini.attach()
    desk.start_tray()

    def go():   # 서버가 준비되면 '여는 중' 화면에서 진짜 화면으로
        ready.wait(90)
        if alive():
            desk.win.load_url(URL)
            desk.load_alarm()
        else:
            _message("캘린더", f"서버를 켜지 못했습니다. {PORT} 포트를 다른 프로그램이 쓰고 있는지 확인해 주세요."
                             f"\n{box.get('error', '')}\n기록: {log}")
            desk.quit()
    # go: 창이 숨어 있어도(트레이로 시작) 화면을 미리 불러 둔다 → 알림 · 단축키가 바로 동작
    # private_mode=False: 창을 닫았다 열어도 화면 설정(localStorage)이 남는다
    webview.start(go, private_mode=False, storage_path=str(ROOT / "data" / "webview"))

    try:
        if desk.tray:
            desk.tray.stop()
    except Exception:
        pass
    for h in box.get("hotkeys", {}).values():
        h.stop()
    try:
        from app.server import alarms
        alarms.on_new = None
    except Exception:
        pass
    fa, server = box.get("app"), box.get("server")
    if fa is not None:
        fa.state.hotkeys = None
        fa.state.activate = None
    if server:   # 종료하면 서버도 끈다 (끌 때 백업을 켜 두었으면 그것까지 기다린다)
        server.should_exit = True
        end = time.time() + 180
        while alive() and time.time() < end:
            time.sleep(0.2)


if __name__ == "__main__":
    main()
