"""폴더 위치와 판 번호. 무거운 서버 코드 없이도 읽을 수 있게 따로 둔다 (프로그램 창을 먼저 띄우려고)."""
import os
import sys
from pathlib import Path

API_VERSION = 28  # 화면(app.js)과 맞춰 올린다. 다르면 화면이 '서버를 다시 시작하세요'를 띄운다


def _app_root() -> Path:
    """데이터(.env · data · credentials.json)가 있는 폴더.
    실행 파일(exe)로 묶였을 때는 exe 가 있는 폴더부터 위로 올라가며 찾는다."""
    if os.getenv("CAL_ROOT"):
        return Path(os.environ["CAL_ROOT"]).resolve()
    if getattr(sys, "frozen", False):
        exe = Path(sys.executable).resolve().parent
        if (exe / "installed.flag").is_file():   # 설치 프로그램으로 깔린 것: 데이터는 사용자별 폴더에 (업데이트해도 남는다)
            d = Path(os.getenv("APPDATA") or Path.home()) / "캘린더"
            d.mkdir(parents=True, exist_ok=True)
            return d
        for d in (exe, *exe.parents):
            if (d / "data").is_dir() or (d / ".env").is_file() or (d / "credentials.json").is_file():
                return d
        return exe
    return Path(__file__).resolve().parent.parent


ROOT = _app_root()
# 프로그램에 넣어 둔 구글 OAuth 클라이언트 (있으면 사용자는 credentials.json 을 만들 필요 없이 로그인만 한다)
BUNDLED_GOOGLE_CLIENT = (Path(sys._MEIPASS) / "google_client.json") if hasattr(sys, "_MEIPASS") else Path(__file__).resolve().parent.parent / "google_client.json"
# 화면 파일: 코드와 함께 있는 곳 (exe 로 묶이면 그 안). 데이터 폴더(ROOT)와는 따로다
STATIC = (Path(sys._MEIPASS) / "app" / "static") if hasattr(sys, "_MEIPASS") else Path(__file__).resolve().parent / "static"
