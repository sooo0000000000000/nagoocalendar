"""창 없이 대시보드 서버를 켜고 브라우저를 연다. (더블클릭으로 실행: .pyw 는 검은 창이 뜨지 않는다)

- 이미 켜져 있으면 브라우저만 연다.
- 대시보드 탭을 닫으면 잠시 뒤 서버도 스스로 꺼진다 (새로고침은 괜찮음).
- 서버 기록은 data/server.log 에 남는다. 바로 끄고 싶으면 '캘린더 끄기.pyw'.
"""
import logging
import os
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
URL = "http://127.0.0.1:8765"
os.chdir(ROOT)
os.environ["CAL_AUTO_EXIT"] = "1"   # 탭을 닫으면 서버도 꺼지게
sys.path.insert(0, str(ROOT))


def alive() -> bool:
    try:
        with urllib.request.urlopen(URL + "/api/status", timeout=2) as r:
            return r.status == 200
    except Exception:
        return False


if alive():
    webbrowser.open(URL)
    sys.exit(0)

(ROOT / "data").mkdir(exist_ok=True)
logging.basicConfig(filename=ROOT / "data" / "server.log", level=logging.INFO, encoding="utf-8",
                    format="%(asctime)s %(levelname)s %(name)s: %(message)s")
# pythonw 에는 콘솔이 없어서 print 가 실패하지 않도록 기록 파일로 돌린다
sys.stdout = sys.stderr = open(ROOT / "data" / "server.log", "a", encoding="utf-8", buffering=1)

import uvicorn  # noqa: E402


def open_when_ready():
    for _ in range(60):
        if alive():
            webbrowser.open(URL)
            return
        time.sleep(0.5)


threading.Thread(target=open_when_ready, daemon=True).start()
uvicorn.run("app.server:app", host="127.0.0.1", port=8765, log_config=None)
