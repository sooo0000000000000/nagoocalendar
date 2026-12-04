"""업데이트 확인 · 설치. GitHub 릴리스(공개 저장소)의 최신 판이 지금 버전보다 높으면 알려 주고,
눌렀을 때 릴리스에 올린 설치 파일(.exe)을 내려받아 조용히 덮어 설치한 뒤 다시 연다. 데이터(%APPDATA%\\캘린더)는 그대로.
설치 프로그램으로 깐 경우(installed.flag)에만 동작한다."""
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import niquests

from .version import REPO, VERSION

from .paths import ROOT

STATE_FILE = ROOT / "data" / "update.json"   # 마지막으로 확인한 날짜와 그때의 결과
API = f"https://api.github.com/repos/{REPO}/releases/latest"
DOWNLOAD_PREFIX = f"https://github.com/{REPO}/releases/download/"
MAX_BYTES = 400 * 1024 * 1024
state = {"available": False, "version": VERSION, "latest": None, "notes": "", "checkedAt": None, "error": None,
         "installing": False, "enabled": False}
_lock = threading.Lock()
_asset: dict = {}


def installed() -> bool:
    return getattr(sys, "frozen", False) and (Path(sys.executable).parent / "installed.flag").is_file()


state["enabled"] = installed()


def _today() -> str:
    return time.strftime("%Y-%m-%d")


def _load():
    """저장해 둔 마지막 확인 결과 (같은 날 다시 켜도 알림을 다시 보여 주기 위해)."""
    try:
        s = json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if s.get("asset"):
        _asset.update(s["asset"])
    if s.get("latest") and _ver(s["latest"]) > _ver(VERSION) and _asset.get("url"):
        state.update(available=True, latest=s["latest"], notes=s.get("notes", ""))
    return s


def _save(day: str):
    try:
        STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
        STATE_FILE.write_text(json.dumps({"day": day, "latest": state["latest"], "notes": state["notes"], "asset": dict(_asset)},
                                         ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


def _ver(s: str) -> tuple:
    return tuple(int(x) for x in re.findall(r"\d+", s.split("-")[0])[:4]) or (0,)


def check() -> dict:
    with _lock:
        try:
            r = niquests.get(API, timeout=15, headers={"Accept": "application/vnd.github+json", "User-Agent": "calendar-updater"})
            if r.status_code == 404:   # 아직 릴리스가 없거나 저장소가 비공개
                state.update(available=False, error=None)
            else:
                r.raise_for_status()
                j = r.json()
                latest = str(j.get("tag_name", "")).lstrip("vV")
                exe = next((a for a in j.get("assets", []) if str(a.get("name", "")).lower().endswith(".exe")
                            and str(a.get("browser_download_url", "")).startswith(DOWNLOAD_PREFIX)), None)
                new = bool(latest) and _ver(latest) > _ver(VERSION) and exe is not None
                _asset.clear()
                if exe:
                    _asset.update(url=exe["browser_download_url"], size=exe.get("size") or 0,
                                  sha=str(exe.get("digest") or "").removeprefix("sha256:").lower())
                state.update(available=new, latest=latest or None, notes=str(j.get("body") or "").strip()[:3000], error=None)
        except Exception as e:
            state.update(error=f"{type(e).__name__}")
        state["checkedAt"] = time.time()
        if not state["error"]:
            _save(_today())
    return dict(state)


def loop():
    """하루에 한 번만 확인한다: 그날 처음 프로그램을 켰을 때. (같은 날 다시 켜면 저번에 찾은 결과만 보여 준다)"""
    if not state["enabled"]:
        return
    saved = _load()
    if saved.get("day") == _today():
        return
    time.sleep(20)
    check()


def install() -> None:
    """내려받아 검사한 뒤 설치 프로그램을 따로 실행한다 (이 프로그램은 설치 프로그램이 끈다)."""
    if not state["enabled"]:
        raise RuntimeError("설치 프로그램으로 설치한 경우에만 자동 업데이트를 쓸 수 있어요.")
    if not state["available"] or not _asset.get("url"):
        raise RuntimeError("받을 업데이트가 없어요.")
    if state["installing"]:
        return
    state["installing"] = True
    try:
        d = Path(tempfile.mkdtemp(prefix="calendar-update-"))
        dst = d / "calendar-setup.exe"
        h, n = hashlib.sha256(), 0
        with niquests.get(_asset["url"], timeout=60, stream=True, headers={"User-Agent": "calendar-updater"}) as r:
            r.raise_for_status()
            if not str(r.url).startswith("https://"):
                raise RuntimeError("안전하지 않은 주소")
            with open(dst, "wb") as f:
                for chunk in r.iter_content(1 << 20):
                    n += len(chunk)
                    if n > MAX_BYTES:
                        raise RuntimeError("파일이 너무 커요")
                    h.update(chunk)
                    f.write(chunk)
        if _asset.get("size") and n != _asset["size"]:
            raise RuntimeError("내려받은 파일 크기가 달라요")
        if _asset.get("sha") and h.hexdigest() != _asset["sha"]:
            raise RuntimeError("내려받은 파일이 손상됐거나 바뀌었어요 (SHA-256 불일치)")
        subprocess.Popen([str(dst), "--update"], close_fds=True, creationflags=0x00000008 | 0x00000200)   # 이 창과 따로
    except Exception:
        state["installing"] = False
        raise
