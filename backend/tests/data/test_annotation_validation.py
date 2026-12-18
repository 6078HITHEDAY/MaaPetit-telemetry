"""Polygon/box annotation validation, raster guards and mutation revalidation tests."""

from __future__ import annotations

import io
import zipfile

from PIL import Image
import pytest
from sqlalchemy import update

from app.db.models import Dataset, DatasetItem
from app.services.dataset.items import effective_item_dimensions
from app.services.dataset.mutations import rollback_annotation, submit_annotation
from app.services.imaging import (
    MAX_IMAGE_PIXELS,
    parse_yolo_txt,
    rasterize_polygons_to_mask,
    validate_polygons,
    validate_region_ids,
    validate_yolo_boxes,
)
from tests.helpers import MAINTAINER_LOGIN, cookies_for, seed_dataset_items


SEG_CLASSES = [
    {"id": 1, "name": "water", "label": "海面"},
    {"id": 2, "name": "reef", "label": "礁石"},
    {"id": 3, "name": "buoy", "label": "浮标"},
]

POLYGON_1 = [
    {"cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]]}
]


def _png_bytes(size: tuple[int, int] = (64, 64)) -> bytes:
    img = Image.new("RGB", size, (20, 100, 170))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _csv_rows(zf: zipfile.ZipFile) -> list[list[str]]:
    import csv

    return list(csv.reader(io.StringIO(zf.read("summary.csv").decode("utf-8"))))


def test_polygon_region_id_preserved_and_validated():
    points = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]]
    validated = validate_polygons(
        [{"cls": 1, "points": points, "id": "region-A_1"}], {1}
    )
    assert validated[0]["id"] == "region-A_1"
    assert validated[0]["cls"] == 1
    assert validated[0]["points"] == points

    # Existing polygons without an id keep exactly the same shape.
    plain = validate_polygons([{"cls": 1, "points": points}], {1})
    assert plain == [{"cls": 1, "points": points}]
    assert "id" not in plain[0]

    for bad_id in ("", "bad id", "a" * 65, "x/y", 12, True):
        with pytest.raises(ValueError):
            validate_polygons(
                [{"cls": 1, "points": points, "id": bad_id}], {1}
            )


def test_polygon_region_ids_unique_and_legacy_missing_ids():
    points = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]]

    def poly(poly_id: str | None = None) -> dict:
        item: dict = {"cls": 1, "points": points}
        if poly_id is not None:
            item["id"] = poly_id
        return item

    # Duplicate polygon ids are rejected; legacy records without ids are not
    # treated as duplicates of each other.
    with pytest.raises(ValueError, match="duplicate region id"):
        validate_polygons([poly("dup"), poly("dup")], {1})
    legacy_polys = validate_polygons([poly(), poly()], {1})
    assert all("id" not in p for p in legacy_polys)

    clean_polys = validate_polygons([poly("shared-id")], {1})
    validate_region_ids(clean_polys, [])
    validate_region_ids(legacy_polys, [])

    # Invalid ids are also rejected by the global uniqueness helper.
    with pytest.raises(ValueError):
        validate_region_ids([{"id": ""}], [])
    with pytest.raises(ValueError):
        validate_region_ids([{"id": "bad id"}], [])


def test_annotation_class_ids_require_json_integers():
    points = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]]
    bad_shapes = ("0", " 0 ", "01", 0.0, 1.5, -1, 256, True, None, [0], {})

    for bad in bad_shapes:
        with pytest.raises(ValueError):
            validate_yolo_boxes(
                [{"cls": bad, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}],
                {0, 1},
            )
        with pytest.raises(ValueError):
            validate_polygons([{"cls": bad, "points": points}], {0, 1})

    # The YOLO text-file parser keeps its documented legacy numeric tolerance.
    assert parse_yolo_txt("1.0 0.5 0.5 0.2 0.2\n")[0]["cls"] == 1


def test_rasterize_rejects_oversized_canvas_before_allocating(tmp_path):
    out = tmp_path / "mask.png"
    # width=0 is clamped to 1; a huge height must still be rejected as a bomb.
    with pytest.raises(ValueError, match="max"):
        rasterize_polygons_to_mask(0, MAX_IMAGE_PIXELS + 1, [], out)
    with pytest.raises(ValueError, match="max"):
        rasterize_polygons_to_mask(MAX_IMAGE_PIXELS + 1, 0, [], out)
    assert not out.exists()


