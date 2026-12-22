"""Tests for L1/L2 crowd-annotation guardrails and Owner-managed temporary invite codes."""

from __future__ import annotations

from datetime import timedelta
import pytest

from app.db.base import utcnow
from app.db.models import AccessRoster, BlockedUser, CatalogOverride, Dataset, DatasetItem
from app.services.auth_invites import (
    INVITE_SECTION,
    create_invite_code,
    list_invite_codes,
    redeem_invite_code_if_valid,
    revoke_invite_code,
)


@pytest.mark.asyncio
async def test_l1_can_annotate_in_review_but_cannot_auto_approve_or_export(test_env):
    client = test_env["client"]
    app = test_env["app"]
    owner = test_env["cookie_for"]("architect9331", "owner")
    l1 = test_env["cookie_for"]("helper_l1", "contributor")

    async with app.state.session_factory() as db:
        db.add(AccessRoster(login="helper_l1", tier="contributor", added_by="architect9331"))
        db.add(
            Dataset(
                id="crowd_fish",
                name="Crowd Fish",
                task_type="yolo",
                classes=[{"id": 0, "name": "fish", "label": "鱼影", "color": [52, 211, 153, 220]}],
                created_by="architect9331",
            )
        )
        await db.flush()
        item = DatasetItem(
            dataset_id="crowd_fish",
            token="tok_crowd_1",
            filename="f1.jpg",
            rel_image_path="crowd_fish/images/train/f1.jpg",
            sha256="a" * 64,
            width=1280,
            height=720,
            split="train",
            status="pending",
        )
        db.add(item)
        await db.commit()
        item_id = item.id

    # L1 can list datasets & items, claim, and submit annotations
    r_list = await client.get("/api/datasets", cookies=l1)
    assert r_list.status_code == 200
    assert any(d["id"] == "crowd_fish" for d in r_list.json()["datasets"])

    r_claim = await client.post(f"/api/datasets/items/{item_id}/claim", json={"client_session_id": "s1"}, cookies=l1)
    assert r_claim.status_code == 200

    # Even if L1 tries to pass auto_approve=True, server MUST force status to in_review
    r_sub = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.1, "h": 0.1}],
            "as_draft": False,
            "auto_approve": True,
            "client_session_id": "s1",
        },
        cookies=l1,
    )
    assert r_sub.status_code == 200
    assert r_sub.json()["item"]["status"] == "in_review"

    # L1 cannot approve/review, cannot export/download releases, cannot access raw samples
    assert (await client.post(f"/api/datasets/items/{item_id}/review", json={"decision": "approved"}, cookies=l1)).status_code == 403
    assert (await client.get("/api/datasets/crowd_fish/export", cookies=l1)).status_code == 403
    assert (await client.get("/api/datasets/releases", cookies=l1)).status_code == 403
    assert (await client.get("/api/datasets/crowd_fish/releases", cookies=l1)).status_code == 403
    assert (await client.get("/api/samples", cookies=l1)).status_code == 403

    # Owner can still review & approve
    r_rev = await client.post(f"/api/datasets/items/{item_id}/review", json={"decision": "approved"}, cookies=owner)
    assert r_rev.status_code == 200
    assert r_rev.json()["item"]["status"] == "approved"


