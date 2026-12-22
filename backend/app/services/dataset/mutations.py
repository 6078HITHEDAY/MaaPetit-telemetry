"""Annotation mutations: submit, review, rollback, history and conflict payloads."""

from __future__ import annotations

import asyncio
from datetime import timedelta
import logging
import os
from pathlib import Path
from typing import Any
import uuid

from sqlalchemy import desc, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.concurrency import raster_slot
from app.core.config import Settings
from app.core.rbac import permissions_for_tier
from app.core.security import safe_resolve_under
from app.db.base import utcnow
from app.db.models import Annotation, Dataset, DatasetItem
from app.services.auth_service import record_audit
from app.services.dataset_common import (
    _as_utc,
    _clean_unit_confidence,
    _lock_dataset_row,
    _mask_token_for,
    is_valid_int32_id,
)
from app.services.dataset.items import (
    _serialize_item,
    effective_item_dimensions,
)
from app.services.dataset.leases import (
    _lock_item_row,
    lock_conflict_response,
)
from app.services.dataset.locking import (
    PROTECTED_ANNOTATION_STATUSES,
    normalize_actor,
    normalize_session_id,
    owns_active_lock,
)
from app.services.imaging import (
    rasterize_polygons_to_mask,
    validate_polygons,
    validate_yolo_boxes,
)

logger = logging.getLogger(__name__)

MACHINE_ANNOTATION_SOURCES = frozenset({"ai_mcp", "preannotation"})


async def _safe_unlink(path: Path | None, label: str) -> None:
    if path is None:
        return
    try:
        await asyncio.to_thread(path.unlink, missing_ok=True)
    except OSError:
        logger.debug("Failed to unlink %s (%s)", label, path, exc_info=True)


async def _safe_rollback(db: AsyncSession, context: str) -> None:
    try:
        await db.rollback()
    except Exception:
        logger.warning("Failed to rollback transaction in %s", context, exc_info=True)


async def _annotation_protected_response(
    db: AsyncSession, item: DatasetItem
) -> tuple[int, dict[str, Any]]:
    return 409, {
        "ok": False,
        "error": "human_annotation_protected",
        "item": await _serialize_item(db, item),
    }


async def _approved_edit_forbidden_response(
    db: AsyncSession,
    item: DatasetItem,
    *,
    actor: str,
    can_review: bool,
) -> tuple[int, dict[str, Any]] | None:
    """Enforce that non-reviewers may only edit approved items they authored."""
    if item.status != "approved" or can_review:
        return None
    current_ann = (
        await db.get(Annotation, item.current_annotation_id)
        if item.current_annotation_id
        else None
    )
    if current_ann is not None and normalize_actor(current_ann.author) == normalize_actor(actor):
        return None
    return 403, {
        "ok": False,
        "error": "approved_annotation_locked",
        "item": await _serialize_item(db, item),
    }


async def _lock_required_response(
    db: AsyncSession, item: DatasetItem
) -> tuple[int, dict[str, Any]]:
    return 409, {
        "ok": False,
        "error": "lock_required",
        "hint": "Call labeling_lock with action='claim' for this item before submitting AI annotations.",
        "item": await _serialize_item(db, item),
    }


