"""Authentication, RBAC allowlist, MCP PAT tokens, access requests, and unified audit logs."""

from __future__ import annotations

import secrets
import time
from typing import Any

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.rbac import ASSIGNABLE_TIERS, TIERS, permissions_for_tier, tier_meta, tier_rank
from app.core.security import sha256_hex, sign_token, verify_token
from app.db.base import utcnow
from app.db.models import (
    AccessRequest,
    AccessRoster,
    AuditLog,
    BlockedUser,
    GitHubCandidate,
    McpToken,
    User,
)
from app.db.session import get_db

SESSION_COOKIE = "mp_telemetry_session"
STATE_COOKIE = "mp_telemetry_oauth_state"
SESSION_TTL_SECONDS = 7 * 86400
MAX_ACTIVE_TOKENS_PER_USER = 5
DOWNLOAD_SIG_TTL_SECONDS = 600


async def record_audit(
    db: AsyncSession,
    *,
    actor: str,
    actor_tier: str = "",
    category: str,
    action: str,
    target: str = "",
    detail: dict[str, Any] | None = None,
    commit: bool = False,
) -> AuditLog:
    row = AuditLog(
        ts=utcnow(),
        actor=str(actor or "system"),
        actor_tier=str(actor_tier or ""),
        category=category,
        action=action,
        target=str(target or "")[:255],
        detail=detail or {},
    )
    db.add(row)
    if commit:
        await db.commit()
    return row


async def resolve_user_access(db: AsyncSession, settings: Settings, login: str) -> tuple[bool, str]:
    norm = str(login or "").strip().lower()
    if not norm:
        return False, "unauthenticated"
    if norm in settings.normalized_owners:
        return True, "owner"
    blocked = await db.get(BlockedUser, norm)
    if blocked is not None:
        return False, "blocked"
    roster = await db.get(AccessRoster, norm)
    if roster is not None and roster.tier in ASSIGNABLE_TIERS:
        return True, roster.tier
    return False, "not_in_allowlist"


async def upsert_github_user(db: AsyncSession, profile: dict[str, Any]) -> User:
    login = str(profile.get("login") or "").strip().lower()
    gh_id = profile.get("github_id")
    now = utcnow()

    user: User | None = None
    if gh_id is not None:
        user = (await db.execute(select(User).where(User.github_id == int(gh_id)))).scalar_one_or_none()
    if user is None:
        user = (await db.execute(select(User).where(User.login == login))).scalar_one_or_none()

    if user is None:
        user = User(
            github_id=int(gh_id) if gh_id is not None else None,
            login=login,
            display_name=str(profile.get("name") or login)[:160],
            avatar_url=str(profile.get("avatar_url") or "")[:512],
            profile_url=str(profile.get("profile_url") or f"https://github.com/{login}")[:512],
            email=str(profile.get("email") or "")[:255],
            last_login_at=now,
        )
        db.add(user)
    else:
        if gh_id is not None:
            user.github_id = int(gh_id)
        user.login = login
        user.display_name = str(profile.get("name") or user.display_name or login)[:160]
        user.avatar_url = str(profile.get("avatar_url") or user.avatar_url or "")[:512]
        user.profile_url = str(profile.get("profile_url") or user.profile_url or "")[:512]
        user.email = str(profile.get("email") or user.email or "")[:255]
        user.last_login_at = now
    await db.commit()
    await db.refresh(user)
    return user


def issue_session_token(settings: Settings, user_info: dict[str, Any], tier: str) -> str:
    now = int(time.time())
    payload = {
        "login": str(user_info["login"]).lower(),
        "name": str(user_info.get("name") or user_info["login"]),
        "avatar_url": str(user_info.get("avatar_url") or ""),
        "tier": tier,
        "iat": now,
        "exp": now + SESSION_TTL_SECONDS,
    }
    return sign_token(settings.session_secret, payload)


