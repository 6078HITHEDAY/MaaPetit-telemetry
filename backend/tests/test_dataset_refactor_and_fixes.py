"""Focused regression tests for the dataset domain refactor and PR #6 defect fixes.

Covers:
- MCP `labeling_next_batch` status convergence (`all`/""/None -> claimable only,
  never leaking `approved` or `in_review` without `annotation_review`).
- `claim_next_dataset_item` circular `(priority, id)` cursor `after_id` and
  `annotation_review` permission enforcement.
- `human_annotation_protected` strictly machine-source only + MCP `labeling_lock`
  under-lock TOCTOU check.
- `rollback_annotation` class schema validation.
- Off-lock segmentation mask rasterization closes DB transaction (`not db.in_transaction()`)
  before entering `asyncio.to_thread(...)`.
- `INT32` boundary guards across all dataset/item/release/annotation/admin/MCP paths.
- `HeavyEndpointLimitMiddleware` does not block `POST /annotations` or `POST /mcp`
  when the export/sync semaphore is saturated.
- Review optimistic concurrency (`expected_status` / `base_version`) and
  `imaging.py` region-id & raster size guards.
"""

from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

from PIL import Image
import pytest

from app.db.models import AccessRoster, Annotation, Dataset, DatasetItem
from app.mcp.tools import TOOL_BY_NAME
from app.services.dataset import mutations as ds_mutations
from app.services.dataset.leases import CLAIMABLE_STATUSES, claim_dataset_item
from app.services.dataset.mutations import rollback_annotation, submit_annotation
from app.services.dataset_common import INT32_MAX
from app.services.imaging import (
    MAX_IMAGE_PIXELS,
    rasterize_polygons_to_mask,
    validate_polygons,
)


BIG_INT32 = INT32_MAX + 1  # 2_147_483_648
HUGE_INT = 9_999_999_999


