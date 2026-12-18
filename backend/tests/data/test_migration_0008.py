"""0008 brush_masks migration round-trips with pre-existing rows (SQLite + PG)."""

from __future__ import annotations

import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import uuid

import asyncpg
import pytest
from sqlalchemy.engine import make_url

BACKEND_DIR = Path(__file__).resolve().parents[2]
PREVIOUS_REVISION = "0007_identity_unique_github_id"
HEAD_REVISION = "0008_annotation_brush_masks"
PG_URL = os.environ.get("TEST_DATABASE_URL", "").strip()


def _run_alembic(database_url: str, *args: str) -> None:
    env = dict(os.environ)
    env["MP_DATABASE_URL"] = database_url
    proc = subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=str(BACKEND_DIR),
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
    )
    assert proc.returncode == 0, (
        f"alembic {' '.join(args)} failed:\n{proc.stdout}\n{proc.stderr}"
    )


def _json_literal(value: str, dialect: str) -> str:
    escaped = value.replace("'", "''")
    if dialect == "postgresql":
        return f"CAST('{escaped}' AS JSONB)"
    return f"'{escaped}'"


def _seed_legacy_dataset_statements(dialect: str) -> list[str]:
    classes = json.dumps(
        [{"id": 1, "name": "water", "label": "water"}], ensure_ascii=False
    )
    ratios = json.dumps({"train": 0.8, "val": 0.15, "test": 0.05})
    boxes = json.dumps([{"cls": 1, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}])
    polygons = json.dumps(
        [{"cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]]}]
    )
    return [
        (
            "INSERT INTO datasets "
            "(id, name, description, task_type, classes, default_split_ratios, "
            " created_by, created_at, updated_at, classes_version) "
            f"VALUES ('mig0008_existing', 'Existing', '', 'seg', "
            f"{_json_literal(classes, dialect)}, {_json_literal(ratios, dialect)}, "
            "'legacy', '2026-01-01 00:00:00', '2026-01-01 00:00:00', 1)"
        ),
        (
            "INSERT INTO dataset_items "
            "(id, dataset_id, sample_id, token, filename, rel_image_path, sha256, "
            " width, height, split, status, lock_owner, lock_expires_at, "
            " current_annotation_id, review_note, reviewed_by, reviewed_at, "
            " created_at, updated_at, lock_session_id, annotation_version) "
            "VALUES (1, 'mig0008_existing', NULL, 'legacy-token-0008', "
            "'legacy.png', 'mig0008_existing/images/train/legacy.png', '', "
            "64, 64, 'train', 'in_review', '', NULL, NULL, '', '', NULL, "
            "'2026-01-01 00:00:00', '2026-01-01 00:00:00', '', 1)"
        ),
        (
            "INSERT INTO annotations "
            "(id, item_id, version, source, model_hint, confidence, author, "
            " boxes, polygons, mask_rel_path, note, created_at, mask_token) "
            "VALUES (1, 1, 1, 'human', '', NULL, 'legacy', "
            f"{_json_literal(boxes, dialect)}, {_json_literal(polygons, dialect)}, "
            "'', 'legacy note', '2026-01-01 00:00:00', 'legacytok')"
        ),
    ]


def _decode_json_value(value):
    if isinstance(value, memoryview):
        value = value.tobytes()
    if isinstance(value, (bytes, bytearray)):
        value = value.decode("utf-8")
    if isinstance(value, str):
        return json.loads(value)
    return value


def _assert_legacy_rows(scalar, row) -> None:
    boxes, polygons, note, author = row(
        "SELECT boxes, polygons, note, author FROM annotations WHERE id = 1"
    )
    assert _decode_json_value(boxes) == [
        {"cls": 1, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}
    ]
    assert _decode_json_value(polygons) == [
        {"cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]]}
    ]
    assert note == "legacy note"
    assert author == "legacy"
    assert scalar("SELECT COUNT(*) FROM datasets") == 1
    assert scalar("SELECT COUNT(*) FROM dataset_items") == 1


def test_migration_0008_sqlite_upgrade_downgrade_with_existing_data(tmp_path: Path):
    db_path = tmp_path / "mig0008.db"
    url = f"sqlite+aiosqlite:///{db_path}"
    _run_alembic(url, "upgrade", PREVIOUS_REVISION)

    con = sqlite3.connect(db_path)
    try:
        for stmt in _seed_legacy_dataset_statements("sqlite"):
            con.execute(stmt)
        con.commit()

        # Upgrade must backfill existing annotations with a non-null [].
        _run_alembic(url, "upgrade", HEAD_REVISION)
        columns = {
            row[1]: row for row in con.execute("PRAGMA table_info(annotations)")
        }
        assert "brush_masks" in columns
        assert columns["brush_masks"][3] == 1  # NOT NULL
        assert "[]" in str(columns["brush_masks"][4])  # server default
        assert _decode_json_value(
            con.execute(
                "SELECT brush_masks FROM annotations WHERE id = 1"
            ).fetchone()[0]
        ) == []

        # New 0008-era rows may carry masks; deleting the column on downgrade
        # must keep all legacy columns/rows intact.
        boxes = json.dumps([{"cls": 1, "cx": 0.4, "cy": 0.4, "w": 0.2, "h": 0.2}])
        brush = json.dumps(
            [{"cls": 1, "mask": {"format": "rle", "width": 2, "height": 2, "data": "4"}}]
        )
        con.execute(
            "INSERT INTO annotations "
            "(id, item_id, version, source, model_hint, confidence, author, "
            " boxes, polygons, brush_masks, mask_rel_path, note, created_at, mask_token) "
            "VALUES (2, 1, 2, 'human', '', NULL, 'maintainer', ?, ?, ?, '', "
            "'brush note', '2026-01-02 00:00:00', 'brushtok')",
            (boxes, "[]", brush),
        )
        con.commit()

        _run_alembic(url, "downgrade", PREVIOUS_REVISION)
        columns = {
            row[1]: row for row in con.execute("PRAGMA table_info(annotations)")
        }
        assert "brush_masks" not in columns
        _assert_legacy_rows(
            lambda sql: con.execute(sql).fetchone()[0],
            lambda sql: con.execute(sql).fetchone(),
        )
        assert con.execute("SELECT COUNT(*) FROM annotations").fetchone()[0] == 2
        assert con.execute(
            "SELECT boxes, note FROM annotations WHERE id = 2"
        ).fetchone() == (boxes, "brush note")

        # Re-upgrade backfills both surviving rows again.
        _run_alembic(url, "upgrade", HEAD_REVISION)
        rows = con.execute(
            "SELECT id, brush_masks FROM annotations ORDER BY id"
        ).fetchall()
        assert [(row[0], _decode_json_value(row[1])) for row in rows] == [
            (1, []),
            (2, []),
        ]
    finally:
        con.close()


@pytest.mark.asyncio
async def test_migration_0008_postgresql_upgrade_downgrade_with_existing_data():
    if not PG_URL.lower().startswith("postgresql"):
        pytest.skip("TEST_DATABASE_URL not set to a PostgreSQL database")
    url = make_url(PG_URL)
    admin = await asyncpg.connect(
        user=url.username,
        password=url.password,
        host=url.host,
        port=url.port or 5432,
        database="postgres",
    )
    temp_db = f"mp_mig0008_{uuid.uuid4().hex[:10]}"
    temp_url = url.set(database=temp_db).render_as_string(hide_password=False)
    conn: asyncpg.Connection | None = None
    try:
        await admin.execute(f'CREATE DATABASE "{temp_db}"')
        _run_alembic(temp_url, "upgrade", PREVIOUS_REVISION)
        conn = await asyncpg.connect(
            user=url.username,
            password=url.password,
            host=url.host,
            port=url.port or 5432,
            database=temp_db,
        )
        for stmt in _seed_legacy_dataset_statements("postgresql"):
            await conn.execute(stmt)

        _run_alembic(temp_url, "upgrade", HEAD_REVISION)
        col = await conn.fetchrow(
            "SELECT is_nullable, column_default FROM information_schema.columns "
            "WHERE table_name = 'annotations' AND column_name = 'brush_masks'"
        )
        assert col is not None
        assert col["is_nullable"] == "NO"
        assert "[]" in str(col["column_default"])
        legacy_brush = await conn.fetchval(
            "SELECT brush_masks FROM annotations WHERE id = 1"
        )
        assert _decode_json_value(legacy_brush) == []

        boxes = json.dumps([{"cls": 1, "cx": 0.4, "cy": 0.4, "w": 0.2, "h": 0.2}])
        brush = json.dumps(
            [{"cls": 1, "mask": {"format": "rle", "width": 2, "height": 2, "data": "4"}}]
        )
        await conn.execute(
            "INSERT INTO annotations "
            "(id, item_id, version, source, model_hint, confidence, author, "
            " boxes, polygons, brush_masks, mask_rel_path, note, created_at, mask_token) "
            "VALUES (2, 1, 2, 'human', '', NULL, 'maintainer', "
            f"{_json_literal(boxes, 'postgresql')}, "
            f"{_json_literal('[]', 'postgresql')}, "
            f"{_json_literal(brush, 'postgresql')}, '', 'brush note', "
            "'2026-01-02 00:00:00', 'brushtok')"
        )

        _run_alembic(temp_url, "downgrade", PREVIOUS_REVISION)
        remaining = await conn.fetchval(
            "SELECT COUNT(*) FROM information_schema.columns "
            "WHERE table_name = 'annotations' AND column_name = 'brush_masks'"
        )
        assert remaining == 0
        rows = await conn.fetch(
            "SELECT boxes, polygons, note, author FROM annotations WHERE id = 1"
        )
        assert len(rows) == 1
        row = rows[0]
        assert _decode_json_value(row["boxes"]) == [
            {"cls": 1, "cx": 0.5, "cy": 0.5, "w": 0.2, "h": 0.2}
        ]
        assert _decode_json_value(row["polygons"]) == [
            {"cls": 1, "points": [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]]}
        ]
        assert row["note"] == "legacy note"
        assert row["author"] == "legacy"
        assert await conn.fetchval("SELECT COUNT(*) FROM annotations") == 2
        row2 = await conn.fetchrow(
            "SELECT boxes, note FROM annotations WHERE id = 2"
        )
        assert _decode_json_value(row2["boxes"]) == json.loads(boxes)
        assert row2["note"] == "brush note"

        _run_alembic(temp_url, "upgrade", HEAD_REVISION)
        backfilled = await conn.fetch(
            "SELECT id, brush_masks FROM annotations ORDER BY id"
        )
        assert [(r["id"], _decode_json_value(r["brush_masks"])) for r in backfilled] == [
            (1, []),
            (2, []),
        ]
    finally:
        if conn is not None:
            await conn.close()
        try:
            await admin.execute(f'DROP DATABASE IF EXISTS "{temp_db}" WITH (FORCE)')
        finally:
            await admin.close()
