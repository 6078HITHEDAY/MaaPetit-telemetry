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
from app.db.base import utcnow
from app.db.models import AuditLog, DatasetRelease, McpToken, RawSample
from app.db.session import get_db
from app.mcp.handler import handle_mcp_jsonrpc
from app.mcp.tools import MCP_SCOPE_BY_ID, MCP_SCOPES, TOOL_DEFS
from app.services.auth_service import (
    create_access_request,
    create_mcp_token,
    get_current_user,
    get_mcp_policy,
    get_mcp_user,
    list_access_requests,
    list_mcp_tokens,
    record_audit,
    resolve_user_access,
    revoke_mcp_token,
    rotate_mcp_token,
    update_mcp_token,
    verify_download_sig,
)
from app.services.bundles_service import BundlesService
from app.services.dataset_service import list_datasets, resolve_dataset_file_info

router = APIRouter(tags=["mcp"])


class CreateTokenBody(BaseModel):
    label: str = "Coding Agent"
    allow_annotate: bool = False
    scopes: list[str] | None = None
    expires_in_days: int | None = None
    allowed_datasets: list[str] | None = None


class UpdateTokenBody(BaseModel):
    label: str | None = None
    scopes: list[str] | None = None
    allowed_datasets: list[str] | None = None
    is_disabled: bool | None = None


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

    # Signed URLs issued to MCP callers are bound to the issuing token: revoking,
    # disabling, expiring, or narrowing allowed_datasets takes effect immediately.
    tid = str(data.get("tid") or "").strip()
    allowed_datasets: set[str] | None = None
    if tid:
        tok_row = await db.get(McpToken, tid)
        now = utcnow()
        tok_valid = bool(
            tok_row is not None
            and str(tok_row.login or "").strip().lower() == login.strip().lower()
            and tok_row.revoked_at is None
            and not tok_row.is_disabled
        )
        if tok_valid and tok_row is not None and tok_row.expires_at is not None:
            exp = tok_row.expires_at
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=now.tzinfo)
            if exp <= now:
                tok_valid = False
        if not tok_valid or tok_row is None:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="mcp_token_invalid")
        allowed = {str(d).strip() for d in (tok_row.allowed_datasets or []) if str(d).strip()}
        if allowed:
            allowed_datasets = allowed

    if kind in ("dataset", "dataset_release"):
        if allowed_datasets is not None and target not in allowed_datasets:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="dataset_not_allowed")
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
        fpath, ctype, ds_id = await resolve_dataset_file_info(db, settings, target)
        if allowed_datasets is not None and (ds_id is None or ds_id not in allowed_datasets):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="dataset_not_allowed")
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


@router.get("/api/mcp/meta")
async def api_mcp_meta(
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    rank = int(user["tier_rank"])
    policy = await get_mcp_policy(db)
    datasets = (
        [{"id": d["id"], "name": d["name"], "task_type": d["task_type"]} for d in await list_datasets(db)]
        if rank >= 3
        else []
    )
    return {
        "ok": True,
        "tier": user["tier"],
        "tier_rank": rank,
        "tier_code": user["tier_code"],
        "tier_label": user["tier_label"],
        "policy": policy,
        "scopes": [{**s, "allowed": rank >= int(s["min_rank"])} for s in MCP_SCOPES],
        "tools": [
            {
                "name": t["name"],
                "description": t["description"],
                "min_rank": int(t.get("min_rank", 1)),
                "max_rank": t.get("max_rank"),
                "required_scope": t["required_scope"],
                "is_write": bool(MCP_SCOPE_BY_ID.get(t["required_scope"], {}).get("is_write", False)),
                "unlocked_by_tier": (
                    rank >= int(t.get("min_rank", 1))
                    and (t.get("max_rank") is None or rank <= int(t["max_rank"]))
                ),
            }
            for t in TOOL_DEFS
        ],
        "datasets": datasets,
    }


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
        scopes=body.scopes,
        expires_in_days=body.expires_in_days,
        allowed_datasets=body.allowed_datasets,
    )
    if not ok:
        return JSONResponse(status_code=400, content={"ok": False, "error": err})
    return JSONResponse(status_code=201, content={"ok": True, "token": rec})


@router.patch("/api/mcp/tokens/{token_id}")
async def api_update_my_token(
    token_id: str,
    body: UpdateTokenBody,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> JSONResponse:
    ok, err, rec = await update_mcp_token(
        db,
        settings,
        token_id=token_id,
        actor=user["login"],
        is_owner=bool(user["is_admin"]),
        label=body.label,
        scopes=body.scopes,
        allowed_datasets=body.allowed_datasets,
        is_disabled=body.is_disabled,
    )
    if not ok:
        code = 403 if err == "forbidden" else 404 if err == "token_not_found" else 400
        return JSONResponse(status_code=code, content={"ok": False, "error": err})
    return JSONResponse(status_code=200, content={"ok": True, "token": rec})


@router.post("/api/mcp/tokens/{token_id}/rotate")
async def api_rotate_my_token(
    token_id: str,
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> JSONResponse:
    ok, err, rec = await rotate_mcp_token(
        db,
        settings,
        token_id=token_id,
        actor=user["login"],
        is_owner=bool(user["is_admin"]),
    )
    if not ok:
        code = 403 if err == "forbidden" else 404 if err == "token_not_found" else 400
        return JSONResponse(status_code=code, content={"ok": False, "error": err})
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


@router.get("/api/mcp/calls")
async def api_my_mcp_calls(
    token_id: str = Query(""),
    limit: int = Query(50, ge=1, le=200),
    user: dict[str, Any] = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    rows = (
        await db.execute(
            select(AuditLog)
            .where(
                AuditLog.category == "mcp",
                AuditLog.action == "tool_call",
                AuditLog.actor == user["login"],
            )
            .order_by(desc(AuditLog.id))
            .limit(limit * 3 if token_id else limit)
        )
    ).scalars().all()
    tid_filter = token_id.strip()
    out = []
    for r in rows:
        det = r.detail or {}
        rtid = str(det.get("token_id") or "")
        if tid_filter and rtid != tid_filter:
            continue
        out.append({
            "id": r.id,
            "ts": int(r.ts.timestamp()),
            "actor": r.actor,
            "target": r.target,
            "token_id": rtid,
            "detail": det,
        })
        if len(out) >= limit:
            break
    return {"ok": True, "calls": out}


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