@pytest.mark.asyncio
async def test_invite_code_lifecycle_and_security_guards(test_env):
    client = test_env["client"]
    app = test_env["app"]
    settings = test_env["settings"]
    owner = test_env["cookie_for"]("architect9331", "owner")

    # Create invite via admin API
    r_create = await client.post(
        "/api/admin/access",
        json={"action": "create_invite", "tier": "contributor", "max_uses": 2, "expires_in_days": 7, "note": "河鱼群"},
        cookies=owner,
    )
    assert r_create.status_code == 200
    body = r_create.json()
    code = body["created_invite"]["code"]
    assert code.startswith("MP-")
    assert any(i["code"] == code and i["status"] == "active" for i in body["invites"])

    # Cannot issue maintainer via invite code
    r_bad_tier = await client.post(
        "/api/admin/access",
        json={"action": "create_invite", "tier": "maintainer", "max_uses": 5},
        cookies=owner,
    )
    assert r_bad_tier.status_code == 400

    # Generic catalog override cannot tamper with rbac_invite
    r_cat = await client.put(
        "/api/admin/catalog",
        json={"section": INVITE_SECTION, "key": "MP-FAKE-1234", "value": {"tier": "contributor"}},
        cookies=owner,
    )
    assert r_cat.status_code == 400

    async with app.state.session_factory() as db:
        # Redeem #1 succeeds and adds user to AccessRoster
        ok, tier = await redeem_invite_code_if_valid(db, settings, code=code, login="newfriend1", github_id=1001)
        assert ok is True and tier == "contributor"
        roster_row = await db.get(AccessRoster, "newfriend1")
        assert roster_row is not None and roster_row.tier == "contributor"

        # Blocked user cannot bypass block with invite code
        db.add(BlockedUser(login="badguy", reason="spam", blocked_by="architect9331"))
        await db.commit()
        ok_b, err_b = await redeem_invite_code_if_valid(db, settings, code=code, login="badguy", github_id=1002)
        assert ok_b is False and err_b == "blocked"

        # Redeem #2 succeeds and exhausts max_uses=2
        ok2, tier2 = await redeem_invite_code_if_valid(db, settings, code=code, login="newfriend2", github_id=1003)
        assert ok2 is True and tier2 == "contributor"

        # Redeem #3 fails with invite_exhausted
        ok3, err3 = await redeem_invite_code_if_valid(db, settings, code=code, login="newfriend3", github_id=1004)
        assert ok3 is False and err3 == "invite_exhausted"

        # Expired invite fails
        ok_c, _, exp_inv = await create_invite_code(db, actor="architect9331", tier="contributor", max_uses=5, expires_in_days=1)
        assert ok_c and exp_inv is not None
        exp_row = await db.get(CatalogOverride, (INVITE_SECTION, exp_inv["code"]))
        exp_val = dict(exp_row.value)
        exp_val["expires_at"] = (utcnow() - timedelta(minutes=5)).isoformat()
        exp_row.value = exp_val
        await db.commit()
        ok_e, err_e = await redeem_invite_code_if_valid(db, settings, code=exp_inv["code"], login="lateuser", github_id=1005)
        assert ok_e is False and err_e == "invite_expired"

        # Revoked invite fails
        ok_r, _, rev_inv = await create_invite_code(db, actor="architect9331", tier="contributor", max_uses=5, expires_in_days=7)
        assert ok_r and rev_inv is not None
        ok_rv, _ = await revoke_invite_code(db, code=rev_inv["code"], actor="architect9331")
        assert ok_rv is True
        ok_u, err_u = await redeem_invite_code_if_valid(db, settings, code=rev_inv["code"], login="revuser", github_id=1006)
        assert ok_u is False and err_u == "invite_revoked"
        invites = await list_invite_codes(db)
        assert len(invites) == 3


