import pytest

from app import google_cal
from app.google_cal import Google, WSGITimeoutError
from app.store import Store


class _Flow:
    def __init__(self, action):
        self.action = action

    def run_local_server(self, **kw):
        assert kw["timeout_seconds"]   # 끝없이 기다리지 않는다
        return self.action()


@pytest.fixture
def g(tmp_path, monkeypatch):
    (tmp_path / "credentials.json").write_text("{}", encoding="utf-8")
    obj = Google(tmp_path, Store(tmp_path / "t.db"))

    def use(action):
        monkeypatch.setattr(google_cal.InstalledAppFlow, "from_client_secrets_file", lambda *a, **k: _Flow(action))
    obj.use = use
    return obj


def _timeout():
    raise WSGITimeoutError("x")


def test_timeout_allows_retry(g):
    g.use(_timeout)
    g.connect()
    assert g.status["state"] == "error" and "다시 연결" in g.status["error"]


def test_timeout_keeps_existing_login(g):
    g._creds = object()
    g.status.update(state="connected")
    g.use(_timeout)
    g.connect()
    assert g.status == {"state": "connected", "error": None}


def test_stale_attempt_is_ignored(g):
    def old():
        g._attempt += 1   # 기다리는 사이 사용자가 '다시 시도'를 눌렀다
        g.status.update(state="connecting")
        raise WSGITimeoutError("x")
    g.use(old)
    g.connect()
    assert g.status["state"] == "connecting"