async def build_user_context(
    db: AsyncSession,
    settings: Settings,
    *,
    login: str,
    name: str = "",
    avatar_url: str = "",
    token_scopes: list[str] | None = None,
) -> dict[str, Any] | None:
    ok, live_tier = await resolve_user_access(db, settings, login)
    if not ok:
        return None
    norm = str(login).strip().lower()
    user_row = (await db.execute(select(User).where(User.login == norm))).scalar_one_or_none()
    meta = tier_meta(live_tier)
    resolved_avatar = avatar_url or (user_row.avatar_url if user_row else "")
    resolved_name = name or (user_row.display_name if user_row else "") or norm
    return {
        "login": norm,
        "name": resolved_name,
        "avatar_url": resolved_avatar,
        "role": live_tier,
        "tier": live_tier,
        "tier_rank": meta["rank"],
        "tier_code": meta["code"],
        "tier_label": meta["label"],
        "is_admin": live_tier == "owner",
        "permissions": permissions_for_tier(live_tier),
        "token_scopes": token_scopes or ["read", "annotate", "ui"],
    }


async def mutate_roster(
    db: AsyncSession,
    settings: Settings,
    *,
    actor: str,
    action: str,
    login: str,
    tier: str = "",
    note: str = "",
) -> tuple[bool, str]:
    norm = str(login or "").strip().lstrip("@").lower()
    if not norm or len(norm) > 40 or not all(ch.isalnum() or ch in "-_" for ch in norm):
        return False, "invalid_login"
    if norm in settings.normalized_owners:
        return False, "cannot_modify_owner"

    clean_note = str(note or "").strip()[:200]
    existing = await db.get(AccessRoster, norm)
    prev_tier = existing.tier if existing else ""

    if action == "set_tier":
        target_tier = str(tier or "").strip().lower()
        if target_tier not in ASSIGNABLE_TIERS:
            return False, "invalid_tier"
        blocked = await db.get(BlockedUser, norm)
        if blocked is not None:
            await db.delete(blocked)
        if existing is None:
            db.add(AccessRoster(login=norm, tier=target_tier, note=clean_note, added_by=actor))
        else:
            existing.tier = target_tier
            existing.added_by = actor
            if clean_note:
                existing.note = clean_note
        await record_audit(
            db,
            actor=actor,
            actor_tier="owner",
            category="rbac",
            action="upgrade_or_set" if prev_tier else "add_member",
            target=norm,
            detail={"tier": target_tier, "prev_tier": prev_tier, "note": clean_note},
        )
    elif action == "remove":
        if existing is not None:
            await db.delete(existing)
        await record_audit(
            db,
            actor=actor,
            actor_tier="owner",
            category="rbac",
            action="remove_member",
            target=norm,
            detail={"prev_tier": prev_tier, "note": clean_note},
        )
    elif action == "block":
        if existing is not None:
            await db.delete(existing)
        if await db.get(BlockedUser, norm) is None:
            db.add(BlockedUser(login=norm, reason=clean_note, blocked_by=actor))
        await record_audit(
            db,
            actor=actor,
            actor_tier="owner",
            category="rbac",
            action="block_member",
            target=norm,
            detail={"prev_tier": prev_tier, "note": clean_note},
        )
    elif action == "unblock":
        blocked = await db.get(BlockedUser, norm)
        if blocked is not None:
            await db.delete(blocked)
        await record_audit(
            db,
            actor=actor,
            actor_tier="owner",
            category="rbac",
            action="unblock_member",
            target=norm,
            detail={"note": clean_note},
        )
    else:
        return False, "invalid_action"

    await db.commit()
    return True, "ok"


