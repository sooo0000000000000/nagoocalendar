"""윈도를 켜면 캘린더를 트레이로 자동 실행 (이 사용자만: HKCU …\\Run 에 한 줄).
켜고 끄는 것은 설정 화면에서. 프로그램 창(exe 또는 '캘린더 앱.pyw')으로 실행 중일 때만 쓴다."""
import sys
from pathlib import Path

KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
NAME = "NagooCalendar"


def command() -> str:
    """윈도가 로그인할 때 실행할 명령 (--tray: 창 없이 트레이로 시작)."""
    if getattr(sys, "frozen", False):
        return f'"{sys.executable}" --tray'
    from app.paths import ROOT
    exe = Path(sys.executable)
    pyw = exe.with_name("pythonw.exe") if exe.with_name("pythonw.exe").exists() else exe
    return f'"{pyw}" "{ROOT / "캘린더 앱.pyw"}" --tray'


def current() -> str | None:
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, KEY) as k:
            return winreg.QueryValueEx(k, NAME)[0]
    except OSError:
        return None


def status() -> dict:
    cur = current()
    return {"enabled": cur is not None, "stale": cur is not None and cur != command()}


def set_enabled(on: bool):
    import winreg
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, KEY, 0, winreg.KEY_SET_VALUE) as k:
        if on:
            winreg.SetValueEx(k, NAME, 0, winreg.REG_SZ, command())
        else:
            try:
                winreg.DeleteValue(k, NAME)
            except FileNotFoundError:
                pass
