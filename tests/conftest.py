"""자동 시험 준비: 진짜 데이터(data/ · 연결한 폴더)를 건드리지 않게 임시 폴더를 프로그램 폴더로 쓴다.
실행:  python -m pytest -q
"""
import os
import sys
import tempfile
from pathlib import Path

import pytest

_TMP = Path(tempfile.mkdtemp(prefix="cal-test-"))
(_TMP / "data").mkdir()
os.environ["CAL_ROOT"] = str(_TMP)          # app.paths 가 이 폴더를 프로그램 폴더로 쓴다
for k in ("NAVER_ID", "NAVER_APP_PASSWORD", "GEMINI_API_KEY"):   # 네이버 · AI 에 실제로 접속하지 않게
    os.environ.pop(k, None)
os.environ["DOTENV_DISABLED"] = "1"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


@pytest.fixture(scope="session")
def root():
    return _TMP


@pytest.fixture(scope="session")
def server():
    import app.server as s
    return s


@pytest.fixture()
def client(server):
    """첫 화면을 열어 접근 토큰 쿠키를 받은 시험용 브라우저."""
    from fastapi.testclient import TestClient
    c = TestClient(server.app, base_url="http://127.0.0.1:8765")
    c.get("/")
    return c


@pytest.fixture()
def vault(tmp_path):
    """작은 옵시디언 보관함: .obsidian · 칸반 폴더 두 개 · 메모 · 첨부 파일."""
    v = tmp_path / "vault"
    (v / ".obsidian").mkdir(parents=True)
    todo = v / "할 일"
    (todo / "1. 진행중").mkdir(parents=True)
    (todo / "2. 완료").mkdir()
    (todo / "1. 진행중" / "보고서 쓰기.md").write_text("---\n마감일: 2026-11-25\n---\n- [ ] 초안\n", encoding="utf-8")
    (todo / "2. 완료" / "끝난 일.md").write_text("---\n마감일: 2026-11-10\n---\n다 했음\n", encoding="utf-8")
    (v / "보고서 (최종).hwpx").write_bytes(b"hwpx")
    return v
