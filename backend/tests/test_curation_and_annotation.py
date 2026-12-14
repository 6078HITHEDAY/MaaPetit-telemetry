"""Tests for sample curation, pHash dedup, lease locks, YOLO & Seg labeling, review, and ZIP releases."""

from __future__ import annotations

import io
from pathlib import Path
import zipfile

from PIL import Image
import pytest


def _make_png_bytes(color: tuple[int, int, int], size: tuple[int, int] = (64, 64), stripe: bool = False) -> bytes:
    img = Image.new("RGB", size, color)
    if stripe:
        for x in range(size[0] // 2, size[0]):
            for y in range(size[1]):
                img.putpixel((x, y), (255 - color[0], 255 - color[1], 255 - color[2]))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


@pytest.mark.asyncio
async def test_curation_and_annotation_lifecycle(test_env):
    client = test_env["client"]
    settings = test_env["settings"]
    cookie_for = test_env["cookie_for"]

    l2_cookies = cookie_for("bob_core", "core")
    l3_cookies = cookie_for("alice_maint", "maintainer")
    owner_cookies = cookie_for("architect9331", "owner")

    # Create sample images (two identical, one different)
    sdir = settings.samples_dir / "startup_ocean" / "day_bright"
    sdir.mkdir(parents=True)
    img_a = _make_png_bytes((20, 120, 200), stripe=True)
    img_b = _make_png_bytes((200, 40, 40), stripe=False)
    (sdir / "20261214-070730_v0.2.6-beta.5_fb307f27c3dd_111111111111.png").write_bytes(img_a)
    (sdir / "20261214-070731_v0.2.6-beta.5_fb307f27c3dd_222222222222.png").write_bytes(img_a)
    (sdir / "20261214-070735_v0.2.6-beta.5_fb307f27c3dd_333333333333.png").write_bytes(img_b)

    # Sync samples
    r_sync = await client.post("/api/admin/sync", json={"target": "samples"}, cookies=owner_cookies)
    assert r_sync.status_code == 200
    assert r_sync.json()["result"]["inserted"] == 3

    # L2 blocked from curation
    assert (await client.get("/api/samples", cookies=l2_cookies)).status_code == 403

    r_samples = await client.get("/api/samples", cookies=l3_cookies)
    assert r_samples.status_code == 200
    items = r_samples.json()["items"]
    assert len(items) == 3
    assert "fb307f27c3dd" not in r_samples.text

    # Duplicates check detects exact sha256 cluster
    r_dup = await client.get("/api/samples/duplicates", cookies=l3_cookies)
    assert r_dup.status_code == 200
    assert len(r_dup.json()["exact_duplicate_groups"]) == 1

    tok0, tok1, tok2 = items[0]["id"], items[1]["id"], items[2]["id"]

    # Quarantine sample 2 -> Owner purges it
    assert (await client.post(f"/api/samples/{tok2}/triage", json={"status": "quarantine", "note": "uid visible"}, cookies=l3_cookies)).status_code == 200
    assert (await client.get("/api/admin/curation/quarantine", cookies=owner_cookies)).json()["total"] == 1
    assert (await client.post("/api/admin/curation/quarantine", json={"action": "purge", "token": tok2}, cookies=owner_cookies)).status_code == 200
    assert (await client.get("/api/samples", cookies=l3_cookies)).json()["total_all"] == 2

    # Keep sample 0 & create both YOLO and Seg datasets
    assert (await client.post(f"/api/samples/{tok0}/triage", json={"status": "keep"}, cookies=l3_cookies)).status_code == 200

    assert (
        await client.post(
            "/api/datasets",
            json={
                "id": "fish_det_v1",
                "name": "Fish Detection",
                "task_type": "yolo",
                "classes": [{"id": 0, "name": "fish", "label": "鱼影", "color": [0, 255, 0, 200]}],
            },
            cookies=l3_cookies,
        )
    ).status_code == 201

    assert (
        await client.post(
            "/api/datasets",
            json={
                "id": "coastal_seg_v1",
                "name": "Coastal Seg",
                "task_type": "seg",
                "classes": [{"id": 1, "name": "water", "label": "海面", "color": [0, 128, 255, 160]}],
            },
            cookies=l3_cookies,
        )
    ).status_code == 201

    # Promote sample 0 to both datasets
    r_prom_y = await client.post(
        "/api/samples/promote",
        json={"dataset_id": "fish_det_v1", "sample_tokens": [tok0], "split": "train"},
        cookies=l3_cookies,
    )
    assert r_prom_y.status_code == 200 and r_prom_y.json()["promoted"] == 1

    r_prom_s = await client.post(
        "/api/samples/promote",
        json={"dataset_id": "coastal_seg_v1", "sample_tokens": [tok0], "split": "train"},
        cookies=l3_cookies,
    )
    assert r_prom_s.status_code == 200 and r_prom_s.json()["promoted"] == 1

    yolo_item = (await client.get("/api/datasets/fish_det_v1/items", cookies=l3_cookies)).json()["items"][0]
    seg_item = (await client.get("/api/datasets/coastal_seg_v1/items", cookies=l3_cookies)).json()["items"][0]

    # Lease lock contention: alice claims -> owner cannot submit without force_unlock
    assert (await client.post(f"/api/datasets/items/{yolo_item['id']}/claim", cookies=l3_cookies)).status_code == 200
    r_clash = await client.post(
        f"/api/datasets/items/{yolo_item['id']}/claim",
        cookies=owner_cookies,
    )
    assert r_clash.status_code == 409

    # Owner force unlocks via admin
    assert (await client.post("/api/admin/annotations/locks", json={"item_id": yolo_item["id"]}, cookies=owner_cookies)).status_code == 200

    # Invalid YOLO box fails validation
    r_bad = await client.post(
        f"/api/datasets/items/{yolo_item['id']}/annotations",
        json={"boxes": [{"cls": 99, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}]},
        cookies=l3_cookies,
    )
    assert r_bad.status_code == 400

    # Valid YOLO annotation v1 & v2 + rollback to v1 + human review approved
    assert (
        await client.post(
            f"/api/datasets/items/{yolo_item['id']}/annotations",
            json={"boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.3}], "note": "v1"},
            cookies=l3_cookies,
        )
    ).status_code == 200
    assert (
        await client.post(
            f"/api/datasets/items/{yolo_item['id']}/annotations",
            json={"boxes": [{"cls": 0, "cx": 0.4, "cy": 0.4, "w": 0.1, "h": 0.1}], "note": "v2"},
            cookies=l3_cookies,
        )
    ).status_code == 200
    hist = (await client.get(f"/api/datasets/items/{yolo_item['id']}/annotations", cookies=l3_cookies)).json()["history"]
    assert len(hist) == 2

    assert (await client.post(f"/api/datasets/items/{yolo_item['id']}/rollback", json={"version": 1}, cookies=l3_cookies)).status_code == 200
    assert (await client.post(f"/api/datasets/items/{yolo_item['id']}/review", json={"decision": "approved"}, cookies=owner_cookies)).status_code == 200

    # Release YOLO dataset ZIP and verify contents
    r_rel_y = await client.post("/api/datasets/fish_det_v1/releases", json={"version_tag": "v1.0"}, cookies=l3_cookies)
    assert r_rel_y.status_code == 201
    zpath_y = Path(settings.datasets_dir) / "archives" / r_rel_y.json()["release"]["zip_filename"]
    assert zpath_y.is_file()
    with zipfile.ZipFile(zpath_y, "r") as zf:
        names = set(zf.namelist())
        assert "data.yaml" in names and "manifest.json" in names
        lbl_files = [n for n in names if n.startswith("labels/train/")]
        assert len(lbl_files) == 1
        assert "0.500000 0.500000 0.200000 0.300000" in zf.read(lbl_files[0]).decode()

    # Seg polygon annotation -> rasterizes single-channel PNG mask with pixel value == class_id (1)
    r_seg_ann = await client.post(
        f"/api/datasets/items/{seg_item['id']}/annotations",
        json={"polygons": [{"cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]]}], "auto_approve": True},
        cookies=l3_cookies,
    )
    assert r_seg_ann.status_code == 200
    mask_tok = r_seg_ann.json()["item"]["mask_token"]
    assert mask_tok

    r_mask = await client.get(f"/api/datasets/file/{mask_tok}", cookies=l3_cookies)
    assert r_mask.status_code == 200
    with Image.open(io.BytesIO(r_mask.content)) as mimg:
        assert mimg.mode == "L"
        assert mimg.getpixel((32, 32)) == 1
        assert mimg.getpixel((0, 0)) == 0

    # Manage dataset classes: add new class, rename existing, submit with new class, guard in-use delete (409)
    r_cls_add = await client.patch(
        "/api/datasets/coastal_seg_v1/classes",
        json={
            "classes": [
                {"id": 1, "name": "water", "label": "浅海面", "color": [0, 128, 255, 160]},
                {"id": 2, "name": "reef", "label": "礁石", "color": [0, 113, 227, 160]},
            ]
        },
        cookies=l3_cookies,
    )
    assert r_cls_add.status_code == 200
    assert len(r_cls_add.json()["dataset"]["classes"]) == 2
    assert r_cls_add.json()["dataset"]["classes"][0]["label"] == "浅海面"

    r_seg_new_cls = await client.post(
        f"/api/datasets/items/{seg_item['id']}/annotations",
        json={"polygons": [{"cls": 2, "points": [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6], [0.2, 0.6]]}]},
        cookies=l3_cookies,
    )
    assert r_seg_new_cls.status_code == 200

    # Deleting class 2 (now referenced by current annotation) must return 409 class_in_use
    r_cls_in_use = await client.patch(
        "/api/datasets/coastal_seg_v1/classes",
        json={"classes": [{"id": 1, "name": "water", "label": "浅海面", "color": [0, 128, 255, 160]}]},
        cookies=l3_cookies,
    )
    assert r_cls_in_use.status_code == 409 and r_cls_in_use.json()["error"] == "class_in_use"

    # Stale base_classes_version returns 409 classes_version_conflict
    r_cls_stale = await client.patch(
        "/api/datasets/coastal_seg_v1/classes",
        json={
            "base_classes_version": 1,
            "classes": [
                {"id": 1, "name": "water", "label": "浅海面", "color": [0, 128, 255, 160]},
                {"id": 2, "name": "reef", "label": "礁石", "color": [0, 113, 227, 160]},
                {"id": 3, "name": "buoy", "label": "浮标", "color": [0, 113, 227, 160]},
            ],
        },
        cookies=l3_cookies,
    )
    assert r_cls_stale.status_code == 409 and r_cls_stale.json()["error"] == "classes_version_conflict"

    # Monotonic rollback on Seg creates a new version (v3 copying v1) & versioned PNG mask
    r_seg_rb = await client.post(
        f"/api/datasets/items/{seg_item['id']}/rollback",
        json={"version": 1},
        cookies=l3_cookies,
    )
    assert r_seg_rb.status_code == 200 and r_seg_rb.json()["version"] == 3
    seg_hist = (await client.get(f"/api/datasets/items/{seg_item['id']}/annotations", cookies=l3_cookies)).json()["history"]
    assert len(seg_hist) == 3 and seg_hist[0]["source"] == "rollback"
    rb_mask_tok = r_seg_rb.json()["item"]["mask_token"]
    r_rb_mask = await client.get(f"/api/datasets/file/{rb_mask_tok}", cookies=l3_cookies)
    assert r_rb_mask.status_code == 200
    with Image.open(io.BytesIO(r_rb_mask.content)) as mimg2:
        assert mimg2.getpixel((32, 32)) == 1

    # Promote sample 1 & test per-tab session isolation, keep_lock, CAS version_conflict, and claim-next
    assert (await client.post(f"/api/samples/{tok1}/triage", json={"status": "keep"}, cookies=l3_cookies)).status_code == 200
    r_prom_y2 = await client.post(
        "/api/samples/promote",
        json={"dataset_id": "fish_det_v1", "sample_tokens": [tok1], "split": "train"},
        cookies=l3_cookies,
    )
    assert r_prom_y2.status_code == 200 and r_prom_y2.json()["promoted"] == 1

    # Two distinct sessions claiming sequentially via claim-next get distinct items (or empty)
    r_cn1 = await client.post("/api/datasets/fish_det_v1/claim-next", json={"client_session_id": "tab-a"}, cookies=l3_cookies)
    assert r_cn1.status_code == 200 and r_cn1.json()["empty"] is False
    item2_id = r_cn1.json()["item"]["id"]

    r_cn2 = await client.post("/api/datasets/fish_det_v1/claim-next", json={"client_session_id": "tab-b"}, cookies=owner_cookies)
    assert r_cn2.status_code == 200 and r_cn2.json()["empty"] is True  # item 1 is approved, item 2 is locked by tab-a

    # Same user, different tab -> 409 same_user_other_tab=True, takeover_own=True succeeds
    r_tab_b = await client.post(
        f"/api/datasets/items/{item2_id}/claim",
        json={"client_session_id": "tab-b"},
        cookies=l3_cookies,
    )
    assert r_tab_b.status_code == 409 and r_tab_b.json()["same_user_other_tab"] is True

    # Original tab-a saves draft with keep_lock=True -> retains lock
    r_draft_keep = await client.post(
        f"/api/datasets/items/{item2_id}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.3, "h": 0.3}],
            "as_draft": True,
            "keep_lock": True,
            "base_version": 0,
            "client_session_id": "tab-a",
        },
        cookies=l3_cookies,
    )
    assert r_draft_keep.status_code == 200 and r_draft_keep.json()["item"]["lock_owner"] == "alice_maint"

    # Tab-b still blocked until takeover_own=True or release
    assert (await client.post(f"/api/datasets/items/{item2_id}/claim", json={"client_session_id": "tab-b"}, cookies=l3_cookies)).status_code == 409
    assert (
        await client.post(
            f"/api/datasets/items/{item2_id}/claim",
            json={"client_session_id": "tab-b", "takeover_own": True},
            cookies=l3_cookies,
        )
    ).status_code == 200

    # Tab-a now submits with stale base_version=0 -> 409 version_conflict (after tab-b submits v2)
    r_sub_b = await client.post(
        f"/api/datasets/items/{item2_id}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.6, "cy": 0.6, "w": 0.2, "h": 0.2}],
            "as_draft": True,
            "keep_lock": False,
            "base_version": 1,
            "client_session_id": "tab-b",
        },
        cookies=l3_cookies,
    )
    assert r_sub_b.status_code == 200 and r_sub_b.json()["version"] == 2
    assert r_sub_b.json()["item"]["lock_owner"] == ""  # keep_lock=False released lock

    r_stale = await client.post(
        f"/api/datasets/items/{item2_id}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.4, "cy": 0.4, "w": 0.2, "h": 0.2}],
            "base_version": 1,
            "client_session_id": "tab-a",
        },
        cookies=l3_cookies,
    )
    assert r_stale.status_code == 409 and r_stale.json()["error"] == "version_conflict" and r_stale.json()["server_version"] == 2

    # Force overwrite succeeds and preserves v2 in history
    r_force = await client.post(
        f"/api/datasets/items/{item2_id}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.4, "cy": 0.4, "w": 0.2, "h": 0.2}],
            "force_overwrite": True,
            "client_session_id": "tab-a",
        },
        cookies=l3_cookies,
    )
    assert r_force.status_code == 200 and r_force.json()["version"] == 3

    # AI MCP cannot overwrite human-protected (in_review/approved) item
    r_tok = await client.post("/api/mcp/tokens", json={"label": "ai-guard", "allow_annotate": True}, cookies=l3_cookies)
    ai_tok = r_tok.json()["token"]["token"]
    r_mcp_guard = await client.post(
        "/mcp",
        headers={"Authorization": f"Bearer {ai_tok}"},
        json={
            "jsonrpc": "2.0",
            "id": 99,
            "method": "tools/call",
            "params": {
                "name": "labeling_submit",
                "arguments": {
                    "submissions": [
                        {"item_id": yolo_item["id"], "boxes": [{"cls": 0, "cx": 0.1, "cy": 0.1, "w": 0.1, "h": 0.1}]}
                    ]
                },
            },
        },
    )
    assert r_mcp_guard.status_code == 200 and r_mcp_guard.json()["result"]["isError"] is True
    assert "human_annotation_protected" in r_mcp_guard.json()["result"]["content"][0]["text"]
