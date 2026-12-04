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
