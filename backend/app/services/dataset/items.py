"""Dataset item serialization, list queries, file resolution and locate support."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.security import safe_resolve_under
from app.db.base import utcnow
from app.db.models import Annotation, Dataset, DatasetItem
from app.services.dataset_common import (
    _IN_CHUNK,
    _as_utc,
    _chunked,
    _mask_token_for,
    is_valid_int32_id,
)
from app.services.dataset.datasets import _dataset_dict
from app.services.dataset.locking import (
    available_lock_condition,
    is_lock_active,
    normalize_actor,
)


DEFAULT_ITEM_WIDTH = 1280
DEFAULT_ITEM_HEIGHT = 720


def effective_item_dimensions(item: DatasetItem) -> tuple[int, int]:
    """Resolve item pixel dimensions for rasterization and export.

    Zero/missing item dimensions fall back to the historical 1280x720 canvas.
    """
    width = int(item.width) if item.width and int(item.width) > 0 else 0
    height = int(item.height) if item.height and int(item.height) > 0 else 0
    return width or DEFAULT_ITEM_WIDTH, height or DEFAULT_ITEM_HEIGHT


def _serialize_item_payload(
    item: DatasetItem, ann: Annotation | None
) -> dict[str, Any]:
    """Serialize one dataset item (shared by item listing and lease mutations)."""
    now = utcnow()
    lock_active = is_lock_active(item, now)
    mask_token = ""
    if ann and ann.mask_rel_path:
        mask_token = ann.mask_token or _mask_token_for(ann.mask_rel_path)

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
        "lock_expires_at": int(_as_utc(item.lock_expires_at).timestamp())
        if (lock_active and item.lock_expires_at)
        else 0,
        "boxes": ann.boxes if ann else [],
        "box_count": len(ann.boxes) if ann else 0,
        "polygons": ann.polygons if ann else [],
        "polygon_count": len(ann.polygons) if ann else 0,
        "annotation_version": int(
            getattr(item, "annotation_version", 0) or (ann.version if ann else 0)
        ),
        "annotation_source": ann.source if ann else "",
        "annotation_author": ann.author if ann else "",
        "annotation_updated_at": int(_as_utc(ann.created_at).timestamp())
        if (ann and ann.created_at)
        else 0,
        "review_note": item.review_note,
        "reviewed_by": item.reviewed_by,
    }


async def _serialize_item(db: AsyncSession, item: DatasetItem) -> dict[str, Any]:
    ann: Annotation | None = None
    if item.current_annotation_id:
        ann = await db.get(Annotation, item.current_annotation_id)
    return _serialize_item_payload(item, ann)


async def query_dataset_items(
    db: AsyncSession,
    dataset_id: str,
    *,
    split: str = "",
    status: str = "",
    statuses: tuple[str, ...] | list[str] | None = None,
    q: str = "",
    offset: int = 0,
    limit: int = 24,
    actor: str = "",
    available_only: bool = False,
    mine: bool = False,
    author: str = "",
    sort: str = "id",
    client_session_id: str = "",
    locate_item_id: int | None = None,
) -> tuple[int, dict[str, Any]]:
    ds = await db.get(Dataset, dataset_id.strip())
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}

    base_conds = [DatasetItem.dataset_id == ds.id]
    status_rows = (
        await db.execute(
            select(DatasetItem.status, func.count(DatasetItem.id))
            .where(*base_conds)
            .group_by(DatasetItem.status)
        )
    ).all()
    all_status_counts = {str(st): int(cnt) for st, cnt in status_rows}
    split_rows = (
        await db.execute(
            select(DatasetItem.split, func.count(DatasetItem.id))
            .where(*base_conds)
            .group_by(DatasetItem.split)
        )
    ).all()
    all_split_counts = {str(sp): int(cnt) for sp, cnt in split_rows}
    total_all = sum(all_status_counts.values())

    conds = list(base_conds)
    if split and split != "all":
        conds.append(DatasetItem.split == split)
    if statuses:
        clean_statuses = tuple(
            str(st).strip() for st in statuses if str(st).strip()
        )
        if clean_statuses:
            conds.append(DatasetItem.status.in_(clean_statuses))
    elif status and status != "all":
        conds.append(DatasetItem.status == status)
    if q:
        ql = q.strip().lower()
        if ql:
            conds.append(func.lower(DatasetItem.filename).contains(ql, autoescape=True))
    if available_only:
        conds.append(
            available_lock_condition(
                actor=actor,
                session_id=client_session_id,
                now=utcnow(),
            )
        )

    author_filter = normalize_actor(actor) if mine else normalize_actor(author)
    join_ann = bool(author_filter)
    if join_ann:
        conds.append(Annotation.author == author_filter)
        if mine:
            # Exclude bulk machine preannotations authored by the operator so
            # "my labels" only surfaces items the user manually annotated.
            conds.append(Annotation.source.in_(("human", "rollback")))

    sort_mode = str(sort or "id").strip().lower()
    if sort_mode not in ("id", "recent"):
        sort_mode = "id"

    def _from_items(stmt: Any) -> Any:
        if join_ann:
            return stmt.join(
                Annotation, DatasetItem.current_annotation_id == Annotation.id
            )
        return stmt

    total_matched = int(
        (
            await db.execute(
                _from_items(select(func.count(DatasetItem.id))).where(*conds)
            )
        ).scalar_one()
        or 0
    )
    offset = max(0, int(offset))
    limit = max(1, min(120, int(limit)))

    locate: dict[str, Any] | None = None
    if locate_item_id is not None:
        target_id = int(locate_item_id)
        found = False
        index: int | None = None
        # DatasetItem.id is a 32-bit integer on PostgreSQL: skip id probes that
        # cannot match any row instead of binding an out-of-range value.
        if is_valid_int32_id(target_id):
            if sort_mode == "recent":
                ts_col = Annotation.created_at if join_ann else DatasetItem.updated_at
                matched_row = (
                    await db.execute(
                        _from_items(select(DatasetItem.id, ts_col)).where(
                            *conds, DatasetItem.id == target_id
                        )
                    )
                ).one_or_none()
                if matched_row is not None:
                    found = True
                    target_ts = matched_row[1]
                    before = (
                        await db.execute(
                            _from_items(select(func.count(DatasetItem.id))).where(
                                *conds,
                                or_(
                                    ts_col > target_ts,
                                    (ts_col == target_ts) & (DatasetItem.id > target_id),
                                ),
                            )
                        )
                    ).scalar_one()
                    index = int(before or 0)
            else:
                matched_id = (
                    await db.execute(
                        _from_items(select(DatasetItem.id)).where(
                            *conds, DatasetItem.id == target_id
                        )
                    )
                ).scalar_one_or_none()
                if matched_id is not None:
                    found = True
                    before = (
                        await db.execute(
                            _from_items(select(func.count(DatasetItem.id))).where(
                                *conds, DatasetItem.id < target_id
                            )
                        )
                    ).scalar_one()
                    index = int(before or 0)
        locate = {
            "item_id": target_id,
            "found": found,
            "index": index,
            "offset": (index // limit) * limit if index is not None else None,
            "page": index // limit if index is not None else None,
            "limit": limit,
            "total_matched": total_matched,
        }

    order_cols = (
        (Annotation.created_at.desc(), DatasetItem.id.desc())
        if (sort_mode == "recent" and join_ann)
        else (DatasetItem.updated_at.desc(), DatasetItem.id.desc())
        if sort_mode == "recent"
        else (DatasetItem.id.asc(),)
    )
    page_items = (
        (
            await db.execute(
                _from_items(select(DatasetItem))
                .where(*conds)
                .order_by(*order_cols)
                .offset(offset)
                .limit(limit)
            )
        )
        .scalars()
        .all()
    )
    ann_ids = {
        it.current_annotation_id for it in page_items if it.current_annotation_id
    }
    ann_map: dict[int, Annotation] = {}
    if ann_ids:
        for chunk in _chunked(sorted(ann_ids), _IN_CHUNK):
            ann_rows = (
                (await db.execute(select(Annotation).where(Annotation.id.in_(chunk))))
                .scalars()
                .all()
            )
            ann_map.update({a.id: a for a in ann_rows})
    page = [
        _serialize_item_payload(
            it,
            ann_map.get(it.current_annotation_id) if it.current_annotation_id else None,
        )
        for it in page_items
    ]
    payload: dict[str, Any] = {
        "ok": True,
        "dataset": _dataset_dict(ds, all_status_counts, split_counts=all_split_counts),
        "total_all": total_all,
        "total_matched": total_matched,
        "offset": offset,
        "limit": limit,
        "items": page,
    }
    if locate is not None:
        payload["locate"] = locate
    return 200, payload


async def resolve_dataset_file_info(
    db: AsyncSession,
    settings: Settings,
    token: str,
) -> tuple[Path | None, str, str | None]:
    """Resolve an image/mask token to (path, content_type, dataset_id)."""
    tok = str(token or "").strip()
    item = (
        await db.execute(select(DatasetItem).where(DatasetItem.token == tok))
    ).scalar_one_or_none()
    if item is not None:
        fpath = safe_resolve_under(Path(settings.datasets_dir), item.rel_image_path)
        if fpath is not None and fpath.is_file():
            ctype = "image/png" if fpath.suffix.lower() == ".png" else "image/jpeg"
            return fpath, ctype, item.dataset_id

    # Mask token lookup (22-hex sha256 of mask_rel_path), indexed on annotations.mask_token
    ann = (
        (await db.execute(select(Annotation).where(Annotation.mask_token == tok)))
        .scalars()
        .first()
    )
    if ann is not None and ann.mask_rel_path:
        mpath = safe_resolve_under(Path(settings.datasets_dir), ann.mask_rel_path)
        if mpath is not None and mpath.is_file():
            owner_item = await db.get(DatasetItem, ann.item_id)
            return (
                mpath,
                "image/png",
                (owner_item.dataset_id if owner_item is not None else None),
            )
    return None, "", None


async def resolve_dataset_file(
    db: AsyncSession,
    settings: Settings,
    token: str,
) -> tuple[Path | None, str]:
    fpath, ctype, _ = await resolve_dataset_file_info(db, settings, token)
    return fpath, ctype
