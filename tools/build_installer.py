"""다른 사람에게 줄 설치 파일을 만든다:  python tools/build_installer.py

결과: 설치파일/캘린더_설치.exe  (이것 하나만 전달하면 된다)
- 먼저 앱을 새로 묶고(build_app 과 같은 방식, 바탕화면 바로가기·'프로그램' 폴더는 건드리지 않음) 압축해 설치 프로그램에 넣는다.
- 구글 로그인을 '버튼 한 번'으로 만들려면 프로젝트 폴더에 google_client.json (데스크톱 앱 OAuth 클라이언트)을 두고 만든다.
  없으면 사용자가 앱 안 안내에 따라 자기 구글 연결 파일을 만든다. (자세히: 설치_배포_안내.md)
- 내 데이터(.env · data · credentials.json · obsidian data)는 들어가지 않는다.
"""
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import build_app as ba  # noqa: E402

ROOT = ba.ROOT
OUT = ROOT / "설치파일"
WORK = ROOT / "build" / "installer"
CLIENT = ROOT / "google_client.json"


def sign(path: Path):
    """코드 서명 (선택). 환경변수 CAL_SIGN_PFX(인증서 .pfx 경로) · CAL_SIGN_PASS(비밀번호)가 있고 signtool 이 있을 때만."""
    import os
    pfx = os.environ.get("CAL_SIGN_PFX")
    if not pfx:
        return
    subprocess.run(["signtool", "sign", "/f", pfx, "/p", os.environ.get("CAL_SIGN_PASS", ""), "/fd", "SHA256",
                    "/tr", "http://timestamp.digicert.com", "/td", "SHA256", str(path)], check=True)
    print("서명함:", path.name)


def main():
    shutil.rmtree(ba.STAGE / ba.NAME, ignore_errors=True)
    extra = ["--add-data", f"{CLIENT};."] if CLIENT.exists() else []
    print("구글 로그인 정보:", "넣음 (google_client.json)" if CLIENT.exists() else "없음 → 사용자가 직접 만들어야 함")
    ba.build(ROOT / "app" / "static" / "icon.ico", extra)
    app_dir = ba.STAGE / ba.NAME
    sign(app_dir / f"{ba.NAME}.exe")   # 서명은 압축하기 전에 (설치되는 프로그램 본체)
    shutil.rmtree(WORK, ignore_errors=True)
    WORK.mkdir(parents=True)
    payload = WORK / "payload.zip"
    with zipfile.ZipFile(payload, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
        for f in app_dir.rglob("*"):
            if f.is_file():
                z.write(f, f.relative_to(app_dir))
    OUT.mkdir(exist_ok=True)
    name = "캘린더_설치"
    try:
        (OUT / f"{name}.exe").unlink(missing_ok=True)
    except PermissionError:   # 예전 설치 파일이 실행 중이면 덮어쓸 수 없다 → 번호를 붙인 새 이름으로
        n = 2
        while (OUT / f"{name}_{n}.exe").exists() and n < 50:
            n += 1
        name = f"{name}_{n}"
        print("예전 설치 파일이 실행 중이라 새 이름으로 만듭니다:", name)
    subprocess.run([
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean", "--onefile", "--windowed",
        "--name", name, "--icon", str(ROOT / "app" / "static" / "icon.ico"),
        "--distpath", str(OUT), "--workpath", str(WORK / "work"), "--specpath", str(WORK),
        "--add-data", f"{payload};.", str(ROOT / "tools" / "installer.py"),
    ], cwd=ROOT, check=True)
    sign(OUT / f"{name}.exe")
    print("만들었습니다:", OUT / f"{name}.exe")


if __name__ == "__main__":
    main()
