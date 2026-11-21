"""Git 백업: 꺼져 있으면 아무것도 안 함 · 연결 · 백업 · 받기 · 충돌 알림 (임시 저장소로)."""
import re
import subprocess

import pytest

import app.backup as B


def g(cwd, *a):
    return subprocess.run(["git", *a], cwd=cwd, capture_output=True, text=True, encoding="utf-8", check=True).stdout.strip()


@pytest.fixture()
def repo(tmp_path, monkeypatch):
    monkeypatch.setattr(B, "REMOTE_RE", re.compile(r".+"))   # 시험: 로컬 경로를 원격으로
    for k in ("GIT_AUTHOR_NAME", "GIT_COMMITTER_NAME"):
        monkeypatch.setenv(k, "t")
    for k in ("GIT_AUTHOR_EMAIL", "GIT_COMMITTER_EMAIL"):
        monkeypatch.setenv(k, "t@t")
    remote = tmp_path / "remote.git"
    g(tmp_path, "init", "-q", "--bare", "-b", "main", str(remote))
    other = tmp_path / "other"
    g(tmp_path, "clone", "-q", str(remote), str(other))
    (other / "원격.md").write_text("원격", encoding="utf-8")
    g(other, "add", "-A")
    g(other, "commit", "-qm", "init")
    g(other, "push", "-q", "origin", "HEAD:main")
    vault = tmp_path / "vault"
    vault.mkdir()
    (vault / "이PC.md").write_text("이 PC", encoding="utf-8")
    bk = B.Backup(tmp_path / "data")
    bk.set_cfg({"folder": str(vault)})
    return bk, vault, remote, other


def push_from_other(other, name, text):
    g(other, "pull", "-q", "origin", "main")
    (other / name).write_text(text, encoding="utf-8")
    g(other, "add", "-A")
    g(other, "commit", "-qm", "c")
    g(other, "push", "-q", "origin", "HEAD:main")


def test_off_does_nothing(repo):
    bk, vault, remote, _ = repo
    with pytest.raises(B.GitError):
        bk.backup()
    with pytest.raises(B.GitError):
        bk.connect(str(remote))
    bk.on_exit()
    assert not (vault / ".git").exists()


def test_connect_backup_pull(repo):
    bk, vault, remote, other = repo
    bk.set_cfg({"enabled": True})
    bk.connect(str(remote))
    assert (vault / "원격.md").exists()                       # 원격에만 있던 파일을 받음
    assert bk.backup()["ok"]
    assert g(remote, "log", "--format=%s", "-1").startswith("vault backup: ")
    push_from_other(other, "새.md", "x")
    assert bk.pull()["ok"] and (vault / "새.md").exists()


def test_conflict_is_reported(repo):
    bk, vault, remote, other = repo
    bk.set_cfg({"enabled": True})
    bk.connect(str(remote))
    bk.backup()
    push_from_other(other, "이PC.md", "다른 곳")
    (vault / "이PC.md").write_text("여기", encoding="utf-8")
    r = bk.backup()
    assert not r["ok"] and "합치지 못했습니다" in r["text"]
    assert (vault / "이PC.md").read_text(encoding="utf-8") == "여기"   # 이 PC 내용은 그대로
