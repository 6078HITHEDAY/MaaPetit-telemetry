"""GitHub OAuth 2.0 session & strict tiered explicit allowlist RBAC for MaaPetit Telemetry."""
from __future__ import annotations

import base64
import hashlib
import hmac
import http.client
import json
from pathlib import Path
import secrets
import socket
import ssl
import threading
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request

GITHUB_WEB_FALLBACK_IPS: tuple[str, ...] = (
    "140.82.112.4",
    "140.82.113.4",
    "140.82.114.4",
    "140.82.116.4",
    "140.82.121.4",
    "20.27.177.113",
)
GITHUB_API_FALLBACK_IPS: tuple[str, ...] = (
    "140.82.112.6",
    "140.82.113.6",
    "140.82.114.6",
    "140.82.116.6",
    "140.82.121.6",
)

_preferred_ip_lock = threading.Lock()
_preferred_ip: dict[str, str] = {}


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPSConnection connecting to a specific IP while verifying TLS cert for `server_hostname`."""

    def __init__(self, target_ip: str, server_hostname: str, timeout: float = 5.0) -> None:
        ctx = ssl.create_default_context()
        super().__init__(target_ip, 443, timeout=timeout, context=ctx)
        self._target_ip = target_ip
        self._server_hostname = server_hostname

    def connect(self) -> None:
        sock = socket.create_connection((self._target_ip, 443), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self._server_hostname)


def _github_https_json(
    hostname: str,
    path: str,
    *,
    method: str = "GET",
    headers: dict[str, str] | None = None,
    body: bytes | None = None,
    fallback_ips: tuple[str, ...] = (),
    timeout: float = 4.5,
) -> dict[str, Any] | list[Any]:
    """Perform an HTTPS request to GitHub with strict TLS verification and multi-IP failover.

    Solves mainland-CN DNS pinning to a throttled Azure/GitHub IP (e.g. 20.205.243.166)
    by failing over quickly (<4.5s) to other official GitHub IPs and remembering the
    fastest working IP for subsequent requests.
    """
    candidates: list[str] = []
    with _preferred_ip_lock:
        pref = _preferred_ip.get(hostname)
    if pref:
        candidates.append(pref)
    for ip in fallback_ips:
        if ip not in candidates:
            candidates.append(ip)
    try:
        for info in socket.getaddrinfo(hostname, 443, socket.AF_INET, socket.SOCK_STREAM):
            ip = str(info[4][0])
            if ip not in candidates:
                candidates.append(ip)
    except OSError:
        pass

    req_headers = dict(headers or {})
    req_headers["Host"] = hostname
    req_headers.setdefault("Connection", "close")
    if body is not None:
        req_headers.setdefault("Content-Length", str(len(body)))

    last_exc: Exception | None = None
    for ip in candidates[:5]:
        conn: _PinnedHTTPSConnection | None = None
        try:
            conn = _PinnedHTTPSConnection(ip, hostname, timeout=timeout)
            conn.request(method, path, body=body, headers=req_headers)
            resp = conn.getresponse()
            raw = resp.read(4 * 1024 * 1024)
            if resp.status < 200 or resp.status >= 300:
                raise RuntimeError(f"GitHub HTTP {resp.status}")
            with _preferred_ip_lock:
                _preferred_ip[hostname] = ip
            return json.loads(raw.decode("utf-8", errors="replace"))
        except (OSError, TimeoutError, ssl.SSLError, http.client.HTTPException) as exc:
            last_exc = exc
            continue
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
    if last_exc is not None:
        raise last_exc
    raise RuntimeError(f"github_connect_failed:{hostname}")

SESSION_COOKIE = "mp_telemetry_session"
STATE_COOKIE = "mp_telemetry_oauth_state"
SESSION_TTL_SECONDS = 7 * 86400
STATE_TTL_SECONDS = 600
CONTRIBUTOR_CACHE_TTL_SECONDS = 900

TIERS: dict[str, dict[str, Any]] = {
    "contributor": {
        "rank": 1,
        "code": "L1",
        "label": "贡献者",
        "desc": "总览趋势、全功能健康与版本矩阵、环境与性能画像",
    },
    "core": {
        "rank": 2,
        "code": "L2",
        "label": "核心协作者",
        "desc": "含 L1 + 钓鱼漏斗、砍树白线 A/B、双版本 Diff、脱敏故障排行与只读反馈看板",
    },
    "maintainer": {
        "rank": 3,
        "code": "L3",
        "label": "视觉维护者",
        "desc": "含 L1/L2 + 脱敏视觉样本库 + 反馈看板协作分诊 + 私有手标训练数据集库",
    },
    "owner": {
        "rank": 4,
        "code": "Owner",
        "label": "所有者",
        "desc": "全部数据视图 + 分级名单审批管理台",
    },
}

ASSIGNABLE_TIERS = ("contributor", "core", "maintainer")

# Initial roster is empty in source control; manage approved members at runtime via
# data/access_roster.json (or via the Owner Admin console).
DEFAULT_INITIAL_ROSTER: dict[str, list[str]] = {
    "maintainer": [],
    "core": [],
    "contributor": [],
}


def tier_rank(tier: str) -> int:
    return int(TIERS.get(str(tier or "").strip().lower(), {}).get("rank", 0))


def permissions_for_tier(tier: str) -> dict[str, bool]:
    r = tier_rank(tier)
    return {
        "overview": r >= 1,
        "features": r >= 1,
        "env": r >= 1,
        "fishing_deep": r >= 2,
        "tree_ab": r >= 2,
        "release_diff": r >= 2,
        "errors": r >= 2,
        "errors_triage": r >= 3,
        "bundles": r >= 3,
        "feedback_read": r >= 2,
        "feedback_triage": r >= 3,
        "feedback_delete": r >= 4,
        "samples": r >= 3,
        "datasets": r >= 3,
        "admin": r >= 4,
    }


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


def parse_cookies(header_value: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for part in str(header_value or "").split(";"):
        if "=" not in part:
            continue
        k, v = part.split("=", 1)
        out[k.strip()] = v.strip()
    return out


class ContributorAuth:
    """Strict explicit tiered allowlist RBAC with GitHub OAuth 2.0 authentication.

    Never auto-grants access from public GitHub contributors/PRs; GitHub sync is
    strictly advisory so the owner can review candidates and explicitly approve
    each member into L1/L2/L3.
    """

    def __init__(
        self,
        *,
        public_origin: str,
        session_secret: str,
        github_client_id: str,
        github_client_secret: str,
        repo: str = "architect9331/MaaPetit",
        owner_logins: list[str] | None = None,
        extra_allowed_logins: list[str] | None = None,
        github_api_token: str = "",
        github_relay_url: str = "",
        github_relay_token: str = "",
        roster_file: Path | None = None,
        legacy_overrides_file: Path | None = None,
    ) -> None:
        self.public_origin = public_origin.rstrip("/")
        self.session_secret = session_secret
        self.github_client_id = github_client_id.strip()
        self.github_client_secret = github_client_secret.strip()
        self.repo = repo.strip()
        self.owner_logins = {x.strip().lower() for x in (owner_logins or ["architect9331"]) if x.strip()}
        self.config_extra = {x.strip().lower() for x in (extra_allowed_logins or []) if x.strip()}
        self.github_api_token = github_api_token.strip()
        self.github_relay_url = github_relay_url.strip().rstrip("/")
        self.github_relay_token = github_relay_token.strip()
        self.roster_file = Path(roster_file) if roster_file else None
        self.legacy_overrides_file = Path(legacy_overrides_file) if legacy_overrides_file else None

        self._lock = threading.Lock()
        self._file_lock = threading.Lock()
        self._gh_contributors: set[str] = set()
        self._gh_collaborators: set[str] = set()
        self._gh_pr_authors: set[str] = set()
        self._gh_synced_at: float = 0.0
        self._gh_last_error: str = ""

        self._ensure_roster_initialized()

    @property
    def oauth_configured(self) -> bool:
        return bool(self.github_client_id and self.github_client_secret)

    @property
    def callback_url(self) -> str:
        return f"{self.public_origin}/auth/github/callback"

    def _ensure_roster_initialized(self) -> None:
        if not self.roster_file or self.roster_file.is_file():
            return
        members: dict[str, dict[str, Any]] = {}
        now = int(time.time())
        for tname in ASSIGNABLE_TIERS:
            for login in DEFAULT_INITIAL_ROSTER.get(tname, []):
                norm = login.strip().lower()
                if norm and norm not in self.owner_logins:
                    members[norm] = {
                        "tier": tname,
                        "added_at": now,
                        "updated_at": now,
                        "added_by": "initial_approved",
                        "note": "",
                    }
        for login in self.config_extra:
            if login and login not in self.owner_logins and login not in members:
                members[login] = {
                    "tier": "contributor",
                    "added_at": now,
                    "updated_at": now,
                    "added_by": "config_migration",
                    "note": "",
                }
        blocked: list[str] = []
        if self.legacy_overrides_file and self.legacy_overrides_file.is_file():
            try:
                old = json.loads(self.legacy_overrides_file.read_text(encoding="utf-8"))
                blocked = sorted({str(x).strip().lower() for x in old.get("block", []) if str(x).strip()})
                for login in blocked:
                    members.pop(login, None)
            except Exception:
                pass
        payload = {
            "schema_version": 2,
            "members": members,
            "blocked": blocked,
            "audit_log": [
                {
                    "ts": now,
                    "actor": "architect9331",
                    "action": "init_roster",
                    "target": f"{len(members)} members",
                    "tier": "",
                    "prev_tier": "",
                    "note": "Owner-approved initial tiered roster",
                }
            ],
            "updated_at": now,
        }
        self._write_roster_data(payload)

    def _read_roster_data(self) -> dict[str, Any]:
        if not self.roster_file or not self.roster_file.is_file():
            return {"schema_version": 2, "members": {}, "blocked": [], "audit_log": [], "updated_at": 0}
        try:
            data = json.loads(self.roster_file.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                raise ValueError()
            members = data.get("members") if isinstance(data.get("members"), dict) else {}
            blocked = data.get("blocked") if isinstance(data.get("blocked"), list) else []
            audit = data.get("audit_log") if isinstance(data.get("audit_log"), list) else []
            return {
                "schema_version": 2,
                "members": members,
                "blocked": [str(x).strip().lower() for x in blocked if str(x).strip()],
                "audit_log": audit[-120:],
                "updated_at": int(data.get("updated_at") or 0),
            }
        except Exception:
            return {"schema_version": 2, "members": {}, "blocked": [], "audit_log": [], "updated_at": 0}

    def _write_roster_data(self, payload: dict[str, Any]) -> None:
        if not self.roster_file:
            return
        self.roster_file.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.roster_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp.replace(self.roster_file)

    def _relay_request_json(
        self,
        rel_path: str,
        *,
        method: str = "GET",
        headers: dict[str, str] | None = None,
        body: bytes | None = None,
        timeout: float = 10.0,
    ) -> Any:
        url = f"{self.github_relay_url}/{rel_path.lstrip('/')}"
        req_headers = dict(headers or {})
        req_headers["X-Relay-Token"] = self.github_relay_token
        req = urllib.request.Request(url, data=body, headers=req_headers, method=method)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read(4 * 1024 * 1024).decode("utf-8", errors="replace"))

    def _gh_get(self, url: str, token: str = "") -> Any:
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "MaaPetit-Telemetry-Dashboard/2.0",
        }
        use_tok = token or self.github_api_token
        if use_tok:
            headers["Authorization"] = f"Bearer {use_tok}"
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname or "api.github.com"
        path = parsed.path + (f"?{parsed.query}" if parsed.query else "")
        if self.github_relay_url and self.github_relay_token and host == "api.github.com":
            return self._relay_request_json(f"api/{path.lstrip('/')}", method="GET", headers=headers, timeout=10.0)
        fb = GITHUB_API_FALLBACK_IPS if host == "api.github.com" else GITHUB_WEB_FALLBACK_IPS
        return _github_https_json(host, path, method="GET", headers=headers, fallback_ips=fb, timeout=5.0)

    def sync_github_roster(self, force: bool = False) -> None:
        """Fetch public repo contributors/PR authors strictly as an owner-facing reference list."""
        now = time.time()
        with self._lock:
            if not force and self._gh_synced_at and (now - self._gh_synced_at) < CONTRIBUTOR_CACHE_TTL_SECONDS:
                return

        contributors: set[str] = set()
        collaborators: set[str] = set()
        pr_authors: set[str] = set()
        err_msgs: list[str] = []

        try:
            data = self._gh_get(f"https://api.github.com/repos/{self.repo}/contributors?per_page=100")
            if isinstance(data, list):
                for u in data:
                    login = str((u or {}).get("login") or "").strip().lower()
                    if login and not login.endswith("[bot]"):
                        contributors.add(login)
        except Exception as exc:
            err_msgs.append(f"contributors:{type(exc).__name__}")

        try:
            prs = self._gh_get(f"https://api.github.com/repos/{self.repo}/pulls?state=all&per_page=100")
            if isinstance(prs, list):
                for pr in prs:
                    login = str(((pr or {}).get("user") or {}).get("login") or "").strip().lower()
                    if login and not login.endswith("[bot]"):
                        pr_authors.add(login)
        except Exception as exc:
            err_msgs.append(f"pulls:{type(exc).__name__}")

        if self.github_api_token:
            try:
                collabs = self._gh_get(f"https://api.github.com/repos/{self.repo}/collaborators?per_page=100")
                if isinstance(collabs, list):
                    for u in collabs:
                        login = str((u or {}).get("login") or "").strip().lower()
                        if login and not login.endswith("[bot]"):
                            collaborators.add(login)
            except Exception as exc:
                err_msgs.append(f"collaborators:{type(exc).__name__}")

        with self._lock:
            if contributors:
                self._gh_contributors = contributors
            if collaborators:
                self._gh_collaborators = collaborators
            if pr_authors:
                self._gh_pr_authors = pr_authors
            self._gh_synced_at = time.time()
            self._gh_last_error = "; ".join(err_msgs)

    def check_access(self, login: str) -> tuple[bool, str]:
        """Strictly authorize ONLY owners and explicitly approved roster members."""
        norm = str(login or "").strip().lower()
        if not norm:
            return False, "unauthenticated"
        if norm in self.owner_logins:
            return True, "owner"

        data = self._read_roster_data()
        if norm in set(data["blocked"]):
            return False, "blocked"
        entry = data["members"].get(norm)
        if isinstance(entry, dict):
            t = str(entry.get("tier") or "").strip().lower()
            if t in ASSIGNABLE_TIERS:
                return True, t
        return False, "not_in_allowlist"

    def mutate_roster(
        self,
        *,
        actor: str,
        action: str,
        login: str,
        tier: str = "",
        note: str = "",
    ) -> tuple[bool, str, dict[str, Any]]:
        norm = str(login or "").strip().lstrip("@").lower()
        if not norm or len(norm) > 40 or not all(ch.isalnum() or ch in "-_" for ch in norm):
            return False, "invalid_login", {}
        if norm in self.owner_logins:
            return False, "cannot_modify_owner", {}

        with self._file_lock:
            data = self._read_roster_data()
            members: dict[str, dict[str, Any]] = dict(data["members"])
            blocked: set[str] = set(data["blocked"])
            audit: list[dict[str, Any]] = list(data["audit_log"])
            now = int(time.time())
            prev_entry = members.get(norm)
            prev_tier = str(prev_entry.get("tier") or "") if isinstance(prev_entry, dict) else ""
            clean_note = str(note or "").strip()[:120]

            if action == "set_tier":
                target_tier = str(tier or "").strip().lower()
                if target_tier not in ASSIGNABLE_TIERS:
                    return False, "invalid_tier", {}
                blocked.discard(norm)
                members[norm] = {
                    "tier": target_tier,
                    "added_at": int(prev_entry.get("added_at") or now) if isinstance(prev_entry, dict) else now,
                    "updated_at": now,
                    "added_by": actor,
                    "note": clean_note or (str(prev_entry.get("note") or "") if isinstance(prev_entry, dict) else ""),
                }
                audit.append({
                    "ts": now,
                    "actor": actor,
                    "action": "upgrade_or_set" if prev_tier else "add_member",
                    "target": norm,
                    "tier": target_tier,
                    "prev_tier": prev_tier,
                    "note": clean_note,
                })
            elif action == "remove":
                members.pop(norm, None)
                audit.append({
                    "ts": now,
                    "actor": actor,
                    "action": "remove_member",
                    "target": norm,
                    "tier": "",
                    "prev_tier": prev_tier,
                    "note": clean_note,
                })
            elif action == "block":
                members.pop(norm, None)
                blocked.add(norm)
                audit.append({
                    "ts": now,
                    "actor": actor,
                    "action": "block_member",
                    "target": norm,
                    "tier": "blocked",
                    "prev_tier": prev_tier,
                    "note": clean_note,
                })
            elif action == "unblock":
                blocked.discard(norm)
                audit.append({
                    "ts": now,
                    "actor": actor,
                    "action": "unblock_member",
                    "target": norm,
                    "tier": "",
                    "prev_tier": "blocked",
                    "note": clean_note,
                })
            else:
                return False, "invalid_action", {}

            new_payload = {
                "schema_version": 2,
                "members": members,
                "blocked": sorted(blocked),
                "audit_log": audit[-120:],
                "updated_at": now,
            }
            self._write_roster_data(new_payload)
        return True, "ok", self.get_roster_snapshot()

    def get_roster_snapshot(self) -> dict[str, Any]:
        self.sync_github_roster(force=False)
        data = self._read_roster_data()
        members_map: dict[str, dict[str, Any]] = data["members"]
        blocked_set = set(data["blocked"])
        approved_set = set(members_map.keys()) | self.owner_logins

        members_list = []
        for login, info in sorted(
            members_map.items(),
            key=lambda kv: (-tier_rank(str((kv[1] or {}).get("tier") or "")), kv[0]),
        ):
            t = str((info or {}).get("tier") or "contributor")
            members_list.append({
                "login": login,
                "tier": t,
                "tier_rank": tier_rank(t),
                "tier_code": TIERS.get(t, {}).get("code", "L1"),
                "tier_label": TIERS.get(t, {}).get("label", t),
                "added_at": int((info or {}).get("added_at") or 0),
                "updated_at": int((info or {}).get("updated_at") or 0),
                "added_by": str((info or {}).get("added_by") or ""),
                "note": str((info or {}).get("note") or ""),
            })

        with self._lock:
            gh_all = self._gh_collaborators | self._gh_contributors | self._gh_pr_authors
            candidates = []
            for login in sorted(gh_all - approved_set - blocked_set):
                sources = []
                if login in self._gh_collaborators:
                    sources.append("collaborator")
                if login in self._gh_contributors:
                    sources.append("contributor")
                if login in self._gh_pr_authors:
                    sources.append("pr_author")
                candidates.append({"login": login, "sources": sources})
            synced_at = int(self._gh_synced_at)
            last_error = self._gh_last_error

        return {
            "repo": self.repo,
            "strict_allowlist": True,
            "tiers": TIERS,
            "owners": sorted(self.owner_logins),
            "members": members_list,
            "blocked": sorted(blocked_set),
            "candidates": candidates,
            "audit_log": list(reversed(data["audit_log"][-40:])),
            "synced_at": synced_at,
            "last_error": last_error,
        }

    def build_oauth_start(self) -> tuple[str, str]:
        nonce = secrets.token_hex(16)
        state_tok = sign_token(
            self.session_secret,
            {"nonce": nonce, "exp": int(time.time()) + STATE_TTL_SECONDS},
        )
        qs = urllib.parse.urlencode({
            "client_id": self.github_client_id,
            "redirect_uri": self.callback_url,
            "scope": "read:user",
            "state": state_tok,
        })
        return f"https://github.com/login/oauth/authorize?{qs}", state_tok

    def make_state_cookie(self, state_tok: str) -> str:
        secure = "; Secure" if self.public_origin.startswith("https://") else ""
        return (
            f"{STATE_COOKIE}={state_tok}; Path=/; HttpOnly; SameSite=Lax; "
            f"Max-Age={STATE_TTL_SECONDS}{secure}"
        )

    def clear_state_cookie(self) -> str:
        secure = "; Secure" if self.public_origin.startswith("https://") else ""
        return f"{STATE_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{secure}"

    def verify_oauth_state(self, cookie_header: str, state_param: str) -> bool:
        if not state_param:
            return False
        cookies = parse_cookies(cookie_header)
        cookie_state = cookies.get(STATE_COOKIE, "")
        if not cookie_state or not hmac.compare_digest(cookie_state, state_param):
            return False
        return verify_token(self.session_secret, state_param) is not None

    def exchange_code_for_user(self, code: str) -> dict[str, Any]:
        form = urllib.parse.urlencode({
            "client_id": self.github_client_id,
            "client_secret": self.github_client_secret,
            "code": code,
            "redirect_uri": self.callback_url,
        }).encode("utf-8")
        req_headers = {
            "Accept": "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "MaaPetit-Telemetry-Dashboard/2.0",
        }
        if self.github_relay_url and self.github_relay_token:
            tok_data = self._relay_request_json(
                "login/oauth/access_token",
                method="POST",
                headers=req_headers,
                body=form,
                timeout=10.0,
            )
        else:
            tok_data = _github_https_json(
                "github.com",
                "/login/oauth/access_token",
                method="POST",
                headers=req_headers,
                body=form,
                fallback_ips=GITHUB_WEB_FALLBACK_IPS,
                timeout=5.0,
            )
        if not isinstance(tok_data, dict):
            raise RuntimeError("invalid_oauth_response")
        access_token = str(tok_data.get("access_token") or "").strip()
        if not access_token:
            err = tok_data.get("error_description") or tok_data.get("error") or "oauth_exchange_failed"
            raise RuntimeError(str(err))
        profile = self._gh_get("https://api.github.com/user", token=access_token)
        login = str((profile or {}).get("login") or "").strip()
        if not login:
            raise RuntimeError("empty_github_login")
        return {
            "login": login,
            "name": str((profile or {}).get("name") or login),
            "avatar_url": str((profile or {}).get("avatar_url") or ""),
        }

    def issue_session_cookie(self, user: dict[str, Any], tier: str) -> str:
        now = int(time.time())
        payload = {
            "login": user["login"],
            "name": user.get("name") or user["login"],
            "avatar_url": user.get("avatar_url") or "",
            "tier": tier,
            "iat": now,
            "exp": now + SESSION_TTL_SECONDS,
        }
        tok = sign_token(self.session_secret, payload)
        secure = "; Secure" if self.public_origin.startswith("https://") else ""
        return (
            f"{SESSION_COOKIE}={tok}; Path=/; HttpOnly; SameSite=Lax; "
            f"Max-Age={SESSION_TTL_SECONDS}{secure}"
        )

    def clear_session_cookie(self) -> str:
        secure = "; Secure" if self.public_origin.startswith("https://") else ""
        return f"{SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0{secure}"

    def get_session_user(self, cookie_header: str) -> dict[str, Any] | None:
        """Verify session cookie AND live-check current tier so removals/downgrades apply immediately."""
        cookies = parse_cookies(cookie_header)
        tok = cookies.get(SESSION_COOKIE, "")
        if not tok:
            return None
        payload = verify_token(self.session_secret, tok)
        if not payload or not payload.get("login"):
            return None
        ok, live_tier = self.check_access(str(payload["login"]))
        if not ok:
            return None
        info = TIERS.get(live_tier, TIERS["contributor"])
        return {
            "login": payload["login"],
            "name": payload.get("name") or payload["login"],
            "avatar_url": payload.get("avatar_url") or "",
            "role": live_tier,
            "tier": live_tier,
            "tier_rank": info["rank"],
            "tier_code": info["code"],
            "tier_label": info["label"],
            "is_admin": live_tier == "owner",
            "permissions": permissions_for_tier(live_tier),
        }
