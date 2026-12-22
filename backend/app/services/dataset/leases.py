"""Annotation lease predicates, lock checks, claim, claim-next and release."""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.base import utcnow
from app.db.models import Annotation, Dataset, DatasetItem
from app.services.auth_service import record_audit
from app.services.dataset_common import (
    INT32_MAX,
    INT32_MIN,
    _as_utc,
    is_valid_int32_id,
)
from app.services.dataset.items import _serialize_item
from app.services.dataset.locking import (
    PROTECTED_ANNOTATION_STATUSES,
    _check_lock_conflict,
    available_lock_condition,
    normalize_actor,
    normalize_session_id,
)
# Predicates historically exposed from ``leases`` remain importable here.
from app.services.dataset.locking import (
    is_lock_active as is_lock_active,
    own_lock_condition as own_lock_condition,
    owns_active_lock as owns_active_lock,
)

# Legacy claim-next priority order; the tuple order is significant (rejected
# first, annotating last). Omitted/`all` status filters use this ordering.
CLAIMABLE_STATUS_PRIORITY: tuple[tuple[str, int], ...] = (
    ("rejected", 0),
    ("ai_draft", 1),
    ("pending", 2),
    ("annotating", 3),
)
CLAIMABLE_STATUSES: tuple[str, ...] = tuple(
    status for status, _priority in CLAIMABLE_STATUS_PRIORITY
)
# Explicit status filters accepted by claim-next. `in_review` is a review-queue
# view rather than a claimable priority bucket, but it is still navigable.
EXPLICIT_STATUS_FILTERS: tuple[str, ...] = CLAIMABLE_STATUSES + ("in_review",)
_PRIORITY_BY_STATUS: dict[str, int] = dict(CLAIMABLE_STATUS_PRIORITY)


