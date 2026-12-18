"""Semantic-segmentation brush mask tests (RLE codec, composite masks, exports)."""

from __future__ import annotations

import base64
import csv
import io
import json
from pathlib import Path
import zipfile

from PIL import Image
import pytest
from sqlalchemy import select, update

from app.db.models import AuditLog, Dataset, DatasetItem
from app.services import imaging as imaging_module
from app.services.dataset.items import effective_item_dimensions
from app.services.dataset.mutations import rollback_annotation, submit_annotation
from app.services.imaging import (
    MAX_BRUSH_ENCODED_BYTES_PER_MASK,
    MAX_BRUSH_MASKS,
    MAX_IMAGE_PIXELS,
    decode_rle_runs,
    encode_rle_runs,
    parse_yolo_txt,
    rasterize_polygons_to_mask,
    validate_brush_masks,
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


def _png_bytes(size: tuple[int, int] = (64, 64)) -> bytes:
    img = Image.new("RGB", size, (20, 100, 170))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _rle_for_pixels(
    width: int, height: int, painted: set[tuple[int, int]]
) -> str:
    bits = [
        1 if (idx % width, idx // width) in painted else 0
        for idx in range(width * height)
    ]
    runs: list[int] = []
    expected = 0
    count = 0
    for bit in bits:
        if bit == expected:
            count += 1
        else:
            runs.append(count)
            count = 1
            expected = 1 - expected
    runs.append(count)
    return encode_rle_runs(runs)


def _brush(
    cls: int,
    width: int = 64,
    height: int = 64,
    *,
    painted: set[tuple[int, int]] | None = None,
    brush_id: str | None = None,
    conf: float | None = None,
) -> dict:
    item: dict = {
        "cls": cls,
        "mask": {
            "format": "rle",
            "width": width,
            "height": height,
            "data": _rle_for_pixels(width, height, painted or set()),
        },
    }
    if brush_id is not None:
        item["id"] = brush_id
    if conf is not None:
        item["conf"] = conf
    return item


def _mask_pixels(content: bytes, coords: list[tuple[int, int]]) -> dict[tuple[int, int], int]:
    with Image.open(io.BytesIO(content)) as img:
        assert img.mode == "L"
        return {coord: img.getpixel(coord) for coord in coords}


POLYGON_1 = [
    {"cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]]}
]
POLYGON_2 = [
    {"cls": 2, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]]}
]


# --------------------------------------------------------------------------- #
# RLE codec / validation
# --------------------------------------------------------------------------- #
def test_brush_rle_codec_roundtrip_and_malformed_inputs():
    # Leading zero-length background run encodes a mask whose first pixel is 1.
    assert encode_rle_runs([0, 2, 1, 1, 2]) == "AAIBAQI="
    assert decode_rle_runs("AAIBAQI=", width=3, height=2) == [0, 2, 1, 1, 2]
    assert decode_rle_runs(encode_rle_runs([6]), width=3, height=2) == [6]
    assert decode_rle_runs(encode_rle_runs([0, 6]), width=3, height=2) == [0, 6]

    good = _brush(1, 3, 2, painted={(0, 0)}, brush_id="b_1-A", conf=0.91234)
    cleaned = validate_brush_masks([good], {1, 2}, item_width=3, item_height=2)
    assert cleaned[0]["id"] == "b_1-A"
    assert cleaned[0]["cls"] == 1
    assert cleaned[0]["conf"] == 0.9123
    assert cleaned[0]["mask"]["width"] == 3
    assert cleaned[0]["mask"]["height"] == 2
    # The encoded leading zero run is preserved/canonical.
    assert cleaned[0]["mask"]["data"] == encode_rle_runs([0, 1, 5])

    bad_data = [
        "",
        "!!!!",
        "AA",
        "AAIBAQI",
        "AB==",
        "AAAAé",
        "gA==",  # truncated varint
        base64.b64encode(b"\x80\x00").decode("ascii"),  # overlong zero varint
        base64.b64encode(b"\x80" * 6).decode("ascii"),  # varint too long
        encode_rle_runs([0, 1]),  # runs do not sum to width*height
        encode_rle_runs([0, 7]),  # run exceeds total pixel count
        encode_rle_runs([0, 0, 6]),  # multiple zero-length runs before data
        encode_rle_runs([0, 3, 0, 3]),  # non-leading zero-length run
        encode_rle_runs([6, 0]),  # trailing zero-length run
    ]
    for data in bad_data:
        with pytest.raises(ValueError):
            decode_rle_runs(data, width=3, height=2)

    with pytest.raises(ValueError):
        decode_rle_runs(
            base64.b64encode(b"\x01" * 4).decode("ascii"),
            width=3,
            height=2,
            max_runs=3,
        )
    for width, height in ((0, 2), (-1, 2), (True, 2), (2.5, 2), (2, 0)):
        with pytest.raises(ValueError):
            decode_rle_runs(encode_rle_runs([1]), width=width, height=height)  # type: ignore[arg-type]

    invalid_masks = [
        "not-a-list",
        [_brush(1)] * (MAX_BRUSH_MASKS + 1),
        [123],
        [{"mask": good["mask"]}],
        [{**good, "cls": "1"}],
        [{**good, "cls": True}],
        [{**good, "cls": 9}],
        [{**good, "id": "bad id"}],
        [{**good, "id": ""}],
        [{**good, "id": "a" * 65}],
        [{**good, "id": 12}],
        [{**good, "conf": 1.2}],
        [{**good, "conf": float("nan")}],
        [{**good, "conf": True}],
        [{**good, "mask": "png"}],
        [{**good, "mask": {**good["mask"], "format": "png"}}],
        [{**good, "mask": {**good["mask"], "width": 4}}],
        [{**good, "mask": {**good["mask"], "height": 3}}],
        [{**good, "mask": {**good["mask"], "width": 0}}],
        [{**good, "mask": {**good["mask"], "width": True}}],
        [{**good, "mask": {**good["mask"], "width": 2.0}}],
        [{**good, "mask": {**good["mask"], "data": "!!!!"}}],
        [
            _brush(1, 3, 2),
            _brush(2, 2, 2),
        ],
        [
            {
                "cls": 1,
                "mask": {
                    "format": "rle",
                    "width": 10000,
                    "height": 10000,
                    "data": "AA==",
                },
            }
        ],
        [
            {
                "cls": 1,
                "mask": {
                    "format": "rle",
                    "width": 3,
                    "height": 2,
                    "data": "A" * ((((MAX_BRUSH_ENCODED_BYTES_PER_MASK + 2) // 3) * 4) + 4),
                },
            }
        ],
    ]
    for bad in invalid_masks:
        with pytest.raises(ValueError):
            validate_brush_masks(bad, {1, 2, 3}, item_width=3, item_height=2)  # type: ignore[arg-type]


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


def test_region_ids_unique_within_and_across_types_and_legacy_missing_ids():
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

    # Duplicate brush ids are rejected; legacy id-less brushes remain valid.
    with pytest.raises(ValueError, match="duplicate region id"):
        validate_brush_masks(
            [_brush(1, 3, 2, brush_id="dup"), _brush(2, 3, 2, brush_id="dup")],
            {1, 2},
            item_width=3,
            item_height=2,
        )
    legacy_brushes = validate_brush_masks(
        [_brush(1, 3, 2), _brush(2, 3, 2)],
        {1, 2},
        item_width=3,
        item_height=2,
    )
    assert all("id" not in b for b in legacy_brushes)
    validate_region_ids(legacy_polys, legacy_brushes)

    # Polygons and brush masks share one id namespace.
    clean_polys = validate_polygons([poly("shared-id")], {1})
    clean_brushes = validate_brush_masks(
        [_brush(1, 3, 2, brush_id="shared-id")],
        {1},
        item_width=3,
        item_height=2,
    )
    with pytest.raises(ValueError, match="duplicate region id"):
        validate_region_ids(clean_polys, clean_brushes)

    # Missing ids stay compatible when only one side has an id.
    validate_region_ids(clean_polys, legacy_brushes)
    validate_region_ids(legacy_polys, clean_brushes)

    # Invalid ids are also rejected by the global uniqueness helper.
    with pytest.raises(ValueError):
        validate_region_ids([{"id": ""}], [])
    with pytest.raises(ValueError):
        validate_region_ids([], [{"id": "bad id"}])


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
        with pytest.raises(ValueError):
            validate_brush_masks(
                [{**_brush(1, 3, 2), "cls": bad}],
                {0, 1},
                item_width=3,
                item_height=2,
            )

    # The YOLO text-file parser keeps its documented legacy numeric tolerance.
    assert parse_yolo_txt("1.0 0.5 0.5 0.2 0.2\n")[0]["cls"] == 1


@pytest.mark.asyncio
async def test_region_id_uniqueness_and_class_shapes_return_400(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env,
        "id_shape_seg_ds",
        1,
        task_type="seg",
        classes=SEG_CLASSES,
    )

    # Legacy payloads with multiple missing ids remain valid and are preserved.
    legacy_polys = [
        {"cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9]]},
        {"cls": 2, "points": [[0.2, 0.2], [0.6, 0.2], [0.6, 0.6]]},
    ]
    legacy_brushes = [_brush(2, brush_id=None), _brush(3, brush_id=None)]
    r_legacy = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": legacy_polys, "brush_masks": legacy_brushes, "as_draft": True},
        cookies=maintainer,
    )
    assert r_legacy.status_code == 200, r_legacy.text
    assert r_legacy.json()["version"] == 1
    legacy_item = r_legacy.json()["item"]
    assert all("id" not in p for p in legacy_item["polygons"])
    assert all("id" not in b for b in legacy_item["brush_masks"])

    def poly_with_id(region_id: str) -> dict:
        return {**POLYGON_1[0], "id": region_id}

    bad_payloads = [
        # Duplicate polygon stable id.
        {"polygons": [poly_with_id("dup-poly"), poly_with_id("dup-poly")]},
        # Duplicate brush stable id.
        {
            "brush_masks": [
                _brush(2, brush_id="dup-brush"),
                _brush(3, brush_id="dup-brush"),
            ]
        },
        # Cross-type duplicate stable id.
        {
            "polygons": [poly_with_id("shared-id")],
            "brush_masks": [_brush(2, brush_id="shared-id")],
        },
        # Empty / malformed stable ids.
        {"polygons": [poly_with_id("")]},
        {"polygons": [poly_with_id("bad id")]},
        {"brush_masks": [_brush(2, brush_id="")]},
        {"brush_masks": [_brush(2, brush_id="bad/id")]},
        # Invalid class id shapes on polygons and brushes.
        {"polygons": [{**POLYGON_1[0], "cls": "1"}]},
        {"polygons": [{**POLYGON_1[0], "cls": 1.0}]},
        {"polygons": [{**POLYGON_1[0], "cls": -1}]},
        {"polygons": [{**POLYGON_1[0], "cls": True}]},
        {"polygons": [{**POLYGON_1[0], "cls": 256}]},
        {"brush_masks": [{**_brush(2), "cls": "2"}]},
        {"brush_masks": [{**_brush(2), "cls": 2.0}]},
        {"brush_masks": [{**_brush(2), "cls": -1}]},
        {"brush_masks": [{**_brush(2), "cls": True}]},
        {"brush_masks": [{**_brush(2), "cls": 256}]},
    ]
    for bad in bad_payloads:
        r_bad = await client.post(
            f"/api/datasets/items/{item_id}/annotations",
            json={"polygons": legacy_polys, **bad, "as_draft": True},
            cookies=maintainer,
        )
        assert r_bad.status_code == 400, (bad, r_bad.text)
        assert r_bad.json()["error"].startswith("invalid_annotation:")

    # Cross-type duplicate against a preserved existing brush also fails.
    r_brush = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={
            "polygons": legacy_polys,
            "brush_masks": [_brush(2, brush_id="persist-brush")],
            "as_draft": True,
        },
        cookies=maintainer,
    )
    assert r_brush.status_code == 200, r_brush.text
    assert r_brush.json()["version"] == 2
    r_cross_preserved = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": [poly_with_id("persist-brush")], "as_draft": True},
        cookies=maintainer,
    )
    assert r_cross_preserved.status_code == 400, r_cross_preserved.text
    assert r_cross_preserved.json()["error"].startswith("invalid_annotation:")

    # Bulk preannotation import goes through the same submit validation.
    r_pre = await client.post(
        "/api/datasets/id_shape_seg_ds/preannotations/import",
        json={
            "items": [
                {
                    "item_id": item_id,
                    "polygons": [poly_with_id("pre-dup")],
                    "brush_masks": [_brush(2, brush_id="pre-dup")],
                }
            ]
        },
        cookies=maintainer,
    )
    assert r_pre.status_code == 200, r_pre.text
    assert r_pre.json()["saved"] == 0
    assert r_pre.json()["errors"][0]["item_id"] == item_id
    assert r_pre.json()["errors"][0]["error"].startswith("invalid_annotation:")

    # YOLO boxes share the same strict class id parser.
    [box_item_id] = await seed_dataset_items(
        test_env,
        "id_shape_yolo_ds",
        1,
        task_type="yolo",
        classes=[
            {"id": 0, "name": "fish", "label": "鱼影"},
            {"id": 1, "name": "reef", "label": "礁石"},
        ],
    )
    for bad_cls in ("0", 0.0, -1, True, 256):
        r_box_bad = await client.post(
            f"/api/datasets/items/{box_item_id}/annotations",
            json={
                "boxes": [
                    {
                        "cls": bad_cls,
                        "cx": 0.5,
                        "cy": 0.5,
                        "w": 0.2,
                        "h": 0.2,
                    }
                ],
                "as_draft": True,
            },
            cookies=maintainer,
        )
        assert r_box_bad.status_code == 400, (bad_cls, r_box_bad.text)
        assert r_box_bad.json()["error"].startswith("invalid_annotation:")

    history = (
        await client.get(
            f"/api/datasets/items/{item_id}/annotations", cookies=maintainer
        )
    ).json()
    assert [e["version"] for e in history["history"]] == [2, 1]


# --------------------------------------------------------------------------- #
# Composite rasterization, preserve vs clear, serialization, invalid -> 400
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_brush_submit_composite_preserve_null_clear_and_invalid(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env,
        "brush_submit_ds",
        1,
        task_type="seg",
        classes=SEG_CLASSES,
    )

    before = (
        await client.get("/api/datasets/brush_submit_ds/items", cookies=maintainer)
    ).json()["items"][0]
    assert before["brush_masks"] == [] and before["brush_count"] == 0

    brush_a = _brush(
        2, painted={(32, 32)}, brush_id="brush-a", conf=0.87654
    )
    brush_b = _brush(3, painted={(32, 32), (33, 32)}, brush_id="brush-b")
    coords = [(32, 32), (33, 32), (20, 20), (0, 0)]
    polygon_v1 = [{**POLYGON_1[0], "id": "poly-v1"}]

    r1 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={
            "polygons": polygon_v1,
            "brush_masks": [brush_a, brush_b],
            "note": "v1 brushes",
            "as_draft": True,
        },
        cookies=maintainer,
    )
    assert r1.status_code == 200, r1.text
    body1 = r1.json()
    assert body1["version"] == 1
    item1 = body1["item"]
    assert item1["polygon_count"] == 1 and item1["box_count"] == 0
    assert item1["polygons"] == polygon_v1
    assert item1["brush_count"] == 2
    assert item1["brush_masks"][0]["id"] == "brush-a"
    assert item1["brush_masks"][0]["conf"] == 0.8765
    assert item1["brush_masks"][1]["id"] == "brush-b"
    assert item1["mask_token"]

    mask1 = await client.get(
        f"/api/datasets/file/{item1['mask_token']}", cookies=maintainer
    )
    assert mask1.status_code == 200
    # Later brush overrides earlier brush at center; zero brush pixels expose
    # the polygon underneath; outside everything remains background.
    assert _mask_pixels(mask1.content, coords) == {
        (32, 32): 3,
        (33, 32): 3,
        (20, 20): 1,
        (0, 0): 0,
    }

    listed = (
        await client.get("/api/datasets/brush_submit_ds/items", cookies=maintainer)
    ).json()["items"][0]
    assert listed["brush_count"] == 2
    assert listed["brush_masks"] == item1["brush_masks"]
    assert listed["polygons"] == polygon_v1

    # Omitted brush_masks preserves the existing brushes while the new polygon
    # is rasterized underneath them.
    r2 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": POLYGON_2, "note": "v2 preserve omitted", "as_draft": True},
        cookies=maintainer,
    )
    assert r2.status_code == 200, r2.text
    item2 = r2.json()["item"]
    assert r2.json()["version"] == 2
    assert item2["brush_count"] == 2
    assert item2["brush_masks"] == item1["brush_masks"]
    mask2 = await client.get(
        f"/api/datasets/file/{item2['mask_token']}", cookies=maintainer
    )
    assert _mask_pixels(mask2.content, coords) == {
        (32, 32): 3,
        (33, 32): 3,
        (20, 20): 2,
        (0, 0): 0,
    }

    # Explicit JSON null is the same as omitted: preserve.
    r3 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": POLYGON_2, "brush_masks": None, "note": "v3 preserve null", "as_draft": True},
        cookies=maintainer,
    )
    assert r3.status_code == 200, r3.text
    item3 = r3.json()["item"]
    assert r3.json()["version"] == 3
    assert item3["brush_count"] == 2
    assert item3["brush_masks"] == item1["brush_masks"]

    # Explicit [] clears all brushes; the mask is polygon-only again.
    r4 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": POLYGON_2, "brush_masks": [], "note": "v4 clear", "as_draft": True},
        cookies=maintainer,
    )
    assert r4.status_code == 200, r4.text
    item4 = r4.json()["item"]
    assert r4.json()["version"] == 4
    assert item4["brush_count"] == 0
    assert item4["brush_masks"] == []
    mask4 = await client.get(
        f"/api/datasets/file/{item4['mask_token']}", cookies=maintainer
    )
    assert _mask_pixels(mask4.content, coords) == {
        (32, 32): 2,
        (33, 32): 2,
        (20, 20): 2,
        (0, 0): 0,
    }

    history = (
        await client.get(
            f"/api/datasets/items/{item_id}/annotations", cookies=maintainer
        )
    ).json()
    assert history["item"]["brush_count"] == 0
    entries = history["history"]
    assert [e["version"] for e in entries] == [4, 3, 2, 1]
    assert [e["brush_count"] for e in entries] == [0, 2, 2, 2]
    assert all(
        e["box_count"] == 0 and e["polygon_count"] == 1
        for e in entries
    )

    # Malformed / oversized / class-invalid masks map to invalid_annotation 400
    # and never create a new version.
    bad_payloads = [
        {"brush_masks": [_brush(1, 32, 32)]},  # mismatch with item 64x64
        {"brush_masks": [_brush(9)]},  # unknown class id
        {
            "brush_masks": [
                {
                    "cls": 1,
                    "mask": {
                        "format": "rle",
                        "width": 64,
                        "height": 64,
                        "data": "!!!!",
                    },
                }
            ]
        },
        {"brush_masks": [_brush(1)] * (MAX_BRUSH_MASKS + 1)},
    ]
    for bad in bad_payloads:
        r_bad = await client.post(
            f"/api/datasets/items/{item_id}/annotations",
            json={"polygons": POLYGON_2, **bad},
            cookies=maintainer,
        )
        assert r_bad.status_code == 400, (bad, r_bad.text)
        assert r_bad.json()["error"].startswith("invalid_annotation:")

    async with test_env["app"].state.session_factory() as db:
        code, payload = await submit_annotation(
            db,
            test_env["settings"],
            item_id=item_id,
            actor=MAINTAINER_LOGIN,
            actor_tier="maintainer",
            polygons=POLYGON_2,
            brush_masks="",  # type: ignore[arg-type]
        )
        assert code == 400
        assert payload["error"] == "invalid_annotation: brush_masks must be a list"
        await db.rollback()

    after_bad = (
        await client.get(
            f"/api/datasets/items/{item_id}/annotations", cookies=maintainer
        )
    ).json()
    assert [e["version"] for e in after_bad["history"]] == [4, 3, 2, 1]


