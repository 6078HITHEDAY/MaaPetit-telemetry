"""Sample curation, dataset management, collaborative annotation locking, review & ZIP release service."""

from __future__ import annotations

from collections import Counter
from datetime import datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
import re
import shutil
from typing import Any
import yaml
import zipfile

from sqlalchemy import case, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import safe_resolve_under
from app.db.base import utcnow
from app.db.models import (
    Annotation,
    Dataset,
    DatasetItem,
    DatasetRelease,
    OfficialRelease,
    RawSample,
)
from app.services.auth_service import record_audit
from app.services.github_service import normalize_version
from app.services.imaging import (
    format_yolo_txt,
    hamming_distance_hex,
    inspect_image_and_phash,
    parse_yolo_txt,
    rasterize_polygons_to_mask,
    validate_polygons,
    validate_yolo_boxes,
)

DATASET_ID_RE = re.compile(r"^[a-z0-9_-]{2,40}$")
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

ALLOWED_META_KEYS = (
    "mode",
    "sub_event",
    "line_detector",
    "seg_backend",
    "ai_conf",
    "bite_outcome",
    "cancel_reason",
    "frame_kind",
    "lighting_hint",
)


def _parse_sample_ts(raw: str) -> datetime | None:
    if len(raw) == 15 and raw[8] == "-":
        try:
            return datetime.strptime(raw, "%Y%m%d-%H%M%S").replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


def _sample_dict(s: RawSample) -> dict[str, Any]:
    ev_label, _ = EVENT_LABELS.get(s.event, (s.event, s.scene))
    return {
        "id": s.token,
        "sample_id": s.id,
        "event": s.event,
        "event_label": ev_label,
        "scene": s.scene,
        "scene_label": SCENE_LABELS.get(s.scene, s.scene),
        "lighting": s.lighting,
        "lighting_label": LIGHTING_LABELS.get(s.lighting, s.lighting),
        "version": s.version,
        "ts": s.captured_at.strftime("%Y-%m-%d %H:%M:%S") if s.captured_at else "",
        "width": s.width,
        "height": s.height,
        "size_kb": round(s.size_bytes / 1024.0, 1),
        "sha256": s.sha256,
        "phash": s.phash,
        "meta": s.meta,
        "triage_status": s.triage_status,
        "triage_source": s.triage_source,
        "triage_by": s.triage_by,
        "triage_note": s.triage_note,
        "triage_confidence": s.triage_confidence,
    }


async def sync_samples_dir(db: AsyncSession, settings: Settings) -> dict[str, Any]:
    """Incrementally ingest UID-masked images under `samples_dir` into `raw_samples`."""
    root = Path(settings.samples_dir)
    if not root.is_dir():
        return {"ok": True, "available": False, "inserted": 0, "scanned": 0}

    existing_rel = {
        r[0] for r in (await db.execute(select(RawSample.rel_path))).all()
    }
    inserted = 0
    scanned = 0
    for event_dir in sorted(root.iterdir()):
        if not event_dir.is_dir():
            continue
        event = event_dir.name
        _, default_scene = EVENT_LABELS.get(event, (event, "other"))
        for light_dir in sorted(event_dir.iterdir()):
            if not light_dir.is_dir():
                continue
            lighting = light_dir.name
            for fpath in sorted(light_dir.iterdir()):
                if not fpath.is_file() or fpath.suffix.lower() not in (".jpg", ".jpeg", ".png"):
                    continue
                scanned += 1
                rel = f"{event}/{lighting}/{fpath.name}"
                if rel in existing_rel:
                    continue
                token = hashlib.sha256(rel.encode("utf-8")).hexdigest()[:20]
                m = _SAMPLE_NAME_RE.match(fpath.name)
                ts_raw = m.group("ts") if m else ""
                version = m.group("ver") if m else ""
                width, height, sha, phash = inspect_image_and_phash(fpath)
                size_bytes = fpath.stat().st_size

                meta: dict[str, Any] = {}
                sidecar = fpath.with_suffix(".json")
                if sidecar.is_file():
                    try:
                        raw_meta = json.loads(sidecar.read_text(encoding="utf-8", errors="replace"))
                        if isinstance(raw_meta, dict):
                            for mk in ALLOWED_META_KEYS:
                                if mk in raw_meta and raw_meta[mk] not in (None, ""):
                                    meta[mk] = raw_meta[mk]
                    except Exception:
                        pass

                scene = str(meta.get("mode") or default_scene)
                if scene not in SCENE_LABELS:
                    scene = default_scene

                db.add(
                    RawSample(
                        token=token,
                        rel_path=rel,
                        sha256=sha,
                        phash=phash,
                        width=width,
                        height=height,
                        size_bytes=size_bytes,
                        scene=scene,
                        event=event,
                        lighting=lighting,
                        version=version,
                        captured_at=_parse_sample_ts(ts_raw),
                        meta=meta,
                        triage_status="pending",
                    )
                )
                existing_rel.add(rel)
                inserted += 1

    if inserted:
        await db.commit()
    return {"ok": True, "available": True, "scanned": scanned, "inserted": inserted}