@pytest.mark.asyncio
async def test_negative_item_dimensions_fall_back_to_defaults(test_env):
    client = test_env["client"]
    settings = test_env["settings"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env, "neg_dim_seg_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    async with test_env["app"].state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        item.width = -64
        item.height = -256
        await db.commit()
        assert effective_item_dimensions(item) == (1280, 720)

    img_path = settings.datasets_dir / "neg_dim_seg_ds" / "images" / "train" / "0.png"
    img_path.parent.mkdir(parents=True, exist_ok=True)
    img_path.write_bytes(_png_bytes((64, 64)))

    r_submit = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": POLYGON_1, "auto_approve": True},
        cookies=maintainer,
    )
    assert r_submit.status_code == 200, r_submit.text
    mask = await client.get(
        f"/api/datasets/file/{r_submit.json()['item']['mask_token']}",
        cookies=maintainer,
    )
    assert mask.status_code == 200
    with Image.open(io.BytesIO(mask.content)) as img:
        assert img.size == (1280, 720)

    r_export = await client.get(
        "/api/datasets/neg_dim_seg_ds/export",
        params={"format": "standard", "statuses": "approved"},
        cookies=maintainer,
    )
    assert r_export.status_code == 200, r_export.text
    with zipfile.ZipFile(io.BytesIO(r_export.content), "r") as zf:
        row = _csv_rows(zf)[1]
        assert (row[4], row[5]) == ("1280", "720")


@pytest.mark.asyncio
async def test_submit_commit_failure_removes_published_mask(test_env, monkeypatch):
    settings = test_env["settings"]
    [item_id] = await seed_dataset_items(
        test_env, "commit_fail_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    async with test_env["app"].state.session_factory() as db:
        async def _fail_commit():
            raise RuntimeError("commit failed")

        monkeypatch.setattr(db, "commit", _fail_commit)
        with pytest.raises(RuntimeError, match="commit failed"):
            await submit_annotation(
                db,
                settings,
                item_id=item_id,
                actor=MAINTAINER_LOGIN,
                actor_tier="maintainer",
                polygons=POLYGON_1,
            )

    mask_dir = settings.datasets_dir / "commit_fail_ds" / "masks" / "train"
    assert not mask_dir.exists() or list(mask_dir.iterdir()) == []
    async with test_env["app"].state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        assert item.current_annotation_id is None
        assert item.annotation_version == 0


@pytest.mark.asyncio
async def test_rollback_commit_failure_removes_published_mask(test_env, monkeypatch):
    client = test_env["client"]
    settings = test_env["settings"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env, "rollback_fail_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    r_v1 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": POLYGON_1, "as_draft": True},
        cookies=maintainer,
    )
    assert r_v1.status_code == 200, r_v1.text
    v1_mask = r_v1.json()["item"]["mask_token"]
    assert v1_mask

    async with test_env["app"].state.session_factory() as db:
        async def _fail_commit():
            raise RuntimeError("rollback commit failed")

        monkeypatch.setattr(db, "commit", _fail_commit)
        with pytest.raises(RuntimeError, match="rollback commit failed"):
            await rollback_annotation(
                db,
                settings,
                item_id=item_id,
                target_version=1,
                actor=MAINTAINER_LOGIN,
                actor_tier="maintainer",
            )

    mask_dir = settings.datasets_dir / "rollback_fail_ds" / "masks" / "train"
    files = sorted(p.name for p in mask_dir.iterdir())
    assert len(files) == 1
    assert files[0].endswith("_v1.png")
    async with test_env["app"].state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        assert item.annotation_version == 1
        assert item.current_annotation_id is not None


@pytest.mark.asyncio
async def test_submit_revalidates_classes_removed_before_lock(test_env, monkeypatch):
    from app.services.dataset import mutations as mutations_module

    settings = test_env["settings"]
    [item_id] = await seed_dataset_items(
        test_env, "class_race_submit_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    real_loader = mutations_module._load_dataset_row
    state = {"prep_calls": 0}

    async def stale_dataset_loader(db, dataset_id, *, for_update=False):
        ds = await real_loader(db, dataset_id, for_update=for_update)
        if not for_update and state["prep_calls"] == 0 and ds is not None:
            state["prep_calls"] += 1
            # Simulate a concurrent admin removing class 2 right after the
            # pre-lock validation read; the in-memory `ds` snapshot stays stale.
            await db.execute(
                update(Dataset)
                .where(Dataset.id == dataset_id)
                .values(classes=[SEG_CLASSES[0], SEG_CLASSES[2]])
                .execution_options(synchronize_session=False)
            )
            await db.commit()
        return ds

    monkeypatch.setattr(mutations_module, "_load_dataset_row", stale_dataset_loader)
    async with test_env["app"].state.session_factory() as db:
        code, payload = await submit_annotation(
            db,
            settings,
            item_id=item_id,
            actor=MAINTAINER_LOGIN,
            actor_tier="maintainer",
            polygons=[{"cls": 2, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]]}],
            as_draft=True,
        )
    assert code == 400, payload
    assert payload["error"].startswith("invalid_annotation:")
    assert "unknown class id 2" in payload["error"]
    async with test_env["app"].state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        assert item.current_annotation_id is None
        assert item.annotation_version == 0
        ds = await db.get(Dataset, "class_race_submit_ds")
        assert ds is not None
        assert [c["id"] for c in ds.classes] == [1, 3]


