"""기록 파일(data/server.log): 1MB 가 넘으면 새 파일로 넘기고 예전 것은 3개까지만 남긴다.
콘솔 없이(pythonw · exe) 실행될 때 print 도 이 기록으로 보낸다."""
import logging
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path

MAX_BYTES, KEEP = 1_000_000, 3


class _ToLog:
    """print → 기록 (줄 단위)."""

    def __init__(self, level):
        self.level, self.buf = level, ""

    def write(self, s):
        self.buf += str(s)
        while "\n" in self.buf:
            line, self.buf = self.buf.split("\n", 1)
            if line.strip():
                logging.getLogger("print").log(self.level, line.rstrip())

    def flush(self):
        pass


def setup(log: Path):
    log.parent.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger()
    if not any(isinstance(h, RotatingFileHandler) for h in root.handlers):
        h = RotatingFileHandler(log, maxBytes=MAX_BYTES, backupCount=KEEP, encoding="utf-8", delay=True)
        h.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        root.addHandler(h)
    root.setLevel(logging.INFO)
    # 요청 한 건마다 남는 기록(상태 확인이 3초마다)은 빼서 파일이 금방 커지지 않게
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    if sys.stdout is None or sys.stderr is None or Path(sys.executable).name.lower() == "pythonw.exe":
        sys.stdout, sys.stderr = _ToLog(logging.INFO), _ToLog(logging.WARNING)
