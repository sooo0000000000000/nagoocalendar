"""캘린더를 독립 창(프로그램)으로 연다. 더블클릭으로 실행 — 브라우저·검은 창 없이 열리고, 창을 닫으면 서버도 꺼진다.
exe 로 만들려면: python tools/build_app.py
"""
import os
import sys
from pathlib import Path

if not getattr(sys, "frozen", False):   # 소스로 실행할 때: 이 폴더를 기준으로
    here = Path(__file__).resolve().parent
    os.chdir(here)
    sys.path.insert(0, str(here))

from app.desktop import main  # noqa: E402

main()
