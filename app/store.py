"""로컬 캐시 (SQLite). 네이버 일정 원문과 구글 일정 완료 표시를 저장한다."""
import sqlite3
import threading
from pathlib import Path


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.lock = threading.Lock()
        with self.lock, self.db:
            self.db.executescript(
                """
                CREATE TABLE IF NOT EXISTS naver_cal (
                    url TEXT PRIMARY KEY, name TEXT, color TEXT, ctag TEXT
                );
                CREATE TABLE IF NOT EXISTS naver_event (
                    href TEXT PRIMARY KEY, cal_url TEXT, etag TEXT, raw TEXT,
                    uid TEXT, start TEXT, end TEXT, recurring INTEGER
                );
                CREATE INDEX IF NOT EXISTS ix_ne_range ON naver_event(start, end);
                CREATE TABLE IF NOT EXISTS google_done (key TEXT PRIMARY KEY);
                -- 네이버가 완료 표시를 받지 않는 일정(네이버 예약 등): 이 대시보드에서만 완료로 보인다
                CREATE TABLE IF NOT EXISTS naver_done (href TEXT PRIMARY KEY);
                -- 구글에서 받은 일정 저장본 (인터넷이 안 될 때 이것을 보여 준다)
                CREATE TABLE IF NOT EXISTS google_cache (key TEXT PRIMARY KEY, ts REAL, data TEXT);
                """
            )
            have = {r[1] for r in self.db.execute("PRAGMA table_info(naver_event)")}
            for col in ("summary", "description", "location", "cat_id", "cat_color"):
                if col not in have:  # 검색·범주용 칸 (예전 캐시는 NULL → 시작할 때 채움)
                    self.db.execute(f"ALTER TABLE naver_event ADD COLUMN {col} TEXT")

    def q(self, sql, args=()):
        with self.lock:
            return self.db.execute(sql, args).fetchall()

    def x(self, sql, args=()):
        with self.lock, self.db:
            self.db.execute(sql, args)

    def xmany(self, sql, rows):
        with self.lock, self.db:
            self.db.executemany(sql, rows)


# ---------- 반복 일정 완료 (이 프로그램에서만) ----------
# 완료 표시 표(naver_done.href / google_done.key)에 세 가지를 넣는다:
#   series        → 반복 전체 완료
#   occ           → 이 회차만 완료
#   "!" + occ     → 반복 전체 완료 중 이 회차만 완료 해제
def series_done(done: set, occ: str, series: str) -> bool:
    return occ in done or (series in done and "!" + occ not in done)


def set_series_done(store: "Store", table: str, col: str, occ: str, series: str, done: bool, scope: str):
    """occ 는 series 로 시작해야 한다 (반복 전체를 바꿀 때 회차 기록을 같이 지운다)."""
    with store.lock, store.db:
        ex = store.db.execute
        if scope == "all":
            pre = series + "|" if table == "naver_done" else series + "_"
            ex(f"DELETE FROM {table} WHERE {col}=? OR substr({col},1,?)=? OR substr({col},1,?)=?",
               (series, len(pre), pre, len(pre) + 1, "!" + pre))
            if done:
                ex(f"INSERT OR IGNORE INTO {table}({col}) VALUES(?)", (series,))
            return
        ex(f"DELETE FROM {table} WHERE {col} IN (?, ?)", (occ, "!" + occ))
        if done:
            ex(f"INSERT OR IGNORE INTO {table}({col}) VALUES(?)", (occ,))
        elif store.db.execute(f"SELECT 1 FROM {table} WHERE {col}=?", (series,)).fetchone():
            ex(f"INSERT OR IGNORE INTO {table}({col}) VALUES(?)", ("!" + occ,))