async def query_samples(
    db: AsyncSession,
    *,
    scene: str = "",
    event: str = "",
    lighting: str = "",
    version: str = "",
    triage_status: str = "",
    include_unreleased: bool = False,
    offset: int = 0,
    limit: int = 36,
) -> dict[str, Any]:
    rows = (
        await db.execute(select(RawSample).order_by(desc(RawSample.captured_at), desc(RawSample.id)))
    ).scalars().all()
    if not include_unreleased:
        official = {v.lower() for v in (await db.execute(select(OfficialRelease.version))).scalars().all()}
        if official:
            rows = [
                r for r in rows if (not r.version or normalize_version(r.version).lower() in official)
            ]

    scene_f = Counter(r.scene for r in rows)
    event_f = Counter(r.event for r in rows)
    light_f = Counter(r.lighting for r in rows)
    ver_f = Counter(r.version for r in rows if r.version)
    triage_f = Counter(r.triage_status for r in rows)

    filtered = rows
    if scene:
        filtered = [r for r in filtered if r.scene == scene]
    if event:
        filtered = [r for r in filtered if r.event == event]
    if lighting:
        filtered = [r for r in filtered if r.lighting == lighting]
    if version:
        filtered = [r for r in filtered if r.version == version]
    if triage_status:
        filtered = [r for r in filtered if r.triage_status == triage_status]

    offset = max(0, int(offset))
    limit = max(1, min(72, int(limit)))
    page = [_sample_dict(r) for r in filtered[offset : offset + limit]]

    return {
        "total_all": len(rows),
        "total_matched": len(filtered),
        "offset": offset,
        "limit": limit,
        "facets": {
            "scenes": [{"id": k, "label": SCENE_LABELS.get(k, k), "count": c} for k, c in scene_f.most_common()],
            "events": [
                {
                    "id": k,
                    "label": EVENT_LABELS.get(k, (k, "other"))[0],
                    "scene": EVENT_LABELS.get(k, (k, "other"))[1],
                    "count": c,
                }
                for k, c in event_f.most_common()
            ],
            "lighting": [{"id": k, "label": LIGHTING_LABELS.get(k, k), "count": c} for k, c in light_f.most_common()],
            "versions": [{"id": k, "count": c} for k, c in ver_f.most_common(12)],
            "triage_statuses": [{"id": k, "count": c} for k, c in triage_f.most_common()],
        },
        "items": page,
    }


async def find_sample_duplicates(
    db: AsyncSession,
    *,
    max_hamming: int = 4,
    limit: int = 50,
) -> dict[str, Any]:
    rows = (
        await db.execute(select(RawSample).where(RawSample.triage_status != "discard").order_by(RawSample.id.asc()))
    ).scalars().all()
    exact_groups: dict[str, list[RawSample]] = {}
    for r in rows:
        if r.sha256:
            exact_groups.setdefault(r.sha256, []).append(r)

    exact_clusters = [
        {"kind": "exact_sha256", "sha256": k, "samples": [_sample_dict(s) for s in grp]}
        for k, grp in exact_groups.items()
        if len(grp) > 1
    ]

    near_clusters: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    for i, a in enumerate(rows):
        if a.id in seen_ids or not a.phash:
            continue
        grp = [a]
        for b in rows[i + 1 :]:
            if b.id in seen_ids or not b.phash or a.sha256 == b.sha256:
                continue
            if hamming_distance_hex(a.phash, b.phash) <= max_hamming:
                grp.append(b)
                seen_ids.add(b.id)
        if len(grp) > 1:
            seen_ids.add(a.id)
            near_clusters.append({
                "kind": "near_phash",
                "anchor_phash": a.phash,
                "samples": [_sample_dict(s) for s in grp],
            })
        if len(near_clusters) >= limit:
            break

    return {
        "exact_duplicate_groups": exact_clusters[:limit],
        "near_duplicate_groups": near_clusters,
    }


async def triage_sample(
    db: AsyncSession,
    *,
    token: str,
    status: str,
    actor: str,
    actor_tier: str,
    source: str = "human",
    note: str = "",
    confidence: float | None = None,
) -> tuple[int, dict[str, Any]]:
    if status not in ("pending", "keep", "discard", "quarantine"):
        return 400, {"ok": False, "error": "invalid_triage_status"}
    sample = (await db.execute(select(RawSample).where(RawSample.token == token.strip()))).scalar_one_or_none()
    if sample is None:
        return 404, {"ok": False, "error": "sample_not_found"}

    sample.triage_status = status
    sample.triage_source = source
    sample.triage_by = actor
    sample.triage_note = str(note or "").strip()[:400]
    sample.triage_confidence = float(confidence) if confidence is not None else None
    sample.triaged_at = utcnow()
    await record_audit(
        db,
        actor=actor,
        actor_tier=actor_tier,
        category="curation",
        action="triage_sample",
        target=sample.token,
        detail={"status": status, "source": source, "note": sample.triage_note},
    )
    await db.commit()
    return 200, {"ok": True, "sample": _sample_dict(sample)}


async def batch_triage_samples(
    db: AsyncSession,
    *,
    tokens: list[str],
    status: str,
    actor: str,
    actor_tier: str,
    source: str = "human",
    note: str = "",
) -> tuple[int, dict[str, Any]]:
    if status not in ("pending", "keep", "discard", "quarantine"):
        return 400, {"ok": False, "error": "invalid_triage_status"}
    clean_tokens = [str(t).strip() for t in tokens if str(t).strip()][:200]
    if not clean_tokens:
        return 400, {"ok": False, "error": "empty_tokens"}
    rows = (await db.execute(select(RawSample).where(RawSample.token.in_(clean_tokens)))).scalars().all()
    now = utcnow()
    for s in rows:
        s.triage_status = status
        s.triage_source = source
        s.triage_by = actor
        s.triage_note = str(note or "").strip()[:400]
        s.triaged_at = now
    await record_audit(
        db,
        actor=actor,
        actor_tier=actor_tier,
        category="curation",
        action="batch_triage",
        target=f"{len(rows)} samples",
        detail={"status": status, "source": source, "tokens": clean_tokens[:20]},
    )
    await db.commit()
    return 200, {"ok": True, "updated": len(rows), "status": status}


async def purge_quarantined_sample(
    db: AsyncSession,
    settings: Settings,
    *,
    token: str,
    actor: str,
) -> tuple[int, dict[str, Any]]:
    sample = (await db.execute(select(RawSample).where(RawSample.token == token.strip()))).scalar_one_or_none()
    if sample is None:
        return 404, {"ok": False, "error": "sample_not_found"}
    if sample.triage_status != "quarantine":
        return 409, {"ok": False, "error": "sample_not_quarantined"}

    fpath = safe_resolve_under(Path(settings.samples_dir), sample.rel_path)
    if fpath is not None and fpath.is_file():
        fpath.unlink()
        sidecar = fpath.with_suffix(".json")
        if sidecar.is_file():
            sidecar.unlink()

    rel = sample.rel_path
    await db.delete(sample)
    await record_audit(
        db,
        actor=actor,
        actor_tier="owner",
        category="curation",
        action="purge_quarantined_sample",
        target=token,
        detail={"rel_path": rel},
    )
    await db.commit()
    return 200, {"ok": True, "purged": token}


