"""옵시디언 보관함 Git 백업 (옵시디언 'Obsidian Git' 플러그인처럼).

- 지금 백업: 바뀐 파일 모두 커밋 → (원격이 있으면) 최신 받아 합치기 → 올리기
- 자동: N분마다 · 고친 뒤 N분 동안 더 안 고치면 · 켤 때 최신 받기 · 끌 때 백업
- 설정·기록은 data/backup.json
- git 은 이 PC 에 깔린 것을 쓴다. 로그인은 Git 자격 증명 관리자(GitHub 로그인 창)가 맡는다.
"""
import hashlib
import json
import os
import re
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path

DEFAULTS = {
    "enabled": False,                     # 백업 켜기 (끄면 자동·수동 모두 하지 않는다)
    "folder": "",                         # 백업할 폴더 (Git 저장소 맨 위 폴더)
    "message": "vault backup: {{date}}",  # 커밋 메시지. {{date}} = 2026-11-20 19:40:00, {{files}} = 바뀐 파일 수
    "interval": 0,                        # N분마다 자동 백업 (0 = 끔)
    "idle": 0,                            # 고친 뒤 N분 동안 더 안 고치면 백업 (0 = 끔)
    "pullOnStart": True,                  # 켤 때 최신 받기
    "backupOnExit": True,                 # 끌 때 백업
    "pullBeforePush": True,               # 올리기 전에 최신 받아 합치기
}
REMOTE_RE = re.compile(r"^(https://[^\s]+|ssh://[^\s]+|git@[\w.\-]+:[^\s]+)$")
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)   # exe 에서 git 을 부를 때 검은 창이 번쩍이지 않게


class GitError(Exception):
    pass