def _png_bytes(color: tuple[int, int, int] = (40, 120, 200), size: tuple[int, int] = (32, 32)) -> bytes:
    img = Image.new("RGB", size, color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


async def _mcp_call(
    client, token: str, method: str, params: dict[str, Any] | None = None, req_id: int = 1
):
    return await client.post(
        "/mcp",
        headers={"Authorization": f"Bearer {token}"},
        json={"jsonrpc": "2.0", "id": req_id, "method": method, "params": params or {}},
    )


async def _seed_items(
    test_env,
    *,
    dataset_id: str,
    task_type: str = "yolo",
    statuses: list[str],
    classes: list[dict[str, Any]] | None = None,
) -> list[int]:
    app = test_env["app"]
    settings = test_env["settings"]
    cls_list = classes or (
        [{"id": 1, "name": "fish", "label": "鱼影"}, {"id": 2, "name": "bobber", "label": "浮漂"}]
        if task_type == "seg"
        else [{"id": 0, "name": "fish", "label": "鱼影"}, {"id": 1, "name": "bobber", "label": "浮漂"}]
    )
    img_dir = settings.datasets_dir / dataset_id / "images" / "train"
    img_dir.mkdir(parents=True, exist_ok=True)
    item_ids: list[int] = []
    async with app.state.session_factory() as db:
        db.add(
            Dataset(
                id=dataset_id,
                name=f"DS {dataset_id}",
                task_type=task_type,
                classes=cls_list,
                created_by="architect9331",
            )
        )
        await db.flush()
        for idx, st in enumerate(statuses):
            fname = f"img_{idx}.png"
            (img_dir / fname).write_bytes(_png_bytes((10 + idx, 50, 90)))
            it = DatasetItem(
                dataset_id=dataset_id,
                token=f"{dataset_id}_tok_{idx}",
                filename=fname,
                rel_image_path=f"{dataset_id}/images/train/{fname}",
                sha256=f"{idx:064x}",
                width=64,
                height=64,
                split="train",
                status=st,
            )
            db.add(it)
            await db.flush()
            item_ids.append(int(it.id))
        await db.commit()
    return item_ids


# --------------------------------------------------------------------------- #
# 1. MCP labeling_next_batch status convergence & permission checks
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_mcp_labeling_next_batch_converges_all_empty_none_and_blocks_approved(test_env):
    client = test_env["client"]
    cookie_for = test_env["cookie_for"]
    l3 = cookie_for("alice_maint", "maintainer")

    await _seed_items(
        test_env,
        dataset_id="mcp_status_ds",
        statuses=["rejected", "ai_draft", "pending", "annotating", "in_review", "approved"],
    )

    tok_resp = await client.post(
        "/api/mcp/tokens",
        json={"label": "L3 batch test", "scopes": ["dataset:read", "labeling:write"]},
        cookies=l3,
    )
    assert tok_resp.status_code == 201
    token = tok_resp.json()["token"]["token"]

    # `all`, `""`, and `None` must converge strictly to CLAIMABLE_STATUSES
    # and NEVER return `in_review` or `approved`.
    for raw_status in ("all", "", None):
        r = await _mcp_call(
            client,
            token,
            "tools/call",
            {
                "name": "labeling_next_batch",
                "arguments": {"dataset_id": "mcp_status_ds", "status": raw_status, "limit": 30},
            },
        )
        assert r.status_code == 200
        res = r.json()["result"]
        assert not res.get("isError"), res
        body = json.loads(res["content"][0]["text"])
        got_statuses = {it["status"] for it in body["items"]}
        assert got_statuses == set(CLAIMABLE_STATUSES), (raw_status, got_statuses)
        assert "approved" not in got_statuses
        assert "in_review" not in got_statuses

    # `approved` is explicitly rejected with `invalid_status`
    r_app = await _mcp_call(
        client,
        token,
        "tools/call",
        {
            "name": "labeling_next_batch",
            "arguments": {"dataset_id": "mcp_status_ds", "status": "approved"},
        },
    )
    app_res = r_app.json()["result"]
    assert app_res.get("isError") is True
    assert json.loads(app_res["content"][0]["text"])["error"] == "invalid_status"

    # L3 has `annotation_review`, so explicit `in_review` works and returns only `in_review`.
    r_rev = await _mcp_call(
        client,
        token,
        "tools/call",
        {
            "name": "labeling_next_batch",
            "arguments": {"dataset_id": "mcp_status_ds", "status": "in_review"},
        },
    )
    rev_res = r_rev.json()["result"]
    assert not rev_res.get("isError")
    rev_items = json.loads(rev_res["content"][0]["text"])["items"]
    assert [it["status"] for it in rev_items] == ["in_review"]

    # Tool description matches the narrowed contract
    desc = TOOL_BY_NAME["labeling_next_batch"]["description"]
    assert "approved" in desc and "in_review" in desc


@pytest.mark.asyncio
async def test_mcp_labeling_next_batch_blocks_in_review_without_annotation_review_permission(
    test_env, monkeypatch
):
    from app.mcp import handler as mcp_handler

    app = test_env["app"]
    settings = test_env["settings"]
    await _seed_items(
        test_env,
        dataset_id="mcp_perm_ds",
        statuses=["pending", "in_review", "approved"],
    )

    user_no_review = {
        "login": "helper_no_rev",
        "tier": "maintainer",
        "tier_rank": 3,
        "token_id": "tok-norev",
        "scopes": {"dataset:read"},
        "allowed_datasets": [],
        "permissions": {"datasets": True, "annotate": True, "annotation_review": False},
    }
    async with app.state.session_factory() as db:
        ok, payload = await mcp_handler._execute_tool(
            db=db,
            settings=settings,
            user=user_no_review,
            name="labeling_next_batch",
            args={"dataset_id": "mcp_perm_ds", "status": "in_review"},
            http_client=None,
        )
    assert ok is False
    assert payload["error"] == "missing_permission:annotation_review"

    # Even without annotation_review, status="all" converges to claimable statuses only.
    async with app.state.session_factory() as db:
        ok_all, payload_all = await mcp_handler._execute_tool(
            db=db,
            settings=settings,
            user=user_no_review,
            name="labeling_next_batch",
            args={"dataset_id": "mcp_perm_ds", "status": "all"},
            http_client=None,
        )
    assert ok_all is True
    assert [it["status"] for it in payload_all["items"]] == ["pending"]


# --------------------------------------------------------------------------- #
# 2. claim_next_dataset_item circular cursor & permission enforcement
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_claim_next_circular_cursor_and_in_review_permission(test_env):
    client = test_env["client"]
    app = test_env["app"]
    cookie_for = test_env["cookie_for"]
    l1 = cookie_for("helper_l1_cursor", "contributor")
    l3 = cookie_for("alice_maint", "maintainer")

    async with app.state.session_factory() as db:
        db.add(AccessRoster(login="helper_l1_cursor", tier="contributor", added_by="architect9331"))
        await db.commit()

    ids = await _seed_items(
        test_env,
        dataset_id="cursor_ds",
        statuses=["pending", "rejected", "ai_draft", "pending", "in_review", "approved"],
    )
    id_pending_1, id_rejected, id_ai_draft, id_pending_2, id_in_review, _id_approved = ids

    # L1 lacks annotation_review -> blocked via body and query param
    r_l1_body = await client.post(
        "/api/datasets/cursor_ds/claim-next",
        json={"status": "in_review", "client_session_id": "tab-l1"},
        cookies=l1,
    )
    assert r_l1_body.status_code == 403
    r_l1_query = await client.post(
        "/api/datasets/cursor_ds/claim-next?status=in_review",
        json={"client_session_id": "tab-l1"},
        cookies=l1,
    )
    assert r_l1_query.status_code == 403

    # `approved` is invalid for claim-next
    r_app = await client.post(
        "/api/datasets/cursor_ds/claim-next",
        json={"status": "approved", "client_session_id": "tab-1"},
        cookies=l3,
    )
    assert r_app.status_code == 400
    assert r_app.json()["error"] == "invalid_status"

    # Priority order for status="all": rejected -> ai_draft -> pending_1 -> pending_2 -> wrap to rejected
    expected_order = [id_rejected, id_ai_draft, id_pending_1, id_pending_2, id_rejected]
    after_id = None
    seen: list[int] = []
    for _ in range(len(expected_order)):
        r = await client.post(
            "/api/datasets/cursor_ds/claim-next",
            json={"status": "all", "after_id": after_id, "client_session_id": "tab-seq"},
            cookies=l3,
        )
        assert r.status_code == 200
        it = r.json()["item"]
        seen.append(it["id"])
        after_id = it["id"]
    assert seen == expected_order

    # L3 can navigate explicit in_review queue
    r_rev = await client.post(
        "/api/datasets/cursor_ds/claim-next",
        json={"status": "in_review", "client_session_id": "tab-rev"},
        cookies=l3,
    )
    assert r_rev.status_code == 200
    assert r_rev.json()["item"]["id"] == id_in_review


# --------------------------------------------------------------------------- #
# 3. human_annotation_protected (machine blocked, human allowed) + TOCTOU lock
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_human_annotation_protected_machine_only_and_mcp_lock_toctou(test_env):
    client = test_env["client"]
    app = test_env["app"]
    settings = test_env["settings"]
    cookie_for = test_env["cookie_for"]
    l3 = cookie_for("alice_maint", "maintainer")

    [item_id] = await _seed_items(test_env, dataset_id="prot_ds", statuses=["approved"])

    # Human edit to an approved item is allowed (not blocked by human_annotation_protected)
    r_human = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}],
            "auto_approve": True,
            "client_session_id": "human-tab",
        },
        cookies=l3,
    )
    assert r_human.status_code == 200
    assert r_human.json()["item"]["status"] == "approved"

    # Machine bulk preannotation is blocked with human_annotation_protected
    r_pre = await client.post(
        "/api/datasets/prot_ds/preannotations/import",
        json={
            "items": [
                {
                    "item_id": item_id,
                    "boxes": [{"cls": 0, "cx": 0.4, "cy": 0.4, "w": 0.1, "h": 0.1}],
                }
            ]
        },
        cookies=l3,
    )
    assert r_pre.status_code == 200
    assert r_pre.json()["saved"] == 0
    assert r_pre.json()["errors"] == [{"item_id": item_id, "error": "human_annotation_protected"}]

    # MCP labeling_lock rejects claiming protected items inside the row lock
    async with app.state.session_factory() as db:
        code, payload = await claim_dataset_item(
            db,
            settings,
            item_id=item_id,
            actor="alice_maint",
            session_id="mcp:tok1",
            reject_protected_statuses=True,
        )
    assert code == 409
    assert payload["error"] == "human_annotation_protected"
    async with app.state.session_factory() as db:
        refreshed = await db.get(DatasetItem, item_id)
        assert refreshed is not None and refreshed.lock_owner == ""