async def promote_samples_to_dataset(
    db: AsyncSession,
    settings: Settings,
    *,
    dataset_id: str,
    sample_tokens: list[str],
    split: str,
    actor: str,
    actor_tier: str,
) -> tuple[int, dict[str, Any]]:
    ds = await db.get(Dataset, dataset_id.strip())
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}
    if split not in ("train", "val", "test", "val_corners"):
        return 400, {"ok": False, "error": "invalid_split"}

    clean_tokens = [str(t).strip() for t in sample_tokens if str(t).strip()]
    samples = (await db.execute(select(RawSample).where(RawSample.token.in_(clean_tokens)))).scalars().all()
    if not samples:
        return 404, {"ok": False, "error": "no_matching_samples"}

    existing_shas = {
        r[0]
        for r in (
            await db.execute(select(DatasetItem.sha256).where(DatasetItem.dataset_id == ds.id))
        ).all()
        if r[0]
    }

    promoted: list[dict[str, Any]] = []
    skipped = 0
    for s in samples:
        if s.triage_status == "quarantine":
            skipped += 1
            continue
        if s.sha256 and s.sha256 in existing_shas:
            skipped += 1
            continue
        src_path = safe_resolve_under(Path(settings.samples_dir), s.rel_path)
        if src_path is None or not src_path.is_file():
            skipped += 1
            continue
        rel_img = f"{ds.id}/images/{split}/{src_path.name}"
        dst_path = safe_resolve_under(Path(settings.datasets_dir), rel_img)
        if dst_path is None:
            skipped += 1
            continue
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src_path, dst_path)

        item_tok = hashlib.sha256(rel_img.encode("utf-8")).hexdigest()[:22]
        item = DatasetItem(
            dataset_id=ds.id,
            sample_id=s.id,
            token=item_tok,
            filename=src_path.name,
            rel_image_path=rel_img,
            sha256=s.sha256,
            width=s.width,
            height=s.height,
            split=split,
            status="pending",
        )
        db.add(item)
        if s.sha256:
            existing_shas.add(s.sha256)
        if s.triage_status == "pending":
            s.triage_status = "keep"
            s.triage_by = actor
            s.triage_source = "human"
            s.triaged_at = utcnow()
        promoted.append({"token": item_tok, "filename": src_path.name, "split": split})

    await record_audit(
        db,
        actor=actor,
        actor_tier=actor_tier,
        category="dataset",
        action="promote_samples",
        target=ds.id,
        detail={"promoted": len(promoted), "skipped": skipped, "split": split},
    )
    await db.commit()
    return 200, {"ok": True, "promoted": len(promoted), "skipped": skipped, "items": promoted}


# ------------------------------------------------------------------ #
# Datasets & Annotations
# ------------------------------------------------------------------ #
def _dataset_dict(ds: Dataset, counts: dict[str, int] | None = None, latest_release: DatasetRelease | None = None) -> dict[str, Any]:
    return {
        "id": ds.id,
        "name": ds.name,
        "description": ds.description,
        "task_type": ds.task_type,
        "classes": ds.classes,
        "classes_version": int(getattr(ds, "classes_version", 1) or 1),
        "default_split_ratios": ds.default_split_ratios,
        "created_by": ds.created_by,
        "created_at": int(ds.created_at.timestamp()),
        "updated_at": int(ds.updated_at.timestamp()),
        "status_counts": counts or {},
        "total_items": sum((counts or {}).values()),
        "zip_filename": latest_release.zip_filename if latest_release else "",
        "zip_size_bytes": latest_release.zip_size_bytes if latest_release else 0,
        "zip_sha256": latest_release.zip_sha256 if latest_release else "",
    }


async def create_dataset(
    db: AsyncSession,
    *,
    dataset_id: str,
    name: str,
    task_type: str,
    classes: list[dict[str, Any]],
    description: str = "",
    actor: str,
    actor_tier: str,
) -> tuple[int, dict[str, Any]]:
    ds_id = str(dataset_id or "").strip()
    if not DATASET_ID_RE.match(ds_id):
        return 400, {"ok": False, "error": "invalid_dataset_id"}
    if task_type not in ("yolo", "seg"):
        return 400, {"ok": False, "error": "invalid_task_type"}
    if await db.get(Dataset, ds_id) is not None:
        return 409, {"ok": False, "error": "dataset_already_exists"}
    if not classes:
        return 400, {"ok": False, "error": "classes_required"}

    ds = Dataset(
        id=ds_id,
        name=str(name or ds_id).strip()[:120],
        description=str(description or "").strip(),
        task_type=task_type,
        classes=classes,
        created_by=actor,
    )
    db.add(ds)
    await record_audit(
        db,
        actor=actor,
        actor_tier=actor_tier,
        category="dataset",
        action="create_dataset",
        target=ds_id,
        detail={"task_type": task_type, "num_classes": len(classes)},
    )
    await db.commit()
    return 201, {"ok": True, "dataset": _dataset_dict(ds)}


