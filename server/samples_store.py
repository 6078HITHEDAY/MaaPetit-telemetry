"""Read-only, path-jailed visual sample gallery index for L3 (maintainer) & Owner tiers.

Strictly serves only UID-masked JPEGs under the configured `samples_dir`.
Never accesses failure ZIP bundles under `files/`, and strips raw client IDs from API responses.
"""
from __future__ import annotations

from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import threading
import time
from typing import Any

# Example filename: 20261214-070730_v0.2.6-beta.4_fb307f27c3dd_60ebb81bf5f4.jpg
_SAMPLE_NAME_RE = re.compile(
    r"^(?P<ts>\d{8}-\d{6})_v(?P<ver>[^_]+)_(?P<client>[0-9a-fA-F]+)_(?P<hash>[0-9a-fA-F]+)\.(?P<ext>jpg|jpeg|png)$"
)

EVENT_LABELS: dict[str, tuple[str, str]] = {
    "startup_ocean": ("海岸启动采样", "coastal"),
    "lighting_shift": ("光照时段切换", "coastal"),
    "gold_fish": ("海岸金边鱼影", "coastal"),
    "reticle_hit": ("抛竿瞄准命中", "coastal"),
    "reticle_miss": ("抛竿瞄准未中", "coastal"),
    "reticle_timeout": ("瞄准超时取消", "coastal"),
    "ocean_not_found": ("未找到海面/白线", "coastal"),
    "turnaround": ("海岸/路线掉头", "coastal"),
    "inland_startup": ("鱼塘启动采样", "inland_lake"),
    "inland_reticle_miss": ("鱼塘瞄准未中", "inland_lake"),
    "inland_reticle_hit": ("鱼塘瞄准命中", "inland_lake"),
    "inland_line_lost": ("鱼塘丢白线", "inland_lake"),
    "inland_gold_fish": ("鱼塘金边鱼影", "inland_lake"),
    "bazaar_startup": ("街市绕桥启动", "bazaar_bridge"),
    "bazaar_gold_fish": ("街市金边鱼影", "bazaar_bridge"),
    "bazaar_pose_lost": ("街市桥位丢失", "bazaar_bridge"),
    "bazaar_cast_escape": ("街市抛竿逃脱", "bazaar_bridge"),
    "tree_startup": ("砍树白线启动", "tree_chopping"),
    "tree_line_lost": ("砍树白线丢失", "tree_chopping"),
}

SCENE_LABELS: dict[str, str] = {
    "coastal": "海岸巡逻钓鱼",
    "inland_lake": "鱼塘自动钓鱼",
    "bazaar_bridge": "星空街市绕桥",
    "tree_chopping": "自动砍树白线",
    "other": "其他场景",
}

LIGHTING_LABELS: dict[str, str] = {
    "day_bright": "白天明亮",
    "day_overcast": "白天阴天",
    "sunset_warm": "黄昏暖光",
    "dusk_cool": "傍晚冷光",
    "night_dark": "夜间暗光",
    "night_blue": "夜间蓝光",
    "unknown": "未分类光照",
}


def _fmt_ts(raw: str) -> str:
    if len(raw) == 15 and raw[8] == "-":
        return f"{raw[0:4]}-{raw[4:6]}-{raw[6:8]} {raw[9:11]}:{raw[11:13]}:{raw[13:15]}"
    return raw


