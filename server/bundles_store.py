"""Strictly L3+ / Owner path-jailed inspector for failure diagnostic ZIP bundles.

Reads `<bundles_dir>/<sha256>.zip` safely in memory without
extracting to disk, sanitizes text/JSON entries, serves image entries inline, and
records download audit logs.
"""

from __future__ import annotations

import json
import re
import threading
import time
import zipfile
from pathlib import Path
from typing import Any

BUNDLE_NAME_RE = re.compile(r"^[a-f0-9]{64}\.zip$", re.IGNORECASE)

_WIN_USER_PATH_RE = re.compile(r"[A-Za-z]:\\Users\\[^\\/\s\"'<>|]+", re.IGNORECASE)
_WIN_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s\"'<>|\r\n]+")
_UNIX_HOME_RE = re.compile(r"/(?:Users|home)/[^\s\"'<>|\r\n]+")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_IPV6_RE = re.compile(r"\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{0,4}\b")
_UID_RE = re.compile(r"\bUID[:\s=]*\d{5,}\b", re.IGNORECASE)

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
TEXT_EXTS = {".log", ".txt", ".json", ".md", ".yaml", ".yml", ".csv"}


def sanitize_multiline_text(text: str, max_len: int = 16000) -> str:
    s = str(text or "")
    s = _WIN_USER_PATH_RE.sub(r"<USER_DIR>", s)
    s = _WIN_PATH_RE.sub("<path>", s)
    s = _UNIX_HOME_RE.sub("<path>", s)
    s = _EMAIL_RE.sub("<email>", s)
    s = _IPV4_RE.sub("<ip>", s)
    s = _IPV6_RE.sub("<ipv6>", s)
    s = _UID_RE.sub("UID:<redacted>", s)
    if len(s) > max_len:
        s = s[:max_len] + "\n... [truncated]"
    return s


def _entry_kind(name: str) -> str:
    ext = Path(name).suffix.lower()
    if ext in IMAGE_EXTS:
        return "image"
    if ext in TEXT_EXTS:
        return "text"
    return "other"