# --------------------------------------------------------------------------- #
# Rollback / audit / class-in-use
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_brush_rollback_audit_and_class_in_use(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env,
        "brush_rb_ds",
        1,
        task_type="seg",
        classes=SEG_CLASSES,
    )

    brush_v1 = _brush(2, painted={(32, 32)}, brush_id="keep-me", conf=0.7)
    r1 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": POLYGON_1, "brush_masks": [brush_v1], "as_draft": True},
        cookies=maintainer,
    )
    assert r1.status_code == 200, r1.text
    v1_item = r1.json()["item"]

    brush_v2 = _brush(3, painted={(10, 10)})
    r2 = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": [], "brush_masks": [brush_v2], "as_draft": True},
        cookies=maintainer,
    )
    assert r2.status_code == 200, r2.text

    r_rb = await client.post(
        f"/api/datasets/items/{item_id}/rollback",
        json={"version": 1},
        cookies=maintainer,
    )
    assert r_rb.status_code == 200, r_rb.text
    assert r_rb.json()["version"] == 3
    rb_item = r_rb.json()["item"]
    assert rb_item["brush_count"] == 1
    assert rb_item["brush_masks"] == v1_item["brush_masks"]

    rb_mask = await client.get(
        f"/api/datasets/file/{rb_item['mask_token']}", cookies=maintainer
    )
    assert rb_mask.status_code == 200
    assert _mask_pixels(rb_mask.content, [(32, 32), (20, 20), (0, 0)]) == {
        (32, 32): 2,
        (20, 20): 1,
        (0, 0): 0,
    }

    history = (
        await client.get(
            f"/api/datasets/items/{item_id}/annotations", cookies=maintainer
        )
    ).json()
    assert [e["version"] for e in history["history"]] == [3, 2, 1]
    assert [e["brush_count"] for e in history["history"]] == [1, 1, 1]
    assert history["history"][0]["source"] == "rollback"

    async with test_env["app"].state.session_factory() as db:
        logs = (
            (
                await db.execute(
                    select(AuditLog)
                    .where(AuditLog.category == "annotation")
                    .order_by(AuditLog.id.asc())
                )
            )
            .scalars()
            .all()
        )
    submit_logs = [log for log in logs if log.action == "submit_annotation"]
    assert submit_logs
    for log in submit_logs:
        assert "brush_count" in log.detail
        for legacy_key in (
            "source",
            "status",
            "box_count",
            "polygon_count",
            "model_hint",
            "force_overwrite",
        ):
            assert legacy_key in log.detail
    assert submit_logs[0].detail["brush_count"] == 1
    rollback_logs = [log for log in logs if log.action == "rollback_annotation"]
    assert len(rollback_logs) == 1
    assert rollback_logs[0].detail == {
        "from_version": 1,
        "new_version": 3,
        "brush_count": 1,
    }

    # Class 2 is referenced only by a brush mask (the polygon is class 1).
    r_remove = await client.patch(
        "/api/datasets/brush_rb_ds/classes",
        json={"classes": [SEG_CLASSES[0], SEG_CLASSES[2]]},
        cookies=maintainer,
    )
    assert r_remove.status_code == 409, r_remove.text
    assert r_remove.json()["error"] == "class_in_use"
    assert r_remove.json()["class_ids"] == [2]


