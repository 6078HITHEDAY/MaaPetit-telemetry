"""Streamable HTTP MCP endpoint, signed downloads, personal MCP tokens, and access requests."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.security import safe_resolve_under
from app.db.models import DatasetRelease, RawSample
from app.db.session import get_db
from app.mcp.handler import handle_mcp_jsonrpc
from app.services.auth_service import (
    create_access_request,
    create_mcp_token,
    get_current_user,
    get_mcp_user,
    list_access_requests,
    list_mcp_tokens,
    record_audit,
    resolve_user_access,
    revoke_mcp_token,
    verify_download_sig,
)
from app.services.bundles_service import BundlesService
from app.services.dataset_service import resolve_dataset_file

router = APIRouter(tags=["mcp"])


class CreateTokenBody(BaseModel):
    label: str = "Coding Agent"
    allow_annotate: bool = False


class AccessRequestBody(BaseModel):
    requested_tier: str
    reason: str


@router.post("/mcp")
async def mcp_endpoint(
    request: Request,
    user: dict[str, Any] = Depends(get_mcp_user),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    try:
        msg = await request.json()
    except Exception:
        return JSONResponse(
            status_code=400,
            content={"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}},
        )
    code, resp = await handle_mcp_jsonrpc(
        db=db,
        settings=settings,
        user=user,
        msg=msg,
        http_client=getattr(request.app.state, "http_client", None),
    )
    if code == 202 or resp is None:
        return Response(status_code=202)
    return JSONResponse(status_code=code, content=resp)


@router.get("/api/mcp/download")
async def mcp_signed_download(
    sig: str = Query(...),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> Response:
    data = verify_download_sig(settings, sig)
    if not data:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="invalid_or_expired_signature")
    kind = str(data.get("k"))
    target = str(data.get("t"))
    login = str(data.get("u") or "")

    ok, live_tier = await resolve_user_access(db, settings, login)
    if not ok:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="access_revoked")
    if live_tier not in ("maintainer", "owner"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="l3_required")

    if kind in ("dataset", "dataset_release"):
        stmt = select(DatasetRelease).where(DatasetRelease.dataset_id == target, DatasetRelease.status == "ready")
        if data.get("e"):
            stmt = stmt.where(DatasetRelease.version_tag == str(data["e"]))
        rel = (await db.execute(stmt.order_by(desc(DatasetRelease.id)).limit(1))).scalar_one_or_none()
        if rel is None:
            raise HTTPException(status_code=404, detail="dataset_release_not_found")
        zpath = safe_resolve_under(Path(settings.datasets_dir), rel.zip_rel_path)
        if zpath is None or not zpath.is_file():
            raise HTTPException(status_code=404, detail="archive_missing")
        await record_audit(
            db,
            actor=login,
            actor_tier=live_tier,
            category="dataset",
            action="mcp_signed_download_zip",
            target=f"{rel.dataset_id}:{rel.version_tag}",
            commit=True,
        )
        return FileResponse(path=zpath, filename=rel.zip_filename, media_type="application/zip")

    if kind in ("dataset_item_image", "dataset_item_mask"):
        fpath, ctype = await resolve_dataset_file(db, settings, target)
        if fpath is None:
            raise HTTPException(status_code=404, detail="dataset_file_not_found")
        return FileResponse(path=fpath, media_type=ctype)

    if kind == "sample":
        sample = (await db.execute(select(RawSample).where(RawSample.token == target))).scalar_one_or_none()
        if sample is None:
            raise HTTPException(status_code=404, detail="sample_not_found")
        fpath = safe_resolve_under(Path(settings.samples_dir), sample.rel_path)
        if fpath is None or not fpath.is_file():
            raise HTTPException(status_code=404, detail="sample_file_missing")
        ctype = "image/png" if fpath.suffix.lower() == ".png" else "image/jpeg"
        return FileResponse(path=fpath, media_type=ctype)

    if kind == "bundle":
        bundles = BundlesService(settings.bundles_dir)
        zpath = bundles.resolve_bundle_path(target)
        if zpath is None:
            raise HTTPException(status_code=404, detail="bundle_not_found")
        await record_audit(
            db,
            actor=login,
            actor_tier=live_tier,
            category="bundle",
            action="mcp_signed_download_bundle",
            target=zpath.name,
            commit=True,
        )
        return FileResponse(path=zpath, filename=zpath.name, media_type="application/zip")

    if kind == "bundle_entry":
        bundles = BundlesService(settings.bundles_dir)
        code, raw, ctype = bundles.read_entry_image(target, str(data.get("e") or ""))
        if code != 200:
            raise HTTPException(status_code=code, detail="bundle_entry_error")
        return Response(content=raw, media_type=ctype)

    raise HTTPException(status_code=400, detail="unknown_download_kind")


@router.get("/api/mcp/tokens")
async def api_list_my_tokens(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    tokens = await list_mcp_tokens(db, login=user["login"], include_revoked=False)
    return {"ok": True, "tokens": tokens}


@router.post("/api/mcp/tokens")
async def api_create_my_token(
    body: CreateTokenBody,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    ok, err, rec = await create_mcp_token(
        db,
        login=user["login"],
        tier=user["tier"],
        label=body.label,
        allow_annotate=body.allow_annotate,
    )
    if not ok:
        return JSONResponse(status_code=400, content={"ok": False, "error": err})
    return JSONResponse(status_code=201, content={"ok": True, "token": rec})


@router.delete("/api/mcp/tokens/{token_id}")
async def api_revoke_my_token(
    token_id: str,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    ok, err = await revoke_mcp_token(
        db,
        token_id=token_id,
        actor=user["login"],
        is_owner=bool(user["is_admin"]),
    )
    if not ok:
        code = 403 if err == "forbidden" else 404
        return JSONResponse(status_code=code, content={"ok": False, "error": err})
    return JSONResponse(status_code=200, content={"ok": True})


@router.get("/api/access-requests")
async def api_my_access_requests(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    reqs = await list_access_requests(db, login=user["login"])
    return {"ok": True, "requests": reqs}


@router.post("/api/access-requests")
async def api_submit_access_request(
    body: AccessRequestBody,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> JSONResponse:
    ok, err, req_row = await create_access_request(
        db,
        login=user["login"],
        current_tier=user["tier"],
        requested_tier=body.requested_tier,
        reason=body.reason,
    )
    if not ok:
        return JSONResponse(status_code=400, content={"ok": False, "error": err, "request": req_row})
    return JSONResponse(status_code=201, content={"ok": True, "request": req_row})