class FailureBundleStore:
    def __init__(self, bundles_dir: Path, audit_file: Path | None = None) -> None:
        self.bundles_dir = Path(bundles_dir)
        self.audit_file = Path(audit_file) if audit_file else None
        self._lock = threading.Lock()

    def resolve_bundle_path(self, bundle_name: str) -> Path | None:
        name = str(bundle_name or "").strip()
        if not BUNDLE_NAME_RE.match(name):
            return None
        try:
            root = self.bundles_dir.resolve()
            cand = (root / name).resolve()
            if not cand.is_relative_to(root) or not cand.is_file():
                return None
            return cand
        except Exception:
            return None

    def list_recent(self, *, limit: int = 40, include_audit: bool = False) -> dict[str, Any]:
        limit = max(1, min(100, int(limit)))
        if not self.bundles_dir.is_dir():
            return {"ok": True, "available": False, "total": 0, "bundles": []}

        files: list[tuple[float, int, Path]] = []
        try:
            for p in self.bundles_dir.iterdir():
                if not p.is_file() or not BUNDLE_NAME_RE.match(p.name):
                    continue
                try:
                    st = p.stat()
                    files.append((st.st_mtime, st.st_size, p))
                except OSError:
                    continue
        except OSError:
            return {"ok": True, "available": False, "total": 0, "bundles": []}

        files.sort(key=lambda x: x[0], reverse=True)
        total = len(files)
        out_items: list[dict[str, Any]] = []
        for mtime, size, p in files[:limit]:
            entry_count = 0
            image_count = 0
            text_count = 0
            hint = ""
            try:
                with zipfile.ZipFile(p, "r") as zf:
                    infos = [i for i in zf.infolist() if not i.is_dir()]
                    entry_count = len(infos)
                    for inf in infos:
                        k = _entry_kind(inf.filename)
                        if k == "image":
                            image_count += 1
                        elif k == "text":
                            text_count += 1
                        if not hint:
                            hint = Path(inf.filename).name
            except Exception:
                hint = "invalid_zip"
            out_items.append({
                "name": p.name,
                "short_id": p.name[:12],
                "size_bytes": size,
                "mtime": int(mtime),
                "entry_count": entry_count,
                "image_count": image_count,
                "text_count": text_count,
                "hint": sanitize_multiline_text(hint, 120),
            })

        res: dict[str, Any] = {
            "ok": True,
            "available": True,
            "total": total,
            "bundles": out_items,
        }
        if include_audit:
            res["audit_log"] = self.read_recent_audit(limit=25)
        return res

    def inspect_bundle(self, bundle_name: str) -> tuple[int, dict[str, Any]]:
        zpath = self.resolve_bundle_path(bundle_name)
        if zpath is None:
            return 404, {"ok": False, "error": "bundle_not_found"}

        entries: list[dict[str, Any]] = []
        try:
            with zipfile.ZipFile(zpath, "r") as zf:
                for inf in zf.infolist()[:60]:
                    if inf.is_dir():
                        continue
                    fname = inf.filename.replace("\\", "/").lstrip("/")
                    if ".." in Path(fname).parts:
                        continue
                    kind = _entry_kind(fname)
                    item: dict[str, Any] = {
                        "path": fname,
                        "name": Path(fname).name,
                        "size_bytes": inf.file_size,
                        "kind": kind,
                    }
                    if kind == "text" and inf.file_size <= 512 * 1024:
                        try:
                            raw = zf.read(inf.filename)
                            txt = raw.decode("utf-8", errors="replace")
                            item["preview"] = sanitize_multiline_text(txt, max_len=12000)
                        except Exception:
                            item["preview"] = ""
                    entries.append(item)
        except Exception as exc:
            return 500, {"ok": False, "error": f"zip_read_failed: {type(exc).__name__}"}

        st = zpath.stat()
        return 200, {
            "ok": True,
            "bundle": {
                "name": zpath.name,
                "size_bytes": st.st_size,
                "mtime": int(st.st_mtime),
                "entries": entries,
            },
        }

    def read_entry_image(self, bundle_name: str, entry_path: str) -> tuple[int, bytes, str]:
        zpath = self.resolve_bundle_path(bundle_name)
        if zpath is None:
            return 404, b"", "application/octet-stream"
        ep = str(entry_path or "").replace("\\", "/").lstrip("/")
        if not ep or ".." in Path(ep).parts or _entry_kind(ep) != "image":
            return 400, b"", "application/octet-stream"
        try:
            with zipfile.ZipFile(zpath, "r") as zf:
                inf = zf.getinfo(ep)
                if inf.file_size > 14 * 1024 * 1024:
                    return 413, b"", "application/octet-stream"
                raw = zf.read(inf)
        except KeyError:
            return 404, b"", "application/octet-stream"
        except Exception:
            return 500, b"", "application/octet-stream"

        ext = Path(ep).suffix.lower()
        ctype = "image/png" if ext == ".png" else ("image/webp" if ext == ".webp" else "image/jpeg")
        return 200, raw, ctype

    def record_audit(self, actor: str, tier: str, bundle_name: str, action: str = "download_bundle") -> None:
        if not self.audit_file:
            return
        entry = {
            "ts": int(time.time()),
            "actor": str(actor or ""),
            "tier": str(tier or ""),
            "bundle": str(bundle_name or ""),
            "action": action,
        }
        try:
            self.audit_file.parent.mkdir(parents=True, exist_ok=True)
            with self._lock, self.audit_file.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except Exception:
            pass

    def read_recent_audit(self, limit: int = 25) -> list[dict[str, Any]]:
        if not self.audit_file or not self.audit_file.is_file():
            return []
        rows: list[dict[str, Any]] = []
        try:
            for line in self.audit_file.read_text(encoding="utf-8", errors="replace").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                    if isinstance(obj, dict):
                        rows.append(obj)
                except Exception:
                    continue
        except Exception:
            return []
        return list(reversed(rows[-limit:]))
