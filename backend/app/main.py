"""FastAPI application factory and entrypoint for MaaPetit Telemetry v3."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
import httpx

from app.api import admin, auth, curation, datasets, diagnostics, mcp_routes, telemetry
from app.core.config import Settings, get_settings
from app.db.base import Base
from app.db.session import create_engine_and_sessionmaker
from app.services.github_service import GitHubService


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
        except Exception:
            pass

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

    return app


app = create_app()