async def update_dataset_classes(
    db: AsyncSession,
    *,
    dataset_id: str,
    classes: list[dict[str, Any]],
    base_classes_version: int | None = None,
    actor: str,
    actor_tier: str,
) -> tuple[int, dict[str, Any]]:
    ds = await db.get(Dataset, str(dataset_id or "").strip())
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}
    current_cls_ver = int(getattr(ds, "classes_version", 1) or 1)
    if base_classes_version is not None and int(base_classes_version) != current_cls_ver:
        return 409, {
            "ok": False,
            "error": "classes_version_conflict",
            "classes_version": current_cls_ver,
            "dataset": _dataset_dict(ds),
        }
    if not isinstance(classes, list) or not (1 <= len(classes) <= 255):
        return 400, {"ok": False, "error": "invalid_classes_count"}

    min_id = 1 if ds.task_type == "seg" else 0
    seen_ids: set[int] = set()
    cleaned: list[dict[str, Any]] = []
    for raw in classes:
        if not isinstance(raw, dict):
            return 400, {"ok": False, "error": "invalid_class_entry"}
        try:
            cls_id = int(raw["id"])
        except (KeyError, TypeError, ValueError):
            return 400, {"ok": False, "error": "invalid_class_id"}
        if cls_id < min_id or cls_id > 255:
            return 400, {"ok": False, "error": f"class_id_out_of_range:{cls_id}"}
        if cls_id in seen_ids:
            return 400, {"ok": False, "error": f"duplicate_class_id:{cls_id}"}
        seen_ids.add(cls_id)

        clean_label = str(raw.get("label") or raw.get("name") or "").strip()[:60]
        clean_name = str(raw.get("name") or clean_label).strip()[:60]
        if not clean_label or not clean_name:
            return 400, {"ok": False, "error": "class_label_required"}

        raw_col = raw.get("color")
        if isinstance(raw_col, (list, tuple)) and len(raw_col) == 4:
            try:
                norm_col = [max(0, min(255, int(v))) for v in raw_col]
            except (TypeError, ValueError):
                norm_col = [0, 113, 227, 160]
        else:
            norm_col = [0, 113, 227, 160]

        cleaned.append({
            "id": cls_id,
            "name": clean_name,
            "label": clean_label,
            "color": norm_col,
        })

    used_rows = (
        await db.execute(
            select(Annotation)
            .join(DatasetItem, DatasetItem.current_annotation_id == Annotation.id)
            .where(DatasetItem.dataset_id == ds.id)
        )
    ).scalars().all()
    referenced_ids: set[int] = set()
    for ann in used_rows:
        for b in ann.boxes or []:
            if isinstance(b, dict) and "cls" in b:
                referenced_ids.add(int(b["cls"]))
        for p in ann.polygons or []:
            if isinstance(p, dict) and "cls" in p:
                referenced_ids.add(int(p["cls"]))

    new_ids = {c["id"] for c in cleaned}
    removed_in_use = sorted(referenced_ids - new_ids)
    if removed_in_use:
        return 409, {"ok": False, "error": "class_in_use", "class_ids": removed_in_use}

    ds.classes = cleaned
    ds.classes_version = current_cls_ver + 1
    ds.updated_at = utcnow()
    await record_audit(
        db,
        actor=actor,
        actor_tier=actor_tier,
        category="dataset",
        action="update_classes",
        target=ds.id,
        detail={"num_classes": len(cleaned), "class_ids": sorted(new_ids), "classes_version": ds.classes_version},
    )
    await db.commit()
    await db.refresh(ds)
    return 200, {"ok": True, "dataset": _dataset_dict(ds)}


async def list_datasets(db: AsyncSession) -> list[dict[str, Any]]:
    datasets = (await db.execute(select(Dataset).order_by(Dataset.id.asc()))).scalars().all()
    out: list[dict[str, Any]] = []
    for ds in datasets:
        rows = (
            await db.execute(
                select(DatasetItem.status, func.count(DatasetItem.id))
                .where(DatasetItem.dataset_id == ds.id)
                .group_by(DatasetItem.status)
            )
        ).all()
        counts = {st: int(cnt) for st, cnt in rows}
        rel = (
            await db.execute(
                select(DatasetRelease)
                .where(DatasetRelease.dataset_id == ds.id, DatasetRelease.status == "ready")
                .order_by(desc(DatasetRelease.id))
                .limit(1)
            )
        ).scalar_one_or_none()
        out.append(_dataset_dict(ds, counts, rel))
    return out


async def _serialize_item(db: AsyncSession, item: DatasetItem) -> dict[str, Any]:
    ann: Annotation | None = None
    if item.current_annotation_id:
        ann = await db.get(Annotation, item.current_annotation_id)
    now = utcnow()
    lock_active = bool(item.lock_owner and item.lock_expires_at and _as_utc(item.lock_expires_at) > now)
    mask_token = ""
    if ann and ann.mask_rel_path:
        mask_token = hashlib.sha256(ann.mask_rel_path.encode("utf-8")).hexdigest()[:22]

    return {
        "id": item.id,
        "dataset_id": item.dataset_id,
        "token": item.token,
        "image_token": item.token,
        "mask_token": mask_token,
        "name": item.filename,
        "split": item.split,
        "width": item.width,
        "height": item.height,
        "status": item.status,
        "lock_owner": item.lock_owner if lock_active else "",
        "lock_session_id": item.lock_session_id if lock_active else "",
        "lock_expires_at": int(_as_utc(item.lock_expires_at).timestamp()) if (lock_active and item.lock_expires_at) else 0,
        "boxes": ann.boxes if ann else [],
        "box_count": len(ann.boxes) if ann else 0,
        "polygons": ann.polygons if ann else [],
        "polygon_count": len(ann.polygons) if ann else 0,
        "annotation_version": int(getattr(item, "annotation_version", 0) or (ann.version if ann else 0)),
        "annotation_source": ann.source if ann else "",
        "annotation_author": ann.author if ann else "",
        "review_note": item.review_note,
        "reviewed_by": item.reviewed_by,
    }


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


async def query_dataset_items(
    db: AsyncSession,
    dataset_id: str,
    *,
    split: str = "",
    status: str = "",
    q: str = "",
    offset: int = 0,
    limit: int = 24,
) -> tuple[int, dict[str, Any]]:
    ds = await db.get(Dataset, dataset_id.strip())
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}

    stmt = select(DatasetItem).where(DatasetItem.dataset_id == ds.id).order_by(DatasetItem.id.asc())
    all_items = (await db.execute(stmt)).scalars().all()
    filtered = all_items
    if split and split != "all":
        filtered = [i for i in filtered if i.split == split]
    if status and status != "all":
        filtered = [i for i in filtered if i.status == status]
    if q:
        ql = q.strip().lower()
        filtered = [i for i in filtered if ql in i.filename.lower()]

    offset = max(0, int(offset))
    limit = max(1, min(60, int(limit)))
    page = [await _serialize_item(db, it) for it in filtered[offset : offset + limit]]
    return 200, {
        "ok": True,
        "dataset": _dataset_dict(ds),
        "total_all": len(all_items),
        "total_matched": len(filtered),
        "offset": offset,
        "limit": limit,
        "items": page,
    }


