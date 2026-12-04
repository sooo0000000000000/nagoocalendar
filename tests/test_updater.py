from app import updater


def test_version_compare():
    assert updater._ver("1.0.1") > updater._ver("1.0.0")
    assert updater._ver("v1.10.0".lstrip("v")) > updater._ver("1.9.9")
    assert not updater._ver("1.0.0") > updater._ver("1.0.0")


def test_disabled_when_not_installed(monkeypatch):
    import pytest
    monkeypatch.setitem(updater.state, "enabled", False)
    with pytest.raises(RuntimeError):
        updater.install()


def test_once_a_day(tmp_path, monkeypatch):
    import json
    monkeypatch.setattr(updater, "STATE_FILE", tmp_path / "u.json")
    monkeypatch.setitem(updater.state, "enabled", True)
    calls = []
    monkeypatch.setattr(updater, "check", lambda: calls.append(1))
    monkeypatch.setattr(updater.time, "sleep", lambda s: None)
    (tmp_path / "u.json").write_text(json.dumps({"day": updater._today()}))
    updater.loop()
    assert calls == []   # 오늘 이미 확인함
    (tmp_path / "u.json").write_text(json.dumps({"day": "2000-01-01"}))
    updater.loop()
    assert calls == [1]  # 그날 처음 켠 것