@pytest.mark.asyncio
async def test_approved_self_reedit_guard_and_my_labels_recent_sort(test_env):
    client = test_env["client"]
    app = test_env["app"]
    owner = test_env["cookie_for"]("architect9331", "owner")
    l1_a = test_env["cookie_for"]("annotator_a", "contributor")
    l1_b = test_env["cookie_for"]("annotator_b", "contributor")

    async with app.state.session_factory() as db:
        db.add(AccessRoster(login="annotator_a", tier="contributor", added_by="architect9331"))
        db.add(AccessRoster(login="annotator_b", tier="contributor", added_by="architect9331"))
        db.add(
            Dataset(
                id="reedit_ds",
                name="Reedit DS",
                task_type="yolo",
                classes=[{"id": 0, "name": "fish", "label": "鱼影", "color": [52, 211, 153, 220]}],
                created_by="architect9331",
            )
        )
        await db.flush()
        ids = []
        for idx in range(3):
            it = DatasetItem(
                dataset_id="reedit_ds",
                token=f"tok_reedit_{idx}",
                filename=f"r_{idx}.jpg",
                rel_image_path=f"reedit_ds/images/train/r_{idx}.jpg",
                sha256=f"{idx:064x}",
                width=1280,
                height=720,
                split="train",
                status="pending",
            )
            db.add(it)
            await db.flush()
            ids.append(it.id)
        await db.commit()

    id0, id1, id2 = ids

    # Owner imports preannotation on id2 — must NOT show up in owner's `mine=true` list
    r_pre = await client.post(
        "/api/datasets/reedit_ds/preannotations/import",
        json={
            "items": [
                {"item_id": id2, "boxes": [{"cls": 0, "cx": 0.3, "cy": 0.3, "w": 0.1, "h": 0.1}]}
            ]
        },
        cookies=owner,
    )
    assert r_pre.status_code == 200 and r_pre.json()["saved"] == 1

    r_owner_mine = await client.get("/api/datasets/reedit_ds/items?mine=true&sort=recent", cookies=owner)
    assert r_owner_mine.status_code == 200
    assert r_owner_mine.json()["items"] == []

    # annotator_a labels id0 then id1, and owner approves id0
    for iid in (id0, id1):
        r_s = await client.post(
            f"/api/datasets/items/{iid}/annotations",
            json={
                "boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.1, "h": 0.1}],
                "client_session_id": "tab-a",
            },
            cookies=l1_a,
        )
        assert r_s.status_code == 200
    r_app = await client.post(
        f"/api/datasets/items/{id0}/review",
        json={"decision": "approved"},
        cookies=owner,
    )
    assert r_app.status_code == 200 and r_app.json()["item"]["status"] == "approved"

    # `mine=true&sort=recent` returns annotator_a's items most-recent first (id1 before id0)
    r_mine = await client.get(
        f"/api/datasets/reedit_ds/items?mine=true&sort=recent&locate_item_id={id0}",
        cookies=l1_a,
    )
    assert r_mine.status_code == 200
    mine_body = r_mine.json()
    assert [it["id"] for it in mine_body["items"]] == [id1, id0]
    assert mine_body["locate"]["found"] is True
    assert mine_body["locate"]["index"] == 1

    # annotator_b (another L1) CANNOT claim, submit, or rollback annotator_a's approved id0
    r_b_claim = await client.post(
        f"/api/datasets/items/{id0}/claim",
        json={"client_session_id": "tab-b"},
        cookies=l1_b,
    )
    assert r_b_claim.status_code == 403
    assert r_b_claim.json()["error"] == "approved_annotation_locked"

    r_b_sub = await client.post(
        f"/api/datasets/items/{id0}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.2, "cy": 0.2, "w": 0.1, "h": 0.1}],
            "client_session_id": "tab-b",
        },
        cookies=l1_b,
    )
    assert r_b_sub.status_code == 403
    assert r_b_sub.json()["error"] == "approved_annotation_locked"

    r_b_rb = await client.post(
        f"/api/datasets/items/{id0}/rollback",
        json={"version": 1, "client_session_id": "tab-b"},
        cookies=l1_b,
    )
    assert r_b_rb.status_code == 403
    assert r_b_rb.json()["error"] == "approved_annotation_locked"

    # annotator_a (author) CAN claim and re-edit their own approved id0, returning it to in_review
    r_a_claim = await client.post(
        f"/api/datasets/items/{id0}/claim",
        json={"client_session_id": "tab-a2"},
        cookies=l1_a,
    )
    assert r_a_claim.status_code == 200

    r_a_sub = await client.post(
        f"/api/datasets/items/{id0}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.6, "cy": 0.6, "w": 0.15, "h": 0.15}],
            "as_draft": False,
            "auto_approve": True,  # must still be forced to in_review for L1
            "client_session_id": "tab-a2",
        },
        cookies=l1_a,
    )
    assert r_a_sub.status_code == 200
    assert r_a_sub.json()["item"]["status"] == "in_review"
    assert r_a_sub.json()["version"] == 2

    # Owner approves again and can also directly re-edit any approved item keeping approved
    assert (
        await client.post(f"/api/datasets/items/{id0}/review", json={"decision": "approved"}, cookies=owner)
    ).status_code == 200
    r_o_claim = await client.post(
        f"/api/datasets/items/{id0}/claim",
        json={"client_session_id": "tab-owner"},
        cookies=owner,
    )
    assert r_o_claim.status_code == 200
    r_o_sub = await client.post(
        f"/api/datasets/items/{id0}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.7, "cy": 0.7, "w": 0.12, "h": 0.12}],
            "auto_approve": True,
            "client_session_id": "tab-owner",
        },
        cookies=owner,
    )
    assert r_o_sub.status_code == 200
    assert r_o_sub.json()["item"]["status"] == "approved"
    assert r_o_sub.json()["version"] == 3


