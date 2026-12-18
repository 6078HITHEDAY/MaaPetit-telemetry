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