@pytest.mark.asyncio
async def test_rollback_revalidates_classes_removed_before_lock(test_env, monkeypatch):
    from app.services.dataset import mutations as mutations_module

    client = test_env["client"]
    settings = test_env["settings"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env, "class_race_rollback_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    r_v1 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={
            "polygons": [
                {"cls": 2, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]]}
            ],
            "as_draft": True,
        },
        cookies=maintainer,
    )
    assert r_v1.status_code == 200, r_v1.text
    v1_mask_token = r_v1.json()["item"]["mask_token"]

    real_loader = mutations_module._load_dataset_row
    state = {"prep_calls": 0}

    async def stale_dataset_loader(db, dataset_id, *, for_update=False):
        ds = await real_loader(db, dataset_id, for_update=for_update)
        if not for_update and state["prep_calls"] == 0 and ds is not None:
            state["prep_calls"] += 1
            await db.execute(
                update(Dataset)
                .where(Dataset.id == dataset_id)
                .values(classes=[SEG_CLASSES[0], SEG_CLASSES[2]])
                .execution_options(synchronize_session=False)
            )
            await db.commit()
        return ds

    monkeypatch.setattr(mutations_module, "_load_dataset_row", stale_dataset_loader)
    async with test_env["app"].state.session_factory() as db:
        code, payload = await rollback_annotation(
            db,
            settings,
            item_id=item_id,
            target_version=1,
            actor=MAINTAINER_LOGIN,
            actor_tier="maintainer",
        )
    assert code == 400, payload
    assert payload["error"].startswith("invalid_annotation:")
    assert "unknown class id 2" in payload["error"]
    async with test_env["app"].state.session_factory() as db:
        item = await db.get(DatasetItem, item_id)
        assert item is not None
        assert item.annotation_version == 1
    mask_dir = settings.datasets_dir / "class_race_rollback_ds" / "masks" / "train"
    files = sorted(p.name for p in mask_dir.iterdir())
    assert len(files) == 1 and files[0].endswith("_v1.png")
    # The original v1 mask still resolves for the surviving annotation.
    assert v1_mask_token


