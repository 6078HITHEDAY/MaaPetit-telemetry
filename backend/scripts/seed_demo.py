"""Dev-only demo seed script for inspecting frontend rendering against real API data."""

from __future__ import annotations

import argparse
import asyncio
import io
import json
from pathlib import Path
import zipfile

from PIL import Image, ImageDraw

from app.core.config import FeedbackConfig, Settings
from app.db.base import Base
from app.db.session import create_engine_and_sessionmaker
from app.services.auth_service import mutate_roster
from app.services.dataset_service import (
    create_dataset,
    promote_samples_to_dataset,
    submit_annotation,
    sync_samples_dir,
)
from app.services.github_service import GitHubService
from app.services.telemetry_service import ingest_telemetry_dir


def _make_scene_png(bg: tuple[int, int, int], accent: tuple[int, int, int], label: str) -> bytes:
    img = Image.new("RGB", (640, 360), bg)
    draw = ImageDraw.Draw(img)
    draw.rectangle([160, 90, 480, 270], outline=accent, width=4)
    draw.ellipse([260, 130, 380, 230], fill=accent)
    draw.text((20, 20), label, fill=(255, 255, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


async def seed_demo(demo_dir: Path) -> Path:
    telemetry_dir = demo_dir / "telemetry"
    samples_dir = demo_dir / "samples"
    bundles_dir = demo_dir / "bundles"
    datasets_dir = demo_dir / "datasets"
    data_dir = demo_dir / "state"
    for d in (telemetry_dir, samples_dir, bundles_dir, datasets_dir, data_dir):
        d.mkdir(parents=True, exist_ok=True)

    # Telemetry JSONL across 5 days + 2 official releases
    events = []
    for day_offset, day_str in enumerate(["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14"]):
        for i in range(12):
            ver = "0.2.6-beta.5" if day_offset >= 2 or i % 2 == 0 else "0.2.6-beta.4"
            act = ["maapetit.coastal_fishing", "maapetit.tree_chopping", "maapetit.inland_lake_fishing", "maapetit.auto_cook"][i % 4]
            outcome = "completed" if i % 5 != 0 else ("failed" if i % 2 == 0 else "exception")
            events.append({
                "ts": f"{day_str}T10:{i:02d}:00Z",
                "kind": "task_summary",
                "version": ver,
                "client": f"dev-client-{i % 4}",
                "data": {
                    "action": act,
                    "outcome": outcome,
                    "duration_s": 90 + i * 15,
                    "metrics": {
                        "mode": "coastal" if "coastal" in act else ("inland_lake" if "inland" in act else ""),
                        "casts": 18,
                        "catches": 12 if outcome == "completed" else 4,
                        "gold_catches": 2,
                        "route_style": "line",
                        "line_detector": "ai" if i % 2 == 0 else "cv",
                        "seg_backend": "dml" if i % 2 == 0 else "cv",
                        "trees_chopped": 14 if i % 2 == 0 else 8,
                        "observe_ms_p50": 18.4 if i % 2 == 0 else 9.1,
                        "stop_reason": "route_end" if outcome == "completed" else "line_lost",
                    },
                },
            })
        events.append({
            "ts": f"{day_str}T12:00:00Z",
            "kind": "env_profile",
            "version": "0.2.6-beta.5",
            "client": f"dev-client-{day_offset}",
            "data": {
                "os": "windows",
                "os_major": "win11" if day_offset % 2 == 0 else "win10",
                "cpu_cores": 16,
                "ort_provider": "dml" if day_offset % 2 == 0 else "cpu",
                "aspect": "16:9",
                "frame_wh": [1920, 1080],
                "gfx": {"preset": "3"},
                "capture_ms_p50": 11.2,
                "capture_ms_p95": 19.6,
                "ocr_ms_p50": 24.5,
            },
        })
    (telemetry_dir / "20261214.jsonl").write_text("\n".join(json.dumps(e) for e in events), encoding="utf-8")

    # Samples (including 1 exact duplicate)
    sdir = samples_dir / "startup_ocean" / "day_bright"
    sdir.mkdir(parents=True, exist_ok=True)
    img1 = _make_scene_png((24, 92, 148), (242, 184, 75), "coastal_01")
    img2 = _make_scene_png((34, 110, 82), (220, 96, 68), "coastal_02")
    img3 = _make_scene_png((20, 44, 88), (96, 178, 250), "night_03")
    (sdir / "20261214-070730_v0.2.6-beta.5_fb307f27c3dd_111111111111.png").write_bytes(img1)
    (sdir / "20261214-070731_v0.2.6-beta.5_fb307f27c3dd_222222222222.png").write_bytes(img1)
    (sdir / "20261214-070735_v0.2.6-beta.5_fb307f27c3dd_333333333333.png").write_bytes(img2)
    (sdir / "20261214-070740_v0.2.6-beta.5_fb307f27c3dd_444444444444.png").write_bytes(img3)

    # Failure bundle
    bpath = bundles_dir / (("a" * 64) + ".zip")
    with zipfile.ZipFile(bpath, "w") as zf:
        zf.writestr("logs/diagnostic.log", "2026-12-14 ERROR CoastalFishing timeout at frame 128")
        zf.writestr("frames/last.png", img1)

    # Mock feedback
    fb_mock = demo_dir / "fb_mock.json"
    fb_mock.write_text(
        json.dumps({
            "items": [
                {
                    "ticket_id": "FB-20261214-ABCD",
                    "category": "bug",
                    "module": "fishing",
                    "title": "海岸钓鱼夜间识别偏慢",
                    "description": "夜间蓝光时段偶尔触发超时取消。",
                    "contact": "dev@example.com",
                    "status": "pending",
                    "priority": "normal",
                    "source": "client",
                    "attachments": [],
                    "followups": [],
                }
            ]
        }),
        encoding="utf-8",
    )

    db_path = demo_dir / "demo.db"
    settings = Settings(
        database_url=f"sqlite+aiosqlite:///{db_path}",
        owner_logins=["architect9331"],
        telemetry_dir=telemetry_dir,
        samples_dir=samples_dir,
        bundles_dir=bundles_dir,
        datasets_dir=datasets_dir,
        data_dir=data_dir,
        feedback=FeedbackConfig(mock_file=str(fb_mock)),
        enable_network_sync=False,
    )

    engine, session_factory = create_engine_and_sessionmaker(settings.database_url)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async with session_factory() as db:
        await GitHubService(settings).seed_official_releases(db)
        await mutate_roster(db, settings, actor="architect9331", action="set_tier", login="alice_maint", tier="maintainer", note="Visual dataset lead")
        await mutate_roster(db, settings, actor="architect9331", action="set_tier", login="bob_core", tier="core", note="Core dev")
        await mutate_roster(db, settings, actor="architect9331", action="set_tier", login="carol_contrib", tier="contributor", note="Contributor")
        await ingest_telemetry_dir(db, settings)
        await sync_samples_dir(db, settings)

        # Create YOLO & Seg datasets with pre-annotations
        await create_dataset(
            db,
            dataset_id="fish_det_v1",
            name="鱼影目标检测",
            task_type="yolo",
            classes=[{"id": 0, "name": "fish", "label": "鱼影", "color": [0, 113, 227, 200]}],
            actor="architect9331",
            actor_tier="owner",
        )
        await create_dataset(
            db,
            dataset_id="coastal_seg_v1",
            name="海岸线分割",
            task_type="seg",
            classes=[{"id": 1, "name": "water", "label": "海面", "color": [0, 113, 227, 160]}],
            actor="architect9331",
            actor_tier="owner",
        )

        from app.services.dataset_service import query_samples, query_dataset_items

        sres = await query_samples(db, limit=10)
        tokens = [it["id"] for it in sres["items"][:3]]
        await promote_samples_to_dataset(
            db, settings, dataset_id="fish_det_v1", sample_tokens=tokens, split="train", actor="architect9331", actor_tier="owner"
        )
        await promote_samples_to_dataset(
            db, settings, dataset_id="coastal_seg_v1", sample_tokens=tokens[:2], split="train", actor="architect9331", actor_tier="owner"
        )

        _, y_items = await query_dataset_items(db, "fish_det_v1", limit=5)
        if y_items["items"]:
            await submit_annotation(
                db,
                settings,
                item_id=y_items["items"][0]["id"],
                actor="alice_maint",
                actor_tier="maintainer",
                source="ai_mcp",
                boxes=[{"cls": 0, "cx": 0.5, "cy": 0.5, "w": 0.45, "h": 0.45, "conf": 0.94}],
                model_hint="gemini-vision",
            )

        _, s_items = await query_dataset_items(db, "coastal_seg_v1", limit=5)
        if s_items["items"]:
            await submit_annotation(
                db,
                settings,
                item_id=s_items["items"][0]["id"],
                actor="alice_maint",
                actor_tier="maintainer",
                source="ai_mcp",
                polygons=[{"cls": 1, "points": [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]]}],
                model_hint="sam-agent",
            )

    await engine.dispose()

    cfg_path = demo_dir / "config.demo.json"
    cfg_path.write_text(
        json.dumps({
            "host": "127.0.0.1",
            "port": 19426,
            "public_origin": "http://127.0.0.1:5178",
            "database_url": f"sqlite+aiosqlite:///{db_path}",
            "owner_logins": ["architect9331"],
            "session_secret": "demo-secret-key-not-for-prod",
            "telemetry_dir": str(telemetry_dir),
            "samples_dir": str(samples_dir),
            "bundles_dir": str(bundles_dir),
            "datasets_dir": str(datasets_dir),
            "data_dir": str(data_dir),
            "feedback": {"mock_file": str(fb_mock)},
            "dev_bypass_login": "architect9331",
            "dev_bypass_tier": "owner",
            "enable_network_sync": False,
        }, indent=2),
        encoding="utf-8",
    )
    return cfg_path


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dir", required=True)
    args = parser.parse_args()
    cfg = asyncio.run(seed_demo(Path(args.dir)))
    print(str(cfg))


if __name__ == "__main__":
    main()
