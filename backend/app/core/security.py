"""Security primitives: HMAC signed tokens, path jails, and privacy sanitizers."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import time
from pathlib import Path
from typing import Any

_WIN_USER_PATH_RE = re.compile(r"[A-Za-z]:\\Users\\[^\\/\s\"'<>|]+", re.IGNORECASE)
_WIN_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s\"'<>|\r\n]+")
_UNIX_HOME_RE = re.compile(r"/(?:Users|home)/[^\s\"'<>|\r\n]+")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_IPV6_RE = re.compile(r"\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{0,4}\b")
_LONG_HEX_RE = re.compile(r"\b[0-9a-fA-F]{32,}\b")
_UID_RE = re.compile(r"\bUID[:\s=]*\d{5,}\b", re.IGNORECASE)


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def hmac_anon_client(secret: str, client_id: str, day_bucket: str) -> str:
    """Compute a non-reversible daily anonymous install hash (never store raw client_id)."""
    msg = f"{day_bucket}:{client_id}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()[:24]


def _b64u_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64u_decode(text: str) -> bytes:
    pad = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + pad)


def sign_token(secret: str, payload: dict[str, Any]) -> str:
    body = _b64u_encode(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    sig = _b64u_encode(hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
    return f"{body}.{sig}"


def verify_token(secret: str, token: str) -> dict[str, Any] | None:
    if not token or "." not in token:
        return None
    body, sig = token.split(".", 1)
    expected = _b64u_encode(hmac.new(secret.encode("utf-8"), body.encode("ascii"), hashlib.sha256).digest())
    if not hmac.compare_digest(sig, expected):
        return None
    try:
        data = json.loads(_b64u_decode(body).decode("utf-8"))
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    exp = data.get("exp")
    if isinstance(exp, (int, float)) and time.time() > float(exp):
        return None
    return data


def safe_resolve_under(root: Path, target: str | Path) -> Path | None:
    """Resolve `target` strictly inside `root`, rejecting traversal and symlink escapes."""
    try:
        root_resolved = root.resolve()
        candidate = (root_resolved / target).resolve()
        if not candidate.is_relative_to(root_resolved):
            return None
        return candidate
    except Exception:
        return None


def sanitize_error_text(text: str, max_len: int = 180) -> str:
    s = str(text or "").replace("\r", " ").replace("\n", " ").strip()
    s = _WIN_USER_PATH_RE.sub("<USER_DIR>", s)
    s = _WIN_PATH_RE.sub("<path>", s)
    s = _UNIX_HOME_RE.sub("<path>", s)
    s = _EMAIL_RE.sub("<email>", s)
    s = _IPV4_RE.sub("<ip>", s)
    s = _IPV6_RE.sub("<ipv6>", s)
    s = _UID_RE.sub("UID:<redacted>", s)
    s = _LONG_HEX_RE.sub("<id>", s)
    s = " ".join(s.split())
    if len(s) > max_len:
        s = s[: max_len - 1] + "…"
    return s


def sanitize_multiline_text(text: str, max_len: int = 16000) -> str:
    s = str(text or "")
    s = _WIN_USER_PATH_RE.sub(r"<USER_DIR>", s)
    s = _WIN_PATH_RE.sub("<path>", s)
    s = _UNIX_HOME_RE.sub("<path>", s)
    s = _EMAIL_RE.sub("<email>", s)
    s = _IPV4_RE.sub("<ip>", s)
    s = _IPV6_RE.sub("<ipv6>", s)
    s = _UID_RE.sub("UID:<redacted>", s)
    if len(s) > max_len:
        s = s[:max_len] + "\n... [truncated]"
    return s


def sanitize_ticket_for_tier(ticket: dict[str, Any], tier_rank: int) -> dict[str, Any]:
    """Strip sensitive submitter fields according to viewer RBAC rank."""
    out = dict(ticket)
    out.pop("ip_hash", None)
    if tier_rank < 4:
        out.pop("lookup_token", None)
        out.pop("status_url", None)
    if tier_rank < 3:
        out["contact"] = ""
        out["maintainer_note"] = ""
    return out