# --------------------------------------------------------------------------- #
# Exports: masks include brushes; polygon-only formats exclude them
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_brush_exports_masks_include_brush_and_polygon_formats_do_not(test_env):
    client = test_env["client"]
    settings = test_env["settings"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env,
        "brush_export_ds",
        1,
        task_type="seg",
        classes=SEG_CLASSES,
    )
    img_path = settings.datasets_dir / "brush_export_ds" / "images" / "train" / "0.png"
    img_path.parent.mkdir(parents=True, exist_ok=True)
    img_path.write_bytes(_png_bytes((64, 64)))

    r_submit = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={
            "polygons": POLYGON_1,
            "brush_masks": [_brush(2, painted={(32, 32), (10, 10)})],
            "auto_approve": True,
        },
        cookies=maintainer,
    )
    assert r_submit.status_code == 200, r_submit.text
    assert r_submit.json()["item"]["brush_count"] == 1
    assert r_submit.json()["item"]["status"] == "approved"

    def _assert_composite_mask(content: bytes) -> None:
        assert _mask_pixels(content, [(32, 32), (10, 10), (20, 20), (0, 0)]) == {
            (32, 32): 2,
            (10, 10): 2,
            (20, 20): 1,
            (0, 0): 0,
        }

    # Standard release archive uses the saved composite mask.
    r_rel = await client.post(
        "/api/datasets/brush_export_ds/releases",
        json={"version_tag": "v1", "export_format": "standard"},
        cookies=maintainer,
    )
    assert r_rel.status_code == 201, r_rel.text
    zips = sorted((settings.datasets_dir / "archives").glob("brush_export_ds-v1-*.zip"))
    assert len(zips) == 1
    with zipfile.ZipFile(zips[0], "r") as zf:
        names = set(zf.namelist())
        assert "masks/train/0.png" in names
        assert "images/train/0.png" in names
        _assert_composite_mask(zf.read("masks/train/0.png"))

    # labels_only includes the composite mask and polygon-only YOLO-seg labels.
    r_lo = await client.get(
        "/api/datasets/brush_export_ds/export",
        params={"format": "labels_only", "statuses": "approved"},
        cookies=maintainer,
    )
    assert r_lo.status_code == 200, r_lo.text
    with zipfile.ZipFile(io.BytesIO(r_lo.content), "r") as zf:
        names = set(zf.namelist())
        assert "masks/train/0.png" in names
        assert "images/train/0.png" not in names
        _assert_composite_mask(zf.read("masks/train/0.png"))
        labels = zf.read("labels/train/0.txt").decode("utf-8")
        assert labels.strip()
        assert {line.split()[0] for line in labels.strip().splitlines()} == {"1"}

    # yolo_txt stays polygon-only (no PNG masks, no brush-only class in labels).
    r_yt = await client.get(
        "/api/datasets/brush_export_ds/export",
        params={"format": "yolo_txt", "statuses": "approved"},
        cookies=maintainer,
    )
    assert r_yt.status_code == 200, r_yt.text
    with zipfile.ZipFile(io.BytesIO(r_yt.content), "r") as zf:
        names = set(zf.namelist())
        assert not any(n.startswith("masks/") for n in names)
        labels = zf.read("labels/train/0.txt").decode("utf-8")
        assert {line.split()[0] for line in labels.strip().splitlines()} == {"1"}

    # COCO stays polygon-only as well.
    r_coco = await client.get(
        "/api/datasets/brush_export_ds/export",
        params={"format": "coco_json", "statuses": "approved"},
        cookies=maintainer,
    )
    assert r_coco.status_code == 200, r_coco.text
    with zipfile.ZipFile(io.BytesIO(r_coco.content), "r") as zf:
        names = set(zf.namelist())
        assert not any(n.startswith("masks/") for n in names)
        coco = json.loads(zf.read("annotations/instances_train.json").decode("utf-8"))
        assert len(coco["annotations"]) == 1
        assert coco["annotations"][0]["category_id"] == 1