async def resolve_dataset_file(
    db: AsyncSession,
    settings: Settings,
    token: str,
) -> tuple[Path | None, str]:
    tok = str(token or "").strip()
    item = (await db.execute(select(DatasetItem).where(DatasetItem.token == tok))).scalar_one_or_none()
    if item is not None:
        fpath = safe_resolve_under(Path(settings.datasets_dir), item.rel_image_path)
        if fpath is not None and fpath.is_file():
            ctype = "image/png" if fpath.suffix.lower() == ".png" else "image/jpeg"
            return fpath, ctype

    # Mask token lookup (22-hex sha256 of mask_rel_path)
    anns = (await db.execute(select(Annotation).where(Annotation.mask_rel_path != ""))).scalars().all()
    for ann in anns:
        if hashlib.sha256(ann.mask_rel_path.encode("utf-8")).hexdigest()[:22] == tok:
            mpath = safe_resolve_under(Path(settings.datasets_dir), ann.mask_rel_path)
            if mpath is not None and mpath.is_file():
                return mpath, "image/png"
    return None, ""


async def _lock_item_row(db: AsyncSession, item_id: int) -> DatasetItem | None:
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        return (
            await db.execute(select(DatasetItem).where(DatasetItem.id == item_id).with_for_update())
        ).scalar_one_or_none()
    return await db.get(DatasetItem, item_id)


def _check_lock_conflict(
    item: DatasetItem,
    now: datetime,
    actor: str,
    session_id: str = "",
) -> tuple[bool, bool]:
    """Return (has_conflict, same_user_other_tab)."""
    active = bool(item.lock_owner and item.lock_expires_at and _as_utc(item.lock_expires_at) > now)
    if not active:
        return False, False
    actor_l = actor.strip().lower()
    if item.lock_owner != actor_l:
        return True, False
    clean_sid = str(session_id or "").strip()[:64]
    if item.lock_session_id and clean_sid and item.lock_session_id != clean_sid:
        return True, True
    return False, False


async def claim_dataset_item(
    db: AsyncSession,
    settings: Settings,
    *,
    item_id: int,
    actor: str,
    session_id: str = "",
    force: bool = False,
    allow_own_takeover: bool = False,
) -> tuple[int, dict[str, Any]]:
    item = await _lock_item_row(db, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}

    now = utcnow()
    clean_sid = str(session_id or "").strip()[:64]
    conflict, same_user_other_tab = _check_lock_conflict(item, now, actor, clean_sid)
    if conflict and not force and not (same_user_other_tab and allow_own_takeover):
        return 409, {
            "ok": False,
            "error": "item_locked",
            "lock_owner": item.lock_owner,
            "lock_session_id": item.lock_session_id,
            "same_user_other_tab": same_user_other_tab,
            "lock_expires_at": int(_as_utc(item.lock_expires_at).timestamp()) if item.lock_expires_at else 0,
            "item": await _serialize_item(db, item),
        }

    item.lock_owner = actor.lower()
    item.lock_session_id = clean_sid
    item.lock_expires_at = now + timedelta(seconds=settings.annotation_lock_ttl_seconds)
    await db.commit()
    return 200, {"ok": True, "item": await _serialize_item(db, item)}


async def claim_next_dataset_item(
    db: AsyncSession,
    settings: Settings,
    *,
    dataset_id: str,
    actor: str,
    session_id: str = "",
    exclude_item_id: int | None = None,
) -> tuple[int, dict[str, Any]]:
    ds = await db.get(Dataset, str(dataset_id or "").strip())
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}

    now = utcnow()
    actor_l = actor.lower()
    clean_sid = str(session_id or "").strip()[:64]
    if clean_sid:
        own_cond = (DatasetItem.lock_owner == actor_l) & (
            (DatasetItem.lock_session_id == "") | (DatasetItem.lock_session_id == clean_sid)
        )
    else:
        own_cond = DatasetItem.lock_owner == actor_l

    prio = case(
        (DatasetItem.status == "rejected", 0),
        (DatasetItem.status == "ai_draft", 1),
        (DatasetItem.status == "pending", 2),
        (DatasetItem.status == "annotating", 3),
        else_=4,
    )
    stmt = (
        select(DatasetItem)
        .where(
            DatasetItem.dataset_id == ds.id,
            DatasetItem.status.in_(("rejected", "ai_draft", "pending", "annotating")),
            or_(
                DatasetItem.lock_owner == "",
                DatasetItem.lock_expires_at.is_(None),
                DatasetItem.lock_expires_at <= now,
                own_cond,
            ),
        )
        .order_by(prio.asc(), DatasetItem.id.asc())
        .limit(1)
    )
    if exclude_item_id is not None:
        stmt = stmt.where(DatasetItem.id != int(exclude_item_id))

    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        stmt = stmt.with_for_update(skip_locked=True)

    item = (await db.execute(stmt)).scalar_one_or_none()
    if item is None:
        return 200, {"ok": True, "empty": True, "item": None}

    item.lock_owner = actor_l
    item.lock_session_id = clean_sid
    item.lock_expires_at = now + timedelta(seconds=settings.annotation_lock_ttl_seconds)
    await db.commit()
    return 200, {"ok": True, "empty": False, "item": await _serialize_item(db, item)}


async def release_dataset_item(
    db: AsyncSession,
    *,
    item_id: int,
    actor: str,
    session_id: str = "",
    force: bool = False,
) -> tuple[int, dict[str, Any]]:
    item = await _lock_item_row(db, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}

    now = utcnow()
    conflict, same_user_other_tab = _check_lock_conflict(item, now, actor, session_id)
    if conflict and not force:
        return 403, {
            "ok": False,
            "error": "locked_by_another_user",
            "lock_owner": item.lock_owner,
            "same_user_other_tab": same_user_other_tab,
        }

    prev_owner = item.lock_owner
    item.lock_owner = ""
    item.lock_session_id = ""
    item.lock_expires_at = None
    if item.status == "annotating" and item.current_annotation_id is None:
        item.status = "pending"
    if force and prev_owner:
        await record_audit(
            db,
            actor=actor,
            actor_tier="owner",
            category="annotation",
            action="force_unlock",
            target=str(item.id),
            detail={"prev_owner": prev_owner, "dataset_id": item.dataset_id},
        )
    await db.commit()
    return 200, {"ok": True, "item": await _serialize_item(db, item)}


