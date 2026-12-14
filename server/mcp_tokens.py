"""Personal Access Tokens (PAT), short-lived signed downloads, access requests & MCP audit.

Tokens are stored strictly as SHA-256 hashes (plaintext shown only once at creation).
Every MCP request re-verifies the user's live RBAC tier against access_roster.json.
"""

from __future__ import annotations

import hashlib
import json
import secrets
import threading
import time
from pathlib import Path
from typing import Any

from auth import TIERS, sign_token, tier_rank, verify_token

MAX_ACTIVE_TOKENS_PER_USER = 5
DOWNLOAD_SIG_TTL_SECONDS = 600  # 10 minutes


def _sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class McpTokenStore:
    def __init__(
        self,
        *,
        tokens_file: Path,
        requests_file: Path,
        audit_file: Path,
        session_secret: str,
    ) -> None:
        self.tokens_file = Path(tokens_file)
        self.requests_file = Path(requests_file)
        self.audit_file = Path(audit_file)
        self.session_secret = session_secret
        self._lock = threading.Lock()

    # ------------------------------------------------------------------ #
    # Internal JSON persistence helpers
    # ------------------------------------------------------------------ #
    def _read_json(self, path: Path, default: dict[str, Any]) -> dict[str, Any]:
        if not path.is_file():
            return dict(default)
        try:
            obj = json.loads(path.read_text(encoding="utf-8"))
            return obj if isinstance(obj, dict) else dict(default)
        except Exception:
            return dict(default)

    def _write_json(self, path: Path, payload: dict[str, Any]) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        try:
            tmp.chmod(0o600)
        except OSError:
            pass
        tmp.replace(path)

    # ------------------------------------------------------------------ #
    # Personal Access Tokens (PAT)
    # ------------------------------------------------------------------ #
    def create_token(self, login: str, label: str = "") -> tuple[bool, str, dict[str, Any]]:
        norm = str(login or "").strip().lower()
        if not norm:
            return False, "invalid_login", {}
        clean_label = str(label or "").strip()[:60] or "Coding Agent"
        now = int(time.time())

        with self._lock:
            data = self._read_json(self.tokens_file, {"tokens": []})
            tokens: list[dict[str, Any]] = list(data.get("tokens") or [])
            active_mine = [t for t in tokens if t.get("login") == norm and not t.get("revoked_at")]
            if len(active_mine) >= MAX_ACTIVE_TOKENS_PER_USER:
                return False, f"max_{MAX_ACTIVE_TOKENS_PER_USER}_active_tokens_reached", {}

            raw_secret = f"mpt_{secrets.token_hex(24)}"
            h = _sha256_hex(raw_secret)
            tid = h[:12]
            rec = {
                "id": tid,
                "hash": h,
                "prefix": f"{raw_secret[:10]}…{raw_secret[-4:]}",
                "login": norm,
                "label": clean_label,
                "created_at": now,
                "last_used_at": 0,
                "revoked_at": 0,
            }
            tokens.append(rec)
            self._write_json(self.tokens_file, {"tokens": tokens})

        return True, "ok", {
            "id": tid,
            "token": raw_secret,  # Returned ONCE only
            "prefix": rec["prefix"],
            "label": clean_label,
            "created_at": now,
        }

    def list_tokens(self, *, login: str = "", include_revoked: bool = False) -> list[dict[str, Any]]:
        norm = str(login or "").strip().lower()
        with self._lock:
            data = self._read_json(self.tokens_file, {"tokens": []})
            tokens = list(data.get("tokens") or [])
        out = []
        for t in reversed(tokens):
            if norm and t.get("login") != norm:
                continue
            if not include_revoked and t.get("revoked_at"):
                continue
            out.append({
                "id": t.get("id", ""),
                "prefix": t.get("prefix", ""),
                "login": t.get("login", ""),
                "label": t.get("label", ""),
                "created_at": int(t.get("created_at") or 0),
                "last_used_at": int(t.get("last_used_at") or 0),
                "revoked_at": int(t.get("revoked_at") or 0),
            })
        return out

    def revoke_token(self, token_id: str, *, actor_login: str, is_owner: bool = False) -> tuple[bool, str]:
        tid = str(token_id or "").strip()
        actor = str(actor_login or "").strip().lower()
        if not tid:
            return False, "missing_token_id"
        now = int(time.time())
        with self._lock:
            data = self._read_json(self.tokens_file, {"tokens": []})
            tokens = list(data.get("tokens") or [])
            found = False
            for t in tokens:
                if t.get("id") == tid:
                    if not is_owner and t.get("login") != actor:
                        return False, "forbidden"
                    t["revoked_at"] = now
                    found = True
                    break
            if not found:
                return False, "token_not_found"
            self._write_json(self.tokens_file, {"tokens": tokens})
        return True, "ok"

    def verify_bearer(self, auth_header: str) -> tuple[str, str] | None:
        raw = str(auth_header or "").strip()
        if not raw.lower().startswith("bearer "):
            return None
        tok = raw[7:].strip()
        if not tok.startswith("mpt_") or len(tok) < 20:
            return None
        h = _sha256_hex(tok)
        now = int(time.time())
        with self._lock:
            data = self._read_json(self.tokens_file, {"tokens": []})
            tokens = list(data.get("tokens") or [])
            for t in tokens:
                if t.get("hash") == h and not t.get("revoked_at"):
                    if now - int(t.get("last_used_at") or 0) >= 60:
                        t["last_used_at"] = now
                        self._write_json(self.tokens_file, {"tokens": tokens})
                    return str(t.get("login") or ""), str(t.get("id") or "")
        return None

    # ------------------------------------------------------------------ #
    # Short-lived signed download URLs (HMAC-SHA256, 10 min TTL)
    # ------------------------------------------------------------------ #
    def issue_download_sig(self, *, kind: str, target: str, login: str, entry: str = "") -> str:
        payload: dict[str, Any] = {
            "purpose": "mcp_download",
            "kind": kind,
            "target": target,
            "login": str(login).strip().lower(),
            "exp": int(time.time()) + DOWNLOAD_SIG_TTL_SECONDS,
        }
        if entry:
            payload["entry"] = entry
        return sign_token(self.session_secret, payload)

    def verify_download_sig(self, sig: str) -> dict[str, Any] | None:
        payload = verify_token(self.session_secret, str(sig or "").strip())
        if not payload or payload.get("purpose") != "mcp_download":
            return None
        return payload

    # ------------------------------------------------------------------ #
    # Self-service Tier Upgrade / Dataset Access Request Queue
    # ------------------------------------------------------------------ #
    def submit_request(
        self,
        *,
        login: str,
        current_tier: str,
        requested_tier: str,
        reason: str,
        source: str = "web",
    ) -> tuple[bool, str, dict[str, Any]]:
        norm = str(login or "").strip().lower()
        req_tier = str(requested_tier or "").strip().lower()
        if req_tier not in ("core", "maintainer"):
            return False, "requested_tier_must_be_core_or_maintainer", {}
        if tier_rank(current_tier) >= tier_rank(req_tier):
            return False, "already_has_requested_or_higher_tier", {}
        clean_reason = str(reason or "").strip()[:500]
        if len(clean_reason) < 4:
            return False, "reason_too_short", {}

        now = int(time.time())
        with self._lock:
            data = self._read_json(self.requests_file, {"requests": []})
            reqs: list[dict[str, Any]] = list(data.get("requests") or [])
            # Update existing pending request for the same user instead of spamming duplicates
            for r in reqs:
                if r.get("login") == norm and r.get("status") == "pending":
                    r["current_tier"] = current_tier
                    r["requested_tier"] = req_tier
                    r["reason"] = clean_reason
                    r["source"] = source
                    r["updated_at"] = now
                    self._write_json(self.requests_file, {"requests": reqs[-200:]})
                    return True, "updated_existing_pending", dict(r)

            req_id = f"REQ-{time.strftime('%Y%m%d', time.gmtime(now))}-{secrets.token_hex(2).upper()}"
            rec = {
                "id": req_id,
                "login": norm,
                "current_tier": current_tier,
                "requested_tier": req_tier,
                "requested_label": TIERS.get(req_tier, {}).get("label", req_tier),
                "reason": clean_reason,
                "source": source,
                "status": "pending",
                "created_at": now,
                "updated_at": now,
                "decided_at": 0,
                "decided_by": "",
                "decision_note": "",
            }
            reqs.append(rec)
            self._write_json(self.requests_file, {"requests": reqs[-200:]})
        return True, "ok", rec

    def list_requests(self, *, login: str = "", status: str = "") -> list[dict[str, Any]]:
        norm = str(login or "").strip().lower()
        st = str(status or "").strip().lower()
        with self._lock:
            data = self._read_json(self.requests_file, {"requests": []})
            reqs = list(data.get("requests") or [])
        out = []
        for r in reversed(reqs):
            if norm and r.get("login") != norm:
                continue
            if st and st != "all" and r.get("status") != st:
                continue
            out.append(r)
        return out

    def decide_request(
        self,
        *,
        req_id: str,
        decision: str,
        actor: str,
        note: str = "",
    ) -> tuple[bool, str, dict[str, Any]]:
        dec = str(decision or "").strip().lower()
        if dec not in ("approved", "rejected"):
            return False, "invalid_decision", {}
        now = int(time.time())
        with self._lock:
            data = self._read_json(self.requests_file, {"requests": []})
            reqs = list(data.get("requests") or [])
            for r in reqs:
                if r.get("id") == req_id:
                    if r.get("status") != "pending":
                        return False, "request_already_decided", {}
                    r["status"] = dec
                    r["decided_at"] = now
                    r["decided_by"] = str(actor or "")
                    r["decision_note"] = str(note or "").strip()[:240]
                    r["updated_at"] = now
                    self._write_json(self.requests_file, {"requests": reqs})
                    return True, "ok", dict(r)
        return False, "request_not_found", {}

    # ------------------------------------------------------------------ #
    # MCP Audit Log
    # ------------------------------------------------------------------ #
    def record_mcp_call(
        self,
        *,
        login: str,
        tier: str,
        tool: str,
        ok: bool,
        duration_ms: int,
        args_hint: str = "",
    ) -> None:
        entry = {
            "ts": int(time.time()),
            "login": str(login),
            "tier": str(tier),
            "tool": str(tool),
            "ok": bool(ok),
            "duration_ms": int(duration_ms),
            "args_hint": str(args_hint)[:160],
        }
        try:
            self.audit_file.parent.mkdir(parents=True, exist_ok=True)
            with self._lock, self.audit_file.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(entry, ensure_ascii=False) + "\n")
        except Exception:
            pass

    def read_recent_audit(self, limit: int = 40) -> list[dict[str, Any]]:
        if not self.audit_file.is_file():
            return []
        rows: list[dict[str, Any]] = []
        try:
            for line in self.audit_file.read_text(encoding="utf-8", errors="replace").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                    if isinstance(obj, dict):
                        rows.append(obj)
                except Exception:
                    continue
        except Exception:
            return []
        return list(reversed(rows[-limit:]))
