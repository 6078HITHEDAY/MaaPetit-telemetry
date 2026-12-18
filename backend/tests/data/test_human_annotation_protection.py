"""Human review protection semantics for in_review / approved items.

Contract (restored ``main`` behavior):
- Machine annotation sources (``ai_mcp`` / ``preannotation``) cannot write to
  ``in_review`` or ``approved`` items: 409 ``human_annotation_protected`` (with
  item payload), including as_draft attempts.
- Human reviewers may tweak an ``in_review`` item and pass it, edit an
  ``approved`` item through the normal versioned write path, and roll back
  either state to an earlier version.
- Leases coordinate concurrent access but never block human writes on their own.
- The review queue can still claim-next in_review items and review them, and
  claim-next validates its explicit status filter.
"""

from __future__ import annotations

import pytest
from sqlalchemy import func, select

from app.db.models import Annotation, DatasetItem
from app.services.dataset.mutations import rollback_annotation, submit_annotation
from tests.helpers import (
    MAINTAINER_LOGIN,
    OWNER_LOGIN,
    cookies_for,
    seed_dataset_items,
)


PROTECTED_STATUSES = ("in_review", "approved")


async def _seed_protected_item(
    test_env, dataset_id: str, status: str, *, versions: int = 2
) -> int:
    [item_id] = await seed_dataset_items(test_env, dataset_id, 1)
    async with test_env["app"].state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        item.status = status
        item.annotation_version = versions
        current: Annotation | None = None
        for version in range(1, versions + 1):
            ann = Annotation(
                item_id=item.id,
                version=version,
                source="human",
                author=MAINTAINER_LOGIN,
                boxes=[
                    {
                        "cls": 0,
                        "cx": 0.5,
                        "cy": 0.5,
                        "w": 0.2,
                        "h": 0.2,
                    }
                ],
                polygons=[],
            )
            db.add(ann)
            await db.flush()
            current = ann
        item.current_annotation_id = current.id if current else None
        await db.commit()
    return item_id


async def _snapshot_item(test_env, item_id: int) -> dict:
    async with test_env["app"].state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        count = (
            await db.execute(
                select(func.count())
                .select_from(Annotation)
                .where(Annotation.item_id == item_id)
            )
        ).scalar_one()
        return {
            "status": item.status,
            "annotation_version": item.annotation_version,
            "current_annotation_id": item.current_annotation_id,
            "annotation_count": int(count),
        }


