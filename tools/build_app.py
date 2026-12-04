"""캘린더를 실행 파일(exe)로 만든다:  python tools/build_app.py

결과: 프로그램/캘린더/캘린더.exe  (+ 바탕화면 '캘린더' 바로가기)
- 데이터(.env · data · credentials.json · obsidian data)는 exe 에 넣지 않는다. exe 는 위 폴더로 올라가며 이 프로젝트 폴더를 찾아 쓴다.
- 화면 파일(app/static)은 exe 안에 들어가므로, 화면을 고친 뒤에는 다시 만들어야 한다.
- 바로가기를 만들지 않으려면:  python tools/build_app.py --no-shortcut
- 먼저 build/dist 에 만들고, 프로그램이 꺼져 있을 때만 '프로그램' 폴더와 바꾼다 (켜져 있으면 손대지 않음).
  나중에 바꾸기만 하려면:  python tools/build_app.py --install
"""
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
NAME = "캘린더"
BUILD = ROOT / "build"
DIST = ROOT / "프로그램"
STAGE = BUILD / "dist"   # 새로 만든 것을 여기에 먼저 둔다


def build(icon: Path, extra: list[str] | None = None):
    args = [
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--windowed",
        "--name", NAME, "--icon", str(icon),
        "--distpath", str(STAGE), "--workpath", str(BUILD / "work"), "--specpath", str(BUILD),
        "--add-data", f"{ROOT / 'app' / 'static'}{';'}app/static",
        "--collect-submodules", "uvicorn", "--collect-submodules", "app", "--hidden-import", "winreg",
        "--collect-data", "googleapiclient", "--collect-all", "webview",
        "--hidden-import", "tkinter", "--hidden-import", "tkinter.filedialog", "--hidden-import", "pystray._win32",
        *(extra or []),
        str(ROOT / "캘린더 앱.pyw"),
    ]
    subprocess.run(args, cwd=ROOT, check=True)


def refresh_icons():
    """윈도 탐색기가 기억해 둔 예전 아이콘을 버리고 다시 읽게 한다."""
    subprocess.run(["ie4uinit.exe", "-ClearIconCache"], check=False)
    subprocess.run(["ie4uinit.exe", "-show"], check=False)
    try:
        import ctypes
        ctypes.windll.shell32.SHChangeNotify(0x08000000, 0, None, None)   # SHCNE_ASSOCCHANGED: 아이콘 다시 그리기
    except Exception:
        pass


def shortcut(exe: Path):
    """바탕화면 바로가기 (윈도 PowerShell 로).
    아이콘은 내용이 바뀌면 이름도 바뀌는 .ico 를 가리킨다 → 탐색기가 예전 아이콘을 다시 쓰지 않는다."""
    import hashlib
    src = ROOT / "app" / "static" / "icon.ico"
    ico = exe.parent / f"icon-{hashlib.sha1(src.read_bytes()).hexdigest()[:8]}.ico"
    for old in exe.parent.glob("icon-*.ico"):
        if old != ico:
            old.unlink(missing_ok=True)
    shutil.copy2(src, ico)
    ps = (
        "$d=[Environment]::GetFolderPath('Desktop');"
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d '캘린더.lnk'));"
        f"$s.TargetPath='{exe}';$s.WorkingDirectory='{exe.parent}';$s.IconLocation='{ico},0';"
        "$s.Description='네이버·구글 캘린더와 할 일';$s.Save()"
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", ps], check=True)


def install() -> bool:
    """build/dist 의 새 판을 '프로그램' 폴더로 옮긴다. 프로그램이 켜져 있으면(파일이 잠겨 있으면) 아무것도 지우지 않는다."""
    new, cur = STAGE / NAME, DIST / NAME
    if not new.exists():
        print("새로 만든 판이 없습니다. 먼저 python tools/build_app.py")
        return False
    old = DIST / f"{NAME}.old"
    if old.exists():
        shutil.rmtree(old, ignore_errors=True)
    if cur.exists():
        try:
            cur.rename(old)   # 켜져 있으면 여기서 실패한다 (지우기 전에 확인)
        except OSError:
            print("캘린더 프로그램이 켜져 있어 바꾸지 않았습니다. 창을 닫은 뒤:  python tools/build_app.py --install")
            return False
    DIST.mkdir(exist_ok=True)
    shutil.move(str(new), str(cur))
    shutil.rmtree(old, ignore_errors=True)
    return True


def main():
    if "--install" in sys.argv:
        sys.exit(0 if install() else 2)
    icon = ROOT / "app" / "static" / "icon.ico"   # 다시 그리려면 tools/make_icon.py
    shutil.rmtree(STAGE / NAME, ignore_errors=True)
    build(icon)
    if not install():
        sys.exit(2)
    exe = DIST / NAME / f"{NAME}.exe"
    print("만들었습니다:", exe)
    if "--no-shortcut" not in sys.argv:
        shortcut(exe)
        print("바탕화면에 '캘린더' 바로가기를 만들었습니다.")
    refresh_icons()


if __name__ == "__main__":
    main()
