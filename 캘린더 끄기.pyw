"""'캘린더 켜기.pyw' 로 켠 대시보드 서버를 끈다. (더블클릭으로 실행)"""
import urllib.request
from pathlib import Path

try:   # 서버가 켤 때 남겨 둔 내부 API 접근 토큰
    token = (Path(__file__).resolve().parent / "data" / ".api_token").read_text(encoding="utf-8").strip()
except OSError:
    token = ""
try:
    req = urllib.request.Request("http://127.0.0.1:8765/api/shutdown", method="POST", headers={"X-Cal-Token": token})
    urllib.request.urlopen(req, timeout=3)
except Exception:
    pass  # 이미 꺼져 있음
