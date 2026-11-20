"""'캘린더 켜기.pyw' 로 켠 대시보드 서버를 끈다. (더블클릭으로 실행)"""
import urllib.request

try:
    urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8765/api/shutdown", method="POST"), timeout=3)
except Exception:
    pass  # 이미 꺼져 있음