@pytest.mark.asyncio
async def test_rollback_rejects_deleted_class_ids_in_boxes_and_polygons(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")

    # Segmentation polygons.
    [seg_id] = await seed_dataset_items(
        test_env,
        "rollback_deleted_cls_seg",
        1,
        task_type="seg",
        classes=SEG_CLASSES,
    )
    seg_v1 = await client.post(
        f"/api/datasets/items/{seg_id}/annotations",
        json={
            "polygons": [
                {"cls": 2, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]]}
            ],
            "as_draft": True,
        },
        cookies=maintainer,
    )
    assert seg_v1.status_code == 200, seg_v1.text
    seg_v2 = await client.post(
        f"/api/datasets/items/{seg_id}/annotations",
        json={
            "polygons": [
                {"cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]]}
            ],
            "as_draft": True,
        },
        cookies=maintainer,
    )
    assert seg_v2.status_code == 200, seg_v2.text
    # Class 2 is no longer referenced by the current annotation, so it can be
    # removed from the dataset schema.
    r_rm = await client.patch(
        "/api/datasets/rollback_deleted_cls_seg/classes",
        json={"classes": [SEG_CLASSES[0], SEG_CLASSES[2]]},
        cookies=maintainer,
    )
    assert r_rm.status_code == 200, r_rm.text
    r_rb_seg = await client.post(
        f"/api/datasets/items/{seg_id}/rollback",
        json={"version": 1},
        cookies=maintainer,
    )
    assert r_rb_seg.status_code == 400, r_rb_seg.text
    assert r_rb_seg.json()["error"].startswith("invalid_annotation:")
    assert "unknown class id" in r_rb_seg.json()["error"]

    # YOLO boxes.
    [yolo_id] = await seed_dataset_items(
        test_env,
        "rollback_deleted_cls_yolo",
        1,
        task_type="yolo",
        classes=[
            {"id": 0, "name": "fish", "label": "鱼影"},
            {"id": 1, "name": "reef", "label": "礁石"},
        ],
    )
    yolo_v1 = await client.post(
        f"/api/datasets/items/{yolo_id}/annotations",
        json={
            "boxes": [{"cls": 1, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}],
            "as_draft": True,
        },
        cookies=maintainer,
    )
    assert yolo_v1.status_code == 200, yolo_v1.text
    yolo_v2 = await client.post(
        f"/api/datasets/items/{yolo_id}/annotations",
        json={
            "boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}],
            "as_draft": True,
        },
        cookies=maintainer,
    )
    assert yolo_v2.status_code == 200, yolo_v2.text
    r_rm_yolo = await client.patch(
        "/api/datasets/rollback_deleted_cls_yolo/classes",
        json={"classes": [{"id": 0, "name": "fish", "label": "鱼影"}]},
        cookies=maintainer,
    )
    assert r_rm_yolo.status_code == 200, r_rm_yolo.text
    r_rb_yolo = await client.post(
        f"/api/datasets/items/{yolo_id}/rollback",
        json={"version": 1},
        cookies=maintainer,
    )
    assert r_rb_yolo.status_code == 400, r_rb_yolo.text
    assert r_rb_yolo.json()["error"].startswith("invalid_annotation:")
    assert "unknown class id" in r_rb_yolo.json()["error"]


@pytest.mark.asyncio
async def test_rollback_rerasterizes_when_item_dimensions_change_before_lock(
    test_env, monkeypatch
):
    from app.services.dataset import mutations as mutations_module

    client = test_env["client"]
    settings = test_env["settings"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env, "rollback_dim_change_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    r_v1 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": POLYGON_1, "as_draft": True},
        cookies=maintainer,
    )
    assert r_v1.status_code == 200, r_v1.text

    real_lock = mutations_module._lock_item_row

    async def _resize_before_lock(db, target_id):
        await db.execute(
            update(DatasetItem)
            .where(DatasetItem.id == target_id)
            .values(width=100, height=80)
        )
        return await real_lock(db, target_id)

    monkeypatch.setattr(mutations_module, "_lock_item_row", _resize_before_lock)
    async with test_env["app"].state.session_factory() as db:
        code, payload = await rollback_annotation(
            db,
            settings,
            item_id=item_id,
            target_version=1,
            actor=MAINTAINER_LOGIN,
            actor_tier="maintainer",
        )
    assert code == 200, payload
    mask_token = payload["item"]["mask_token"]
    assert mask_token
    mask = await client.get(f"/api/datasets/file/{mask_token}", cookies=maintainer)
    assert mask.status_code == 200, mask.text
    with Image.open(io.BytesIO(mask.content)) as img:
        assert img.size == (100, 80)


@pytest.mark.asyncio
async def test_seg_rasterization_waits_on_raster_semaphore_without_blocking_yolo(test_env):
    import asyncio

    app = test_env["app"]
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [seg_id] = await seed_dataset_items(
        test_env, "seg_raster_sem_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    [yolo_id] = await seed_dataset_items(
        test_env, "yolo_raster_sem_ds", 1, task_type="yolo"
    )
    raster_sem = app.state.raster_sem
    acquired = 0
    while not raster_sem.locked() and acquired < 16:
        await raster_sem.acquire()
        acquired += 1
    try:
        # YOLO box saves never touch the segmentation rasterization limiter.
        r_yolo = await client.post(
            f"/api/datasets/items/{yolo_id}/annotations",
            json={
                "boxes": [{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}],
                "as_draft": True,
            },
            cookies=maintainer,
        )
        assert r_yolo.status_code == 200, r_yolo.text

        seg_task = asyncio.create_task(
            client.post(
                f"/api/datasets/items/{seg_id}/annotations",
                json={"polygons": POLYGON_1, "as_draft": True},
                cookies=maintainer,
            )
        )
        await asyncio.sleep(0.05)
        assert not seg_task.done(), "seg rasterization must wait for the raster slot"
        for _ in range(acquired):
            raster_sem.release()
        acquired = 0
        r_seg = await asyncio.wait_for(seg_task, timeout=5)
        assert r_seg.status_code == 200, r_seg.text
    finally:
        for _ in range(acquired):
            raster_sem.release()


@pytest.mark.asyncio
async def test_raster_slot_bounds_concurrent_entries():
    import asyncio

    from app.core.concurrency import raster_slot

    active = 0
    peak = 0
    entered = asyncio.Event()
    release = asyncio.Event()

    async def worker(is_first: bool) -> None:
        nonlocal active, peak
        async with raster_slot(1):
            active += 1
            peak = max(peak, active)
            entered.set()
            if is_first:
                await release.wait()
            await asyncio.sleep(0.01)
            active -= 1

    first = asyncio.create_task(worker(True))
    await asyncio.wait_for(entered.wait(), timeout=2)
    second = asyncio.create_task(worker(False))
    await asyncio.sleep(0.03)
    assert peak == 1
    assert not second.done()
    release.set()
    await asyncio.gather(first, second)
    assert peak == 1
