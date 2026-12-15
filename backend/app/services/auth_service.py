"""Authentication, RBAC allowlist, MCP PAT tokens, access requests, and unified audit logs."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import secrets
import time
from typing import Any

from fastapi import Depends, HTTPException, Request, status
from sqlalchemy import desc, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.rbac import (
    ASSIGNABLE_TIERS,
    REPO_ROLE_RANK,
    TIERS,
    permissions_for_tier,
    suggest_tier_for_repo_member,
    tier_meta,
    tier_rank,
)
from app.core.security import sha256_hex, sign_token, verify_token
from app.db.base import utcnow
from app.db.models import (
    AccessRequest,
    AccessRoster,
    AuditLog,
    BlockedUser,
    CatalogOverride,
    GitHubCandidate,
    McpToken,
    User,
)
from app.db.session import get_db
from app.mcp.tools import normalize_requested_scopes
from app.services.github_service import GitHubService

SESSION_COOKIE = "mp_telemetry_session"
STATE_COOKIE = "mp_telemetry_oauth_state"
SESSION_TTL_SECONDS = 7 * 86400
MAX_ACTIVE_TOKENS_PER_USER = 5
DOWNLOAD_SIG_TTL_SECONDS = 600
DEFAULT_MCP_POLICY: dict[str, Any] = {
    "global_write_enabled": True,
    "max_active_tokens_per_user": MAX_ACTIVE_TOKENS_PER_USER,
    "max_token_ttl_days": 0,
}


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
    token_id: str = "",
    allowed_datasets: list[str] | None = None,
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
        "token_id": token_id,
        "allowed_datasets": [str(x).strip() for x in (allowed_datasets or []) if str(x).strip()],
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


async def get_repo_access_policy(db: AsyncSession, settings: Settings) -> dict[str, Any]:
    """Return effective GitHub repository auto-grant policy (DB override or Settings defaults)."""
    row = await db.get(CatalogOverride, ("rbac_policy", "repo_auto_grant"))
    raw = row.value if (row is not None and isinstance(row.value, dict)) else {}
    return {
        "auto_grant_repo_developers": bool(
            raw.get("auto_grant_repo_developers", settings.auto_grant_repo_developers)
        ),
        "repo_core_min_contributions": max(
            1,
            min(500, int(raw.get("repo_core_min_contributions", settings.repo_core_min_contributions))),
        ),
    }


async def update_repo_access_policy(
    db: AsyncSession,
    settings: Settings,
    *,
    actor: str,
    auto_grant_repo_developers: bool | None = None,
    repo_core_min_contributions: int | None = None,
) -> dict[str, Any]:
    """Persist repository auto-grant policy override and record an RBAC audit log entry."""
    current = await get_repo_access_policy(db, settings)
    if auto_grant_repo_developers is not None:
        current["auto_grant_repo_developers"] = bool(auto_grant_repo_developers)
    if repo_core_min_contributions is not None:
        current["repo_core_min_contributions"] = max(1, min(500, int(repo_core_min_contributions)))

    row = await db.get(CatalogOverride, ("rbac_policy", "repo_auto_grant"))
    if row is None:
        db.add(CatalogOverride(section="rbac_policy", key="repo_auto_grant", value=current, updated_by=actor))
    else:
        row.value = current
        row.updated_by = actor
    await record_audit(
        db,
        actor=actor,
        actor_tier="owner",
        category="rbac",
        action="update_repo_policy",
        target=settings.repo,
        detail=current,
    )
    await db.commit()
    return current


def _candidate_tier_and_note(
    cand: GitHubCandidate,
    *,
    repo: str,
    core_min_contributions: int,
) -> tuple[str | None, str]:
    suggested = suggest_tier_for_repo_member(
        is_collaborator=cand.is_collaborator,
        repo_role=cand.repo_role,
        is_contributor=cand.is_contributor,
        is_pr_author=cand.is_pr_author,
        contributions=cand.contributions,
        core_min_contributions=core_min_contributions,
    )
    if cand.is_collaborator and cand.repo_role:
        detail = f"collaborator:{cand.repo_role}"
    elif cand.is_collaborator:
        detail = "collaborator"
    elif cand.is_contributor:
        detail = f"contributor · {int(cand.contributions or 0)} commits"
    else:
        detail = "PR 作者"
    return suggested, f"来自 {repo} ({detail})"[:200]


def _as_utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


async def auto_grant_repo_developer_if_eligible(
    db: AsyncSession,
    settings: Settings,
    gh: GitHubService,
    login: str,
    *,
    user_token: str = "",
) -> tuple[bool, str]:
    """Automatically onboard verified `settings.repo` developers into `AccessRoster` with mapped LV."""
    ok, reason_or_tier = await resolve_user_access(db, settings, login)
    if ok or reason_or_tier != "not_in_allowlist":
        return ok, reason_or_tier

    policy = await get_repo_access_policy(db, settings)
    if not policy["auto_grant_repo_developers"]:
        return False, "not_in_allowlist"

    norm = str(login or "").strip().lower()
    cand = await db.get(GitHubCandidate, norm)
    if cand is None and settings.enable_network_sync:
        latest_synced = (await db.execute(select(func.max(GitHubCandidate.synced_at)))).scalar_one_or_none()
        is_stale = latest_synced is None or (_as_utc(utcnow()) - _as_utc(latest_synced)).total_seconds() > 900
        if is_stale:
            await gh.sync_repo_candidates(db, user_token=user_token)
            cand = await db.get(GitHubCandidate, norm)

    if settings.github_api_token.strip() and settings.enable_network_sync:
        live_role = await gh.lookup_collaborator_role(norm)
        if live_role:
            now = utcnow()
            if cand is None:
                cand = GitHubCandidate(
                    login=norm,
                    is_collaborator=True,
                    repo_role=live_role,
                    synced_at=now,
                )
                db.add(cand)
            else:
                cand.is_collaborator = True
                if REPO_ROLE_RANK.get(live_role, 0) >= REPO_ROLE_RANK.get(cand.repo_role, 0):
                    cand.repo_role = live_role
                cand.synced_at = now
            await db.commit()

    if cand is None:
        return False, "not_in_allowlist"

    suggested, note = _candidate_tier_and_note(
        cand,
        repo=settings.repo,
        core_min_contributions=policy["repo_core_min_contributions"],
    )
    if not suggested:
        return False, "not_in_allowlist"

    db.add(AccessRoster(login=norm, tier=suggested, note=note, added_by="github_auto"))
    try:
        await db.flush()
    except IntegrityError:
        # Concurrent first-login auto-grant: another request inserted the roster row first.
        await db.rollback()
        ok_race, tier_race = await resolve_user_access(db, settings, norm)
        if ok_race:
            return True, tier_race
        return False, "not_in_allowlist"
    await record_audit(
        db,
        actor="github_auto",
        actor_tier="",
        category="rbac",
        action="auto_grant_repo_member",
        target=norm,
        detail={
            "tier": suggested,
            "repo": settings.repo,
            "repo_role": cand.repo_role,
            "contributions": cand.contributions,
            "is_collaborator": cand.is_collaborator,
            "is_contributor": cand.is_contributor,
            "is_pr_author": cand.is_pr_author,
        },
    )
    await db.commit()
    return True, suggested


async def import_candidates_recommended(
    db: AsyncSession,
    settings: Settings,
    *,
    actor: str,
) -> dict[str, Any]:
    """Batch-import all eligible unapproved repo candidates into `AccessRoster` at recommended LV."""
    policy = await get_repo_access_policy(db, settings)
    existing_logins = {r.login for r in (await db.execute(select(AccessRoster))).scalars().all()}
    blocked_logins = {b.login for b in (await db.execute(select(BlockedUser))).scalars().all()}
    excluded = existing_logins | blocked_logins | settings.normalized_owners

    cands = (await db.execute(select(GitHubCandidate))).scalars().all()
    by_tier: dict[str, int] = {"contributor": 0, "core": 0, "maintainer": 0}
    imported_logins: list[str] = []
    for c in cands:
        if c.login in excluded:
            continue
        suggested, note = _candidate_tier_and_note(
            c,
            repo=settings.repo,
            core_min_contributions=policy["repo_core_min_contributions"],
        )
        if not suggested:
            continue
        db.add(AccessRoster(login=c.login, tier=suggested, note=note, added_by=actor))
        by_tier[suggested] = by_tier.get(suggested, 0) + 1
        imported_logins.append(c.login)

    if imported_logins:
        await record_audit(
            db,
            actor=actor,
            actor_tier="owner",
            category="rbac",
            action="import_repo_candidates",
            target=settings.repo,
            detail={"imported": len(imported_logins), "by_tier": by_tier, "logins": imported_logins[:20]},
        )
    await db.commit()
    return {"ok": True, "imported": len(imported_logins), "by_tier": by_tier}


async def get_roster_snapshot(db: AsyncSession, settings: Settings) -> dict[str, Any]:
    policy = await get_repo_access_policy(db, settings)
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

    now = utcnow()
    tok_rows = (
        await db.execute(select(McpToken).where(McpToken.revoked_at.is_(None)))
    ).scalars().all()
    active_tok_counts: dict[str, int] = {}
    for tk in tok_rows:
        if tk.is_disabled:
            continue
        if tk.expires_at is not None:
            exp = tk.expires_at.replace(tzinfo=now.tzinfo) if tk.expires_at.tzinfo is None else tk.expires_at
            if exp <= now:
                continue
        active_tok_counts[tk.login] = active_tok_counts.get(tk.login, 0) + 1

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
            "active_token_count": active_tok_counts.get(r.login, 0),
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
        suggested_tier = suggest_tier_for_repo_member(
            is_collaborator=c.is_collaborator,
            repo_role=c.repo_role,
            is_contributor=c.is_contributor,
            is_pr_author=c.is_pr_author,
            contributions=c.contributions,
            core_min_contributions=policy["repo_core_min_contributions"],
        )
        candidates.append({
            "login": c.login,
            "avatar_url": c.avatar_url,
            "contributions": c.contributions,
            "repo_role": c.repo_role,
            "suggested_tier": suggested_tier or "",
            "suggested_tier_code": tier_meta(suggested_tier)["code"] if suggested_tier else "",
            "sources": sources,
        })

    return {
        "repo": settings.repo,
        "strict_allowlist": not policy["auto_grant_repo_developers"],
        "repo_policy": policy,
        "has_github_api_token": bool(settings.github_api_token.strip()),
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


async def get_mcp_policy(db: AsyncSession) -> dict[str, Any]:
    row = await db.get(CatalogOverride, ("mcp_policy", "settings"))
    raw = row.value if (row is not None and isinstance(row.value, dict)) else {}
    return {
        "global_write_enabled": bool(raw.get("global_write_enabled", DEFAULT_MCP_POLICY["global_write_enabled"])),
        "max_active_tokens_per_user": max(1, min(20, int(raw.get("max_active_tokens_per_user", DEFAULT_MCP_POLICY["max_active_tokens_per_user"])))),
        "max_token_ttl_days": max(0, min(3650, int(raw.get("max_token_ttl_days", DEFAULT_MCP_POLICY["max_token_ttl_days"])))),
    }


async def update_mcp_policy(
    db: AsyncSession,
    *,
    actor: str,
    global_write_enabled: bool | None = None,
    max_active_tokens_per_user: int | None = None,
    max_token_ttl_days: int | None = None,
) -> dict[str, Any]:
    current = await get_mcp_policy(db)
    if global_write_enabled is not None:
        current["global_write_enabled"] = bool(global_write_enabled)
    if max_active_tokens_per_user is not None:
        current["max_active_tokens_per_user"] = max(1, min(20, int(max_active_tokens_per_user)))
    if max_token_ttl_days is not None:
        current["max_token_ttl_days"] = max(0, min(3650, int(max_token_ttl_days)))

    row = await db.get(CatalogOverride, ("mcp_policy", "settings"))
    if row is None:
        db.add(CatalogOverride(section="mcp_policy", key="settings", value=current, updated_by=actor))
    else:
        row.value = current
        row.updated_by = actor
    await record_audit(
        db,
        actor=actor,
        actor_tier="owner",
        category="mcp",
        action="update_policy",
        target="global",
        detail=current,
    )
    await db.commit()
    return current


def _token_status(t: McpToken, now=None) -> str:
    if t.revoked_at is not None:
        return "revoked"
    cur = now or utcnow()
    if t.expires_at is not None:
        exp = t.expires_at.replace(tzinfo=cur.tzinfo) if t.expires_at.tzinfo is None else t.expires_at
        if exp <= cur:
            return "expired"
    if t.is_disabled:
        return "disabled"
    return "active"


def _token_dict(t: McpToken, *, raw_secret: str | None = None, now=None) -> dict[str, Any]:
    d: dict[str, Any] = {
        "id": t.id,
        "prefix": t.prefix,
        "login": t.login,
        "label": t.label,
        "scopes": list(t.scopes or ["telemetry:read"]),
        "allowed_datasets": list(t.allowed_datasets or []),
        "is_disabled": bool(t.is_disabled),
        "call_count": int(t.call_count or 0),
        "last_tool": str(t.last_tool or ""),
        "created_at": int(t.created_at.timestamp()),
        "last_used_at": int(t.last_used_at.timestamp()) if t.last_used_at else 0,
        "expires_at": int(t.expires_at.timestamp()) if t.expires_at else 0,
        "revoked_at": int(t.revoked_at.timestamp()) if t.revoked_at else 0,
        "status": _token_status(t, now=now),
    }
    if raw_secret is not None:
        d["token"] = raw_secret
    return d


def _clean_allowed_datasets(raw: list[str] | None) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in raw or []:
        ds = str(item or "").strip()
        if ds and ds not in seen:
            seen.add(ds)
            out.append(ds)
    return out


async def create_mcp_token(
    db: AsyncSession,
    *,
    login: str,
    tier: str,
    label: str = "",
    allow_annotate: bool = False,
    scopes: list[str] | None = None,
    expires_in_days: int | None = None,
    allowed_datasets: list[str] | None = None,
) -> tuple[bool, str, dict[str, Any]]:
    norm = str(login or "").strip().lower()
    if not norm:
        return False, "invalid_login", {}

    policy = await get_mcp_policy(db)
    now = utcnow()
    existing = (
        await db.execute(
            select(McpToken).where(McpToken.login == norm, McpToken.revoked_at.is_(None))
        )
    ).scalars().all()
    active = [t for t in existing if _token_status(t, now=now) != "expired"]
    max_tokens = int(policy["max_active_tokens_per_user"])
    if len(active) >= max_tokens:
        return False, f"max_{max_tokens}_active_tokens_reached", {}

    norm_scopes = normalize_requested_scopes(
        scopes,
        rank=tier_rank(tier),
        allow_annotate=allow_annotate,
    )
    if not norm_scopes:
        return False, "no_valid_scopes_for_tier", {}

    max_ttl = int(policy["max_token_ttl_days"])
    eff_days: int | None = None
    if expires_in_days is not None and int(expires_in_days) > 0:
        eff_days = max(1, min(3650, int(expires_in_days)))
    if max_ttl > 0:
        if eff_days is None:
            eff_days = max_ttl
        else:
            eff_days = min(eff_days, max_ttl)
    exp_dt = (now + timedelta(days=eff_days)) if eff_days is not None else None
    clean_datasets = _clean_allowed_datasets(allowed_datasets)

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
        scopes=norm_scopes,
        allowed_datasets=clean_datasets,
        is_disabled=False,
        call_count=0,
        last_tool="",
        created_at=now,
        expires_at=exp_dt,
    )
    db.add(rec)
    await record_audit(
        db,
        actor=norm,
        actor_tier=tier,
        category="mcp",
        action="create_token",
        target=tid,
        detail={
            "label": clean_label,
            "scopes": norm_scopes,
            "allowed_datasets": clean_datasets,
            "expires_in_days": eff_days,
        },
    )
    await db.commit()
    return True, "ok", _token_dict(rec, raw_secret=raw_secret, now=now)


async def update_mcp_token(
    db: AsyncSession,
    settings: Settings,
    *,
    token_id: str,
    actor: str,
    is_owner: bool,
    label: str | None = None,
    scopes: list[str] | None = None,
    allowed_datasets: list[str] | None = None,
    is_disabled: bool | None = None,
) -> tuple[bool, str, dict[str, Any]]:
    rec = await db.get(McpToken, str(token_id or "").strip())
    if rec is None:
        return False, "token_not_found", {}
    if not is_owner and rec.login != actor.strip().lower():
        return False, "forbidden", {}
    if rec.revoked_at is not None:
        return False, "already_revoked", {}

    changes: dict[str, Any] = {}
    if label is not None:
        clean_label = str(label).strip()[:60] or "Coding Agent"
        if clean_label != rec.label:
            rec.label = clean_label
            changes["label"] = clean_label

    if scopes is not None:
        ok_owner, owner_tier = await resolve_user_access(db, settings, rec.login)
        owner_rank = tier_rank(owner_tier) if ok_owner else 0
        norm_scopes = normalize_requested_scopes(scopes, rank=owner_rank)
        if not norm_scopes:
            return False, "no_valid_scopes_for_tier", {}
        rec.scopes = norm_scopes
        changes["scopes"] = norm_scopes

    if allowed_datasets is not None:
        clean_datasets = _clean_allowed_datasets(allowed_datasets)
        rec.allowed_datasets = clean_datasets
        changes["allowed_datasets"] = clean_datasets

    if is_disabled is not None:
        rec.is_disabled = bool(is_disabled)
        changes["is_disabled"] = rec.is_disabled

    await record_audit(
        db,
        actor=actor,
        actor_tier="owner" if is_owner else "",
        category="mcp",
        action="update_token",
        target=rec.id,
        detail={"owner_login": rec.login, **changes},
    )
    await db.commit()
    await db.refresh(rec)
    return True, "ok", _token_dict(rec)


async def rotate_mcp_token(
    db: AsyncSession,
    settings: Settings,
    *,
    token_id: str,
    actor: str,
    is_owner: bool,
) -> tuple[bool, str, dict[str, Any]]:
    old_rec = await db.get(McpToken, str(token_id or "").strip())
    if old_rec is None:
        return False, "token_not_found", {}
    if not is_owner and old_rec.login != actor.strip().lower():
        return False, "forbidden", {}
    if old_rec.revoked_at is not None:
        return False, "already_revoked", {}

    now = utcnow()
    ok_owner, owner_tier = await resolve_user_access(db, settings, old_rec.login)
    if not ok_owner:
        return False, "access_revoked", {}

    old_rec.revoked_at = now
    norm_scopes = normalize_requested_scopes(list(old_rec.scopes or ["telemetry:read"]), rank=tier_rank(owner_tier))
    if not norm_scopes:
        norm_scopes = normalize_requested_scopes(None, rank=tier_rank(owner_tier))

    raw_secret = f"mpt_{secrets.token_hex(24)}"
    h = sha256_hex(raw_secret)
    tid = h[:12]
    prefix = f"{raw_secret[:10]}…{raw_secret[-4:]}"
    new_rec = McpToken(
        id=tid,
        token_hash=h,
        prefix=prefix,
        login=old_rec.login,
        label=old_rec.label,
        scopes=norm_scopes,
        allowed_datasets=list(old_rec.allowed_datasets or []),
        is_disabled=False,
        call_count=0,
        last_tool="",
        created_at=now,
        expires_at=old_rec.expires_at,
    )
    db.add(new_rec)
    await record_audit(
        db,
        actor=actor,
        actor_tier="owner" if is_owner else owner_tier,
        category="mcp",
        action="rotate_token",
        target=tid,
        detail={"replaced_token_id": old_rec.id, "owner_login": old_rec.login},
    )
    await db.commit()
    return True, "ok", _token_dict(new_rec, raw_secret=raw_secret, now=now)


async def revoke_user_mcp_tokens(
    db: AsyncSession,
    *,
    target_login: str,
    actor: str,
) -> tuple[bool, int]:
    norm = str(target_login or "").strip().lstrip("@").lower()
    if not norm:
        return False, 0
    rows = (
        await db.execute(
            select(McpToken).where(McpToken.login == norm, McpToken.revoked_at.is_(None))
        )
    ).scalars().all()
    now = utcnow()
    for r in rows:
        r.revoked_at = now
    await record_audit(
        db,
        actor=actor,
        actor_tier="owner",
        category="mcp",
        action="revoke_user_tokens",
        target=norm,
        detail={"revoked_count": len(rows)},
    )
    await db.commit()
    return True, len(rows)


async def verify_mcp_bearer_token(db: AsyncSession, raw_token: str) -> tuple[str, list[str], str, list[str]] | None:
    tok = str(raw_token or "").strip()
    if not tok.startswith("mpt_"):
        return None
    h = sha256_hex(tok)
    rec = (
        await db.execute(
            select(McpToken).where(McpToken.token_hash == h, McpToken.revoked_at.is_(None))
        )
    ).scalar_one_or_none()
    if rec is None or rec.is_disabled:
        return None
    now = utcnow()
    if rec.expires_at is not None:
        exp = rec.expires_at.replace(tzinfo=now.tzinfo) if rec.expires_at.tzinfo is None else rec.expires_at
        if exp <= now:
            return None
    rec.last_used_at = now
    await db.commit()
    return rec.login, list(rec.scopes or ["telemetry:read"]), rec.id, list(rec.allowed_datasets or [])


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
    now = utcnow()
    return [_token_dict(t, now=now) for t in rows]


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
    token_id: str = "",
) -> str:
    payload: dict[str, Any] = {
        "k": kind,
        "t": target,
        "u": login,
        "exp": int(time.time()) + DOWNLOAD_SIG_TTL_SECONDS,
    }
    if entry:
        payload["e"] = entry
    if token_id:
        payload["tid"] = token_id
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
    login, scopes, token_id, allowed_datasets = verified
    ctx = await build_user_context(
        db,
        settings,
        login=login,
        token_scopes=scopes,
        token_id=token_id,
        allowed_datasets=allowed_datasets,
    )
    if ctx is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="access_revoked_or_blocked")
    return ctx
