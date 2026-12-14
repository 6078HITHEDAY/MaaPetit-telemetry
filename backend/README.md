# MaaPetit Telemetry v3 Backend

FastAPI + SQLAlchemy 2.0 (async) + Alembic + PostgreSQL 16 backend with:
- GitHub OAuth 2.0 authentication (with relay & multi-IP failover) and strict 4-tier RBAC (`L1 contributor` / `L2 core` / `L3 maintainer` / `Owner`).
- Incremental JSONL telemetry ingestion into PostgreSQL with anonymized client hashes and official-release filtering.
- Sanitized GlitchTip issues/logs proxy, Feedback portal bridge, and path-jailed Failure ZIP bundle inspector.
- Online dataset curation (SHA-256 + dHash near-duplicate detection, triage, quarantine purge) and collaborative annotation (`yolo` boxes + `seg` polygons rasterized to single-channel PNG masks, exclusive lease locks, version history/rollback, human review, and ZIP snapshot releases).
- Native v3 Streamable HTTP MCP (`/mcp`, JSON-RPC 2.0) with 12 purpose-built tools for AI agents:
  - **Platform & Telemetry**: `platform_whoami`, `platform_request_access`, `telemetry_query` (`overview`/`features`/`env`/`action_detail`/`panel`/`release_diff`/`failures`), `diagnostics_inspect` (`errors`/`error_detail`/`logs`/`feedback_*`/`bundles`/`bundle_detail`).
  - **L3+ AI Curation & Labeling**: `dataset_overview`, `dataset_export_url`, `curation_next_batch`, `curation_triage` (`annotate` scope), `dataset_promote_samples` (`annotate` scope), `labeling_next_batch`, `labeling_lock` (`annotate` scope), `labeling_submit` (`annotate` scope; always writes `in_review` or `ai_draft`, never `approved`).

## Setup & Commands

```bash
cd backend
uv sync --python 3.12 --extra dev
```

### Run PostgreSQL + Backend via Compose
```bash
docker compose up -d postgres
uv run --python 3.12 alembic upgrade head
uv run --python 3.12 uvicorn app.main:app --host 127.0.0.1 --port 19426 --reload
```

### Migrate Legacy v2 Data
```bash
uv run --python 3.12 python -m scripts.migrate_legacy --config ../config.json
```

### Run Tests
```bash
uv run --python 3.12 pytest -v
```

### OpenAPI Docs
Once running, inspect `/docs` (Swagger UI) or `/redoc`.