# --------------------------------------------------------------------------- #
# MCP submit surface
# --------------------------------------------------------------------------- #
@pytest.mark.asyncio
async def test_mcp_labeling_submit_accepts_brush_masks(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env,
        "brush_mcp_ds",
        1,
        task_type="seg",
        classes=SEG_CLASSES,
    )
    token_resp = await client.post(
        "/api/mcp/tokens",
        json={"label": "brush MCP", "allow_annotate": True},
        cookies=maintainer,
    )
    assert token_resp.status_code in (200, 201), token_resp.text
    token = token_resp.json()["token"]["token"]

    async def _call(name: str, arguments: dict) -> dict:
        resp = await client.post(
            "/mcp",
            headers={"Authorization": f"Bearer {token}"},
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            },
        )
        assert resp.status_code == 200, resp.text
        result = resp.json()["result"]
        return json.loads(result["content"][0]["text"])

    lock_data = await _call(
        "labeling_lock", {"action": "claim", "item_ids": [item_id]}
    )
    assert lock_data["ok"] is True

    submit_data = await _call(
        "labeling_submit",
        {
            "submissions": [
                {
                    "item_id": item_id,
                    "base_version": 0,
                    "polygons": POLYGON_1,
                    "brush_masks": [_brush(2, painted={(32, 32)})],
                }
            ]
        },
    )
    assert submit_data["submitted"] == 1
    mcp_item = submit_data["results"][0]["item"]
    assert mcp_item["brush_count"] == 1
    assert mcp_item["mask_token"]

    # Non-list brush_masks on the MCP boundary is rejected before submit.
    bad_data = await _call(
        "labeling_submit",
        {
            "submissions": [
                {"item_id": item_id, "brush_masks": "not-a-list"},
            ]
        },
    )
    assert bad_data["submitted"] == 0
    assert bad_data["results"][0]["error"] == "invalid_brush_masks"


