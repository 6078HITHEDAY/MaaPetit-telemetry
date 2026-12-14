"""Path-jailed in-memory Failure Diagnostic ZIP bundle inspector (L3+ / Owner)."""

from __future__ import annotations

from pathlib import Path
import re
from typing import Any
import zipfile

from app.core.security import safe_resolve_under, sanitize_multiline_text

BUNDLE_NAME_RE = re.compile(r"^[a-f0-9]{64}\.zip$", re.IGNORECASE)
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}
TEXT_EXTS = {".log", ".txt", ".json", ".md", ".yaml", ".yml", ".csv"}


def _entry_kind(name: str) -> str:
    ext = Path(name).suffix.lower()
    if ext in IMAGE_EXTS:
        return "image"
    if ext in TEXT_EXTS:
        return "text"
    return "other"


class BundlesService:
    def __init__(self, bundles_dir: Path) -> None:
        self.bundles_dir = Path(bundles_dir)

    def resolve_bundle_path(self, bundle_name: str) -> Path | None:
        name = str(bundle_name or "").strip()
        if not BUNDLE_NAME_RE.match(name) or not self.bundles_dir.is_dir():
            return None
        cand = safe_resolve_under(self.bundles_dir, name)
        if cand is None or not cand.is_file():
            return None
        return cand

    def list_recent(self, *, limit: int = 40) -> dict[str, Any]:
        limit = max(1, min(100, int(limit)))
        if not self.bundles_dir.is_dir():
            return {"ok": True, "available": False, "total": 0, "bundles": []}

        files: list[tuple[float, int, Path]] = []
        for p in self.bundles_dir.iterdir():
            if not p.is_file() or not BUNDLE_NAME_RE.match(p.name):
                continue
            try:
                st = p.stat()
                files.append((st.st_mtime, st.st_size, p))
            except OSError:
                continue

        files.sort(key=lambda x: x[0], reverse=True)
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

        return {"ok": True, "available": True, "total": len(files), "bundles": out_items}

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
                            txt = zf.read(inf.filename).decode("utf-8", errors="replace")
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
