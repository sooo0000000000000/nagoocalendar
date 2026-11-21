"""폴더 위치와 판 번호. 무거운 서버 코드 없이도 읽을 수 있게 따로 둔다 (프로그램 창을 먼저 띄우려고)."""
import os
import sys
from pathlib import Path

API_VERSION = 18  # 화면(app.js)과 맞춰 올린다. 다르면 화면이 '서버를 다시 시작하세요'를 띄운다


def _app_root() -> Path:
    """데이터(.env · data · credentials.json)가 있는 폴더.
    실행 파일(exe)로 묶였을 때는 exe 가 있는 폴더부터 위로 올라가며 찾는다."""
    if os.getenv("CAL_ROOT"):
        return Path(os.environ["CAL_ROOT"]).resolve()
    if getattr(sys, "frozen", False):
        exe = Path(sys.executable).resolve().parent
        for d in (exe, *exe.parents):
            if (d / "data").is_dir() or (d / ".env").is_file() or (d / "credentials.json").is_file():
                return d
        return exe
    return Path(__file__).resolve().parent.parent


ROOT = _app_root()
# 화면 파일: 코드와 함께 있는 곳 (exe 로 묶이면 그 안). 데이터 폴더(ROOT)와는 따로다
STATIC = (Path(sys._MEIPASS) / "app" / "static") if hasattr(sys, "_MEIPASS") else Path(__file__).resolve().parent / "static"