# --------------------------------------------------------------------------- #
# Additional security / regression coverage
# --------------------------------------------------------------------------- #
def test_rasterize_rejects_oversized_canvas_before_allocating(tmp_path: Path):
    out = tmp_path / "mask.png"
    # width=0 is clamped to 1; a huge height must still be rejected as a bomb.
    with pytest.raises(ValueError, match="max"):
        rasterize_polygons_to_mask(0, MAX_IMAGE_PIXELS + 1, [], out)
    with pytest.raises(ValueError, match="max"):
        rasterize_polygons_to_mask(MAX_IMAGE_PIXELS + 1, 0, [], out)
    assert not out.exists()


def _uniform_brush(cls: int, width: int, height: int) -> dict:
    return {
        "cls": cls,
        "mask": {
            "format": "rle",
            "width": width,
            "height": height,
            "data": encode_rle_runs([width * height]),
        },
    }


def test_brush_aggregate_limits_across_masks():
    # Aggregate pixel budget (100M): three 40M masks exceed it even though each
    # individual mask is within MAX_BRUSH_PIXELS_PER_MASK.
    px_masks = [_uniform_brush(1, 8000, 5000) for _ in range(3)]
    with pytest.raises(ValueError, match="cover too many pixels"):
        validate_brush_masks(
            px_masks, {1}, item_width=8000, item_height=5000
        )

    # Aggregate run budget (500k): six 100k-run masks exceed it.
    runs = [1] * 100_000
    run_data = encode_rle_runs(runs)
    mask = {
        "format": "rle",
        "width": 400,
        "height": 250,  # 100000 pixels == sum(runs)
        "data": run_data,
    }
    run_masks = [{"cls": 1, "mask": dict(mask)} for _ in range(6)]
    with pytest.raises(ValueError, match="too many total brush mask runs"):
        validate_brush_masks(
            run_masks, {1}, item_width=400, item_height=250
        )


