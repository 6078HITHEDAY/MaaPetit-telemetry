"""FastAPI application factory and entrypoint for MaaPetit Telemetry v3."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
import logging
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import httpx

from app.api import admin, auth, curation, datasets, diagnostics, mcp_routes, telemetry
from app.core.config import Settings, get_settings
from app.core.security import safe_resolve_under
from app.db.base import Base
from app.db.session import create_engine_and_sessionmaker
from app.services.github_service import GitHubService

logger = logging.getLogger(__name__)


def create_app(
    settings: Settings | None = None,
    *,
    http_client: httpx.AsyncClient | None = None,
    auto_create_tables: bool = False,
) -> FastAPI:
    cfg = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        engine, session_factory = create_engine_and_sessionmaker(cfg.database_url)
        app.state.engine = engine
        app.state.session_factory = session_factory
        app.state.settings = cfg
        app.state.http_client = http_client

        if auto_create_tables or cfg.database_url.startswith("sqlite+aiosqlite:///:memory:"):
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)

        # Ensure official release seeds exist if tables are present
        try:
            async with session_factory() as db:
                await GitHubService(cfg, http_client=http_client).seed_official_releases(db)
        except Exception as exc:
            logger.warning("seed_official_releases_failed: %s", exc)

        yield
        await engine.dispose()

    app = FastAPI(
        title="MaaPetit Telemetry & DataOps Backend",
        version="3.0.0",
        description="FastAPI + PostgreSQL telemetry, diagnostics, curation/annotation, and AI-enabled MCP server.",
        lifespan=lifespan,
    )

    if cfg.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=cfg.cors_origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    app.dependency_overrides[get_settings] = lambda: cfg

    @app.get("/health", tags=["system"])
    async def health() -> dict[str, Any]:
        return {"ok": True, "service": "maapetit-telemetry-backend", "version": "3.0.0"}

    app.include_router(auth.router)
    app.include_router(telemetry.router)
    app.include_router(diagnostics.router)
    app.include_router(curation.router)
    app.include_router(datasets.router)
    app.include_router(mcp_routes.router)
    app.include_router(admin.router)

    if cfg.static_dir is not None:
        static_root = Path(cfg.static_dir)
        index_html = static_root / "index.html"
        if index_html.is_file():
            assets_dir = static_root / "assets"
            if assets_dir.is_dir():
                app.mount("/assets", StaticFiles(directory=assets_dir), name="spa-assets")

            @app.get("/{full_path:path}", include_in_schema=False)
            async def spa_fallback(full_path: str) -> FileResponse:
                clean = full_path.lstrip("/")
                if clean == "api" or clean.startswith("api/"):
                    raise HTTPException(status_code=404, detail="not_found")
                if clean:
                    candidate = safe_resolve_under(static_root, clean)
                    if candidate is not None and candidate.is_file():
                        return FileResponse(path=candidate)
                return FileResponse(path=index_html)

    return app


app = create_app()
