"""Regression tests for PR #1 second review MCP fixes (denied audit, arg validation, lock guards)."""

from __future__ import annotations

import io
import json

from PIL import Image
import pytest
from sqlalchemy import select

from app.db.models import AuditLog, DatasetItem
from app.mcp.handler import handle_mcp_jsonrpc


def _png_bytes() -> bytes:
    img = Image.new("RGB", (64, 64), (10, 80, 160))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


async def _mcp_call(client, token: str, method: str, params: dict | None = None, req_id: int = 1):
    return await client.post(
        "/mcp",
        headers={"Authorization": f"Bearer {token}"},
        json={"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}},
    )


async def _mcp_tool(client, token: str, name: str, arguments: dict) -> tuple[bool, dict]:
    resp = await _mcp_call(client, token, "tools/call", {"name": name, "arguments": arguments})
    assert resp.status_code == 200
    result = resp.json()["result"]
    return bool(result["isError"]), json.loads(result["content"][0]["text"])


async def _seed_locked_item(test_env) -> tuple[str, int]:
    """Create one promoted, lock-claimed dataset item via the real HTTP/MCP surface."""
    client = test_env["client"]
    settings = test_env["settings"]
    cookie_for = test_env["cookie_for"]
    l3_cookies = cookie_for("alice_maint", "maintainer")
    owner_cookies = cookie_for("architect9331", "owner")

    sdir = settings.samples_dir / "startup_ocean" / "day_bright"
    sdir.mkdir(parents=True, exist_ok=True)
    (sdir / "20261214-080000_v0.2.6-beta.5_aabbccddeeff_998877665544.png").write_bytes(_png_bytes())
    sync = await client.post("/api/admin/sync", json={"target": "samples"}, cookies=owner_cookies)
    assert sync.status_code == 200
    samples = (await client.get("/api/samples", cookies=l3_cookies)).json()["items"]
    assert samples
    stok = samples[0]["id"]

    ds_resp = await client.post(
        "/api/datasets",
        json={
            "id": "rv2_det_v1",
            "name": "Review2 Det",
            "task_type": "yolo",
            "classes": [{"id": 0, "name": "bobber", "label": "浮漂"}],
        },
        cookies=l3_cookies,
    )
    assert ds_resp.status_code in (200, 201)
    tok = (
        await client.post(
            "/api/mcp/tokens",
            json={"label": "L3 RV2", "allow_annotate": True},
            cookies=l3_cookies,
        )
    ).json()["token"]["token"]

    err, prom = await _mcp_tool(
        client,
        tok,
        "dataset_promote_samples",
        {"dataset_id": "rv2_det_v1", "sample_tokens": [stok], "split": "train"},
    )
    assert err is False and prom["promoted"] == 1
    err, batch = await _mcp_tool(client, tok, "labeling_next_batch", {"dataset_id": "rv2_det_v1"})
    assert err is False and batch["items"]
    item_id = int(batch["items"][0]["id"])
    err, lock = await _mcp_tool(client, tok, "labeling_lock", {"action": "claim", "item_ids": [item_id]})
    assert err is False and lock["succeeded"] == 1
    return tok, item_id


async def _seed_unlocked_item(test_env) -> tuple[str, int]:
    """Create one promoted pending item (not yet locked)."""
    client = test_env["client"]
    settings = test_env["settings"]
    cookie_for = test_env["cookie_for"]
    l3_cookies = cookie_for("alice_maint", "maintainer")
    owner_cookies = cookie_for("architect9331", "owner")

    sdir = settings.samples_dir / "startup_ocean" / "day_bright"
    sdir.mkdir(parents=True, exist_ok=True)
    (sdir / "20261214-080001_v0.2.6-beta.5_aabbccddeeff_998877665545.png").write_bytes(_png_bytes())
    assert (await client.post("/api/admin/sync", json={"target": "samples"}, cookies=owner_cookies)).status_code == 200
    samples = (await client.get("/api/samples", cookies=l3_cookies)).json()["items"]
    stok = samples[0]["id"]

    assert (
        await client.post(
            "/api/datasets",
            json={
                "id": "rv2_det_v1",
                "name": "Review2 Det",
                "task_type": "yolo",
                "classes": [{"id": 0, "name": "bobber", "label": "浮漂"}],
            },
            cookies=l3_cookies,
        )
    ).status_code in (200, 201)
    tok = (
        await client.post(
            "/api/mcp/tokens",
            json={"label": "L3 RV2", "allow_annotate": True},
            cookies=l3_cookies,
        )
    ).json()["token"]["token"]
    err, prom = await _mcp_tool(
        client,
        tok,
        "dataset_promote_samples",
        {"dataset_id": "rv2_det_v1", "sample_tokens": [stok], "split": "train"},
    )
    assert err is False and prom["promoted"] == 1
    err, batch = await _mcp_tool(client, tok, "labeling_next_batch", {"dataset_id": "rv2_det_v1"})
    assert err is False and batch["items"]
    return tok, int(batch["items"][0]["id"])


@pytest.mark.asyncio
async def test_denied_tool_call_audit_persists_via_http(test_env):
    client = test_env["client"]
    l1_cookies = test_env["cookie_for"]("carol_contrib", "contributor")
    tok_l1 = (
        await client.post(
            "/api/mcp/tokens", json={"label": "L1", "allow_annotate": True}, cookies=l1_cookies
        )
    ).json()["token"]["token"]

    resp = await _mcp_call(
        client,
        tok_l1,
        "tools/call",
        {"name": "labeling_next_batch", "arguments": {}},
    )
    assert resp.status_code == 200
    result = resp.json()["result"]
    assert result["isError"] is True
    assert "insufficient_tier" in result["content"][0]["text"]

    session_factory = test_env["app"].state.session_factory
    async with session_factory() as check_db:
        rows = (
            await check_db.execute(
                select(AuditLog).where(
                    AuditLog.action == "tool_denied",
                    AuditLog.actor == "carol_contrib",
                    AuditLog.target == "labeling_next_batch",
                )
            )
        ).scalars().all()
    assert len(rows) == 1
    assert rows[0].category == "mcp"
    assert rows[0].detail.get("reason") == "insufficient_tier"


@pytest.mark.asyncio
async def test_denied_tool_audit_fallback_commits_without_session_factory(test_env):
    session_factory = test_env["app"].state.session_factory
    settings = test_env["settings"]
    user = {
        "login": "carol_contrib",
        "tier": "contributor",
        "tier_code": "L1",
        "tier_label": "Contributor",
        "tier_rank": 1,
        "token_scopes": [],
        "permissions": [],
        "allowed_datasets": [],
    }
    msg = {
        "jsonrpc": "2.0",
        "id": 7,
        "method": "tools/call",
        "params": {"name": "does_not_exist", "arguments": {}},
    }
    async with session_factory() as db:
        code, resp = await handle_mcp_jsonrpc(
            db=db,
            settings=settings,
            user=user,
            msg=msg,
        )
        assert code == 200 and resp is not None
        assert resp["result"]["isError"] is True
    # get_db() would discard an uncommitted request transaction: the denial
    # audit must be visible from a completely new session after close.
    async with session_factory() as check_db:
        rows = (
            await check_db.execute(
                select(AuditLog).where(
                    AuditLog.action == "tool_denied",
                    AuditLog.target == "does_not_exist",
                )
            )
        ).scalars().all()
    assert len(rows) == 1
    assert rows[0].detail.get("reason") == "unknown_tool"


@pytest.mark.asyncio
async def test_promote_samples_rejects_non_list_and_oversized_tokens(test_env):
    client = test_env["client"]
    l3_cookies = test_env["cookie_for"]("alice_maint", "maintainer")
    tok = (
        await client.post(
            "/api/mcp/tokens", json={"label": "L3", "allow_annotate": True}, cookies=l3_cookies
        )
    ).json()["token"]["token"]

    for bad in ("", {}, 0, False, "not-a-list"):
        err, data = await _mcp_tool(
            client,
            tok,
            "dataset_promote_samples",
            {"dataset_id": "rv2_ds", "sample_tokens": bad, "split": "train"},
        )
        assert err is True, bad
        assert data["error"] == "invalid_sample_tokens"

    err, data = await _mcp_tool(
        client,
        tok,
        "dataset_promote_samples",
        {"dataset_id": "rv2_ds", "sample_tokens": [], "split": "train"},
    )
    assert err is True and data["error"] == "invalid_sample_tokens"

    err, data = await _mcp_tool(
        client,
        tok,
        "dataset_promote_samples",
        {"dataset_id": "rv2_ds", "sample_tokens": [f"tok-{i}" for i in range(101)], "split": "train"},
    )
    assert err is True and data["error"] == "invalid_sample_tokens"

    err, data = await _mcp_tool(
        client,
        tok,
        "dataset_promote_samples",
        {"dataset_id": "rv2_ds", "split": "train"},
    )
    assert err is True and data["error"] == "sample_tokens_required"


@pytest.mark.asyncio
async def test_labeling_submit_rejects_falsy_non_list_boxes_and_polygons(test_env):
    client = test_env["client"]
    tok, item_id = await _seed_locked_item(test_env)

    cases = [
        ("boxes", "", "invalid_boxes"),
        ("boxes", {}, "invalid_boxes"),
        ("boxes", 0, "invalid_boxes"),
        ("boxes", False, "invalid_boxes"),
        ("polygons", "", "invalid_polygons"),
        ("polygons", {}, "invalid_polygons"),
        ("polygons", 0, "invalid_polygons"),
        ("polygons", False, "invalid_polygons"),
    ]
    for field, bad_value, expected_error in cases:
        err, data = await _mcp_tool(
            client,
            tok,
            "labeling_submit",
            {"submissions": [{"item_id": item_id, field: bad_value}]},
        )
        assert err is True, (field, bad_value)
        assert data["submitted"] == 0
        assert data["results"][0]["ok"] is False
        assert data["results"][0]["error"] == expected_error

    session_factory = test_env["app"].state.session_factory
    async with session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        assert item.status == "pending"
        assert item.current_annotation_id is None


@pytest.mark.asyncio
async def test_batch_tool_loops_roll_back_failed_entries(test_env):
    from datetime import timedelta

    from app.db.base import utcnow
    from app.mcp.handler import _execute_tool
    from tests.helpers import seed_dataset_items

    settings = test_env["settings"]
    user = {
        "login": "alice_maint",
        "tier": "maintainer",
        "tier_code": "L3",
        "tier_label": "视觉维护者",
        "tier_rank": 3,
        "token_id": "t1",
        "token_scopes": ["dataset:read", "labeling:write"],
        "permissions": {"annotation_review": True, "annotate": True, "datasets": True},
        "allowed_datasets": [],
    }

    # labeling_lock: rejected claim on a protected item must not leave the
    # shared batch session in a transaction holding the row lock.
    [protected_id] = await seed_dataset_items(
        test_env, "mcp_rb_lock_ds", 1, status="approved"
    )
    async with test_env["app"].state.session_factory() as db:
        ok, payload = await _execute_tool(
            db=db,
            settings=settings,
            user=user,
            name="labeling_lock",
            args={"action": "claim", "item_ids": [protected_id]},
            http_client=None,
            eff_scopes={"dataset:read", "labeling:write"},
            policy={"global_write_enabled": True},
        )
        assert ok is False
        assert payload["results"] == [
            {
                "item_id": protected_id,
                "ok": False,
                "error": "human_annotation_protected",
            }
        ]
        assert not db.in_transaction()

    # labeling_submit: a pre-lock validation failure (unknown class) on a locked
    # item must also roll back the shared batch transaction before continuing.
    [item_id] = await seed_dataset_items(
        test_env,
        "mcp_rb_submit_ds",
        1,
        classes=[{"id": 0, "name": "fish", "label": "鱼影"}],
    )
    async with test_env["app"].state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        item.lock_owner = "alice_maint"
        item.lock_session_id = "mcp:t1"
        item.lock_expires_at = utcnow() + timedelta(minutes=5)
        await db.commit()

    async with test_env["app"].state.session_factory() as db:
        ok, payload = await _execute_tool(
            db=db,
            settings=settings,
            user=user,
            name="labeling_submit",
            args={
                "submissions": [
                    {
                        "item_id": item_id,
                        "boxes": [
                            {
                                "cls": 9,
                                "cx": 0.5,
                                "cy": 0.5,
                                "w": 0.2,
                                "h": 0.2,
                            }
                        ],
                    }
                ]
            },
            http_client=None,
            eff_scopes={"dataset:read", "labeling:write"},
            policy={"global_write_enabled": True},
        )
        assert ok is False
        assert payload["results"][0]["error"].startswith("invalid_annotation:")
        assert not db.in_transaction()


@pytest.mark.asyncio
async def test_labeling_lock_claim_rejects_approved_and_in_review_items(test_env):
    client = test_env["client"]
    tok, item_id = await _seed_unlocked_item(test_env)
    session_factory = test_env["app"].state.session_factory

    for protected_status in ("approved", "in_review"):
        async with session_factory() as db:
            item = await db.get(DatasetItem, item_id)
            assert item is not None
            item.status = protected_status
            item.lock_owner = ""
            item.lock_session_id = ""
            await db.commit()

        err, data = await _mcp_tool(
            client,
            tok,
            "labeling_lock",
            {"action": "claim", "item_ids": [item_id]},
        )
        assert err is True, protected_status
        assert data["ok"] is False and data["succeeded"] == 0
        assert data["results"][0]["error"] == "human_annotation_protected"

        async with session_factory() as db:
            item = await db.get(DatasetItem, item_id)
            assert item is not None
            assert item.status == protected_status
            assert (item.lock_owner or "") == ""


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "bad_id",
    [0, -1, "abc", 2_147_483_648, "2147483648", 2_147_483_649],
)
async def test_labeling_item_ids_outside_postgres_int32_are_rejected(test_env, bad_id):
    from app.mcp.handler import _execute_tool

    settings = test_env["settings"]
    user = {
        "login": "alice_maint",
        "tier": "maintainer",
        "tier_code": "L3",
        "tier_label": "视觉维护者",
        "tier_rank": 3,
        "token_id": "t-id-range",
        "token_scopes": ["dataset:read", "labeling:write"],
        "permissions": {"annotation_review": True, "annotate": True, "datasets": True},
        "allowed_datasets": [],
    }
    async with test_env["app"].state.session_factory() as db:
        ok, payload = await _execute_tool(
            db=db,
            settings=settings,
            user=user,
            name="labeling_lock",
            args={"action": "claim", "item_ids": [bad_id]},
            http_client=None,
            eff_scopes={"dataset:read", "labeling:write"},
            policy={"global_write_enabled": True},
        )
        assert ok is False
        assert payload["error"] == "invalid_item_id"
        assert not db.in_transaction()

        ok, payload = await _execute_tool(
            db=db,
            settings=settings,
            user=user,
            name="labeling_submit",
            args={"submissions": [{"item_id": bad_id, "boxes": []}]},
            http_client=None,
            eff_scopes={"dataset:read", "labeling:write"},
            policy={"global_write_enabled": True},
        )
        assert ok is False
        assert payload["results"] == [
            {"item_id": 0, "ok": False, "error": "invalid_item_id"}
        ]
        assert not db.in_transaction()