async def _peek_item_row(
    db: AsyncSession, item_id: int
) -> DatasetItem | None:
    """Fresh non-locking item read used to prepare expensive work off the lock."""
    if not is_valid_int32_id(item_id):
        return None
    return (
        await db.execute(
            select(DatasetItem)
            .where(DatasetItem.id == item_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _load_dataset_row(
    db: AsyncSession, dataset_id: str, *, for_update: bool = False
) -> Dataset | None:
    if for_update:
        return await _lock_dataset_row(db, dataset_id)
    return (
        await db.execute(
            select(Dataset)
            .where(Dataset.id == dataset_id)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def _current_annotation_version(
    db: AsyncSession, item: DatasetItem
) -> int:
    max_ver = (
        await db.execute(
            select(func.max(Annotation.version)).where(Annotation.item_id == item.id)
        )
    ).scalar_one_or_none() or 0
    return max(int(getattr(item, "annotation_version", 0) or 0), int(max_ver))


def _mask_rel_path(ds: Dataset, item: DatasetItem, next_ver: int) -> str:
    # Namespaced by item token: two items whose filenames share a stem (e.g.
    # from different source subdirectories) must not overwrite each other's
    # mask file or mask_token.
    return f"{ds.id}/masks/{item.split}/{item.token or item.id}_v{next_ver}.png"


def _mask_temp_path(
    settings: Settings, ds: Dataset, item: DatasetItem
) -> Path | None:
    base = safe_resolve_under(
        Path(settings.datasets_dir), f"{ds.id}/masks/{item.split}"
    )
    if base is None:
        return None
    return base / f".raster-{uuid.uuid4().hex}.png"


def _valid_class_ids(ds: Dataset) -> set[int]:
    return {
        int(c["id"]) for c in (ds.classes or []) if isinstance(c, dict) and "id" in c
    }


def _validate_submission_payload(
    ds: Dataset,
    boxes: list[dict[str, Any]] | None,
    polygons: list[dict[str, Any]] | None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    # Distinguish "not supplied" from a falsy non-list (`""`, `{}`, `0`, `False`):
    # `boxes or []` used to turn those into an empty list and silently wipe the
    # item's existing annotations instead of rejecting the malformed payload.
    if boxes is not None and not isinstance(boxes, list):
        raise ValueError("boxes must be a list")
    if polygons is not None and not isinstance(polygons, list):
        raise ValueError("polygons must be a list")

    valid_cls = _valid_class_ids(ds)
    clean_boxes = (
        validate_yolo_boxes(boxes if boxes is not None else [], valid_cls)
        if ds.task_type == "yolo"
        else []
    )
    clean_polys = (
        validate_polygons(polygons if polygons is not None else [], valid_cls)
        if ds.task_type == "seg"
        else []
    )
    return clean_boxes, clean_polys


def _assert_clean_classes_valid(
    ds: Dataset,
    clean_boxes: list[dict[str, Any]],
    clean_polys: list[dict[str, Any]],
) -> None:
    """Re-check every referenced class id against the locked dataset schema.

    Validation runs off the lock for latency, so a concurrent
    ``update_dataset_classes`` can remove a class between that check and the
    item-row lock. Re-checking under the dataset row lock guarantees the
    committed annotation only references classes that still exist.
    """
    valid_cls = _valid_class_ids(ds)
    for label, rows in (
        ("box", clean_boxes),
        ("polygon", clean_polys),
    ):
        for i, row in enumerate(rows):
            cls_id = row.get("cls") if isinstance(row, dict) else None
            if cls_id not in valid_cls:
                raise ValueError(f"{label}[{i}] unknown class id {cls_id}")


def _seg_raster_dimensions(item: DatasetItem) -> tuple[int, int]:
    """Raster size for the segmentation mask: item dimensions or 1280x720."""
    return effective_item_dimensions(item)


async def _version_conflict_response(
    db: AsyncSession,
    item: DatasetItem,
    *,
    server_version: int,
    base_version: int | None,
) -> tuple[int, dict[str, Any]]:
    return 409, {
        "ok": False,
        "error": "version_conflict",
        "server_version": server_version,
        "base_version": (
            int(base_version) if base_version is not None else server_version
        ),
        "item": await _serialize_item(db, item),
    }


async def _publish_seg_mask(
    settings: Settings,
    ds: Dataset,
    item: DatasetItem,
    next_ver: int,
    clean_polys: list[dict[str, Any]],
    tmp_mask: Path | None,
    pre_key: tuple[int, int, list[dict[str, Any]]] | None,
) -> tuple[str, Path | None, Path | None, tuple[int, dict[str, Any]] | None]:
    """Publish pre-rasterized mask (or re-rasterize if dimensions changed).

    Returns ``(mask_rel, remaining_tmp_mask, published_path, error_response)``.
    """
    mask_rel = _mask_rel_path(ds, item, next_ver)
    mpath = safe_resolve_under(Path(settings.datasets_dir), mask_rel)
    if mpath is None:
        return "", tmp_mask, None, (400, {"ok": False, "error": "invalid_mask_path"})
    raster_w, raster_h = _seg_raster_dimensions(item)
    fresh_key = (raster_w, raster_h, clean_polys)
    if tmp_mask is not None and pre_key == fresh_key:
        mpath.parent.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(os.replace, tmp_mask, mpath)
        return mask_rel, None, mpath, None

    if tmp_mask is not None:
        await _safe_unlink(tmp_mask, "stale pre-rasterized mask")
        tmp_mask = None
    try:
        async with raster_slot(settings.heavy_concurrency):
            await asyncio.to_thread(
                rasterize_polygons_to_mask,
                raster_w,
                raster_h,
                clean_polys,
                mpath,
            )
    except (ValueError, TypeError) as exc:
        return "", None, None, (400, {"ok": False, "error": f"invalid_annotation: {exc}"})
    return mask_rel, None, mpath, None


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
    can_review: bool | None = None,
) -> tuple[int, dict[str, Any]]:
    effective_can_review = (
        bool(permissions_for_tier(actor_tier).get("annotation_review"))
        if can_review is None
        else bool(can_review)
    )
    # ---- unlocked preparation: cheap guards, validation and expensive raster ----
    item = await _peek_item_row(db, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}
    ds = await _load_dataset_row(db, item.dataset_id)
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}

    now = utcnow()
    clean_sid = normalize_session_id(session_id)
    # Human reviews may still adjust in_review/approved items; only machine
    # sources are guarded. Check protection before lock state because MCP
    # callers rely on this specific error code. `force_overwrite` bypasses both
    # base_version conflicts and machine-source protection.
    if (
        source in MACHINE_ANNOTATION_SOURCES
        and item.status in PROTECTED_ANNOTATION_STATUSES
        and not force_overwrite
    ):
        return await _annotation_protected_response(db, item)

    if source not in MACHINE_ANNOTATION_SOURCES:
        approved_blocked = await _approved_edit_forbidden_response(
            db, item, actor=actor, can_review=effective_can_review
        )
        if approved_blocked is not None:
            return approved_blocked

    blocked = await lock_conflict_response(
        db,
        item,
        actor=actor,
        session_id=clean_sid,
        now=now,
        include_expiry=True,
    )
    if blocked is not None:
        return blocked

    if source == "ai_mcp" and not owns_active_lock(item, actor, now, clean_sid):
        return await _lock_required_response(db, item)

    try:
        clean_confidence = _clean_unit_confidence(confidence)
    except ValueError as exc:
        return 400, {"ok": False, "error": f"invalid_annotation: {exc}"}

    try:
        clean_boxes, clean_polys = _validate_submission_payload(ds, boxes, polygons)
    except (ValueError, TypeError) as exc:
        return 400, {"ok": False, "error": f"invalid_annotation: {exc}"}

    peek_current_ver = await _current_annotation_version(db, item)
    if (
        base_version is not None
        and int(base_version) != peek_current_ver
        and not force_overwrite
    ):
        return await _version_conflict_response(
            db,
            item,
            server_version=peek_current_ver,
            base_version=base_version,
        )

    # Extract plain Python arguments and close the read-only peek transaction
    # BEFORE waiting on raster_slot or running CPU-bound PNG rasterization so
    # no DB connection sits `idle in transaction`.
    is_seg = ds.task_type == "seg"
    raster_w, raster_h = (0, 0)
    tmp_mask: Path | None = None
    if is_seg:
        raster_w, raster_h = _seg_raster_dimensions(item)
        tmp_mask = _mask_temp_path(settings, ds, item)
        if tmp_mask is None:
            await _safe_rollback(db, "submit_annotation:invalid_mask_path")
            return 400, {"ok": False, "error": "invalid_mask_path"}
    await db.rollback()

    published_mask_path: Path | None = None
    locked = False
    committed = False
    pre_key: tuple[int, int, list[dict[str, Any]]] | None = None
    try:
        if is_seg and tmp_mask is not None:
            try:
                async with raster_slot(settings.heavy_concurrency):
                    await asyncio.to_thread(
                        rasterize_polygons_to_mask,
                        raster_w,
                        raster_h,
                        clean_polys,
                        tmp_mask,
                    )
            except (ValueError, TypeError) as exc:
                return 400, {"ok": False, "error": f"invalid_annotation: {exc}"}
            pre_key = (raster_w, raster_h, clean_polys)

        # ---- authoritative row-locked transaction ----
        item = await _lock_item_row(db, item_id)
        if item is None:
            return 404, {"ok": False, "error": "item_not_found"}
        locked = True
        # Lock order is always item row -> dataset row. Reload the schema under
        # the lock so a concurrent update_classes cannot remove a class this
        # submission validated pre-lock.
        ds = await _load_dataset_row(db, item.dataset_id, for_update=True)
        if ds is None:
            return 404, {"ok": False, "error": "dataset_not_found"}

        now = utcnow()
        clean_sid = normalize_session_id(session_id)
        if (
            source in MACHINE_ANNOTATION_SOURCES
            and item.status in PROTECTED_ANNOTATION_STATUSES
            and not force_overwrite
        ):
            return await _annotation_protected_response(db, item)

        if source not in MACHINE_ANNOTATION_SOURCES:
            approved_blocked = await _approved_edit_forbidden_response(
                db, item, actor=actor, can_review=effective_can_review
            )
            if approved_blocked is not None:
                return approved_blocked

        blocked = await lock_conflict_response(
            db,
            item,
            actor=actor,
            session_id=clean_sid,
            now=now,
            include_expiry=True,
        )
        if blocked is not None:
            return blocked

        if source == "ai_mcp" and not owns_active_lock(item, actor, now, clean_sid):
            return await _lock_required_response(db, item)

        try:
            _assert_clean_classes_valid(ds, clean_boxes, clean_polys)
        except (ValueError, TypeError) as exc:
            return 400, {"ok": False, "error": f"invalid_annotation: {exc}"}

        current_ver = await _current_annotation_version(db, item)
        if (
            base_version is not None
            and int(base_version) != current_ver
            and not force_overwrite
        ):
            return await _version_conflict_response(
                db,
                item,
                server_version=current_ver,
                base_version=base_version,
            )

        next_ver = current_ver + 1
        mask_rel = ""
        if ds.task_type == "seg":
            mask_rel, tmp_mask, published_mask_path, err_resp = await _publish_seg_mask(
                settings, ds, item, next_ver, clean_polys, tmp_mask, pre_key
            )
            if err_resp is not None:
                return err_resp

        ann = Annotation(
            item_id=item.id,
            version=next_ver,
            source=source,
            model_hint=str(model_hint or "").strip()[:120],
            confidence=clean_confidence,
            author=normalize_actor(actor),
            boxes=clean_boxes,
            polygons=clean_polys,
            mask_rel_path=mask_rel,
            mask_token=_mask_token_for(mask_rel),
            note=str(note or "").strip()[:500],
        )
        db.add(ann)
        await db.flush()

        item.current_annotation_id = ann.id
        item.annotation_version = next_ver
        if as_draft and keep_lock:
            item.lock_owner = normalize_actor(actor)
            item.lock_session_id = clean_sid
            item.lock_expires_at = now + timedelta(
                seconds=settings.annotation_lock_ttl_seconds
            )
        else:
            item.lock_owner = ""
            item.lock_session_id = ""
            item.lock_expires_at = None

        # Critical human-in-the-loop guardrail: machine submissions (AI MCP / bulk
        # preannotation) NEVER auto-approve.
        if source in MACHINE_ANNOTATION_SOURCES:
            item.status = "ai_draft" if as_draft else "in_review"
        elif as_draft:
            item.status = "annotating"
        elif auto_approve:
            item.status = "approved"
            item.reviewed_by = normalize_actor(actor)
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
        committed = True
        published_mask_path = None
        return 200, {
            "ok": True,
            "annotation_id": ann.id,
            "version": next_ver,
            "item": await _serialize_item(db, item),
        }
    finally:
        await _safe_unlink(tmp_mask, "temp mask")
        # The final mask was published before the DB commit; remove it if the
        # transaction ultimately failed so no orphan training mask is left.
        await _safe_unlink(published_mask_path, "unpublished mask")
        if locked and not committed:
            await _safe_rollback(db, "submit_annotation")


async def review_dataset_item(
    db: AsyncSession,
    *,
    item_id: int,
    reviewer: str,
    reviewer_tier: str,
    decision: str,
    note: str = "",
    session_id: str = "",
    base_version: int | None = None,
    expected_status: str | None = None,
) -> tuple[int, dict[str, Any]]:
    if decision not in ("approved", "rejected"):
        return 400, {"ok": False, "error": "invalid_decision"}
    item = await _lock_item_row(db, item_id)
    if item is None:
        await _safe_rollback(db, "review_dataset_item:not_found")
        return 404, {"ok": False, "error": "item_not_found"}
    locked = True
    committed = False
    try:
        now = utcnow()
        blocked = await lock_conflict_response(
            db,
            item,
            actor=reviewer,
            session_id=session_id,
            now=now,
        )
        if blocked is not None:
            return blocked
        if item.current_annotation_id is None:
            return 409, {"ok": False, "error": "no_annotation_to_review"}

        current_annotation = await db.get(Annotation, item.current_annotation_id)
        current_version = max(
            int(getattr(item, "annotation_version", 0) or 0),
            int(current_annotation.version if current_annotation else 0),
        )
        version_conflict = base_version is not None and int(base_version) != current_version
        status_conflict = expected_status is not None and str(expected_status) != item.status
        # Status precondition failures take precedence over version conflicts: a
        # status-only conflict must not masquerade as annotation content drift
        # (server_version == base_version), which would make the client open a
        # merge dialog for an item that is no longer reviewable in its old state.
        if status_conflict:
            return 409, {
                "ok": False,
                "error": "status_conflict",
                "expected_status": expected_status,
                "server_status": item.status,
                "server_version": current_version,
                "item": await _serialize_item(db, item),
            }
        if version_conflict:
            return await _version_conflict_response(
                db,
                item,
                server_version=current_version,
                base_version=base_version,
            )

        item.status = decision
        item.reviewed_by = normalize_actor(reviewer)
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
        committed = True
        return 200, {"ok": True, "item": await _serialize_item(db, item)}
    finally:
        if locked and not committed:
            await _safe_rollback(db, "review_dataset_item")


async def get_annotation_history(
    db: AsyncSession, item_id: int
) -> tuple[int, dict[str, Any]]:
    if not is_valid_int32_id(item_id):
        return 404, {"ok": False, "error": "item_not_found"}
    item = await db.get(DatasetItem, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}
    anns = (
        (
            await db.execute(
                select(Annotation)
                .where(Annotation.item_id == item.id)
                .order_by(desc(Annotation.version))
            )
        )
        .scalars()
        .all()
    )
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
                "created_at": int(_as_utc(a.created_at).timestamp()),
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
    can_review: bool | None = None,
) -> tuple[int, dict[str, Any]]:
    effective_can_review = (
        bool(permissions_for_tier(actor_tier).get("annotation_review"))
        if can_review is None
        else bool(can_review)
    )
    if not is_valid_int32_id(target_version):
        return 404, {"ok": False, "error": "annotation_version_not_found"}

    # ---- unlocked preparation: validation and expensive raster ----
    item = await _peek_item_row(db, item_id)
    if item is None:
        return 404, {"ok": False, "error": "item_not_found"}
    ds = await _load_dataset_row(db, item.dataset_id)
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}

    approved_blocked = await _approved_edit_forbidden_response(
        db, item, actor=actor, can_review=effective_can_review
    )
    if approved_blocked is not None:
        return approved_blocked

    now = utcnow()
    blocked = await lock_conflict_response(
        db,
        item,
        actor=actor,
        session_id=session_id,
        now=now,
    )
    if blocked is not None:
        return blocked

    ann = (
        await db.execute(
            select(Annotation).where(
                Annotation.item_id == item.id,
                Annotation.version == target_version,
            )
        )
    ).scalar_one_or_none()
    if ann is None:
        return 404, {"ok": False, "error": "annotation_version_not_found"}

    valid_cls = _valid_class_ids(ds)
    try:
        clean_boxes = validate_yolo_boxes(list(ann.boxes or []), valid_cls)
        clean_polys = validate_polygons(list(ann.polygons or []), valid_cls)
    except (ValueError, TypeError) as exc:
        return 400, {"ok": False, "error": f"invalid_annotation: {exc}"}

    # Extract plain Python inputs and close the peek transaction BEFORE
    # waiting on raster_slot or running CPU-bound PNG rasterization so no DB
    # connection stays `idle in transaction`.
    is_seg = ds.task_type == "seg"
    raster_w, raster_h = (0, 0)
    tmp_mask: Path | None = None
    if is_seg:
        raster_w, raster_h = _seg_raster_dimensions(item)
        tmp_mask = _mask_temp_path(settings, ds, item)
        if tmp_mask is None:
            await _safe_rollback(db, "rollback_annotation:invalid_mask_path")
            return 400, {"ok": False, "error": "invalid_mask_path"}
    await db.rollback()

    published_mask_path: Path | None = None
    locked = False
    committed = False
    pre_key: tuple[int, int, list[dict[str, Any]]] | None = None
    try:
        if is_seg and tmp_mask is not None:
            try:
                async with raster_slot(settings.heavy_concurrency):
                    await asyncio.to_thread(
                        rasterize_polygons_to_mask,
                        raster_w,
                        raster_h,
                        clean_polys,
                        tmp_mask,
                    )
            except (ValueError, TypeError) as exc:
                return 400, {"ok": False, "error": f"invalid_annotation: {exc}"}
            pre_key = (raster_w, raster_h, clean_polys)

        # ---- authoritative row-locked transaction ----
        item = await _lock_item_row(db, item_id)
        if item is None:
            return 404, {"ok": False, "error": "item_not_found"}
        locked = True
        # Lock order is always item row -> dataset row. Reload the schema under
        # the lock so a concurrent update_classes cannot remove a class this
        # rollback target still references.
        ds = await _load_dataset_row(db, item.dataset_id, for_update=True)
        if ds is None:
            return 404, {"ok": False, "error": "dataset_not_found"}

        now = utcnow()
        approved_blocked = await _approved_edit_forbidden_response(
            db, item, actor=actor, can_review=effective_can_review
        )
        if approved_blocked is not None:
            return approved_blocked

        blocked = await lock_conflict_response(
            db,
            item,
            actor=actor,
            session_id=session_id,
            now=now,
        )
        if blocked is not None:
            return blocked

        # Annotations are immutable; the target row fetched above stays valid as
        # long as the item row exists. Re-check defensively under the lock.
        existing = (
            await db.execute(
                select(Annotation.id).where(
                    Annotation.item_id == item.id,
                    Annotation.version == target_version,
                )
            )
        ).scalar_one_or_none()
        if existing is None:
            return 404, {"ok": False, "error": "annotation_version_not_found"}
        try:
            _assert_clean_classes_valid(ds, clean_boxes, clean_polys)
        except (ValueError, TypeError) as exc:
            return 400, {"ok": False, "error": f"invalid_annotation: {exc}"}

        next_ver = (await _current_annotation_version(db, item)) + 1

        mask_rel = ""
        if ds.task_type == "seg":
            mask_rel, tmp_mask, published_mask_path, err_resp = await _publish_seg_mask(
                settings, ds, item, next_ver, clean_polys, tmp_mask, pre_key
            )
            if err_resp is not None:
                return err_resp

        new_ann = Annotation(
            item_id=item.id,
            version=next_ver,
            source="rollback",
            model_hint="",
            confidence=None,
            author=normalize_actor(actor),
            boxes=clean_boxes,
            polygons=clean_polys,
            mask_rel_path=mask_rel,
            mask_token=_mask_token_for(mask_rel),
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
            detail={
                "from_version": target_version,
                "new_version": next_ver,
            },
        )
        await db.commit()
        committed = True
        published_mask_path = None
        return 200, {
            "ok": True,
            "version": next_ver,
            "item": await _serialize_item(db, item),
        }
    finally:
        await _safe_unlink(tmp_mask, "temp mask")
        await _safe_unlink(published_mask_path, "unpublished mask")
        if locked and not committed:
            await _safe_rollback(db, "rollback_annotation")