class VisualSampleStore:
    """Thread-safe, read-only scanner for UID-masked visual telemetry samples."""

    def __init__(
        self,
        samples_dir: Path,
        cache_ttl: float = 45.0,
        release_registry: Any | None = None,
    ) -> None:
        self.samples_dir = Path(samples_dir)
        self.cache_ttl = cache_ttl
        self.release_registry = release_registry
        self._lock = threading.Lock()
        self._expires_at: float = 0.0
        self._items: list[dict[str, Any]] = []
        self._id_to_path: dict[str, Path] = {}

    def _scan(self) -> tuple[list[dict[str, Any]], dict[str, Path]]:
        if not self.samples_dir.is_dir():
            return [], {}
        root = self.samples_dir.resolve()
        items: list[dict[str, Any]] = []
        id_map: dict[str, Path] = {}

        for event_dir in sorted(root.iterdir()):
            if not event_dir.is_dir():
                continue
            event = event_dir.name
            ev_label, default_scene = EVENT_LABELS.get(event, (event, "other"))
            for light_dir in sorted(event_dir.iterdir()):
                if not light_dir.is_dir():
                    continue
                lighting = light_dir.name
                light_label = LIGHTING_LABELS.get(lighting, lighting)
                try:
                    entries = list(light_dir.iterdir())
                except OSError:
                    continue
                for fpath in entries:
                    if not fpath.is_file():
                        continue
                    ext = fpath.suffix.lower()
                    if ext not in (".jpg", ".jpeg", ".png"):
                        continue
                    try:
                        st = fpath.stat()
                    except OSError:
                        continue
                    rel = f"{event}/{lighting}/{fpath.name}"
                    token = hashlib.sha256(rel.encode("utf-8")).hexdigest()[:20]
                    m = _SAMPLE_NAME_RE.match(fpath.name)
                    ts_raw = m.group("ts") if m else ""
                    version = m.group("ver") if m else ""

                    # Read optional sidecar JSON metadata if present (strip any client/path keys)
                    meta: dict[str, Any] = {}
                    sidecar = fpath.with_suffix(".json")
                    if sidecar.is_file():
                        try:
                            raw_meta = json.loads(sidecar.read_text(encoding="utf-8", errors="replace"))
                            if isinstance(raw_meta, dict):
                                for mk in (
                                    "mode",
                                    "sub_event",
                                    "line_detector",
                                    "seg_backend",
                                    "ai_conf",
                                    "bite_outcome",
                                    "cancel_reason",
                                    "frame_kind",
                                    "lighting_hint",
                                ):
                                    if mk in raw_meta and raw_meta[mk] not in (None, ""):
                                        meta[mk] = raw_meta[mk]
                        except Exception:
                            pass

                    scene = str(meta.get("mode") or default_scene)
                    if scene not in SCENE_LABELS:
                        scene = default_scene

                    id_map[token] = fpath
                    items.append({
                        "id": token,
                        "event": event,
                        "event_label": ev_label,
                        "scene": scene,
                        "scene_label": SCENE_LABELS.get(scene, scene),
                        "lighting": lighting,
                        "lighting_label": light_label,
                        "version": version,
                        "ts": _fmt_ts(ts_raw),
                        "mtime": int(st.st_mtime),
                        "size_kb": round(st.st_size / 1024.0, 1),
                        "meta": meta,
                    })

        items.sort(key=lambda x: (x["mtime"], x["ts"]), reverse=True)
        return items, id_map

    def _ensure_cache(self) -> tuple[list[dict[str, Any]], dict[str, Path]]:
        now = time.monotonic()
        with self._lock:
            if self._expires_at > now:
                return self._items, self._id_to_path
        items, id_map = self._scan()
        with self._lock:
            self._items = items
            self._id_to_path = id_map
            self._expires_at = time.monotonic() + self.cache_ttl
            return self._items, self._id_to_path

    def query(
        self,
        *,
        scene: str = "",
        event: str = "",
        lighting: str = "",
        version: str = "",
        include_unreleased: bool = False,
        offset: int = 0,
        limit: int = 36,
    ) -> dict[str, Any]:
        items, _ = self._ensure_cache()
        if not include_unreleased and self.release_registry is not None:
            items = [
                it
                for it in items
                if not it["version"] or self.release_registry.is_published(it["version"])
            ]
        scene_f = Counter(it["scene"] for it in items)
        event_f = Counter(it["event"] for it in items)
        light_f = Counter(it["lighting"] for it in items)
        ver_f = Counter(it["version"] for it in items if it["version"])

        filtered = items
        if scene:
            filtered = [it for it in filtered if it["scene"] == scene]
        if event:
            filtered = [it for it in filtered if it["event"] == event]
        if lighting:
            filtered = [it for it in filtered if it["lighting"] == lighting]
        if version:
            filtered = [it for it in filtered if it["version"] == version]

        offset = max(0, int(offset))
        limit = max(1, min(72, int(limit)))
        page = filtered[offset : offset + limit]

        return {
            "total_all": len(items),
            "total_matched": len(filtered),
            "offset": offset,
            "limit": limit,
            "facets": {
                "scenes": [
                    {"id": k, "label": SCENE_LABELS.get(k, k), "count": c}
                    for k, c in scene_f.most_common()
                ],
                "events": [
                    {"id": k, "label": EVENT_LABELS.get(k, (k, "other"))[0], "scene": EVENT_LABELS.get(k, (k, "other"))[1], "count": c}
                    for k, c in event_f.most_common()
                ],
                "lighting": [
                    {"id": k, "label": LIGHTING_LABELS.get(k, k), "count": c}
                    for k, c in light_f.most_common()
                ],
                "versions": [
                    {"id": k, "count": c}
                    for k, c in ver_f.most_common(12)
                ],
            },
            "items": page,
        }

    def resolve_image(self, token: str) -> tuple[Path | None, str]:
        _, id_map = self._ensure_cache()
        fpath = id_map.get(str(token or "").strip())
        if fpath is None:
            return None, ""
        try:
            root = self.samples_dir.resolve()
            resolved = fpath.resolve()
            if not resolved.is_relative_to(root) or not resolved.is_file():
                return None, ""
        except Exception:
            return None, ""
        ctype = "image/png" if resolved.suffix.lower() == ".png" else "image/jpeg"
        return resolved, ctype