async def submit_annotation(
    db: AsyncSession,
    settings: Settings,
    *,
    item_id: int,
    actor: str,
    actor_tier: str,
    source: str = "human",
    boxes: list[dict[str, Any]] | None = None,
    polygons: list[dict[str, Any]] | None = None,
    model_hint: str = "",
    confidence: float | None = None,
    note: str = "",
    as_draft: bool = False,
    auto_approve: bool = False,
    base_version: int | None = None,
    session_id: str = "",
    keep_lock: bool = False,
    force_overwrite: bool = False,
) -> tuple[int, dict[str, Any]]:
    item = await _lock_item_row(db, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}
    ds = await db.get(Dataset, item.dataset_id)
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}

    now = utcnow()
    clean_sid = str(session_id or "").strip()[:64]
    conflict, same_user_other_tab = _check_lock_conflict(item, now, actor, clean_sid)
    if conflict:
        return 409, {
            "ok": False,
            "error": "item_locked",
            "lock_owner": item.lock_owner,
            "same_user_other_tab": same_user_other_tab,
            "lock_expires_at": int(_as_utc(item.lock_expires_at).timestamp()) if item.lock_expires_at else 0,
            "item": await _serialize_item(db, item),
        }

    if source == "ai_mcp" and item.status in ("approved", "in_review") and not force_overwrite:
        return 409, {
            "ok": False,
            "error": "human_annotation_protected",
            "item": await _serialize_item(db, item),
        }

    valid_cls = {int(c["id"]) for c in (ds.classes or []) if isinstance(c, dict) and "id" in c}
    try:
        clean_boxes = validate_yolo_boxes(boxes or [], valid_cls) if ds.task_type == "yolo" else []
        clean_polys = validate_polygons(polygons or [], valid_cls) if ds.task_type == "seg" else []
    except ValueError as exc:
        return 400, {"ok": False, "error": f"invalid_annotation: {exc}"}

    max_ver = (
        await db.execute(select(func.max(Annotation.version)).where(Annotation.item_id == item.id))
    ).scalar_one_or_none() or 0
    current_ver = max(int(getattr(item, "annotation_version", 0) or 0), int(max_ver))

    if base_version is not None and int(base_version) != current_ver and not force_overwrite:
        return 409, {
            "ok": False,
            "error": "version_conflict",
            "server_version": current_ver,
            "base_version": int(base_version),
            "item": await _serialize_item(db, item),
        }

    next_ver = current_ver + 1

    mask_rel = ""
    if ds.task_type == "seg":
        stem = Path(item.filename).stem
        mask_rel = f"{ds.id}/masks/{item.split}/{stem}_v{next_ver}.png"
        mpath = safe_resolve_under(Path(settings.datasets_dir), mask_rel)
        if mpath is None:
            return 400, {"ok": False, "error": "invalid_mask_path"}
        rasterize_polygons_to_mask(item.width or 1280, item.height or 720, clean_polys, mpath)

    ann = Annotation(
        item_id=item.id,
        version=next_ver,
        source=source,
        model_hint=str(model_hint or "").strip()[:120],
        confidence=float(confidence) if confidence is not None else None,
        author=actor.lower(),
        boxes=clean_boxes,
        polygons=clean_polys,
        mask_rel_path=mask_rel,
        note=str(note or "").strip()[:500],
    )
    db.add(ann)
    await db.flush()

    item.current_annotation_id = ann.id
    item.annotation_version = next_ver
    if as_draft and keep_lock:
        item.lock_owner = actor.lower()
        item.lock_session_id = clean_sid
        item.lock_expires_at = now + timedelta(seconds=settings.annotation_lock_ttl_seconds)
    else:
        item.lock_owner = ""
        item.lock_session_id = ""
        item.lock_expires_at = None

    # Critical human-in-the-loop guardrail: AI MCP submissions NEVER auto-approve.
    if source == "ai_mcp":
        item.status = "ai_draft" if as_draft else "in_review"
    elif as_draft:
        item.status = "annotating"
    elif auto_approve:
        item.status = "approved"
        item.reviewed_by = actor.lower()
        item.reviewed_at = now
    else:
        item.status = "in_review"

    await record_audit(
        db,
        actor=actor,
        actor_tier=actor_tier,
        category="annotation",
        action="submit_annotation",
        target=f"{ds.id}:{item.id}:v{next_ver}",
        detail={
            "source": source,
            "status": item.status,
            "box_count": len(clean_boxes),
            "polygon_count": len(clean_polys),
            "model_hint": ann.model_hint,
            "force_overwrite": force_overwrite,
        },
    )
    await db.commit()
    return 200, {"ok": True, "annotation_id": ann.id, "version": next_ver, "item": await _serialize_item(db, item)}


async def review_dataset_item(
    db: AsyncSession,
    *,
    item_id: int,
    reviewer: str,
    reviewer_tier: str,
    decision: str,
    note: str = "",
    session_id: str = "",
) -> tuple[int, dict[str, Any]]:
    if decision not in ("approved", "rejected"):
        return 400, {"ok": False, "error": "invalid_decision"}
    item = await _lock_item_row(db, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}
    now = utcnow()
    conflict, same_user_other_tab = _check_lock_conflict(item, now, reviewer, session_id)
    if conflict:
        return 409, {
            "ok": False,
            "error": "item_locked",
            "lock_owner": item.lock_owner,
            "same_user_other_tab": same_user_other_tab,
            "item": await _serialize_item(db, item),
        }
    if item.current_annotation_id is None:
        return 409, {"ok": False, "error": "no_annotation_to_review"}

    item.status = decision
    item.reviewed_by = reviewer.lower()
    item.review_note = str(note or "").strip()[:500]
    item.reviewed_at = now
    item.lock_owner = ""
    item.lock_session_id = ""
    item.lock_expires_at = None
    await record_audit(
        db,
        actor=reviewer,
        actor_tier=reviewer_tier,
        category="annotation",
        action=f"review_{decision}",
        target=f"{item.dataset_id}:{item.id}",
        detail={"note": item.review_note},
    )
    await db.commit()
    return 200, {"ok": True, "item": await _serialize_item(db, item)}