async def get_roster_snapshot(db: AsyncSession, settings: Settings) -> dict[str, Any]:
    roster_rows = (await db.execute(select(AccessRoster))).scalars().all()
    blocked_rows = (await db.execute(select(BlockedUser).order_by(BlockedUser.login))).scalars().all()
    cand_rows = (await db.execute(select(GitHubCandidate).order_by(desc(GitHubCandidate.contributions)))).scalars().all()
    users_by_login = {
        u.login: u for u in (await db.execute(select(User))).scalars().all()
    }
    audit_rows = (
        await db.execute(
            select(AuditLog).where(AuditLog.category == "rbac").order_by(desc(AuditLog.id)).limit(40)
        )
    ).scalars().all()

    owners = sorted(settings.normalized_owners)
    approved_set = {r.login for r in roster_rows} | set(owners)
    blocked_set = {b.login for b in blocked_rows}

    members = []
    for r in sorted(roster_rows, key=lambda x: (-tier_rank(x.tier), x.login)):
        meta = tier_meta(r.tier)
        u = users_by_login.get(r.login)
        members.append({
            "login": r.login,
            "tier": r.tier,
            "tier_rank": meta["rank"],
            "tier_code": meta["code"],
            "tier_label": meta["label"],
            "added_at": int(r.created_at.timestamp()),
            "updated_at": int(r.updated_at.timestamp()),
            "added_by": r.added_by,
            "note": r.note,
            "avatar_url": u.avatar_url if u else "",
            "last_login_at": int(u.last_login_at.timestamp()) if (u and u.last_login_at) else 0,
        })

    candidates = []
    synced_at = 0
    for c in cand_rows:
        synced_at = max(synced_at, int(c.synced_at.timestamp()))
        if c.login in approved_set or c.login in blocked_set:
            continue
        sources = []
        if c.is_collaborator:
            sources.append("collaborator")
        if c.is_contributor:
            sources.append("contributor")
        if c.is_pr_author:
            sources.append("pr_author")
        candidates.append({
            "login": c.login,
            "avatar_url": c.avatar_url,
            "contributions": c.contributions,
            "sources": sources,
        })

    return {
        "repo": settings.repo,
        "strict_allowlist": True,
        "tiers": TIERS,
        "owners": owners,
        "members": members,
        "blocked": [b.login for b in blocked_rows],
        "candidates": candidates,
        "audit_log": [
            {
                "id": a.id,
                "ts": int(a.ts.timestamp()),
                "actor": a.actor,
                "action": a.action,
                "target": a.target,
                "detail": a.detail,
            }
            for a in audit_rows
        ],
        "synced_at": synced_at,
    }


async def create_mcp_token(
    db: AsyncSession,
    *,
    login: str,
    tier: str,
    label: str = "",
    allow_annotate: bool = False,
) -> tuple[bool, str, dict[str, Any]]:
    norm = str(login or "").strip().lower()
    if not norm:
        return False, "invalid_login", {}
    active = (
        await db.execute(
            select(McpToken).where(McpToken.login == norm, McpToken.revoked_at.is_(None))
        )
    ).scalars().all()
    if len(active) >= MAX_ACTIVE_TOKENS_PER_USER:
        return False, f"max_{MAX_ACTIVE_TOKENS_PER_USER}_active_tokens_reached", {}

    scopes = ["read"]
    if allow_annotate and tier_rank(tier) >= 3:
        scopes.append("annotate")

    raw_secret = f"mpt_{secrets.token_hex(24)}"
    h = sha256_hex(raw_secret)
    tid = h[:12]
    prefix = f"{raw_secret[:10]}…{raw_secret[-4:]}"
    clean_label = str(label or "").strip()[:60] or "Coding Agent"

    rec = McpToken(
        id=tid,
        token_hash=h,
        prefix=prefix,
        login=norm,
        label=clean_label,
        scopes=scopes,
        created_at=utcnow(),
    )
    db.add(rec)
    await record_audit(
        db,
        actor=norm,
        actor_tier=tier,
        category="mcp",
        action="create_token",
        target=tid,
        detail={"label": clean_label, "scopes": scopes},
    )
    await db.commit()
    return True, "ok", {
        "id": tid,
        "token": raw_secret,
        "prefix": prefix,
        "label": clean_label,
        "scopes": scopes,
        "created_at": int(rec.created_at.timestamp()),
    }


async def verify_mcp_bearer_token(db: AsyncSession, raw_token: str) -> tuple[str, list[str]] | None:
    tok = str(raw_token or "").strip()
    if not tok.startswith("mpt_"):
        return None
    h = sha256_hex(tok)
    rec = (
        await db.execute(
            select(McpToken).where(McpToken.token_hash == h, McpToken.revoked_at.is_(None))
        )
    ).scalar_one_or_none()
    if rec is None:
        return None
    rec.last_used_at = utcnow()
    await db.commit()
    return rec.login, list(rec.scopes or ["read"])