def test_brush_aggregate_encoded_bytes_limit(monkeypatch, tmp_path: Path):
    mask = _uniform_brush(1, 64, 64)
    raw_size = len(base64.b64decode(mask["mask"]["data"]))
    assert raw_size == 2
    monkeypatch.setattr(imaging_module, "MAX_TOTAL_BRUSH_ENCODED_BYTES", raw_size)

    with pytest.raises(ValueError, match="brush mask data too large"):
        validate_brush_masks([mask, mask], {1}, item_width=64, item_height=64)
    with pytest.raises(ValueError, match="brush mask data too large"):
        rasterize_polygons_to_mask(
            64, 64, [], tmp_path / "encoded_limit.png", [mask, mask]
        )
    assert not (tmp_path / "encoded_limit.png").exists()


@pytest.mark.asyncio
async def test_submit_rejects_aggregate_encoded_bytes_limit(test_env, monkeypatch):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env, "agg_encoded_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    mask = _brush(1, 64, 64)
    raw_size = len(base64.b64decode(mask["mask"]["data"]))
    assert raw_size == 2
    monkeypatch.setattr(imaging_module, "MAX_TOTAL_BRUSH_ENCODED_BYTES", raw_size)

    res = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": [], "brush_masks": [mask, mask]},
        cookies=maintainer,
    )
    assert res.status_code == 400, res.text
    assert res.json()["error"].startswith("invalid_annotation:")
    assert "brush mask data too large" in res.json()["error"]