@pytest.mark.asyncio
async def test_claim_next_spreads_concurrent_annotators_into_distinct_segments(test_env):
    client = test_env["client"]
    app = test_env["app"]
    user_a = test_env["cookie_for"]("worker_a", "maintainer")
    user_b = test_env["cookie_for"]("worker_b", "maintainer")
    user_c = test_env["cookie_for"]("worker_c", "maintainer")

    async with app.state.session_factory() as db:
        for login in ("worker_a", "worker_b", "worker_c"):
            db.add(AccessRoster(login=login, tier="maintainer", added_by="architect9331"))
        db.add(
            Dataset(
                id="spread_ds",
                name="Spread DS",
                task_type="yolo",
                classes=[{"id": 0, "name": "fish", "label": "鱼影"}],
                created_by="architect9331",
            )
        )
        await db.flush()
        item_ids = []
        for idx in range(20):
            it = DatasetItem(
                dataset_id="spread_ds",
                token=f"tok_spread_{idx}",
                filename=f"s_{idx:02d}.jpg",
                rel_image_path=f"spread_ds/images/train/s_{idx:02d}.jpg",
                sha256=f"{idx:064x}",
                width=640,
                height=480,
                split="train",
                status="pending",
            )
            db.add(it)
            await db.flush()
            item_ids.append(it.id)
        await db.commit()

    # First entrant (solo) gets the head of the queue (index 0)
    r_a = await client.post(
        "/api/datasets/spread_ds/claim-next",
        json={"client_session_id": "sid-a"},
        cookies=user_a,
    )
    assert r_a.status_code == 200
    id_a = r_a.json()["item"]["id"]
    assert id_a == item_ids[0]

    # Second entrant (while A holds lock at index 0) lands near midpoint, far from A
    r_b = await client.post(
        "/api/datasets/spread_ds/claim-next",
        json={"client_session_id": "sid-b"},
        cookies=user_b,
    )
    assert r_b.status_code == 200
    id_b = r_b.json()["item"]["id"]
    idx_b = item_ids.index(id_b)
    assert 7 <= idx_b <= 13

    # Third entrant lands in one of the remaining wide gaps, far from both A and B
    r_c = await client.post(
        "/api/datasets/spread_ds/claim-next",
        json={"client_session_id": "sid-c"},
        cookies=user_c,
    )
    assert r_c.status_code == 200
    id_c = r_c.json()["item"]["id"]
    idx_c = item_ids.index(id_c)
    assert abs(idx_c - 0) >= 3 and abs(idx_c - idx_b) >= 3

    # Subsequent claim-next WITH after_id keeps advancing sequentially along A's own segment
    r_a2 = await client.post(
        "/api/datasets/spread_ds/claim-next",
        json={"client_session_id": "sid-a", "after_id": id_a, "exclude_item_id": id_a},
        cookies=user_a,
    )
    assert r_a2.status_code == 200
    assert r_a2.json()["item"]["id"] == item_ids[1]
