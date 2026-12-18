"""Owner-managed temporary invite codes for onboarding community annotators (zero-migration via CatalogOverride)."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
import re
import secrets
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.base import utcnow
from app.db.models import AccessRoster, BlockedUser, CatalogOverride
from app.services.auth_core import _find_identity_row, record_audit

INVITE_SECTION = "rbac_invite"
INVITE_COOKIE = "mp_invite_code"
INVITE_COOKIE_TTL_SECONDS = 600
INVITE_ALLOWED_TIERS = frozenset({"contributor", "core"})
_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_CODE_RE = re.compile(r"^[A-Z0-9][A-Z0-9-]{3,31}$")


def normalize_invite_code(raw: str | None) -> str:
    code = str(raw or "").strip().upper()
    if not code or not _CODE_RE.match(code):
        return ""
    return code


def _generate_code() -> str:
    p1 = "".join(secrets.choice(_ALPHABET) for _ in range(4))
    p2 = "".join(secrets.choice(_ALPHABET) for _ in range(4))
    return f"MP-{p1}-{p2}"


def _parse_iso_utc(raw: Any) -> datetime | None:
    if not raw or not isinstance(raw, str):
        return None
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            return dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def _invite_status(val: dict[str, Any], now: datetime) -> str:
    if val.get("revoked"):
        return "revoked"
    exp = _parse_iso_utc(val.get("expires_at"))
    if exp is not None and exp <= now:
        return "expired"
    max_uses = int(val.get("max_uses") or 0)
    used_count = int(val.get("used_count") or 0)
    if max_uses > 0 and used_count >= max_uses:
        return "exhausted"
    return "active"


def _invite_dict(code: str, val: dict[str, Any], now: datetime) -> dict[str, Any]:
    exp = _parse_iso_utc(val.get("expires_at"))
    created = _parse_iso_utc(val.get("created_at"))
    used_by = val.get("used_by") if isinstance(val.get("used_by"), list) else []
    return {
        "code": code,
        "tier": str(val.get("tier") or "contributor"),
        "note": str(val.get("note") or ""),
        "max_uses": int(val.get("max_uses") or 0),
        "used_count": int(val.get("used_count") or 0),
        "used_by": used_by[-30:],
        "status": _invite_status(val, now),
        "created_by": str(val.get("created_by") or ""),
        "created_at": int(created.timestamp()) if created else 0,
        "expires_at": int(exp.timestamp()) if exp else 0,
    }


async def list_invite_codes(db: AsyncSession) -> list[dict[str, Any]]:
    rows = (
        (await db.execute(select(CatalogOverride).where(CatalogOverride.section == INVITE_SECTION)))
        .scalars()
        .all()
    )
    now = utcnow()
    out = [
        _invite_dict(row.key, row.value if isinstance(row.value, dict) else {}, now)
        for row in rows
    ]
    order = {"active": 0, "exhausted": 1, "expired": 2, "revoked": 3}
    out.sort(key=lambda item: (order.get(item["status"], 9), -item["created_at"]))
    return out


async def create_invite_code(
    db: AsyncSession,
    *,
    actor: str,
    tier: str = "contributor",
    max_uses: int = 30,
    expires_in_days: int = 7,
    note: str = "",
) -> tuple[bool, str, dict[str, Any] | None]:
    target_tier = str(tier or "contributor").strip().lower()
    if target_tier not in INVITE_ALLOWED_TIERS:
        return False, "invalid_invite_tier", None
    clamped_uses = max(1, min(500, int(max_uses or 30)))
    clamped_days = max(1, min(90, int(expires_in_days or 7)))
    clean_note = str(note or "").strip()[:120]

    code = ""
    for _ in range(10):
        cand = _generate_code()
        if await db.get(CatalogOverride, (INVITE_SECTION, cand)) is None:
            code = cand
            break
    if not code:
        return False, "invite_generation_failed", None

    now = utcnow()
    exp = now + timedelta(days=clamped_days)
    payload: dict[str, Any] = {
        "tier": target_tier,
        "note": clean_note,
        "max_uses": clamped_uses,
        "used_count": 0,
        "used_by": [],
        "revoked": False,
        "created_by": actor.lower(),
        "created_at": now.isoformat(),
        "expires_at": exp.isoformat(),
    }
    db.add(
        CatalogOverride(
            section=INVITE_SECTION,
            key=code,
            value=payload,
            updated_by=actor.lower(),
        )
    )
    await record_audit(
        db,
        actor=actor,
        actor_tier="owner",
        category="rbac",
        action="create_invite_code",
        target=code,
        detail={"tier": target_tier, "max_uses": clamped_uses, "expires_in_days": clamped_days, "note": clean_note},
    )
    await db.commit()
    return True, "", _invite_dict(code, payload, now)


async def revoke_invite_code(
    db: AsyncSession,
    *,
    code: str,
    actor: str,
) -> tuple[bool, str]:
    norm = normalize_invite_code(code)
    if not norm:
        return False, "invite_not_found"
    row = await db.get(CatalogOverride, (INVITE_SECTION, norm))
    if row is None or not isinstance(row.value, dict):
        return False, "invite_not_found"
    next_val = dict(row.value)
    next_val["revoked"] = True
    next_val["revoked_by"] = actor.lower()
    next_val["revoked_at"] = utcnow().isoformat()
    row.value = next_val
    row.updated_by = actor.lower()
    await record_audit(
        db,
        actor=actor,
        actor_tier="owner",
        category="rbac",
        action="revoke_invite_code",
        target=norm,
        detail={},
    )
    await db.commit()
    return True, ""


async def redeem_invite_code_if_valid(
    db: AsyncSession,
    settings: Settings,
    *,
    code: str,
    login: str,
    github_id: int | None = None,
) -> tuple[bool, str]:
    """Redeem an active invite code for a GitHub-authenticated user not yet on the allowlist."""
    norm_code = normalize_invite_code(code)
    if not norm_code:
        return False, "invite_invalid"
    norm_login = str(login or "").strip().lower()
    if not norm_login:
        return False, "invalid_login"

    # Never allow a blocked account to bypass a block via an invite code.
    blocked = await _find_identity_row(db, BlockedUser, norm_login, github_id)
    if blocked is not None:
        return False, "blocked"

    bind = db.get_bind()
    stmt = select(CatalogOverride).where(
        CatalogOverride.section == INVITE_SECTION,
        CatalogOverride.key == norm_code,
    )
    if bind is not None and bind.dialect.name == "postgresql":
        stmt = stmt.with_for_update()
    row = (await db.execute(stmt)).scalar_one_or_none()
    if row is None or not isinstance(row.value, dict):
        return False, "invite_invalid"

    now = utcnow()
    val = dict(row.value)
    st = _invite_status(val, now)
    if st == "revoked":
        return False, "invite_revoked"
    if st == "expired":
        return False, "invite_expired"
    if st == "exhausted":
        return False, "invite_exhausted"

    target_tier = str(val.get("tier") or "contributor").strip().lower()
    if target_tier not in INVITE_ALLOWED_TIERS:
        target_tier = "contributor"

    existing = await _find_identity_row(db, AccessRoster, norm_login, github_id)
    if existing is None:
        note_suffix = f" · {val.get('note')}" if val.get("note") else ""
        db.add(
            AccessRoster(
                login=norm_login,
                github_id=github_id,
                tier=target_tier,
                note=f"邀请码 {norm_code}{note_suffix}"[:200],
                added_by=f"invite:{norm_code}",
            )
        )

    used_by = list(val.get("used_by") or [])
    if norm_login not in used_by:
        used_by.append(norm_login)
    val["used_count"] = int(val.get("used_count") or 0) + 1
    val["used_by"] = used_by[-100:]
    row.value = val
    row.updated_by = norm_login

    await record_audit(
        db,
        actor=norm_login,
        actor_tier=target_tier,
        category="rbac",
        action="redeem_invite_code",
        target=norm_code,
        detail={"tier": target_tier, "used_count": val["used_count"], "max_uses": val.get("max_uses")},
    )
    await db.commit()
    return True, target_tier
