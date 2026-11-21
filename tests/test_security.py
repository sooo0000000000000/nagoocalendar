"""보안: 다른 주소 · 다른 사이트 · 토큰 없는 요청 막기, 파일 열기 제한."""
import pytest


def test_api_needs_token(server):
    from fastapi.testclient import TestClient
    c = TestClient(server.app, base_url="http://127.0.0.1:8765")
    assert c.get("/api/kanban/boards").status_code == 401          # 토큰 없음
    assert c.get("/api/status").status_code == 200                 # 판 번호 확인은 열림
    assert c.get("/static/icon.svg").status_code == 200            # 화면 파일은 그대로
    r = c.get("/")
    cookie = r.headers["set-cookie"]
    assert "cal_token=" in cookie and "HttpOnly" in cookie and "SameSite=strict" in cookie
    assert c.get("/api/kanban/boards").status_code == 200          # 쿠키를 받은 뒤


def test_token_header(server):
    from fastapi.testclient import TestClient
    c = TestClient(server.app, base_url="http://127.0.0.1:8765")
    assert c.get("/api/kanban/boards", headers={"X-Cal-Token": server.API_TOKEN}).status_code == 200
    assert c.get("/api/kanban/boards", headers={"X-Cal-Token": "x"}).status_code == 401


def test_rebinding_and_csrf(client):
    assert client.get("/api/kanban/boards", headers={"Host": "evil.example"}).status_code == 403
    assert client.post("/api/files/pick", json={}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert client.put("/api/settings", json={}, headers={"Sec-Fetch-Site": "cross-site"}).status_code == 403


def test_security_headers(client):
    r = client.get("/")
    assert r.headers["x-frame-options"] == "DENY"
    assert r.headers["x-content-type-options"] == "nosniff"


@pytest.mark.parametrize("raw,ok", [
    ("file:///C:/Users/a%20b.hwpx", True),
    ("C:\\x\\y.xlsx", True),
    ("file://server/share/a.docx", False),     # 네트워크 경로
    ("\\\\server\\share\\a.docx", False),
    ("../../etc/passwd", False),
])
def test_local_path(server, raw, ok):
    from fastapi import HTTPException
    if ok:
        assert str(server._local_path(raw))[1:3] == ":\\"
    else:
        with pytest.raises(HTTPException):
            server._local_path(raw)


def test_open_blocks_executables(client, tmp_path):
    exe = tmp_path / "run.exe"
    exe.write_bytes(b"MZ")
    r = client.post("/api/files/open", json={"path": str(exe)})
    assert r.status_code == 400 and ".exe" in r.json()["detail"]
    assert client.post("/api/files/open", json={"path": str(tmp_path / "없음.hwpx")}).status_code == 404