async def get_annotation_history(db: AsyncSession, item_id: int) -> tuple[int, dict[str, Any]]:
    item = await db.get(DatasetItem, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}
    anns = (
        await db.execute(select(Annotation).where(Annotation.item_id == item.id).order_by(desc(Annotation.version)))
    ).scalars().all()
    return 200, {
        "ok": True,
        "item": await _serialize_item(db, item),
        "history": [
            {
                "id": a.id,
                "version": a.version,
                "source": a.source,
                "model_hint": a.model_hint,
                "confidence": a.confidence,
                "author": a.author,
                "box_count": len(a.boxes),
                "polygon_count": len(a.polygons),
                "note": a.note,
                "created_at": int(a.created_at.timestamp()),
            }
            for a in anns
        ],
    }


async def rollback_annotation(
    db: AsyncSession,
    settings: Settings,
    *,
    item_id: int,
    target_version: int,
    actor: str,
    actor_tier: str,
    session_id: str = "",
) -> tuple[int, dict[str, Any]]:
    item = await _lock_item_row(db, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}
    ds = await db.get(Dataset, item.dataset_id)
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}

    now = utcnow()
    conflict, same_user_other_tab = _check_lock_conflict(item, now, actor, session_id)
    if conflict:
        return 409, {
            "ok": False,
            "error": "item_locked",
            "lock_owner": item.lock_owner,
            "same_user_other_tab": same_user_other_tab,
            "item": await _serialize_item(db, item),
        }

    ann = (
        await db.execute(
            select(Annotation).where(Annotation.item_id == item.id, Annotation.version == target_version)
        )
    ).scalar_one_or_none()
    if ann is None:
        return 404, {"ok": False, "error": "annotation_version_not_found"}

    max_ver = (
        await db.execute(select(func.max(Annotation.version)).where(Annotation.item_id == item.id))
    ).scalar_one_or_none() or 0
    next_ver = max(int(getattr(item, "annotation_version", 0) or 0), int(max_ver)) + 1

    mask_rel = ""
    if ds.task_type == "seg":
        stem = Path(item.filename).stem
        mask_rel = f"{ds.id}/masks/{item.split}/{stem}_v{next_ver}.png"
        mpath = safe_resolve_under(Path(settings.datasets_dir), mask_rel)
        if mpath is None:
            return 400, {"ok": False, "error": "invalid_mask_path"}
        rasterize_polygons_to_mask(item.width or 1280, item.height or 720, ann.polygons or [], mpath)

    new_ann = Annotation(
        item_id=item.id,
        version=next_ver,
        source="rollback",
        model_hint="",
        confidence=None,
        author=actor.lower(),
        boxes=list(ann.boxes or []),
        polygons=list(ann.polygons or []),
        mask_rel_path=mask_rel,
        note=f"回滚自 v{target_version}",
    )
    db.add(new_ann)
    await db.flush()

    item.current_annotation_id = new_ann.id
    item.annotation_version = next_ver
    item.status = "in_review"
    item.lock_owner = ""
    item.lock_session_id = ""
    item.lock_expires_at = None
    await record_audit(
        db,
        actor=actor,
        actor_tier=actor_tier,
        category="annotation",
        action="rollback_annotation",
        target=f"{ds.id}:{item.id}:v{next_ver}",
        detail={"from_version": target_version, "new_version": next_ver},
    )
    await db.commit()
    return 200, {"ok": True, "version": next_ver, "item": await _serialize_item(db, item)}


async def build_dataset_release(
    db: AsyncSession,
    settings: Settings,
    *,
    dataset_id: str,
    version_tag: str,
    actor: str,
    actor_tier: str,
) -> tuple[int, dict[str, Any]]:
    ds = await db.get(Dataset, dataset_id.strip())
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}
    vtag = re.sub(r"[^a-zA-Z0-9._-]", "", str(version_tag or "").strip())[:64]
    if not vtag:
        return 400, {"ok": False, "error": "invalid_version_tag"}

    dup = (
        await db.execute(
            select(DatasetRelease).where(DatasetRelease.dataset_id == ds.id, DatasetRelease.version_tag == vtag)
        )
    ).scalar_one_or_none()
    if dup is not None:
        return 409, {"ok": False, "error": "release_tag_already_exists"}

    approved_items = (
        await db.execute(
            select(DatasetItem)
            .where(DatasetItem.dataset_id == ds.id, DatasetItem.status == "approved")
            .order_by(DatasetItem.id.asc())
        )
    ).scalars().all()
    if not approved_items:
        return 400, {"ok": False, "error": "no_approved_items"}

    zip_filename = f"{ds.id}-{vtag}.zip"
    zip_rel_path = f"archives/{zip_filename}"
    zip_path = safe_resolve_under(Path(settings.datasets_dir), zip_rel_path)
    if zip_path is None:
        return 400, {"ok": False, "error": "invalid_archive_path"}
    zip_path.parent.mkdir(parents=True, exist_ok=True)

    split_counts: Counter[str] = Counter()
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for it in approved_items:
            img_path = safe_resolve_under(Path(settings.datasets_dir), it.rel_image_path)
            if img_path is None or not img_path.is_file():
                continue
            split_counts[it.split] += 1
            zf.write(img_path, arcname=f"images/{it.split}/{it.filename}")

            ann = await db.get(Annotation, it.current_annotation_id) if it.current_annotation_id else None
            stem = Path(it.filename).stem
            if ds.task_type == "yolo":
                txt = format_yolo_txt(ann.boxes if ann else [])
                zf.writestr(f"labels/{it.split}/{stem}.txt", txt)
            else:
                if ann and ann.mask_rel_path:
                    mpath = safe_resolve_under(Path(settings.datasets_dir), ann.mask_rel_path)
                    if mpath is not None and mpath.is_file():
                        zf.write(mpath, arcname=f"masks/{it.split}/{stem}.png")

        # Include data.yaml & manifest.json inside archive
        names_map = {int(c["id"]): str(c.get("name") or c.get("label") or c["id"]) for c in (ds.classes or []) if isinstance(c, dict) and "id" in c}
        data_yaml = {
            "path": ".",
            "train": "images/train",
            "val": "images/val",
            "test": "images/test",
            "names": names_map,
        }
        zf.writestr("data.yaml", yaml.safe_dump(data_yaml, allow_unicode=True, sort_keys=False))
        manifest = {
            "id": ds.id,
            "name": ds.name,
            "version": vtag,
            "task_type": ds.task_type,
            "classes": ds.classes,
            "splits": dict(split_counts),
            "total_items": sum(split_counts.values()),
        }
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")

    raw_zip = zip_path.read_bytes()
    zsha = hashlib.sha256(raw_zip).hexdigest()
    rel_row = DatasetRelease(
        dataset_id=ds.id,
        version_tag=vtag,
        item_count=sum(split_counts.values()),
        split_counts=dict(split_counts),
        zip_filename=zip_filename,
        zip_rel_path=zip_rel_path,
        zip_sha256=zsha,
        zip_size_bytes=len(raw_zip),
        status="ready",
        created_by=actor.lower(),
    )
    db.add(rel_row)
    await record_audit(
        db,
        actor=actor,
        actor_tier=actor_tier,
        category="dataset",
        action="build_dataset_release",
        target=f"{ds.id}:{vtag}",
        detail={"item_count": rel_row.item_count, "zip_sha256": zsha},
    )
    await db.commit()
    await db.refresh(rel_row)
    return 201, {
        "ok": True,
        "release": {
            "id": rel_row.id,
            "dataset_id": rel_row.dataset_id,
            "version_tag": rel_row.version_tag,
            "item_count": rel_row.item_count,
            "split_counts": rel_row.split_counts,
            "zip_filename": rel_row.zip_filename,
            "zip_sha256": rel_row.zip_sha256,
            "zip_size_bytes": rel_row.zip_size_bytes,
            "status": rel_row.status,
            "created_by": rel_row.created_by,
            "created_at": int(rel_row.created_at.timestamp()),
        },
    }


