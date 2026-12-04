"""설치 프로그램 본체 (tools/build_installer.py 가 exe 로 묶는다).
- 그냥 실행: 이 사용자 폴더(%LOCALAPPDATA%\\Programs\\캘린더)에 설치 → 바탕화면 · 시작 메뉴 바로가기 → 앱 실행. 관리자 권한 필요 없음.
- --uninstall: 제거 (내 일정 설정 · 계정이 든 %APPDATA%\\캘린더 는 묻고 지운다).
- --silent: 묻지 않고 설치/제거.
"""
import os
import shutil
import subprocess
import sys
import tempfile
import winreg
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app.version import VERSION  # noqa: E402

APP = "캘린더"
INSTALL = Path(os.environ["LOCALAPPDATA"]) / "Programs" / APP
DATA = Path(os.environ.get("APPDATA", Path.home())) / APP
UNINSTALL_KEY = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\NagooCalendar"
RUN_KEY = r"Software\Microsoft\Windows\CurrentVersion\Run"
UPDATE = "--update" in sys.argv   # 앱의 '업데이트' 단추가 부른 것: 묻지 않고 덮어 설치하고 다시 연다
SILENT = "--silent" in sys.argv or UPDATE


def say(text: str, ask: bool = False) -> bool:
    if SILENT:
        return True
    import ctypes
    flags = 0x24 if ask else 0x40   # 예/아니오 + 물음표 | 정보
    return ctypes.windll.user32.MessageBoxW(0, text, f"{APP} 설치", flags) in (1, 6)


def shortcuts() -> list[Path]:
    desk = Path(subprocess.run(["powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')"],
                               capture_output=True, text=True).stdout.strip())
    menu = Path(os.environ["APPDATA"]) / "Microsoft" / "Windows" / "Start Menu" / "Programs"
    return [desk / f"{APP}.lnk", menu / f"{APP}.lnk"]


def make_shortcut(lnk: Path, exe: Path):
    ps = ("$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:LNK);"
          "$s.TargetPath=$env:EXE;$s.WorkingDirectory=$env:WD;$s.IconLocation=$env:EXE+',0';"
          "$s.Description='네이버·구글 캘린더와 할 일';$s.Save()")
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True,
                   env={**os.environ, "LNK": str(lnk), "EXE": str(exe), "WD": str(exe.parent)})


def stop_running():
    subprocess.run(["taskkill", "/IM", f"{APP}.exe", "/F"], capture_output=True)


def install():
    payload = Path(getattr(sys, "_MEIPASS", Path(__file__).parent)) / "payload.zip"
    if not say(f"{APP} 를 설치할까요?\n\n설치 위치: {INSTALL}", ask=True):
        return
    stop_running()
    if INSTALL.exists():
        shutil.rmtree(INSTALL, ignore_errors=True)
        if INSTALL.exists():
            say("예전 판이 사용 중이라 덮어쓰지 못했어요. 캘린더를 완전히 끄고(트레이 아이콘 → 끝내기) 다시 실행해 주세요.")
            return
    INSTALL.mkdir(parents=True)
    with zipfile.ZipFile(payload) as z:
        z.extractall(INSTALL)
    (INSTALL / "installed.flag").write_text("1", encoding="utf-8")   # 데이터는 %APPDATA%\\캘린더 에 둔다는 표시
    exe = INSTALL / f"{APP}.exe"
    # 제거용: 이 설치 프로그램을 복사해 둔다
    uninst = INSTALL / "uninstall.exe"
    shutil.copy2(sys.executable, uninst)
    for lnk in shortcuts():
        lnk.parent.mkdir(parents=True, exist_ok=True)
        make_shortcut(lnk, exe)
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY) as k:
        for name, val in (("DisplayName", APP), ("DisplayVersion", VERSION), ("Publisher", "nagoo"),
                          ("InstallLocation", str(INSTALL)), ("DisplayIcon", str(exe)),
                          ("UninstallString", f'"{uninst}" --uninstall')):
            winreg.SetValueEx(k, name, 0, winreg.REG_SZ, val)
        winreg.SetValueEx(k, "NoModify", 0, winreg.REG_DWORD, 1)
    if UPDATE or say("설치했어요. 지금 실행할까요?\n\n처음 실행하면 네이버·구글 계정 연결 안내가 나와요.", ask=True):
        subprocess.Popen([str(exe)], cwd=str(INSTALL), close_fds=True)


def uninstall():
    if not say(f"{APP} 를 제거할까요?", ask=True):
        return
    stop_running()
    for lnk in shortcuts():
        lnk.unlink(missing_ok=True)
    for key, name in ((RUN_KEY, "NagooCalendar"),):
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key, 0, winreg.KEY_SET_VALUE) as k:
                winreg.DeleteValue(k, name)
        except OSError:
            pass
    try:
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, UNINSTALL_KEY)
    except OSError:
        pass
    wipe = DATA.exists() and say("내 설정 · 연결한 계정 · 저장해 둔 일정도 함께 지울까요?\n(아니오를 고르면 나중에 다시 설치할 때 그대로 이어서 써요)", ask=True)
    if wipe:
        shutil.rmtree(DATA, ignore_errors=True)
    # 실행 중인 uninstall.exe 자신은 지울 수 없으니, 끝난 뒤 폴더를 지우는 명령을 띄운다
    tmp = Path(tempfile.gettempdir()) / "cal_uninstall.cmd"
    tmp.write_text(f'@echo off\nping 127.0.0.1 -n 3 >nul\nrmdir /s /q "{INSTALL}"\ndel "%~f0"\n', encoding="utf-8")
    subprocess.Popen(["cmd", "/c", str(tmp)], creationflags=0x08000000, close_fds=True)
    say("제거했어요.")


if __name__ == "__main__":
    try:
        uninstall() if "--uninstall" in sys.argv else install()
    except Exception as e:
        say(f"실패했어요: {type(e).__name__}: {e}")
        sys.exit(1)