async def list_mcp_tokens(
    db: AsyncSession,
    *,
    login: str = "",
    include_revoked: bool = False,
) -> list[dict[str, Any]]:
    stmt = select(McpToken).order_by(desc(McpToken.created_at))
    if login:
        stmt = stmt.where(McpToken.login == login.strip().lower())
    if not include_revoked:
        stmt = stmt.where(McpToken.revoked_at.is_(None))
    rows = (await db.execute(stmt)).scalars().all()
    return [
        {
            "id": t.id,
            "prefix": t.prefix,
            "login": t.login,
            "label": t.label,
            "scopes": list(t.scopes or ["read"]),
            "created_at": int(t.created_at.timestamp()),
            "last_used_at": int(t.last_used_at.timestamp()) if t.last_used_at else 0,
            "revoked_at": int(t.revoked_at.timestamp()) if t.revoked_at else 0,
        }
        for t in rows
    ]


async def revoke_mcp_token(
    db: AsyncSession,
    *,
    token_id: str,
    actor: str,
    is_owner: bool,
) -> tuple[bool, str]:
    rec = await db.get(McpToken, str(token_id or "").strip())
    if rec is None:
        return False, "token_not_found"
    if not is_owner and rec.login != actor.strip().lower():
        return False, "forbidden"
    if rec.revoked_at is not None:
        return False, "already_revoked"
    rec.revoked_at = utcnow()
    await record_audit(
        db,
        actor=actor,
        actor_tier="owner" if is_owner else "",
        category="mcp",
        action="revoke_token",
        target=rec.id,
        detail={"owner_login": rec.login},
    )
    await db.commit()
    return True, "ok"