def test_rasterize_rejects_brush_limits_before_allocating(tmp_path: Path, monkeypatch):
    out = tmp_path / "mask.png"
    oversized = {
        "cls": 1,
        "mask": {
            "format": "rle",
            "width": 7000,
            "height": 7000,
            "data": encode_rle_runs([7000 * 7000]),
        },
    }
    too_many = [_uniform_brush(1, 2, 2) for _ in range(MAX_BRUSH_MASKS + 1)]
    aggregate_pixels = [_uniform_brush(1, 8000, 5000) for _ in range(3)]
    bad_rle = {
        "cls": 1,
        "mask": {
            "format": "rle",
            "width": 6000,
            "height": 6000,
            "data": "!!!!",
        },
    }

    def _no_alloc(*args, **kwargs):
        raise AssertionError("allocation happened before brush validation")

    monkeypatch.setattr(imaging_module.Image, "new", _no_alloc)
    monkeypatch.setattr(imaging_module, "bytearray", _no_alloc, raising=False)

    with pytest.raises(ValueError, match="max"):
        rasterize_polygons_to_mask(64, 64, [], out, [oversized])

    with pytest.raises(ValueError, match="too many brush masks"):
        rasterize_polygons_to_mask(64, 64, [], out, too_many)

    with pytest.raises(ValueError, match="cover too many pixels"):
        rasterize_polygons_to_mask(64, 64, [], out, aggregate_pixels)

    with pytest.raises(ValueError):
        rasterize_polygons_to_mask(64, 64, [], out, [bad_rle])
    assert not out.exists()


@pytest.mark.asyncio
async def test_yolo_rejects_brush_masks(test_env):
    client = test_env["client"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env,
        "yolo_no_brush_ds",
        1,
        task_type="yolo",
        classes=[{"id": 0, "name": "fish", "label": "鱼影"}],
    )
    box = {"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}
    res = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"boxes": [box], "brush_masks": [_brush(0, 64, 64)]},
        cookies=maintainer,
    )
    assert res.status_code == 400, res.text
    body = res.json()
    assert body["error"].startswith("invalid_annotation:")
    assert "brush_masks are only supported" in body["error"]

    # Empty brush_masks stays compatible with existing YOLO payloads.
    ok = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"boxes": [box], "brush_masks": [], "as_draft": True},
        cookies=maintainer,
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["item"]["brush_count"] == 0


def _csv_rows(zf: zipfile.ZipFile) -> list[list[str]]:
    return list(csv.reader(io.StringIO(zf.read("summary.csv").decode("utf-8"))))


