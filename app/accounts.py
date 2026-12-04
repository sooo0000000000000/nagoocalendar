"""계정 정보 보관. 네이버 앱 비밀번호는 윈도 계정으로 암호화(DPAPI)해서 data/accounts.json 에 둔다.
(다른 윈도 계정이나 다른 PC 로 파일을 옮겨도 풀 수 없다.) 예전 방식인 .env 도 그대로 읽는다."""
import base64
import ctypes
import json
import os
from ctypes import wintypes
from pathlib import Path


class _Blob(ctypes.Structure):
    _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _blob(data: bytes) -> tuple[_Blob, ctypes.Array]:
    buf = ctypes.create_string_buffer(data, len(data))
    return _Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), buf


def _crypt(data: bytes, protect: bool) -> bytes:
    inp, _keep = _blob(data)
    out = _Blob()
    fn = ctypes.windll.crypt32.CryptProtectData if protect else ctypes.windll.crypt32.CryptUnprotectData
    if not fn(ctypes.byref(inp), None, None, None, None, 0, ctypes.byref(out)):
        raise OSError("암호화 실패")
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


def seal(text: str) -> str:
    return base64.b64encode(_crypt(text.encode("utf-8"), True)).decode("ascii")


def unseal(token: str) -> str:
    return _crypt(base64.b64decode(token), False).decode("utf-8")


class Accounts:
    def __init__(self, root: Path):
        self.file = root / "data" / "accounts.json"

    def _read(self) -> dict:
        try:
            return json.loads(self.file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def naver(self) -> tuple[str, str] | None:
        """(아이디, 앱 비밀번호). 저장한 것이 없으면 .env 의 NAVER_ID · NAVER_APP_PASSWORD."""
        n = self._read().get("naver")
        if n:
            try:
                return n["id"], unseal(n["pw"])
            except Exception:
                return None
        uid, pw = os.getenv("NAVER_ID"), os.getenv("NAVER_APP_PASSWORD")
        return (uid.strip(), pw.strip()) if uid and pw else None

    def save_naver(self, uid: str, pw: str):
        d = self._read()
        d["naver"] = {"id": uid, "pw": seal(pw)}
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(d), encoding="utf-8")

    def gemini(self) -> str:
        k = self._read().get("gemini")
        if k:
            try:
                return unseal(k)
            except Exception:
                return ""
        return (os.getenv("GEMINI_API_KEY") or "").strip()

    def save_gemini(self, key: str):
        d = self._read()
        if key:
            d["gemini"] = seal(key)
        else:
            d.pop("gemini", None)
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(d), encoding="utf-8")

    def forget_naver(self):
        d = self._read()
        d.pop("naver", None)
        self.file.parent.mkdir(parents=True, exist_ok=True)
        self.file.write_text(json.dumps(d), encoding="utf-8")
