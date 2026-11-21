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