@pytest.mark.asyncio
async def test_human_submit_and_approve_on_protected_items_is_allowed(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")

    for status in PROTECTED_STATUSES:
        item_id = await _seed_protected_item(
            test_env, f"allow_human_submit_{status}", status
        )
        before = await _snapshot_item(test_env, item_id)

        # Reviewers can tweak an in_review item and pass it in one request;
        # approved items can also be re-edited through the versioned human path.
        res = await client.post(
            f"/api/datasets/items/{item_id}/annotations",
            json={
                "boxes": [
                    {"cls": 0, "cx": 0.1, "cy": 0.1, "w": 0.1, "h": 0.1}
                ],
                "auto_approve": status == "in_review",
                "base_version": 2,
            },
            cookies=maintainer,
        )
        assert res.status_code == 200, (status, res.text)
        body = res.json()
        assert body["ok"] is True
        assert body["version"] == 3
        assert body["item"]["status"] == (
            "approved" if status == "in_review" else "in_review"
        )
        assert body["item"]["annotation_version"] == 3
        assert body["item"]["boxes"][0]["cx"] == 0.1

        after = await _snapshot_item(test_env, item_id)
        assert after["annotation_version"] == 3
        assert after["annotation_count"] == before["annotation_count"] + 1

        # Human force_overwrite/as_draft recovery is not blocked by protection.
        draft = await client.post(
            f"/api/datasets/items/{item_id}/annotations",
            json={
                "boxes": [
                    {"cls": 0, "cx": 0.2, "cy": 0.2, "w": 0.1, "h": 0.1}
                ],
                "as_draft": True,
                "force_overwrite": True,
                "base_version": 0,
            },
            cookies=maintainer,
        )
        assert draft.status_code == 200, (status, draft.text)
        assert draft.json()["version"] == 4
        assert draft.json()["item"]["status"] == "annotating"


@pytest.mark.asyncio
async def test_human_rollback_is_allowed_on_review_and_approved(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    owner = cookies_for(test_env, OWNER_LOGIN, "owner")

    for status in PROTECTED_STATUSES:
        for cookies in (maintainer, owner):
            item_id = await _seed_protected_item(
                test_env, f"allow_rollback_{status}_{id(cookies)}", status
            )
            before = await _snapshot_item(test_env, item_id)
            res = await client.post(
                f"/api/datasets/items/{item_id}/rollback",
                json={"version": 1},
                cookies=cookies,
            )
            assert res.status_code == 200, (status, res.text)
            body = res.json()
            assert body["ok"] is True
            assert body["version"] == 3
            assert body["item"]["status"] == "in_review"
            assert body["item"]["annotation_version"] == 3
            assert body["item"]["annotation_source"] == "rollback"
            after = await _snapshot_item(test_env, item_id)
            assert after["annotation_count"] == before["annotation_count"] + 1


@pytest.mark.asyncio
async def test_machine_sources_are_blocked_on_protected_statuses(test_env):
    settings = test_env["settings"]
    protected_ids = {
        status: await _seed_protected_item(
            test_env, f"protect_sources_{status}", status
        )
        for status in PROTECTED_STATUSES
    }
    [pending_id] = await seed_dataset_items(test_env, "protect_machine_pending", 1)
    async with test_env["app"].state.session_factory() as db:
        for status in PROTECTED_STATUSES:
            item_id = protected_ids[status]
            before = await _snapshot_item(test_env, item_id)
            for source in ("ai_mcp", "preannotation"):
                for as_draft in (False, True):
                    code, payload = await submit_annotation(
                        db,
                        settings,
                        item_id=item_id,
                        actor=MAINTAINER_LOGIN,
                        actor_tier="maintainer",
                        source=source,
                        boxes=[
                            {"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.1, "h": 0.1}
                        ],
                        as_draft=as_draft,
                        auto_approve=True,
                        base_version=2,
                    )
                    assert code == 409, (status, source, as_draft, payload)
                    assert payload["error"] == "human_annotation_protected"
                    assert payload["item"]["id"] == item_id
                    assert payload["item"]["status"] == status
                    await db.rollback()
            after = await _snapshot_item(test_env, item_id)
            assert after == before

        # Machine guardrails still hold on editable items: preannotation never
        # auto-approves and ai_mcp still requires an active lock.
        code, payload = await submit_annotation(
            db,
            settings,
            item_id=pending_id,
            actor=MAINTAINER_LOGIN,
            actor_tier="maintainer",
            source="preannotation",
            boxes=[{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.1, "h": 0.1}],
            as_draft=True,
            auto_approve=True,
        )
        assert code == 200, payload
        assert payload["item"]["status"] == "ai_draft"
        await db.rollback()

        code, payload = await submit_annotation(
            db,
            settings,
            item_id=pending_id,
            actor=MAINTAINER_LOGIN,
            actor_tier="maintainer",
            source="ai_mcp",
            boxes=[{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.1, "h": 0.1}],
            auto_approve=True,
        )
        assert code == 409, payload
        assert payload["error"] == "lock_required"
        await db.rollback()


@pytest.mark.asyncio
async def test_human_claim_does_not_block_human_edits_or_rollback(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")

    for status in PROTECTED_STATUSES:
        item_id = await _seed_protected_item(
            test_env, f"protect_claim_{status}", status
        )

        claimed = await client.post(
            f"/api/datasets/items/{item_id}/claim",
            json={"client_session_id": "tab-a"},
            cookies=maintainer,
        )
        assert claimed.status_code == 200, claimed.text
        assert claimed.json()["item"]["lock_owner"] == MAINTAINER_LOGIN

        # A different tab is still blocked by the lease.
        other_tab = await client.post(
            f"/api/datasets/items/{item_id}/annotations",
            json={
                "boxes": [{"cls": 0, "cx": 0.1, "cy": 0.1, "w": 0.1, "h": 0.1}],
                "as_draft": True,
                "base_version": 2,
                "client_session_id": "tab-b",
            },
            cookies=maintainer,
        )
        assert other_tab.status_code == 409, other_tab.text
        assert other_tab.json()["error"] == "item_locked"

        # The owning tab can edit and roll back while holding the lease.
        submit = await client.post(
            f"/api/datasets/items/{item_id}/annotations",
            json={
                "boxes": [{"cls": 0, "cx": 0.1, "cy": 0.1, "w": 0.1, "h": 0.1}],
                "as_draft": True,
                "base_version": 2,
                "client_session_id": "tab-a",
            },
            cookies=maintainer,
        )
        assert submit.status_code == 200, submit.text
        assert submit.json()["version"] == 3

        rollback = await client.post(
            f"/api/datasets/items/{item_id}/rollback",
            json={"version": 1, "client_session_id": "tab-a"},
            cookies=maintainer,
        )
        assert rollback.status_code == 200, rollback.text
        assert rollback.json()["version"] == 4
        assert rollback.json()["item"]["status"] == "in_review"


@pytest.mark.asyncio
async def test_review_queue_claim_next_and_review_still_work(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    item_id = await _seed_protected_item(
        test_env, "protect_review_queue", "in_review", versions=1
    )

    queued = await client.post(
        "/api/datasets/protect_review_queue/claim-next",
        json={"client_session_id": "review-tab", "status": "in_review"},
        cookies=maintainer,
    )
    assert queued.status_code == 200, queued.text
    body = queued.json()
    assert body["empty"] is False
    assert body["item"]["id"] == item_id
    assert body["item"]["status"] == "in_review"
    assert body["item"]["lock_owner"] == MAINTAINER_LOGIN

    reviewed = await client.post(
        f"/api/datasets/items/{item_id}/review",
        json={
            "decision": "approved",
            "expected_status": "in_review",
            "base_version": 1,
            "client_session_id": "review-tab",
        },
        cookies=maintainer,
    )
    assert reviewed.status_code == 200, reviewed.text
    assert reviewed.json()["item"]["status"] == "approved"


@pytest.mark.asyncio
async def test_rollback_requires_annotate_permission(test_env):
    client = test_env["client"]
    contributor = cookies_for(test_env, "bob_core", "core")
    item_id = await _seed_protected_item(
        test_env, "protect_rollback_perm", "annotating", versions=1
    )
    res = await client.post(
        f"/api/datasets/items/{item_id}/rollback",
        json={"version": 1},
        cookies=contributor,
    )
    assert res.status_code == 403
