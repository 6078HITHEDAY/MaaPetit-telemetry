"""Sequential claim contention and claim-next distribution tests (SQLite/PostgreSQL)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from app.db.base import utcnow
from app.db.models import Annotation, Dataset, DatasetItem
from app.services.dataset.locking import (
    available_lock_condition,
    is_lock_active,
    owns_active_lock,
)
from tests.helpers import seed_dataset_items


@pytest.mark.asyncio
async def test_sequential_claim_conflict_and_claim_next_distribution(test_env):
    client = test_env["client"]
    cookie_for = test_env["cookie_for"]
    first = cookie_for("alice_maint", "maintainer")
    second = cookie_for("architect9331", "owner")
    item1, item2 = await seed_dataset_items(test_env, "claim_flow_ds", 2)

    claimed = await client.post(
        f"/api/datasets/items/{item1}/claim",
        json={"client_session_id": "tab-a"},
        cookies=first,
    )
    assert claimed.status_code == 200

    clash = await client.post(
        f"/api/datasets/items/{item1}/claim",
        json={"client_session_id": "tab-b"},
        cookies=second,
    )
    assert clash.status_code == 409
    assert clash.json()["error"] == "item_locked"

    next_res = await client.post(
        "/api/datasets/claim_flow_ds/claim-next",
        json={"client_session_id": "tab-b"},
        cookies=second,
    )
    assert next_res.status_code == 200
    next_body = next_res.json()
    assert next_body["empty"] is False
    assert next_body["item"]["id"] == item2

    none_left = await client.post(
        "/api/datasets/claim_flow_ds/claim-next",
        json={"client_session_id": "tab-a", "exclude_item_id": item1},
        cookies=first,
    )
    assert none_left.status_code == 200
    assert none_left.json()["empty"] is True
    assert none_left.json()["item"] is None


@pytest.mark.asyncio
async def test_available_filter_matches_legacy_blank_session_ownership(test_env):
    app = test_env["app"]
    client = test_env["client"]
    maintainer = test_env["cookie_for"]("alice_maint", "maintainer")
    async with app.state.session_factory() as db:
        db.add(
            Dataset(
                id="blank_session_ds",
                name="Blank session",
                task_type="yolo",
                classes=[{"id": 0, "name": "fish", "label": "鱼影"}],
                created_by="alice_maint",
            )
        )
        await db.flush()
        item = DatasetItem(
            dataset_id="blank_session_ds",
            token="legacy-session-lock",
            filename="legacy.png",
            rel_image_path="blank_session_ds/images/train/legacy.png",
            status="pending",
            lock_owner="alice_maint",
            lock_session_id="",
            lock_expires_at=utcnow() + timedelta(minutes=5),
        )
        db.add(item)
        await db.commit()
        item_id = item.id

    visible = await client.get(
        "/api/datasets/blank_session_ds/items"
        "?available_only=true&client_session_id=tab-a",
        cookies=maintainer,
    )
    assert visible.status_code == 200
    assert [row["id"] for row in visible.json()["items"]] == [item_id]
    resumed = await client.post(
        "/api/datasets/blank_session_ds/claim-next",
        json={"client_session_id": "tab-a"},
        cookies=maintainer,
    )
    assert resumed.status_code == 200
    assert resumed.json()["item"]["id"] == item_id


@pytest.mark.asyncio
async def test_review_rejects_stale_status_or_annotation_version(test_env):
    app = test_env["app"]
    client = test_env["client"]
    owner = test_env["cookie_for"]("architect9331", "owner")
    ids = await seed_dataset_items(test_env, "review_precondition_ds", 2)
    async with app.state.session_factory() as db:
        first, second = [await db.get(DatasetItem, item_id) for item_id in ids]
        first.status = "in_review"
        first.annotation_version = 1
        second.status = "approved"
        second.annotation_version = 1
        for item in (first, second):
            annotation = Annotation(
                item_id=item.id,
                version=1,
                source="human",
                author="alice_maint",
                boxes=[],
                polygons=[],
            )
            db.add(annotation)
            await db.flush()
            item.current_annotation_id = annotation.id
        await db.commit()

    stale_version = await client.post(
        f"/api/datasets/items/{ids[0]}/review",
        json={"decision": "approved", "base_version": 0, "expected_status": "in_review"},
        cookies=owner,
    )
    assert stale_version.status_code == 409
    stale_version_body = stale_version.json()
    assert stale_version_body["error"] == "version_conflict"
    assert stale_version_body["server_version"] == 1
    assert stale_version_body["base_version"] == 0
    assert stale_version_body["item"]["id"] == ids[0]

    stale_status = await client.post(
        f"/api/datasets/items/{ids[1]}/review",
        json={"decision": "approved", "base_version": 1, "expected_status": "in_review"},
        cookies=owner,
    )
    assert stale_status.status_code == 409
    stale_status_body = stale_status.json()
    assert stale_status_body["error"] == "status_conflict"
    assert stale_status_body["expected_status"] == "in_review"
    assert stale_status_body["server_status"] == "approved"
    assert stale_status_body["server_version"] == 1
    assert stale_status_body["item"]["id"] == ids[1]
    # A status-only conflict must not look like annotation content drift, which
    # is what clients use to decide whether to open the merge dialog.
    assert "base_version" not in stale_status_body


async def _seed_reviewable_item(
    test_env,
    dataset_id: str,
    *,
    status: str = "in_review",
    version: int = 1,
) -> int:
    ids = await seed_dataset_items(test_env, dataset_id, 1)
    app = test_env["app"]
    async with app.state.session_factory() as db:
        item = await db.get(DatasetItem, ids[0])
        item.status = status
        item.annotation_version = version
        annotation = Annotation(
            item_id=item.id,
            version=version,
            source="human",
            author="alice_maint",
            boxes=[],
            polygons=[],
        )
        db.add(annotation)
        await db.flush()
        item.current_annotation_id = annotation.id
        await db.commit()
    return ids[0]


@pytest.mark.asyncio
async def test_review_status_conflict_without_base_version(test_env):
    client = test_env["client"]
    owner = test_env["cookie_for"]("architect9331", "owner")
    item_id = await _seed_reviewable_item(
        test_env, "review_status_only_ds", status="approved", version=2
    )

    res = await client.post(
        f"/api/datasets/items/{item_id}/review",
        json={"decision": "approved", "expected_status": "in_review"},
        cookies=owner,
    )
    assert res.status_code == 409
    body = res.json()
    assert body["ok"] is False
    assert body["error"] == "status_conflict"
    assert body["expected_status"] == "in_review"
    assert body["server_status"] == "approved"
    assert body["server_version"] == 2
    assert body["item"]["id"] == item_id
    assert "base_version" not in body


@pytest.mark.asyncio
async def test_review_status_conflict_takes_precedence_over_version_conflict(test_env):
    client = test_env["client"]
    owner = test_env["cookie_for"]("architect9331", "owner")
    item_id = await _seed_reviewable_item(
        test_env, "review_both_conflicts_ds", status="approved", version=2
    )

    res = await client.post(
        f"/api/datasets/items/{item_id}/review",
        json={
            "decision": "approved",
            "base_version": 1,
            "expected_status": "in_review",
        },
        cookies=owner,
    )
    assert res.status_code == 409
    body = res.json()
    assert body["ok"] is False
    assert body["error"] == "status_conflict"
    assert body["expected_status"] == "in_review"
    assert body["server_status"] == "approved"
    assert body["server_version"] == 2
    assert body["item"]["id"] == item_id
    assert "base_version" not in body


@pytest.mark.asyncio
async def test_review_accepts_matching_status_and_version(test_env):
    client = test_env["client"]
    owner = test_env["cookie_for"]("architect9331", "owner")
    item_id = await _seed_reviewable_item(test_env, "review_match_ds")

    res = await client.post(
        f"/api/datasets/items/{item_id}/review",
        json={"decision": "approved", "base_version": 1, "expected_status": "in_review"},
        cookies=owner,
    )
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["item"]["status"] == "approved"


@pytest.mark.asyncio
async def test_review_omitting_optional_preconditions_succeeds(test_env):
    client = test_env["client"]
    owner = test_env["cookie_for"]("architect9331", "owner")

    # base_version provided, expected_status omitted
    version_only_id = await _seed_reviewable_item(test_env, "review_omit_status_ds")
    version_only = await client.post(
        f"/api/datasets/items/{version_only_id}/review",
        json={"decision": "approved", "base_version": 1},
        cookies=owner,
    )
    assert version_only.status_code == 200
    assert version_only.json()["item"]["status"] == "approved"

    # both optional preconditions omitted (backward-compatible minimal payload)
    minimal_id = await _seed_reviewable_item(test_env, "review_omit_both_ds")
    minimal = await client.post(
        f"/api/datasets/items/{minimal_id}/review",
        json={"decision": "rejected"},
        cookies=owner,
    )
    assert minimal.status_code == 200
    assert minimal.json()["item"]["status"] == "rejected"


def test_locking_predicates_normalize_naive_now():
    expiry = datetime(2030, 1, 1, 12, 0, 0, tzinfo=timezone.utc)
    item = DatasetItem(
        dataset_id="naive_now_ds",
        token="naive-now-token",
        filename="naive.png",
        rel_image_path="naive_now_ds/images/train/naive.png",
        lock_owner="alice",
        lock_session_id="tab-a",
        lock_expires_at=expiry,
    )
    before = datetime(2030, 1, 1, 11, 59, 59)  # naive UTC
    after = datetime(2030, 1, 1, 12, 0, 1)  # naive UTC

    assert is_lock_active(item, before) is True
    assert is_lock_active(item, after) is False
    assert owns_active_lock(item, " Alice ", before, "tab-a") is True
    assert owns_active_lock(item, "alice", before, "tab-b") is False
    assert owns_active_lock(item, "alice", after, "tab-a") is False
    # Building the SQL predicate with a naive `now` must not raise or compare
    # it against the aware expiry directly.
    assert available_lock_condition("viewer", "", before) is not None

    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import Session

    from app.db.base import Base
    from app.services.dataset_common import _as_utc

    utc = timezone.utc
    assert _as_utc(datetime(2030, 1, 1, 12, 0, 0)) == expiry
    assert _as_utc(
        datetime(2030, 1, 1, 20, 0, 0, tzinfo=timezone(timedelta(hours=8)))
    ) == expiry

    # Execute the predicate over a real row and assert naive/aware/offset `now`
    # values normalize consistently instead of only inspecting construction.
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        row = DatasetItem(
            dataset_id="naive_now_ds",
            token="naive-now-token",
            filename="naive.png",
            rel_image_path="naive_now_ds/images/train/naive.png",
            lock_owner="alice",
            lock_session_id="tab-a",
            lock_expires_at=expiry,
        )
        session.add(row)
        session.commit()
        row_id = row.id

        def _visible(now: datetime) -> list[int]:
            return list(
                session.execute(
                    select(DatasetItem.id).where(
                        available_lock_condition("viewer", "", now)
                    )
                )
                .scalars()
                .all()
            )

        for now in (
            before,
            datetime(2030, 1, 1, 11, 59, 59, tzinfo=utc),
            datetime(2030, 1, 1, 19, 59, 59, tzinfo=timezone(timedelta(hours=8))),
        ):
            assert _visible(now) == [], now
        for now in (
            after,
            datetime(2030, 1, 1, 12, 0, 1, tzinfo=utc),
            datetime(2030, 1, 1, 20, 0, 1, tzinfo=timezone(timedelta(hours=8))),
        ):
            assert _visible(now) == [row_id], now
        assert list(
            session.execute(
                select(DatasetItem.id).where(
                    available_lock_condition("alice", "tab-a", before)
                )
            )
            .scalars()
            .all()
        ) == [row_id]
    engine.dispose()


@pytest.mark.asyncio
async def test_review_early_conflict_rolls_back_locked_transaction(test_env):
    from app.services.dataset.mutations import review_dataset_item

    app = test_env["app"]
    [item_id] = await seed_dataset_items(test_env, "review_rb_ds", 1, status="in_review")
    async with app.state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        ann = Annotation(
            item_id=item.id,
            version=1,
            source="human",
            author="alice_maint",
            boxes=[{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}],
            polygons=[],
        )
        db.add(ann)
        await db.flush()
        item.current_annotation_id = ann.id
        item.annotation_version = 1
        await db.commit()

    async with app.state.session_factory() as db:
        rollbacks = 0
        real_rollback = db.rollback

        async def _spy_rollback():
            nonlocal rollbacks
            rollbacks += 1
            await real_rollback()

        db.rollback = _spy_rollback  # type: ignore[method-assign]
        code, payload = await review_dataset_item(
            db,
            item_id=item_id,
            reviewer="alice_maint",
            reviewer_tier="maintainer",
            decision="approved",
            expected_status="pending",
        )
        assert code == 409, payload
        assert payload["error"] == "status_conflict"
        assert rollbacks >= 1
        assert not db.in_transaction()

    # A successful review commits and must not roll back afterwards.
    async with app.state.session_factory() as db:
        rollbacks = 0
        real_rollback = db.rollback

        async def _spy_rollback_ok():
            nonlocal rollbacks
            rollbacks += 1
            await real_rollback()

        db.rollback = _spy_rollback_ok  # type: ignore[method-assign]
        code, payload = await review_dataset_item(
            db,
            item_id=item_id,
            reviewer="alice_maint",
            reviewer_tier="maintainer",
            decision="approved",
            expected_status="in_review",
        )
        assert code == 200, payload
        assert payload["item"]["status"] == "approved"
        assert rollbacks == 0


@pytest.mark.asyncio
async def test_auto_split_locked_conflict_rolls_back_and_success_commits(test_env):
    from datetime import timedelta

    from app.services.dataset.datasets import auto_split_dataset

    app = test_env["app"]
    [item_id] = await seed_dataset_items(test_env, "auto_split_rb_ds", 1)
    async with app.state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        item.lock_owner = "someone_else"
        item.lock_expires_at = utcnow() + timedelta(minutes=5)
        await db.commit()

    async with app.state.session_factory() as db:
        rollbacks = 0
        real_rollback = db.rollback

        async def _spy_rollback():
            nonlocal rollbacks
            rollbacks += 1
            await real_rollback()

        db.rollback = _spy_rollback  # type: ignore[method-assign]
        code, payload = await auto_split_dataset(
            db,
            dataset_id="auto_split_rb_ds",
            actor="alice_maint",
            actor_tier="maintainer",
        )
        assert code == 409, payload
        assert payload["error"] == "items_locked"
        assert rollbacks >= 1
        assert not db.in_transaction()

    # Clear the lock and verify success neither calls rollback nor fails.
    async with app.state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        item.lock_owner = ""
        item.lock_expires_at = None
        await db.commit()

    async with app.state.session_factory() as db:
        rollbacks = 0
        real_rollback = db.rollback

        async def _spy_rollback_ok():
            nonlocal rollbacks
            rollbacks += 1
            await real_rollback()

        db.rollback = _spy_rollback_ok  # type: ignore[method-assign]
        code, payload = await auto_split_dataset(
            db,
            dataset_id="auto_split_rb_ds",
            actor="alice_maint",
            actor_tier="maintainer",
        )
        assert code == 200, payload
        assert payload["updated"] == 1
        assert rollbacks == 0
