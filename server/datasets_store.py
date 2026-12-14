"""Strictly access-controlled Private Dataset Vault (L3+ / Owner only).

Serves UID-masked hand-labeled training datasets (semantic segmentation masks &
YOLO detection labels) with opaque file tokens, path-jail validation, chunked
pre-built ZIP downloads, and append-only download audit logging.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import time
from pathlib import Path
from typing import Any

DATASET_ID_RE = re.compile(r"^[a-z0-9_-]{2,40}$")


def _parse_yolo_boxes(label_path: Path) -> list[dict[str, float | int]]:
    if not label_path.is_file():
        return []
    boxes: list[dict[str, float | int]] = []
    try:
        for line in label_path.read_text(encoding="utf-8", errors="replace").splitlines():
            parts = line.strip().split()
            if len(parts) < 5:
                continue
            cls_id = int(float(parts[0]))
            cx, cy, w, h = float(parts[1]), float(parts[2]), float(parts[3]), float(parts[4])
            boxes.append({
                "cls": cls_id,
                "cx": round(cx, 5),
                "cy": round(cy, 5),
                "w": round(w, 5),
                "h": round(h, 5),
            })
    except Exception:
        pass
    return boxes


class DatasetVaultStore:
    def __init__(self, datasets_dir: Path, audit_file: Path | None = None, cache_ttl: float = 60.0) -> None:
        self.datasets_dir = Path(datasets_dir)
        self.audit_file = Path(audit_file) if audit_file else None
        self.cache_ttl = cache_ttl
        self._lock = threading.Lock()
        self._expires_at: float = 0.0
        self._datasets: list[dict[str, Any]] = []
        self._ds_by_id: dict[str, dict[str, Any]] = {}
        self._items_by_ds: dict[str, list[dict[str, Any]]] = {}
        self._token_to_path: dict[str, Path] = {}

    def _scan(self) -> None:
        manifest_path = self.datasets_dir / "manifest.json"
        if not manifest_path.is_file():
            self._datasets = []
            self._ds_by_id = {}
            self._items_by_ds = {}
            self._token_to_path = {}
            return
        try:
            raw = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            return
        ds_list = raw.get("datasets") if isinstance(raw, dict) else []
        if not isinstance(ds_list, list):
            ds_list = []

        datasets: list[dict[str, Any]] = []
        ds_by_id: dict[str, dict[str, Any]] = {}
        items_by_ds: dict[str, list[dict[str, Any]]] = {}
        token_map: dict[str, Path] = {}

        for entry in ds_list:
            if not isinstance(entry, dict):
                continue
            ds_id = str(entry.get("id") or "").strip()
            if not DATASET_ID_RE.match(ds_id):
                continue
            ds_root = self.datasets_dir / ds_id
            if not ds_root.is_dir():
                continue
            task_type = str(entry.get("task_type") or "seg")
            img_root = ds_root / "images"
            ds_items: list[dict[str, Any]] = []

            if img_root.is_dir():
                for split_dir in sorted(img_root.iterdir()):
                    if not split_dir.is_dir():
                        continue
                    split = split_dir.name
                    for img_f in sorted(split_dir.iterdir()):
                        if not img_f.is_file() or img_f.suffix.lower() not in (".jpg", ".jpeg", ".png"):
                            continue
                        rel_img = f"{ds_id}/images/{split}/{img_f.name}"
                        img_tok = hashlib.sha256(rel_img.encode("utf-8")).hexdigest()[:22]
                        token_map[img_tok] = img_f

                        mask_tok = ""
                        boxes: list[dict[str, float | int]] = []
                        if task_type == "seg":
                            m_f = ds_root / "masks" / split / f"{img_f.stem}.png"
                            if m_f.is_file():
                                rel_m = f"{ds_id}/masks/{split}/{m_f.name}"
                                mask_tok = hashlib.sha256(rel_m.encode("utf-8")).hexdigest()[:22]
                                token_map[mask_tok] = m_f
                        else:
                            l_f = ds_root / "labels" / split / f"{img_f.stem}.txt"
                            boxes = _parse_yolo_boxes(l_f)

                        ds_items.append({
                            "id": img_tok,
                            "name": img_f.name,
                            "split": split,
                            "image_token": img_tok,
                            "mask_token": mask_tok,
                            "boxes": boxes,
                            "box_count": len(boxes),
                        })

            datasets.append(entry)
            ds_by_id[ds_id] = entry
            items_by_ds[ds_id] = ds_items

        self._datasets = datasets
        self._ds_by_id = ds_by_id
        self._items_by_ds = items_by_ds
        self._token_to_path = token_map

    def _ensure_cache(self) -> None:
        now = time.monotonic()
        with self._lock:
            if self._expires_at > now:
                return
            self._scan()
            self._expires_at = time.monotonic() + self.cache_ttl

    def list_datasets(self, *, include_audit: bool = False) -> dict[str, Any]:
        self._ensure_cache()
        with self._lock:
            out: dict[str, Any] = {
                "ok": True,
                "available": len(self._datasets) > 0,
                "datasets": list(self._datasets),
            }
        if include_audit:
            out["audit_log"] = self.read_recent_audit(limit=30)
        return out

    def query_items(
        self,
        dataset_id: str,
        *,
        split: str = "",
        q: str = "",
        offset: int = 0,
        limit: int = 24,
    ) -> tuple[int, dict[str, Any]]:
        self._ensure_cache()
        ds_id = str(dataset_id or "").strip()
        if not DATASET_ID_RE.match(ds_id):
            return 400, {"ok": False, "error": "invalid_dataset_id"}
        with self._lock:
            ds = self._ds_by_id.get(ds_id)
            items = list(self._items_by_ds.get(ds_id) or [])
        if ds is None:
            return 404, {"ok": False, "error": "dataset_not_found"}

        filtered = items
        if split and split != "all":
            filtered = [it for it in filtered if it["split"] == split]
        if q:
            ql = q.strip().lower()
            filtered = [it for it in filtered if ql in it["name"].lower()]

        offset = max(0, int(offset))
        limit = max(1, min(60, int(limit)))
        page = filtered[offset : offset + limit]
        return 200, {
            "ok": True,
            "dataset": ds,
            "total_all": len(items),
            "total_matched": len(filtered),
            "offset": offset,
            "limit": limit,
            "items": page,
        }

    def resolve_file(self, token: str) -> tuple[Path | None, str]:
        self._ensure_cache()
        tok = str(token or "").strip()
        with self._lock:
            fpath = self._token_to_path.get(tok)
        if fpath is None:
            return None, ""
        try:
            root = self.datasets_dir.resolve()
            resolved = fpath.resolve()
            if not resolved.is_relative_to(root) or not resolved.is_file():
                return None, ""
        except Exception:
            return None, ""
        ctype = "image/png" if resolved.suffix.lower() == ".png" else "image/jpeg"
        return resolved, ctype

    def resolve_archive(self, dataset_id: str) -> tuple[Path | None, str, str]:
        self._ensure_cache()
        ds_id = str(dataset_id or "").strip()
        if not DATASET_ID_RE.match(ds_id):
            return None, "", ""
        with self._lock:
            ds = self._ds_by_id.get(ds_id)
        if ds is None:
            return None, "", ""
        zname = str(ds.get("zip_filename") or f"{ds_id}.zip")
        zpath = self.datasets_dir / "archives" / zname
        try:
            root = (self.datasets_dir / "archives").resolve()
            resolved = zpath.resolve()
            if not resolved.is_relative_to(root) or not resolved.is_file():
                return None, "", ""
        except Exception:
            return None, "", ""
        return resolved, zname, str(ds.get("zip_sha256") or "")

    def record_audit(self, actor: str, tier: str, dataset_id: str, action: str = "download_zip") -> None:
        if not self.audit_file:
            return
        entry = {
            "ts": int(time.time()),
            "actor": str(actor or ""),
            "tier": str(tier or ""),
            "dataset_id": str(dataset_id or ""),
            "action": action,
        }
        try:
            self.audit_file.parent.mkdir(parents=True, exist_ok=True)
            with self._lock, self.audit_file.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except Exception:
            pass

    def read_recent_audit(self, limit: int = 30) -> list[dict[str, Any]]:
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