@pytest.mark.asyncio
async def test_brush_only_submit_review_and_export_chain(test_env):
    client = test_env["client"]
    settings = test_env["settings"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [item_id] = await seed_dataset_items(
        test_env,
        "brush_chain_ds",
        1,
        task_type="seg",
        classes=SEG_CLASSES,
    )
    img_path = settings.datasets_dir / "brush_chain_ds" / "images" / "train" / "0.png"
    img_path.parent.mkdir(parents=True, exist_ok=True)
    img_path.write_bytes(_png_bytes((64, 64)))

    brush = _brush(2, painted={(32, 32), (33, 32)})
    r_submit = await client.post(
        f"/api/datasets/items/{item_id}/annotations",
        json={"polygons": [], "brush_masks": [brush], "note": "brush only"},
        cookies=maintainer,
    )
    assert r_submit.status_code == 200, r_submit.text
    submitted = r_submit.json()
    assert submitted["version"] == 1
    assert submitted["item"]["status"] == "in_review"
    assert submitted["item"]["polygon_count"] == 0
    assert submitted["item"]["brush_count"] == 1
    mask_token = submitted["item"]["mask_token"]
    assert mask_token

    r_review = await client.post(
        f"/api/datasets/items/{item_id}/review",
        json={
            "decision": "approved",
            "expected_status": "in_review",
            "base_version": 1,
        },
        cookies=maintainer,
    )
    assert r_review.status_code == 200, r_review.text
    assert r_review.json()["item"]["status"] == "approved"

    # Standard archive carries the composite brush-only mask and counts the
    # brush mask in summary.csv annotation_count.
    r_std = await client.get(
        "/api/datasets/brush_chain_ds/export",
        params={"format": "standard", "statuses": "approved"},
        cookies=maintainer,
    )
    assert r_std.status_code == 200, r_std.text
    with zipfile.ZipFile(io.BytesIO(r_std.content), "r") as zf:
        assert "masks/train/0.png" in zf.namelist()
        rows = _csv_rows(zf)
        assert len(rows) == 2
        assert rows[1][7] == "1"
        assert _mask_pixels(zf.read("masks/train/0.png"), [(32, 32), (10, 10)]) == {
            (32, 32): 2,
            (10, 10): 0,
        }

    # Polygon-only formats skip brush masks but disclose the count + reason in
    # manifest.json and still report them in summary.csv annotation_count.
    for fmt in ("yolo_txt", "coco_json"):
        r_fmt = await client.get(
            "/api/datasets/brush_chain_ds/export",
            params={"format": fmt, "statuses": "approved"},
            cookies=maintainer,
        )
        assert r_fmt.status_code == 200, (fmt, r_fmt.text)
        with zipfile.ZipFile(io.BytesIO(r_fmt.content), "r") as zf:
            names = set(zf.namelist())
            assert not any(n.startswith("masks/") for n in names)
            rows = _csv_rows(zf)
            assert rows[1][7] == "1"
            manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
            assert manifest["skipped_brush_masks_count"] == 1
            assert "brush" in manifest["skipped_brush_masks_reason"].lower()
            if fmt == "coco_json":
                coco = json.loads(
                    zf.read("annotations/instances_train.json").decode("utf-8")
                )
                assert coco["annotations"] == []


@pytest.mark.asyncio
async def test_zero_item_dimensions_use_brush_or_default_fallback(test_env):
    client = test_env["client"]
    settings = test_env["settings"]
    maintainer = cookies_for(test_env, MAINTAINER_LOGIN, "maintainer")
    [brush_item_id] = await seed_dataset_items(
        test_env, "zero_dim_brush_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    [poly_item_id] = await seed_dataset_items(
        test_env, "zero_dim_poly_ds", 1, task_type="seg", classes=SEG_CLASSES
    )
    async with test_env["app"].state.session_factory() as db:
        for item_id in (brush_item_id, poly_item_id):
            item = await db.get(DatasetItem, item_id)
            assert item is not None
            item.width = 0
            item.height = 0
        await db.commit()
    for ds_id in ("zero_dim_brush_ds", "zero_dim_poly_ds"):
        p = settings.datasets_dir / ds_id / "images" / "train" / "0.png"
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(_png_bytes((64, 64)))

    # Brush dimensions are authoritative when item dims are zero.
    r_brush = await client.post(
        f"/api/datasets/items/{brush_item_id}/annotations",
        json={"polygons": [], "brush_masks": [_brush(2)], "auto_approve": True},
        cookies=maintainer,
    )
    assert r_brush.status_code == 200, r_brush.text
    brush_mask = await client.get(
        f"/api/datasets/file/{r_brush.json()['item']['mask_token']}",
        cookies=maintainer,
    )
    assert brush_mask.status_code == 200
    with Image.open(io.BytesIO(brush_mask.content)) as img:
        assert img.size == (64, 64)

    # Polygon-only segmentation falls back to the same 1280x720 canvas used by
    # mutations._seg_raster_dimensions.
    r_poly = await client.post(
        f"/api/datasets/items/{poly_item_id}/annotations",
        json={"polygons": POLYGON_1, "auto_approve": True},
        cookies=maintainer,
    )
    assert r_poly.status_code == 200, r_poly.text
    poly_mask = await client.get(
        f"/api/datasets/file/{r_poly.json()['item']['mask_token']}",
        cookies=maintainer,
    )
    assert poly_mask.status_code == 200
    with Image.open(io.BytesIO(poly_mask.content)) as img:
        assert img.size == (1280, 720)

    # Export summary uses the same resolved dimensions.
    r_std_brush = await client.get(
        "/api/datasets/zero_dim_brush_ds/export",
        params={"format": "standard", "statuses": "approved"},
        cookies=maintainer,
    )
    assert r_std_brush.status_code == 200, r_std_brush.text
    with zipfile.ZipFile(io.BytesIO(r_std_brush.content), "r") as zf:
        row = _csv_rows(zf)[1]
        assert (row[4], row[5]) == ("64", "64")
    r_std_poly = await client.get(
        "/api/datasets/zero_dim_poly_ds/export",
        params={"format": "standard", "statuses": "approved"},
        cookies=maintainer,
    )
    assert r_std_poly.status_code == 200, r_std_poly.text
    with zipfile.ZipFile(io.BytesIO(r_std_poly.content), "r") as zf:
        row = _csv_rows(zf)[1]
        assert (row[4], row[5]) == ("1280", "720")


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


# --------------------------------------------------------------------------- #
# Negative dimensions, commit-failure mask cleanup, schema-race revalidation
# --------------------------------------------------------------------------- #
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
                brush_masks=[_brush(1, painted={(32, 32)})],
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