async def create_access_request(
    db: AsyncSession,
    *,
    login: str,
    current_tier: str,
    requested_tier: str,
    reason: str,
) -> tuple[bool, str, dict[str, Any]]:
    norm = str(login or "").strip().lower()
    req_tier = str(requested_tier or "").strip().lower()
    if req_tier not in ("core", "maintainer"):
        return False, "invalid_requested_tier", {}
    if tier_rank(req_tier) <= tier_rank(current_tier):
        return False, "already_at_or_above_requested_tier", {}
    clean_reason = str(reason or "").strip()[:500]
    if len(clean_reason) < 4:
        return False, "reason_too_short", {}

    existing = (
        await db.execute(
            select(AccessRequest).where(
                AccessRequest.login == norm,
                AccessRequest.requested_tier == req_tier,
                AccessRequest.status == "pending",
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        return False, "duplicate_pending_request", _req_dict(existing)

    rid = f"req_{secrets.token_hex(6)}"
    row = AccessRequest(
        id=rid,
        login=norm,
        current_tier=current_tier,
        requested_tier=req_tier,
        reason=clean_reason,
        status="pending",
    )
    db.add(row)
    await record_audit(
        db,
        actor=norm,
        actor_tier=current_tier,
        category="rbac",
        action="submit_access_request",
        target=rid,
        detail={"requested_tier": req_tier},
    )
    await db.commit()
    return True, "ok", _req_dict(row)


def _req_dict(r: AccessRequest) -> dict[str, Any]:
    return {
        "id": r.id,
        "login": r.login,
        "current_tier": r.current_tier,
        "requested_tier": r.requested_tier,
        "reason": r.reason,
        "status": r.status,
        "reviewed_by": r.reviewed_by,
        "review_note": r.review_note,
        "created_at": int(r.created_at.timestamp()),
        "reviewed_at": int(r.reviewed_at.timestamp()) if r.reviewed_at else 0,
    }


async def list_access_requests(db: AsyncSession, *, login: str = "", status: str = "") -> list[dict[str, Any]]:
    stmt = select(AccessRequest).order_by(desc(AccessRequest.created_at))
    if login:
        stmt = stmt.where(AccessRequest.login == login.strip().lower())
    if status:
        stmt = stmt.where(AccessRequest.status == status.strip().lower())
    rows = (await db.execute(stmt)).scalars().all()
    return [_req_dict(r) for r in rows]


async def review_access_request(
    db: AsyncSession,
    settings: Settings,
    *,
    request_id: str,
    decision: str,
    reviewer: str,
    note: str = "",
) -> tuple[bool, str, dict[str, Any]]:
    row = await db.get(AccessRequest, str(request_id or "").strip())
    if row is None:
        return False, "request_not_found", {}
    if row.status != "pending":
        return False, "already_reviewed", _req_dict(row)
    if decision not in ("approved", "rejected"):
        return False, "invalid_decision", {}

    row.status = decision
    row.reviewed_by = reviewer
    row.review_note = str(note or "").strip()[:300]
    row.reviewed_at = utcnow()
    if decision == "approved":
        ok, err = await mutate_roster(
            db,
            settings,
            actor=reviewer,
            action="set_tier",
            login=row.login,
            tier=row.requested_tier,
            note=f"Approved request {row.id}: {row.review_note}"[:200],
        )
        if not ok:
            return False, err, {}
    await record_audit(
        db,
        actor=reviewer,
        actor_tier="owner",
        category="rbac",
        action=f"access_request_{decision}",
        target=row.id,
        detail={"login": row.login, "requested_tier": row.requested_tier, "note": row.review_note},
    )
    await db.commit()
    return True, "ok", _req_dict(row)


def issue_download_sig(
    settings: Settings,
    *,
    kind: str,
    target: str,
    login: str,
    entry: str = "",
) -> str:
    payload: dict[str, Any] = {
        "k": kind,
        "t": target,
        "u": login,
        "exp": int(time.time()) + DOWNLOAD_SIG_TTL_SECONDS,
    }
    if entry:
        payload["e"] = entry
    return sign_token(settings.session_secret, payload)


def verify_download_sig(settings: Settings, sig: str) -> dict[str, Any] | None:
    data = verify_token(settings.session_secret, sig)
    if not data or not data.get("k") or not data.get("t"):
        return None
    return data


# ------------------------------------------------------------------ #
# FastAPI dependencies
# ------------------------------------------------------------------ #
async def get_optional_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any] | None:
    cookie_tok = request.cookies.get(SESSION_COOKIE, "")
    if cookie_tok:
        payload = verify_token(settings.session_secret, cookie_tok)
        if payload and payload.get("login"):
            ctx = await build_user_context(
                db,
                settings,
                login=str(payload["login"]),
                name=str(payload.get("name") or ""),
                avatar_url=str(payload.get("avatar_url") or ""),
            )
            if ctx is not None:
                return ctx

    bypass_login = settings.dev_bypass_login.strip().lower()
    if bypass_login:
        tier = settings.dev_bypass_tier.strip().lower() or "owner"
        if tier not in TIERS:
            tier = "owner"
        meta = tier_meta(tier)
        return {
            "login": bypass_login,
            "name": bypass_login,
            "avatar_url": "",
            "role": tier,
            "tier": tier,
            "tier_rank": meta["rank"],
            "tier_code": meta["code"],
            "tier_label": meta["label"],
            "is_admin": tier == "owner",
            "permissions": permissions_for_tier(tier),
            "token_scopes": ["read", "annotate", "ui"],
        }
    return None


async def get_current_user(user: dict[str, Any] | None = Depends(get_optional_user)) -> dict[str, Any]:
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="unauthorized")
    return user


def require_tier(min_rank: int):
    async def _dep(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
        if int(user["tier_rank"]) < min_rank:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="forbidden")
        return user

    return _dep


def require_permission(perm: str):
    async def _dep(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
        if not user.get("permissions", {}).get(perm):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=f"missing_permission:{perm}")
        return user

    return _dep


async def get_mcp_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> dict[str, Any]:
    auth_hdr = request.headers.get("Authorization", "")
    if not auth_hdr.startswith("Bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="missing_bearer_token")
    raw_tok = auth_hdr[7:].strip()
    verified = await verify_mcp_bearer_token(db, raw_tok)
    if verified is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="invalid_or_revoked_mcp_token")
    login, scopes = verified
    ctx = await build_user_context(db, settings, login=login, token_scopes=scopes)
    if ctx is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="access_revoked_or_blocked")
    return ctx