async def import_legacy_datasets(db: AsyncSession, settings: Settings, *, actor: str = "system") -> dict[str, Any]:
    """Import legacy `datasets_dir/manifest.json` datasets, items, labels/masks, and archives into PG."""
    root = Path(settings.datasets_dir)
    manifest_path = root / "manifest.json"
    if not manifest_path.is_file():
        return {"ok": True, "available": False, "datasets": 0, "items": 0}
    raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    ds_list = raw.get("datasets") if isinstance(raw, dict) else []
    if not isinstance(ds_list, list):
        return {"ok": True, "available": False, "datasets": 0, "items": 0}

    imported_ds = 0
    imported_items = 0
    for entry in ds_list:
        if not isinstance(entry, dict):
            continue
        ds_id = str(entry.get("id") or "").strip()
        if not DATASET_ID_RE.match(ds_id):
            continue
        ds_root = root / ds_id
        if not ds_root.is_dir():
            continue
        task_type = str(entry.get("task_type") or "seg")
        if task_type not in ("yolo", "seg"):
            task_type = "seg"
        ds = await db.get(Dataset, ds_id)
        if ds is None:
            ds = Dataset(
                id=ds_id,
                name=str(entry.get("name") or ds_id),
                description=str(entry.get("description") or ""),
                task_type=task_type,
                classes=entry.get("classes") or [],
                created_by=actor,
            )
            db.add(ds)
            imported_ds += 1
            await db.flush()

        img_root = ds_root / "images"
        if img_root.is_dir():
            for split_dir in sorted(img_root.iterdir()):
                if not split_dir.is_dir():
                    continue
                split = split_dir.name
                for img_f in sorted(split_dir.iterdir()):
                    if not img_f.is_file() or img_f.suffix.lower() not in (".jpg", ".jpeg", ".png"):
                        continue
                    rel_img = f"{ds_id}/images/{split}/{img_f.name}"
                    tok = hashlib.sha256(rel_img.encode("utf-8")).hexdigest()[:22]
                    exists = (
                        await db.execute(select(DatasetItem.id).where(DatasetItem.token == tok))
                    ).scalar_one_or_none()
                    if exists is not None:
                        continue
                    width, height, sha, _ = inspect_image_and_phash(img_f)
                    item = DatasetItem(
                        dataset_id=ds_id,
                        token=tok,
                        filename=img_f.name,
                        rel_image_path=rel_img,
                        sha256=sha,
                        width=width,
                        height=height,
                        split=split,
                        status="approved",
                        reviewed_by=actor,
                        reviewed_at=utcnow(),
                    )
                    db.add(item)
                    await db.flush()

                    boxes: list[dict[str, Any]] = []
                    mask_rel = ""
                    if task_type == "yolo":
                        lbl_f = ds_root / "labels" / split / f"{img_f.stem}.txt"
                        if lbl_f.is_file():
                            boxes = parse_yolo_txt(lbl_f.read_text(encoding="utf-8", errors="replace"))
                    else:
                        m_f = ds_root / "masks" / split / f"{img_f.stem}.png"
                        if m_f.is_file():
                            mask_rel = f"{ds_id}/masks/{split}/{m_f.name}"

                    ann = Annotation(
                        item_id=item.id,
                        version=1,
                        source="import",
                        author=actor,
                        boxes=boxes,
                        polygons=[],
                        mask_rel_path=mask_rel,
                    )
                    db.add(ann)
                    await db.flush()
                    item.current_annotation_id = ann.id
                    imported_items += 1

        zname = str(entry.get("zip_filename") or f"{ds_id}.zip")
        zpath = root / "archives" / zname
        if zpath.is_file():
            existing_rel = (
                await db.execute(
                    select(DatasetRelease).where(DatasetRelease.dataset_id == ds_id, DatasetRelease.version_tag == "legacy-v1")
                )
            ).scalar_one_or_none()
            if existing_rel is None:
                zbytes = zpath.read_bytes()
                db.add(
                    DatasetRelease(
                        dataset_id=ds_id,
                        version_tag="legacy-v1",
                        item_count=int(entry.get("total_items") or 0),
                        split_counts=entry.get("splits") or {},
                        zip_filename=zname,
                        zip_rel_path=f"archives/{zname}",
                        zip_sha256=str(entry.get("zip_sha256") or hashlib.sha256(zbytes).hexdigest()),
                        zip_size_bytes=len(zbytes),
                        status="ready",
                        created_by=actor,
                    )
                )
    await db.commit()
    return {"ok": True, "available": True, "datasets": imported_ds, "items": imported_items}