class Backup:
    def __init__(self, data_dir: Path):
        self.path = data_dir / "backup.json"
        self.cfg = dict(DEFAULTS)
        self.log = []          # 최근 기록 (새것이 앞)
        self.last = {}         # 마지막 백업 시각·결과
        if self.path.exists():
            try:
                raw = json.loads(self.path.read_text(encoding="utf-8"))
                self.cfg.update({k: v for k, v in raw.get("cfg", {}).items() if k in DEFAULTS})
                self.log = raw.get("log", [])[:30]
                self.last = raw.get("last", {})
            except Exception:
                pass
        self.lock = threading.Lock()
        self._sig = None             # 지금 바뀐 내용 표시 (고친 뒤 기다리기용)
        self._sig_since = 0.0
        self._backed_sig = None
        self._last_auto = time.time()
        self._exit_done = False

    # ---------- 저장 ----------
    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"cfg": self.cfg, "log": self.log[:30], "last": self.last}, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(self.path)

    def set_cfg(self, changes: dict):
        for k, v in changes.items():
            if k not in DEFAULTS:
                continue
            if k == "folder":
                v = str(v or "").strip().strip('"')
                if v and not Path(v).is_dir():
                    raise ValueError("폴더를 찾을 수 없습니다: " + v)
            elif k in ("interval", "idle"):
                v = max(0, min(24 * 60, int(v or 0)))
            elif k == "message":
                v = str(v or "").strip()[:200] or DEFAULTS["message"]
            else:
                v = bool(v)
            self.cfg[k] = v
        self.save()

    def _note(self, kind: str, ok: bool, text: str):
        item = {"at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "kind": kind, "ok": ok, "text": text}
        self.log.insert(0, item)
        self.log = self.log[:30]
        if kind in ("backup", "auto", "exit"):
            self.last = item
        self.save()
        return item

    # ---------- git ----------
    @property
    def folder(self) -> Path | None:
        f = self.cfg.get("folder")
        return Path(f) if f and Path(f).is_dir() else None

    def _need_on(self):
        if not self.cfg.get("enabled"):
            raise GitError("Git 백업이 꺼져 있습니다. 설정에서 켜 주세요.")

    def git(self, *args, check=True, timeout=120) -> str:
        f = self.folder
        if not f:
            raise GitError("백업할 폴더를 먼저 정해 주세요.")
        env = dict(os.environ, GIT_TERMINAL_PROMPT="0", LC_ALL="C.UTF-8")
        try:
            r = subprocess.run(["git", "-c", "core.quotepath=false", *args], cwd=f, capture_output=True, timeout=timeout,
                               env=env, creationflags=NO_WINDOW)
        except FileNotFoundError:
            raise GitError("이 PC 에 Git 이 없습니다. https://git-scm.com 에서 설치해 주세요.")
        except subprocess.TimeoutExpired:
            raise GitError(f"git {args[0]} 이(가) {timeout}초 안에 끝나지 않았습니다 (인터넷·로그인 확인).")
        out = (r.stdout or b"").decode("utf-8", "replace").strip()
        err = (r.stderr or b"").decode("utf-8", "replace").strip()
        if check and r.returncode != 0:
            raise GitError(err or out or f"git {args[0]} 실패")
        return out

    def is_repo(self) -> bool:
        """정한 폴더가 Git 저장소의 '맨 위' 폴더일 때만 (다른 저장소 안의 하위 폴더는 아님)."""
        f = self.folder
        if not f:
            return False
        try:
            top = self.git("rev-parse", "--show-toplevel", timeout=15)
        except GitError:
            return False
        return Path(top).resolve() == f.resolve()

    def remote(self) -> str:
        try:
            return self.git("remote", "get-url", "origin", timeout=15)
        except GitError:
            return ""

    def branch(self) -> str:
        try:
            return self.git("rev-parse", "--abbrev-ref", "HEAD", timeout=15)
        except GitError:
            return ""

    def changes(self) -> list[str]:
        out = self.git("status", "--porcelain", timeout=30)
        return [ln[3:] for ln in out.splitlines() if ln.strip()]

    def status(self):
        info = {"cfg": self.cfg, "log": self.log[:10], "last": self.last, "folder": str(self.folder or ""),
                "isRepo": False, "remote": "", "branch": "", "changes": 0, "busy": self.lock.locked()}
        if not self.cfg.get("enabled") or not self.cfg.get("folder"):
            return info
        if not self.folder:
            info["error"] = "폴더를 찾을 수 없습니다."
            return info
        try:
            info["isRepo"] = self.is_repo()
            if info["isRepo"]:
                info.update(remote=self.remote(), branch=self.branch(), changes=len(self.changes()))
        except GitError as e:
            info["error"] = str(e)
        return info

    # ---------- 저장소 연결 ----------
    def connect(self, remote: str):
        """폴더를 원격 저장소에 연결한다. 이미 있는 파일은 그대로 두고, 원격에만 있는 파일은 내려받는다.
        (같은 이름의 파일은 이 PC 쪽이 이기고, 원격의 예전 내용은 기록에 남는다)"""
        remote = (remote or "").strip()
        if not REMOTE_RE.match(remote):
            raise GitError("원격 주소는 https://github.com/… 또는 git@github.com:… 형식이어야 합니다.")
        self._need_on()
        with self.lock:
            if self.is_repo():
                if self.remote():
                    self.git("remote", "set-url", "origin", remote)
                else:
                    self.git("remote", "add", "origin", remote)
                return self._note("connect", True, f"원격 주소를 {remote} 로 정했습니다.")
            self.git("init")
            self.git("remote", "add", "origin", remote)
            self.git("fetch", "origin", timeout=300)
            heads = self.git("ls-remote", "--symref", "origin", "HEAD", timeout=60)
            m = re.search(r"refs/heads/(\S+)\s+HEAD", heads)
            branch = m.group(1) if m else "main"
            self.git("symbolic-ref", "HEAD", f"refs/heads/{branch}")   # 이 PC 의 브랜치 이름을 원격과 같게
            if self.git("ls-remote", "--heads", "origin", branch, timeout=60):
                self.git("reset", f"origin/{branch}")                      # 기록만 원격에 맞춘다 (파일은 안 건드림)
                self.git("branch", "--set-upstream-to", f"origin/{branch}")
                missing = self.git("ls-files", "--deleted", "-z").split("\0")
                missing = [m for m in missing if m]
                for i in range(0, len(missing), 50):                       # 원격에만 있는 파일 내려받기
                    self.git("checkout", "--", *missing[i:i + 50])
                text = f"{remote} 에 연결했습니다 (원격에서 파일 {len(missing)}개 받음)."
            else:
                text = f"{remote} 에 연결했습니다 (빈 저장소 · 첫 백업 때 올립니다)."
            return self._note("connect", True, text)

    # ---------- 백업 · 받기 ----------
    def _message(self, n: int) -> str:
        return (self.cfg.get("message") or DEFAULTS["message"]).replace("{{date}}", datetime.now().strftime("%Y-%m-%d %H:%M:%S")).replace("{{files}}", str(n))

    def _pull(self) -> str:
        br = self.branch()
        if not self.remote() or not br or br == "HEAD":
            return ""
        before = self.git("rev-parse", "HEAD", check=False)
        try:
            self.git("pull", "--rebase", "--autostash", "origin", br, timeout=300)
            if self.git("rev-parse", "HEAD", check=False) == before:
                return ""
            return "최신 내용을 받았습니다."
        except GitError as e:
            f = self.folder
            conflict = "CONFLICT" in str(e) or (f / ".git" / "rebase-merge").exists() or (f / ".git" / "rebase-apply").exists()
            self.git("rebase", "--abort", check=False)
            if conflict:   # 이 PC 의 커밋은 남아 있다 (올리지만 않음)
                raise GitError("같은 메모를 다른 곳에서도 고쳐서 합치지 못했습니다. 옵시디언이나 Git 프로그램에서 직접 정리해 주세요 "
                               "(이 PC 의 백업은 커밋으로 남아 있어요).\n" + str(e)[:400])
            raise GitError("최신 내용을 받지 못했습니다 (인터넷·로그인·주소 확인).\n" + str(e)[:400])

    def backup(self, kind: str = "backup"):
        self._need_on()
        if not self.lock.acquire(timeout=1 if kind != "exit" else 60):
            raise GitError("이미 백업 중입니다.")
        try:
            if not self.is_repo():
                raise GitError("정한 폴더가 Git 저장소가 아닙니다. 설정에서 원격 저장소에 연결해 주세요.")
            files = self.changes()
            committed = 0
            if files:
                self.git("add", "-A")
                self.git("commit", "-q", "-m", self._message(len(files)))
                committed = len(files)
            pulled = ""
            if self.remote():
                if self.cfg.get("pullBeforePush", True):
                    pulled = self._pull()
                ahead = self.git("rev-list", "--count", "@{u}..HEAD", check=False) if self.git("rev-parse", "--abbrev-ref", "@{u}", check=False) else "1"
                if ahead.strip() not in ("", "0"):
                    self.git("push", "-u", "origin", self.branch(), timeout=300)
                    text = f"파일 {committed}개를 백업해서 올렸습니다." if committed else "올리지 못했던 백업을 올렸습니다."
                else:
                    text = f"파일 {committed}개를 백업했습니다." if committed else "바뀐 파일이 없습니다."
            else:
                text = f"파일 {committed}개를 커밋했습니다 (원격 저장소가 없어 올리지는 않음)." if committed else "바뀐 파일이 없습니다."
            if pulled and committed == 0 and text == "바뀐 파일이 없습니다.":
                text = pulled
            self._backed_sig = self._signature()
            return self._note(kind, True, text)
        except GitError as e:
            return self._note(kind, False, str(e))
        finally:
            self.lock.release()

    def pull(self, kind: str = "pull"):
        self._need_on()
        if not self.lock.acquire(timeout=1):
            raise GitError("이미 백업 중입니다.")
        try:
            if not self.is_repo():
                raise GitError("정한 폴더가 Git 저장소가 아닙니다.")
            if not self.remote():
                raise GitError("원격 저장소가 없습니다.")
            return self._note(kind, True, self._pull() or "받을 것이 없습니다.")
        except GitError as e:
            return self._note(kind, False, str(e))
        finally:
            self.lock.release()

    # ---------- 자동 ----------
    def _signature(self):
        """바뀐 파일 목록 + 수정 시각 (같은 파일을 또 고쳐도 달라진다)."""
        try:
            files = self.changes()
        except GitError:
            return None
        if not files:
            return ""
        h = hashlib.sha1()
        for name in files:
            p = self.folder / name.strip('"').split(" -> ")[-1]
            try:
                h.update(f"{name}:{p.stat().st_mtime_ns}".encode())
            except OSError:
                h.update(name.encode())
        return h.hexdigest()

    def tick(self):
        """20초마다: 'N분마다' · '고친 뒤 N분' 자동 백업."""
        if not self.cfg.get("enabled") or not self.cfg.get("folder") or self.lock.locked() or not self.is_repo():
            return
        now = time.time()
        interval, idle = int(self.cfg.get("interval") or 0), int(self.cfg.get("idle") or 0)
        if not interval and not idle:
            return
        sig = self._signature()
        if sig != self._sig:
            self._sig, self._sig_since = sig, now
        if not sig or sig == self._backed_sig:
            return
        due = (interval and now - self._last_auto >= interval * 60) or (idle and now - self._sig_since >= idle * 60)
        if due:
            self._last_auto = now
            self.backup("auto")

    def start(self):
        def loop():
            time.sleep(3)
            if self.cfg.get("enabled") and self.cfg.get("pullOnStart") and self.cfg.get("folder"):
                try:
                    if self.is_repo() and self.remote():
                        self.pull("start")
                except Exception:
                    pass
            while True:
                try:
                    self.tick()
                except Exception:
                    pass
                time.sleep(20)
        threading.Thread(target=loop, daemon=True).start()

    def on_exit(self):
        """프로그램을 끌 때 (한 번만)."""
        if self._exit_done:
            return
        self._exit_done = True
        if not (self.cfg.get("enabled") and self.cfg.get("backupOnExit") and self.cfg.get("folder")):
            return
        try:
            if self.is_repo() and self.changes():   # 바뀐 것이 있을 때만 (끄는 시간을 늘리지 않게)
                self.backup("exit")
        except Exception:
            pass