# --------------------------------------------------------------------------- #
# 4. rollback_annotation class validation
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_rollback_annotation_validates_classes_against_current_schema(test_env):
    client = test_env["client"]
    app = test_env["app"]
    cookie_for = test_env["cookie_for"]
    l3 = cookie_for("alice_maint", "maintainer")

    [item_id] = await _seed_items(test_env, dataset_id="rb_cls_ds", statuses=["pending"])

    # v1 uses class 1
    r1 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"boxes": [{"cls": 1, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}]},
        cookies=l3,
    )
    assert r1.status_code == 200

    # v2 switches to class 0 so class 1 is no longer referenced by current annotation
    r2 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}]},
        cookies=l3,
    )
    assert r2.status_code == 200

    # Remove class 1 from the dataset schema
    r_cls = await client.patch(
        "/api/datasets/rb_cls_ds/classes",
        json={"classes": [{"id": 0, "name": "fish", "label": "鱼影"}]},
        cookies=l3,
    )
    assert r_cls.status_code == 200

    # Attempting to roll back to v1 (which references deleted class 1) must fail with 400
    r_rb = await client.post(
        f"/api/datasets/items/{item_id}/rollback",
        json={"version": 1},
        cookies=l3,
    )
    assert r_rb.status_code == 400
    assert "unknown class id 1" in r_rb.json()["error"]

    # Current version stays at v2
    async with app.state.session_factory() as db:
        it = await db.get(DatasetItem, item_id)
        assert it is not None and it.annotation_version == 2