async def _lock_item_row(db: AsyncSession, item_id: int) -> DatasetItem | None:
    """Lock and freshly reload a DatasetItem, bypassing any stale identity-map state.

    The session uses `expire_on_commit=False`; without `populate_existing` a
    `SELECT ... FOR UPDATE` would return the already-loaded (stale) ORM object
    and silently ignore concurrent human approvals/lock changes.
    """
    if not is_valid_int32_id(item_id):
        return None
    bind = db.get_bind()
    if bind is not None and bind.dialect.name == "postgresql":
        return (
            await db.execute(
                select(DatasetItem)
                .where(DatasetItem.id == item_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        ).scalar_one_or_none()
    return await db.get(DatasetItem, item_id, populate_existing=True)


def lock_conflict_payload(
    item: DatasetItem,
    *,
    same_user_other_tab: bool,
    error: str = "item_locked",
    include_session_id: bool = False,
    include_expiry: bool = False,
) -> dict[str, Any]:
    """Build the shared lease-conflict response payload from one checked lock."""
    payload: dict[str, Any] = {
        "ok": False,
        "error": error,
        "lock_owner": item.lock_owner,
        "same_user_other_tab": same_user_other_tab,
    }
    if include_session_id:
        payload["lock_session_id"] = item.lock_session_id
    if include_expiry:
        payload["lock_expires_at"] = (
            int(_as_utc(item.lock_expires_at).timestamp())
            if item.lock_expires_at
            else 0
        )
    return payload


async def lock_conflict_response(
    db: AsyncSession,
    item: DatasetItem,
    *,
    actor: str,
    session_id: str = "",
    now: datetime | None = None,
    status_code: int = 409,
    error: str = "item_locked",
    include_session_id: bool = False,
    include_expiry: bool = False,
    include_item: bool = True,
) -> tuple[int, dict[str, Any]] | None:
    """Central lock-conflict check + payload; returns ``None`` when unblocked."""
    current = now or utcnow()
    conflict, same_user_other_tab = _check_lock_conflict(
        item, current, actor, session_id
    )
    if not conflict:
        return None
    payload = lock_conflict_payload(
        item,
        same_user_other_tab=same_user_other_tab,
        error=error,
        include_session_id=include_session_id,
        include_expiry=include_expiry,
    )
    if include_item:
        payload["item"] = await _serialize_item(db, item)
    return status_code, payload


async def claim_dataset_item(
    db: AsyncSession,
    settings: Settings,
    *,
    item_id: int,
    actor: str,
    session_id: str = "",
    force: bool = False,
    allow_own_takeover: bool = False,
    reject_protected_statuses: bool = False,
    actor_can_review: bool | None = None,
) -> tuple[int, dict[str, Any]]:
    item = await _lock_item_row(db, item_id)
    if item is None:
        await db.rollback()
        return 404, {"ok": False, "error": "item_not_found"}
    # Machine (MCP) claim path: evaluate human protection under the row lock so
    # a concurrent approval cannot slip between the status check and the lease.
    if reject_protected_statuses and item.status in PROTECTED_ANNOTATION_STATUSES:
        payload = {
            "ok": False,
            "error": "human_annotation_protected",
            "item": await _serialize_item(db, item),
        }
        await db.rollback()
        return 409, payload

    # Non-reviewers (L1/L2) may only re-open/claim approved items that they
    # authored themselves; reviewers (L3+/Owner) may re-edit any approved item.
    if actor_can_review is False and item.status == "approved":
        current_ann = (
            await db.get(Annotation, item.current_annotation_id)
            if item.current_annotation_id
            else None
        )
        if current_ann is None or normalize_actor(current_ann.author) != normalize_actor(actor):
            payload = {
                "ok": False,
                "error": "approved_annotation_locked",
                "item": await _serialize_item(db, item),
            }
            await db.rollback()
            return 403, payload

    now = utcnow()
    clean_sid = normalize_session_id(session_id)
    conflict, same_user_other_tab = _check_lock_conflict(item, now, actor, clean_sid)
    if conflict and not force and not (same_user_other_tab and allow_own_takeover):
        payload = lock_conflict_payload(
            item,
            same_user_other_tab=same_user_other_tab,
            include_session_id=True,
            include_expiry=True,
        )
        payload["item"] = await _serialize_item(db, item)
        await db.rollback()
        return 409, payload

    item.lock_owner = normalize_actor(actor)
    item.lock_session_id = clean_sid
    item.lock_expires_at = now + timedelta(seconds=settings.annotation_lock_ttl_seconds)
    await db.commit()
    return 200, {"ok": True, "item": await _serialize_item(db, item)}


def _largest_circular_gap_offset(ranks: list[int], total: int) -> int:
    """Pick the midpoint of the largest forward circular arc among active lock ranks.

    All annotators advance in ascending id order, so placing a newly joining
    annotator at the midpoint of the widest gap between active locks maximizes
    collision-free runway for every active user.
    """
    if total <= 1 or not ranks:
        return 0
    ordered = sorted(max(0, min(total, int(r))) for r in ranks)
    best_len = -1
    best_offset = 0
    n = len(ordered)
    for i in range(n):
        start = ordered[i]
        end = ordered[i + 1] if i + 1 < n else ordered[0] + total
        gap = end - start
        if gap > best_len:
            best_len = gap
            best_offset = (start + gap // 2) % total
    return best_offset


async def claim_next_dataset_item(
    db: AsyncSession,
    settings: Settings,
    *,
    dataset_id: str,
    actor: str,
    session_id: str = "",
    exclude_item_id: int | None = None,
    status: str = "",
    after_id: int | None = None,
) -> tuple[int, dict[str, Any]]:
    ds = await db.get(Dataset, str(dataset_id or "").strip())
    if ds is None:
        return 404, {"ok": False, "error": "dataset_not_found"}

    now = utcnow()
    actor_l = normalize_actor(actor)
    clean_sid = normalize_session_id(session_id)
    status_filter = str(status or "").strip()
    if status_filter == "all":
        status_filter = ""
    if status_filter and status_filter not in EXPLICIT_STATUS_FILTERS:
        return 400, {
            "ok": False,
            "error": "invalid_status",
            "allowed_statuses": list(EXPLICIT_STATUS_FILTERS) + ["all"],
        }
    explicit_status = bool(status_filter)
    if explicit_status:
        # An explicit status narrows the queue to that exact status (including
        # review-queue navigation such as `in_review`).
        status_cond = DatasetItem.status == status_filter
    else:
        # Omitted/`all` keeps the historical claimable-status set and priority
        # order (rejected -> ai_draft -> pending -> annotating).
        status_cond = DatasetItem.status.in_(CLAIMABLE_STATUSES)

    prio = case(
        *[
            (DatasetItem.status == status_value, priority)
            for status_value, priority in CLAIMABLE_STATUS_PRIORITY
        ],
        else_=4,
    )
    base_conds = [
        DatasetItem.dataset_id == ds.id,
        status_cond,
        available_lock_condition(actor, clean_sid, now),
    ]
    if exclude_item_id is not None:
        exclude_int = int(exclude_item_id)
        # No row can match an id outside PostgreSQL's 32-bit INTEGER range, and
        # binding it on PostgreSQL raises asyncpg DataError.
        if INT32_MIN <= exclude_int <= INT32_MAX:
            base_conds.append(DatasetItem.id != exclude_int)

    bind = db.get_bind()
    is_pg = bind is not None and bind.dialect.name == "postgresql"

    def _build_stmt(*extra_conds: Any, row_offset: int = 0) -> Any:
        stmt = (
            select(DatasetItem)
            .where(*base_conds, *extra_conds)
            .order_by(prio.asc(), DatasetItem.id.asc())
            .offset(max(0, int(row_offset)))
            .limit(1)
        )
        if is_pg:
            stmt = stmt.with_for_update(skip_locked=True)
        return stmt.execution_options(populate_existing=True)

    async def _fetch(*extra_conds: Any, row_offset: int = 0) -> DatasetItem | None:
        return (
            await db.execute(_build_stmt(*extra_conds, row_offset=row_offset))
        ).scalar_one_or_none()

    if after_id is None:
        # When other sessions already hold active locks in this dataset, place
        # a fresh entrant at the midpoint of the largest gap in the top-priority
        # bucket so multiple annotators self-partition instead of racing on
        # adjacent ids. Single-user workflows stay strictly sequential from 0.
        item = None
        other_lock_cond = and_(
            DatasetItem.dataset_id == ds.id,
            DatasetItem.lock_owner != "",
            DatasetItem.lock_expires_at.is_not(None),
            DatasetItem.lock_expires_at > now,
            ~own_lock_condition(actor, clean_sid),
        )
        other_lock_ids = sorted(
            int(r[0])
            for r in (
                await db.execute(select(DatasetItem.id).where(other_lock_cond))
            ).all()
        )
        if other_lock_ids:
            top_prio = (
                await db.execute(
                    select(prio).where(*base_conds).order_by(prio.asc()).limit(1)
                )
            ).scalar_one_or_none()
            if top_prio is not None:
                bucket_conds = [*base_conds, prio == top_prio]
                total_in_bucket = int(
                    (
                        await db.execute(
                            select(func.count(DatasetItem.id)).where(*bucket_conds)
                        )
                    ).scalar_one()
                    or 0
                )
                if total_in_bucket >= 4:
                    rank_exprs = [
                        func.sum(case((DatasetItem.id < lid, 1), else_=0))
                        for lid in other_lock_ids[:32]
                    ]
                    rank_row = (
                        await db.execute(select(*rank_exprs).where(*bucket_conds))
                    ).one()
                    ranks = [int(v or 0) for v in rank_row]
                    spread_offset = _largest_circular_gap_offset(
                        ranks, total_in_bucket
                    )
                    if spread_offset > 0:
                        item = await _fetch(
                            prio == top_prio, row_offset=spread_offset
                        )
        if item is None:
            item = await _fetch()
    else:
        after_int = int(after_id)
        if explicit_status:
            # Every row in an exact-status queue shares one priority, so the
            # circular cursor order is simply id ascending (then wrap). An
            # out-of-int32 cursor can match neither side, so both cases wrap
            # to the first available row without binding an unsafe value.
            if INT32_MIN <= after_int <= INT32_MAX:
                item = await _fetch(DatasetItem.id > after_int)
                if item is None:
                    item = await _fetch(DatasetItem.id < after_int)
            else:
                item = await _fetch()
        else:
            # Omitted/`all` queue order is (priority, id). Place the cursor at
            # the same (priority, id) key so advancing and wrapping follow the
            # actual queue order instead of reordering by bare numeric id.
            cursor_prio = 4
            if INT32_MIN <= after_int <= INT32_MAX:
                cursor_status = (
                    await db.execute(
                        select(DatasetItem.status).where(
                            DatasetItem.dataset_id == ds.id,
                            DatasetItem.id == after_int,
                        )
                    )
                ).scalar_one_or_none()
                if cursor_status is not None:
                    cursor_prio = _PRIORITY_BY_STATUS.get(str(cursor_status), 4)
            if cursor_prio >= 4:
                # Cursor missing or no longer claimable: it sorts after every
                # claimable priority, so the next position wraps to queue head.
                item = await _fetch()
            else:
                after_cond = or_(
                    prio > cursor_prio,
                    and_(prio == cursor_prio, DatasetItem.id > after_int),
                )
                wrap_cond = or_(
                    prio < cursor_prio,
                    and_(prio == cursor_prio, DatasetItem.id < after_int),
                )
                item = await _fetch(after_cond)
                if item is None:
                    item = await _fetch(wrap_cond)

    if item is None:
        await db.rollback()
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
        await db.rollback()
        return 404, {"ok": False, "error": "item_not_found"}

    now = utcnow()
    conflict, same_user_other_tab = _check_lock_conflict(item, now, actor, session_id)
    if conflict and not force:
        payload = lock_conflict_payload(
            item,
            same_user_other_tab=same_user_other_tab,
            error="locked_by_another_user",
        )
        await db.rollback()
        return 403, payload

    prev_owner = item.lock_owner
    item.lock_owner = ""
    item.lock_session_id = ""
    item.lock_expires_at = None
    if item.status == "annotating" and item.current_annotation_id is None:
        item.status = "pending"
    # Only an explicit force that actually overrode a lock conflict is a
    # force-unlock: an Owner releasing a free item or their own lock must not
    # leave a misleading `force_unlock` audit entry.
    if force and conflict and prev_owner:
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