# --------------------------------------------------------------------------- #
# 5. Off-lock rasterization closes DB transaction before asyncio.to_thread
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_off_lock_rasterization_does_not_hold_open_db_transaction(test_env, monkeypatch):
    app = test_env["app"]
    settings = test_env["settings"]

    [item_id] = await _seed_items(
        test_env, dataset_id="seg_tx_ds", task_type="seg", statuses=["pending"]
    )
    poly = [{"id": "reg_1", "cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]]}]

    observed_tx_states: list[bool] = []
    real_raster = ds_mutations.rasterize_polygons_to_mask

    async with app.state.session_factory() as db:
        def _spy_raster(w: int, h: int, polys: list[dict[str, Any]], out_path: Path) -> None:
            observed_tx_states.append(db.in_transaction())
            real_raster(w, h, polys, out_path)

        monkeypatch.setattr(ds_mutations, "rasterize_polygons_to_mask", _spy_raster)

        # submit_annotation on seg dataset must have closed peek transaction before rasterizing
        code, payload = await submit_annotation(
            db,
            settings,
            item_id=item_id,
            actor="alice_maint",
            actor_tier="maintainer",
            polygons=poly,
        )
        assert code == 200, payload
        assert observed_tx_states == [False], "submit_annotation left DB transaction open during rasterization"

        # rollback_annotation on seg dataset must also close peek transaction before rasterizing
        observed_tx_states.clear()
        code_rb, payload_rb = await rollback_annotation(
            db,
            settings,
            item_id=item_id,
            target_version=1,
            actor="alice_maint",
            actor_tier="maintainer",
        )
        assert code_rb == 200, payload_rb
        assert observed_tx_states == [False], "rollback_annotation left DB transaction open during rasterization"


# --------------------------------------------------------------------------- #
# 6. INT32 boundary guards across all dataset/item/release/admin/MCP paths
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_int32_overflow_ids_return_clean_4xx_never_500(test_env):
    client = test_env["client"]
    cookie_for = test_env["cookie_for"]
    owner = cookie_for("architect9331", "owner")
    l3 = cookie_for("alice_maint", "maintainer")

    [valid_item_id] = await _seed_items(test_env, dataset_id="int32_ds", statuses=["pending"])

    # Item-scoped endpoints
    assert (await client.post(f"/api/datasets/items/{BIG_INT32}/claim", json={}, cookies=l3)).status_code == 404
    assert (await client.post(f"/api/datasets/items/{BIG_INT32}/release", json={}, cookies=l3)).status_code == 404
    assert (
        await client.post(
            f"/api/datasets/items/{BIG_INT32}/annotations",
            json={"boxes": []},
            cookies=l3,
        )
    ).status_code == 404
    assert (await client.get(f"/api/datasets/items/{BIG_INT32}/annotations", cookies=l3)).status_code == 404
    assert (
        await client.post(
            f"/api/datasets/items/{BIG_INT32}/review",
            json={"decision": "approved"},
            cookies=l3,
        )
    ).status_code == 404
    assert (
        await client.post(
            f"/api/datasets/items/{BIG_INT32}/rollback",
            json={"version": 1},
            cookies=l3,
        )
    ).status_code == 404
    assert (
        await client.post(
            f"/api/datasets/items/{valid_item_id}/rollback",
            json={"version": HUGE_INT},
            cookies=l3,
        )
    ).status_code == 404

    # Batch, preannotation import, claim-next, locate
    r_batch = await client.post(
        "/api/datasets/int32_ds/items/batch",
        json={"item_ids": [BIG_INT32, HUGE_INT], "action": "reset_pending"},
        cookies=l3,
    )
    assert r_batch.status_code == 404

    r_pre = await client.post(
        "/api/datasets/int32_ds/preannotations/import",
        json={"items": [{"item_id": HUGE_INT, "boxes": []}]},
        cookies=l3,
    )
    assert r_pre.status_code == 404
    assert r_pre.json()["error"] == "item_not_in_dataset"

    r_next = await client.post(
        "/api/datasets/int32_ds/claim-next",
        json={"exclude_item_id": HUGE_INT, "after_id": HUGE_INT, "client_session_id": "s"},
        cookies=l3,
    )
    assert r_next.status_code == 200
    assert r_next.json()["item"]["id"] == valid_item_id

    r_loc = await client.get(
        f"/api/datasets/int32_ds/items?locate_item_id={HUGE_INT}",
        cookies=l3,
    )
    assert r_loc.status_code == 200
    assert r_loc.json()["locate"]["found"] is False

    # Release delete & download
    assert (
        await client.delete(f"/api/datasets/int32_ds/releases/{BIG_INT32}", cookies=l3)
    ).status_code == 404
    assert (
        await client.get(f"/api/datasets/int32_ds/releases/{BIG_INT32}/download", cookies=l3)
    ).status_code == 404

    # Admin force unlock
    assert (
        await client.post("/api/admin/annotations/locks", json={"item_id": HUGE_INT}, cookies=owner)
    ).status_code == 404

    # MCP labeling_lock & labeling_submit
    tok = (
        await client.post(
            "/api/mcp/tokens",
            json={"label": "L3 int32", "scopes": ["dataset:read", "labeling:write"]},
            cookies=l3,
        )
    ).json()["token"]["token"]
    r_mcp_lock = await _mcp_call(
        client,
        tok,
        "tools/call",
        {"name": "labeling_lock", "arguments": {"action": "claim", "item_ids": [HUGE_INT]}},
    )
    assert r_mcp_lock.json()["result"]["isError"] is True
    assert json.loads(r_mcp_lock.json()["result"]["content"][0]["text"])["error"] == "invalid_item_id"

    r_mcp_sub = await _mcp_call(
        client,
        tok,
        "tools/call",
        {
            "name": "labeling_submit",
            "arguments": {"submissions": [{"item_id": HUGE_INT, "boxes": []}]},
        },
    )
    assert r_mcp_sub.json()["result"]["isError"] is True
    assert json.loads(r_mcp_sub.json()["result"]["content"][0]["text"])["results"][0]["error"] == "invalid_item_id"


# --------------------------------------------------------------------------- #
# 7. HeavyEndpointLimitMiddleware does NOT block POST /annotations or POST /mcp
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_annotations_and_mcp_not_blocked_when_export_semaphore_saturated(test_env):
    client = test_env["client"]
    app = test_env["app"]
    cookie_for = test_env["cookie_for"]
    l3 = cookie_for("alice_maint", "maintainer")

    [item_id] = await _seed_items(test_env, dataset_id="avail_ds", statuses=["pending"])

    tok = (
        await client.post(
            "/api/mcp/tokens",
            json={"label": "L3 avail", "scopes": ["dataset:read", "labeling:write"]},
            cookies=l3,
        )
    ).json()["token"]["token"]

    # Confirm raster_sem is a distinct semaphore from heavy_sem
    assert app.state.raster_sem is not app.state.heavy_sem

    # Saturate every slot of the export/sync semaphore
    acquired = 0
    while not app.state.heavy_sem.locked():
        await app.state.heavy_sem.acquire()
        acquired += 1
    assert acquired >= 1

    try:
        # Heavy export endpoint IS rejected with 429
        r_exp = await client.get("/api/datasets/avail_ds/export", cookies=l3)
        assert r_exp.status_code == 429
        assert r_exp.json()["error"] == "too_many_concurrent_requests"

        # Lightweight POST /annotations MUST NOT be blocked by the export semaphore
        r_ann = await client.post(
            f"/api/datasets/items/{item_id}/annotations",
            json={"boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}]},
            cookies=l3,
        )
        assert r_ann.status_code == 200, r_ann.text

        # Read-only POST /mcp MUST NOT be blocked by the export semaphore
        r_mcp = await _mcp_call(
            client,
            tok,
            "tools/call",
            {"name": "dataset_overview", "arguments": {"dataset_id": "avail_ds"}},
        )
        assert r_mcp.status_code == 200
        assert not r_mcp.json()["result"].get("isError")
    finally:
        for _ in range(acquired):
            app.state.heavy_sem.release()


# --------------------------------------------------------------------------- #
# 8. Review optimistic preconditions & imaging region/size guards
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_review_status_and_version_conflict_and_imaging_guards(test_env, tmp_path):
    client = test_env["client"]
    cookie_for = test_env["cookie_for"]
    l3 = cookie_for("alice_maint", "maintainer")

    [item_id] = await _seed_items(test_env, dataset_id="rev_opt_ds", statuses=["pending"])
    r_sub = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}]},
        cookies=l3,
    )
    assert r_sub.status_code == 200

    # Wrong expected_status returns status_conflict
    r_st = await client.post(
        f"/api/datasets/items/{item_id}/review",
        json={"decision": "approved", "expected_status": "pending", "base_version": 1},
        cookies=l3,
    )
    assert r_st.status_code == 409
    assert r_st.json()["error"] == "status_conflict"

    # Wrong base_version returns version_conflict
    r_ver = await client.post(
        f"/api/datasets/items/{item_id}/review",
        json={"decision": "approved", "expected_status": "in_review", "base_version": 99},
        cookies=l3,
    )
    assert r_ver.status_code == 409
    assert r_ver.json()["error"] == "version_conflict"

    # Imaging polygon region id uniqueness & mask decompression-bomb guard
    with pytest.raises(ValueError, match="duplicate region id"):
        validate_polygons(
            [
                {"id": "dup", "cls": 1, "points": [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]]},
                {"id": "dup", "cls": 1, "points": [[0.3, 0.3], [0.4, 0.3], [0.4, 0.4]]},
            ],
            {1},
        )
    with pytest.raises(ValueError, match="mask raster too large"):
        rasterize_polygons_to_mask(
            MAX_IMAGE_PIXELS + 1,
            2,
            [{"cls": 1, "points": [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]]}],
            tmp_path / "bomb.png",
        )
