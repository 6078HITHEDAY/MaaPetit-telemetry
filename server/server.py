#!/usr/bin/env python3
"""MaaPetit Contributor Telemetry Dashboard server (telemetry.maapetit.com).

Stdlib-only Python 3 HTTP server:
- GitHub OAuth 2.0 login backed by strict explicit tiered allowlist RBAC
  (L1 contributor / L2 core / L3 maintainer / Owner).
- Aggregates privacy-safe feature health, version regression & release diff,
  fishing deep funnels, tree-chopping white-line A/B, navigation/rhythm/assist,
  and environment/performance profiles from the configured telemetry directory.
- Surfaces sanitized GlitchTip error leaderboards & structured logs (L2+),
  UID-masked visual samples gallery, private datasets, and audited failure ZIP
  inspection (L3+), never exposing raw client IDs.
"""
from __future__ import annotations

from html import escape
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import secrets
import sys
from typing import Any
from urllib.parse import parse_qs, urlsplit

from aggregator import TelemetryStore, filter_dashboard_for_tier
from auth import ContributorAuth, TIERS, permissions_for_tier, tier_rank
from bundles_store import FailureBundleStore
from datasets_store import DatasetVaultStore
from feedback_client import FeedbackClient
from glitchtip_client import GlitchTipClient
from mcp_handler import handle_mcp_jsonrpc
from mcp_tokens import McpTokenStore
from releases import ReleaseRegistry
from samples_store import VisualSampleStore

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"


def load_config(path: str | None) -> dict[str, Any]:
    cfg: dict[str, Any] = {}
    if path and Path(path).is_file():
        cfg = json.loads(Path(path).read_text(encoding="utf-8"))
    return cfg


def render_gate_html(
    *,
    title: str,
    badge: str,
    heading: str,
    body_html: str,
    badge_kind: str = "info",
) -> bytes:
    """Website-aligned (maapetit.com 白昼田园 + 星海夜航) auth gate page."""
    badge_class = {"info": "badge-info", "warn": "badge-warn", "error": "badge-error"}.get(badge_kind, "badge-info")
    html = f"""<!DOCTYPE html>
<html lang="zh-CN" data-theme="day">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex, nofollow">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='9' fill='%232B8A5E'/%3E%3Ccircle cx='16' cy='16' r='9' fill='none' stroke='%23fff' stroke-width='2.2'/%3E%3Cpolygon points='16,9 19,16 16,23 13,16' fill='%23F6CC6E'/%3E%3C/svg%3E">
<title>{escape(title)}</title>
<script>
  try {{
    const saved = localStorage.getItem('mp-telemetry-theme');
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    document.documentElement.setAttribute('data-theme', saved || (prefersDark ? 'night' : 'day'));
  }} catch (_) {{}}
</script>
<style>
  :root, [data-theme="day"] {{
    color-scheme: light;
    --bg-page: #FBF8F1;
    --bg-card: #FFFFFF;
    --bg-soft: #F3EFE3;
    --border-subtle: rgba(34, 62, 48, 0.12);
    --border-strong: rgba(34, 62, 48, 0.20);
    --ink-primary: #1B2E26;
    --ink-secondary: #4C6358;
    --ink-muted: #768B80;
    --accent-bg: linear-gradient(135deg, #2B8A5E 0%, #3FA674 100%);
    --accent-hover: linear-gradient(135deg, #257A52 0%, #379667 100%);
    --accent-ink: #FFFFFF;
    --accent-shadow: 0 12px 28px rgba(43, 138, 94, 0.28);
    --card-shadow: 0 24px 60px rgba(34, 62, 48, 0.10);
    --chip-bg: #EBF5EE; --chip-border: #C3E2CC; --chip-ink: #236B46;
    --warn-bg: #FEF6E4; --warn-border: #F2D29B; --warn-ink: #9A5B13;
    --err-bg: #FDECEC; --err-border: #F5C2C2; --err-ink: #A62B2B;
    --glow: radial-gradient(760px 420px at 15% 0%, rgba(63, 166, 116, 0.14), transparent 70%),
            radial-gradient(640px 380px at 90% 100%, rgba(231, 170, 59, 0.14), transparent 70%);
  }}
  [data-theme="night"] {{
    color-scheme: dark;
    --bg-page: #0B172B;
    --bg-card: #12233F;
    --bg-soft: #172B4D;
    --border-subtle: rgba(173, 206, 255, 0.15);
    --border-strong: rgba(173, 206, 255, 0.26);
    --ink-primary: #F5F2E8;
    --ink-secondary: #B7C8DF;
    --ink-muted: #7F97B8;
    --accent-bg: linear-gradient(135deg, #F6CC6E 0%, #E7AA3B 100%);
    --accent-hover: linear-gradient(135deg, #FAD682 0%, #EFB548 100%);
    --accent-ink: #12213B;
    --accent-shadow: 0 12px 30px rgba(245, 201, 107, 0.26);
    --card-shadow: 0 28px 68px rgba(3, 9, 22, 0.56);
    --chip-bg: rgba(246, 204, 110, 0.14); --chip-border: rgba(246, 204, 110, 0.30); --chip-ink: #FCE7A2;
    --warn-bg: rgba(246, 180, 75, 0.14); --warn-border: rgba(246, 180, 75, 0.34); --warn-ink: #FAD287;
    --err-bg: rgba(242, 107, 107, 0.15); --err-border: rgba(242, 107, 107, 0.35); --err-ink: #FCA5A5;
    --glow: radial-gradient(760px 420px at 15% 0%, rgba(75, 136, 224, 0.22), transparent 70%),
            radial-gradient(640px 380px at 90% 100%, rgba(246, 204, 110, 0.14), transparent 70%);
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 28px 16px;
    background-color: var(--bg-page);
    background-image: var(--glow);
    color: var(--ink-primary);
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
    line-height: 1.6;
    transition: background-color 320ms ease, color 320ms ease;
  }}
  .top-toggle {{
    position: fixed;
    top: 18px;
    right: 20px;
    padding: 7px 14px;
    border-radius: 999px;
    border: 1px solid var(--border-subtle);
    background: var(--bg-card);
    color: var(--ink-secondary);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.06);
  }}
  .card {{
    width: 100%;
    max-width: 520px;
    background: var(--bg-card);
    border: 1px solid var(--border-subtle);
    border-radius: 24px;
    padding: 34px 32px;
    box-shadow: var(--card-shadow);
  }}
  .brand {{
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 18px;
    font-size: 14px;
    font-weight: 700;
    color: var(--ink-secondary);
    letter-spacing: 0.02em;
  }}
  .brand-dot {{
    width: 10px;
    height: 10px;
    border-radius: 999px;
    background: var(--accent-bg);
    box-shadow: 0 0 12px rgba(63, 166, 116, 0.45);
  }}
  .badge {{
    display: inline-block;
    padding: 4px 12px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 700;
    margin-bottom: 12px;
  }}
  .badge-info {{ background: var(--chip-bg); color: var(--chip-ink); border: 1px solid var(--chip-border); }}
  .badge-warn {{ background: var(--warn-bg); color: var(--warn-ink); border: 1px solid var(--warn-border); }}
  .badge-error {{ background: var(--err-bg); color: var(--err-ink); border: 1px solid var(--err-border); }}
  h1 {{ margin: 0 0 10px; font-size: 1.5rem; font-weight: 800; letter-spacing: -0.02em; }}
  p {{ margin: 0 0 14px; color: var(--ink-secondary); font-size: 0.94rem; }}
  .btn {{
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 9px;
    width: 100%;
    padding: 13px 18px;
    border-radius: 999px;
    border: none;
    background: var(--accent-bg);
    color: var(--accent-ink);
    font-size: 0.96rem;
    font-weight: 700;
    text-decoration: none;
    cursor: pointer;
    box-shadow: var(--accent-shadow);
    transition: transform 160ms ease, filter 160ms ease;
  }}
  .btn:hover {{ background: var(--accent-hover); transform: translateY(-1px); }}
  .btn-secondary {{
    background: var(--bg-soft);
    color: var(--ink-primary);
    box-shadow: none;
    border: 1px solid var(--border-subtle);
    margin-top: 10px;
  }}
  .note {{
    margin-top: 20px;
    padding: 14px 16px;
    border-radius: 16px;
    background: var(--bg-soft);
    border: 1px solid var(--border-subtle);
    font-size: 0.84rem;
    color: var(--ink-secondary);
  }}
  .note strong {{ color: var(--ink-primary); }}
  .note ul {{ margin: 8px 0 0; padding-left: 18px; }}
  .note li {{ margin: 4px 0; }}
  code {{
    background: var(--bg-card);
    border: 1px solid var(--border-subtle);
    padding: 1px 6px;
    border-radius: 6px;
    font-size: 0.85em;
    color: var(--ink-primary);
  }}
</style>
</head>
<body>
  <button class="top-toggle" type="button" onclick="(function(){{const r=document.documentElement;const n=r.getAttribute('data-theme')==='night'?'day':'night';r.setAttribute('data-theme',n);try{{localStorage.setItem('mp-telemetry-theme',n)}}catch(_){{}}}})()">昼 / 夜</button>
  <div class="card">
    <div class="brand"><span class="brand-dot"></span><span>MaaPetit · 星布谷地遥测台</span></div>
    <div class="badge {badge_class}">{escape(badge)}</div>
    <h1>{escape(heading)}</h1>
    {body_html}
  </div>
</body>
</html>"""
    return html.encode("utf-8")


GITHUB_SVG = (
    '<svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">'
    '<path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38'
    ' 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13'
    '-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66'
    '.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15'
    '-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27'
    'c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15'
    ' 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2'
    ' 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>'
)


class AppContext:
    def __init__(self, cfg: dict[str, Any]) -> None:
        self.cfg = cfg
        self.host = str(cfg.get("host") or os.environ.get("MAAPETIT_TELEMETRY_HOST") or "127.0.0.1")
        self.port = int(cfg.get("port") or os.environ.get("MAAPETIT_TELEMETRY_PORT") or 19426)
        self.public_origin = str(cfg.get("public_origin") or "https://telemetry.maapetit.com").rstrip("/")
        self.telemetry_dir = Path(cfg.get("telemetry_dir") or "./data/telemetry")
        self.samples_dir = Path(cfg.get("samples_dir") or str(self.telemetry_dir.parent / "coastal-samples"))
        self.bundles_dir = Path(cfg.get("bundles_dir") or str(self.telemetry_dir.parent / "files"))
        self.datasets_dir = Path(cfg.get("datasets_dir") or str(BASE_DIR / "datasets"))
        self.data_dir = Path(cfg.get("data_dir") or str(BASE_DIR / "data"))
        self.dev_bypass_login = str(cfg.get("dev_bypass_login") or "").strip()
        self.dev_bypass_tier = str(cfg.get("dev_bypass_tier") or "owner").strip().lower()

        session_secret = str(cfg.get("session_secret") or "").strip() or secrets.token_hex(32)
        self.releases = ReleaseRegistry(
            repo=str(cfg.get("repo") or "architect9331/MaaPetit"),
            cache_file=self.data_dir / "official_releases.json",
            github_api_token=str(cfg.get("github_api_token") or ""),
            github_relay_url=str(cfg.get("github_relay_url") or ""),
            github_relay_token=str(cfg.get("github_relay_token") or ""),
            enable_network_sync=not bool(cfg.get("disable_release_network_sync")),
        )
        self.releases.maybe_refresh_async(force=False)
        self.store = TelemetryStore(self.telemetry_dir, release_registry=self.releases)
        self.samples = VisualSampleStore(self.samples_dir, release_registry=self.releases)
        self.bundles = FailureBundleStore(
            self.bundles_dir,
            audit_file=self.data_dir / "bundle_audit.jsonl",
        )
        self.datasets = DatasetVaultStore(
            self.datasets_dir,
            audit_file=self.data_dir / "dataset_audit.jsonl",
        )
        fb = cfg.get("feedback") if isinstance(cfg.get("feedback"), dict) else {}
        self.feedback = FeedbackClient(
            base_url=str(fb.get("base_url") or cfg.get("feedback_base_url") or ""),
            admin_token=str(fb.get("admin_token") or cfg.get("feedback_admin_token") or ""),
            config_path=str(fb.get("config_path") or cfg.get("feedback_config_path") or os.environ.get("MAAPETIT_FEEDBACK_CONFIG") or ""),
            mock_file=str(fb.get("mock_file") or cfg.get("feedback_mock_file") or ""),
        )
        gt = cfg.get("glitchtip") if isinstance(cfg.get("glitchtip"), dict) else {}
        self.glitchtip = GlitchTipClient(
            host=str(gt.get("host") or "127.0.0.1"),
            port=int(gt.get("port") or 8400),
            host_header=str(gt.get("host_header") or ""),
            org=str(gt.get("org") or ""),
            project_id=int(gt.get("project_id") or 1),
            token=str(gt.get("token") or ""),
        )
        self.auth = ContributorAuth(
            public_origin=self.public_origin,
            session_secret=session_secret,
            github_client_id=str(cfg.get("github_client_id") or ""),
            github_client_secret=str(cfg.get("github_client_secret") or ""),
            repo=str(cfg.get("repo") or "architect9331/MaaPetit"),
            owner_logins=cfg.get("owner_logins") or ["architect9331"],
            extra_allowed_logins=cfg.get("extra_allowed_logins") or [],
            github_api_token=str(cfg.get("github_api_token") or ""),
            github_relay_url=str(cfg.get("github_relay_url") or ""),
            github_relay_token=str(cfg.get("github_relay_token") or ""),
            roster_file=self.data_dir / "access_roster.json",
            legacy_overrides_file=self.data_dir / "access_overrides.json",
        )
        self.mcp_tokens = McpTokenStore(
            tokens_file=self.data_dir / "mcp_tokens.json",
            requests_file=self.data_dir / "access_requests.json",
            audit_file=self.data_dir / "mcp_audit.jsonl",
            session_secret=session_secret,
        )


def make_handler(ctx: AppContext):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stdout.write(f"[maapetit-telemetry] {self.address_string()} - {fmt % args}\n")
            sys.stdout.flush()

        def _security_headers(self) -> None:
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "same-origin")
            self.send_header("X-Robots-Tag", "noindex, nofollow")

        def _send_bytes(
            self,
            status: int,
            body: bytes,
            content_type: str,
            *,
            extra_headers: list[tuple[str, str]] | None = None,
            cache_control: str = "no-store",
            head_only: bool = False,
        ) -> None:
            self.send_response(status)
            self._security_headers()
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache_control)
            for k, v in (extra_headers or []):
                self.send_header(k, v)
            self.end_headers()
            if not head_only:
                try:
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError):
                    pass

        def _send_json(
            self,
            status: int,
            payload: dict[str, Any],
            *,
            extra_headers: list[tuple[str, str]] | None = None,
        ) -> None:
            raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            self._send_bytes(status, raw, "application/json; charset=utf-8", extra_headers=extra_headers)

        def _redirect(self, location: str, extra_headers: list[tuple[str, str]] | None = None) -> None:
            self.send_response(HTTPStatus.FOUND)
            self._security_headers()
            self.send_header("Location", location)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            for k, v in (extra_headers or []):
                self.send_header(k, v)
            self.end_headers()

        def _current_user(self) -> dict[str, Any] | None:
            if ctx.dev_bypass_login:
                t = ctx.dev_bypass_tier if ctx.dev_bypass_tier in TIERS else "owner"
                info = TIERS[t]
                return {
                    "login": ctx.dev_bypass_login,
                    "name": ctx.dev_bypass_login,
                    "avatar_url": "",
                    "role": t,
                    "tier": t,
                    "tier_rank": info["rank"],
                    "tier_code": info["code"],
                    "tier_label": info["label"],
                    "is_admin": t == "owner",
                    "permissions": permissions_for_tier(t),
                }
            return ctx.auth.get_session_user(self.headers.get("Cookie", ""))

        def _authenticate_mcp_bearer(self) -> dict[str, Any] | None:
            verified = ctx.mcp_tokens.verify_bearer(self.headers.get("Authorization", ""))
            if not verified:
                return None
            login, _tok_id = verified
            ok, live_tier = ctx.auth.check_access(login)
            if not ok:
                return None
            info = TIERS.get(live_tier, TIERS["contributor"])
            return {
                "login": login,
                "name": login,
                "avatar_url": "",
                "role": live_tier,
                "tier": live_tier,
                "tier_rank": info["rank"],
                "tier_code": info["code"],
                "tier_label": info["label"],
                "is_admin": live_tier == "owner",
                "permissions": permissions_for_tier(live_tier),
            }

        def _require_rank(self, min_rank: int) -> dict[str, Any] | None:
            user = self._current_user()
            if not user:
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "unauthorized"})
                return None
            if int(user.get("tier_rank") or 0) < min_rank:
                self._send_json(HTTPStatus.FORBIDDEN, {"error": "insufficient_tier", "required_rank": min_rank})
                return None
            return user

        def _read_json_body(self, max_bytes: int = 16384) -> dict[str, Any] | None:
            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid content-length"})
                return None
            if length < 0 or length > max_bytes:
                self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "payload too large"})
                return None
            raw = self.rfile.read(length) if length else b"{}"
            try:
                obj = json.loads(raw.decode("utf-8"))
                if not isinstance(obj, dict):
                    raise ValueError()
                return obj
            except Exception:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid json"})
                return None

        def _serve_login_page(self, *, head_only: bool = False) -> None:
            if not ctx.auth.oauth_configured:
                body = render_gate_html(
                    title="MaaPetit 遥测看板",
                    badge="等待完成 OAuth 配置",
                    badge_kind="warn",
                    heading="MaaPetit 贡献者遥测看板",
                    body_html=(
                        "<p>服务已上线，正在等待维护者配置 GitHub OAuth 凭据后开放登录。</p>"
                        f"<div class='note'>回调地址：<code>{escape(ctx.auth.callback_url)}</code></div>"
                    ),
                )
                self._send_bytes(HTTPStatus.SERVICE_UNAVAILABLE, body, "text/html; charset=utf-8", head_only=head_only)
                return
            body = render_gate_html(
                title="登录 · MaaPetit 贡献者遥测看板",
                badge="分级白名单访问",
                badge_kind="info",
                heading="MaaPetit 贡献者遥测看板",
                body_html=(
                    "<p>实时洞察各功能有效成功率、版本回归与双版本 Diff、钓鱼/砍树白线 A/B 指标、环境画像与脱敏故障排行。</p>"
                    f"<a class='btn' href='/auth/login'>{GITHUB_SVG}<span>使用 GitHub 账号登录</span></a>"
                    "<div class='note'>"
                    "<strong>分级权限与隐私边界：</strong>"
                    "<ul>"
                    "<li>采用<strong>严格白名单审批制</strong>（L1 贡献者 / L2 核心协作者 / L3 视觉维护者），所有名单增删均需维护者审核通过；</li>"
                    "<li>仅申请 <code>read:user</code> 公开资料只读权限，不读写任何仓库；</li>"
                    "<li>看板展示匿名聚合统计与已遮罩 UID 的视觉样本，不暴露设备标识、IP 或原始失败日志包。</li>"
                    "</ul>"
                    "</div>"
                ),
            )
            self._send_bytes(HTTPStatus.OK, body, "text/html; charset=utf-8", head_only=head_only)

        def _serve_static_asset(self, rel_path: str, *, head_only: bool = False) -> bool:
            clean = rel_path.lstrip("/")
            if not clean or ".." in clean:
                return False
            try:
                root = STATIC_DIR.resolve()
                target = (STATIC_DIR / clean).resolve()
                if not target.is_relative_to(root) or not target.is_file():
                    return False
            except Exception:
                return False
            ctype, _ = mimetypes.guess_type(str(target))
            if not ctype:
                ctype = "application/octet-stream"
            if ctype.startswith("text/") or ctype in ("application/javascript", "application/json", "image/svg+xml"):
                ctype = f"{ctype}; charset=utf-8"
            cache = "public, max-age=31536000, immutable" if clean.startswith("assets/") else "public, max-age=3600"
            self._send_bytes(HTTPStatus.OK, target.read_bytes(), ctype, cache_control=cache, head_only=head_only)
            return True

        def do_HEAD(self) -> None:
            parsed = urlsplit(self.path)
            path = parsed.path.rstrip("/") or "/"
            if path == "/health":
                self._send_bytes(HTTPStatus.OK, b"", "application/json; charset=utf-8", head_only=True)
                return
            if path == "/":
                user = self._current_user()
                if not user:
                    self._serve_login_page(head_only=True)
                    return
                index_file = STATIC_DIR / "index.html"
                body = index_file.read_bytes() if index_file.is_file() else b""
                self._send_bytes(HTTPStatus.OK, body, "text/html; charset=utf-8", cache_control="no-cache", head_only=True)
                return
            if self._serve_static_asset(path, head_only=True):
                return
            self._send_bytes(HTTPStatus.NOT_FOUND, b"", "text/plain; charset=utf-8", head_only=True)

        def do_GET(self) -> None:
            parsed = urlsplit(self.path)
            path = parsed.path.rstrip("/") or "/"
            qs = parse_qs(parsed.query)

            if path == "/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "service": "maapetit-telemetry",
                        "version": "2.0",
                        "oauth_configured": ctx.auth.oauth_configured,
                    },
                )
                return

            if path == "/auth/login":
                if not ctx.auth.oauth_configured:
                    self._serve_login_page()
                    return
                auth_url, state_tok = ctx.auth.build_oauth_start()
                self._redirect(auth_url, extra_headers=[("Set-Cookie", ctx.auth.make_state_cookie(state_tok))])
                return

            if path == "/auth/github/callback":
                self._handle_oauth_callback(qs)
                return

            if path == "/api/me":
                user = self._current_user()
                if not user:
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"authenticated": False})
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "authenticated": True,
                        "login": user["login"],
                        "name": user.get("name") or user["login"],
                        "avatar_url": user.get("avatar_url") or "",
                        "role": user["tier"],
                        "tier": user["tier"],
                        "tier_rank": user["tier_rank"],
                        "tier_code": user["tier_code"],
                        "tier_label": user["tier_label"],
                        "is_admin": bool(user.get("is_admin")),
                        "permissions": user["permissions"],
                        "tiers": TIERS,
                    },
                )
                return

            if path == "/api/dashboard":
                user = self._require_rank(1)
                if not user:
                    return
                try:
                    days = int((qs.get("days") or ["7"])[0])
                except ValueError:
                    days = 7
                version = (qs.get("version") or [""])[0].strip()
                inc_unrel = (qs.get("include_unreleased") or ["0"])[0].strip().lower() in ("1", "true", "yes")
                data = ctx.store.get_dashboard(days=days, version=version, include_unreleased=inc_unrel)
                filtered = filter_dashboard_for_tier(data, int(user["tier_rank"]))
                self._send_json(HTTPStatus.OK, filtered)
                return

            if path == "/api/diff":
                user = self._require_rank(2)
                if not user:
                    return
                try:
                    days = int((qs.get("days") or ["14"])[0])
                except ValueError:
                    days = 14
                base_v = (qs.get("base") or [""])[0].strip()
                target_v = (qs.get("target") or [""])[0].strip()
                inc_unrel = (qs.get("include_unreleased") or ["0"])[0].strip().lower() in ("1", "true", "yes")
                self._send_json(
                    HTTPStatus.OK,
                    ctx.store.get_release_diff(
                        days=days,
                        base_version=base_v,
                        target_version=target_v,
                        include_unreleased=inc_unrel,
                    ),
                )
                return

            if path == "/api/errors":
                user = self._require_rank(2)
                if not user:
                    return
                status = (qs.get("status") or ["unresolved"])[0].strip().lower()
                try:
                    limit = int((qs.get("limit") or ["40"])[0])
                except ValueError:
                    limit = 40
                self._send_json(HTTPStatus.OK, ctx.glitchtip.get_issues(status=status, limit=limit))
                return

            if path == "/api/errors/detail":
                user = self._require_rank(2)
                if not user:
                    return
                iid = (qs.get("id") or [""])[0].strip()
                code, payload = ctx.glitchtip.get_issue_detail(iid, tier_rank=int(user["tier_rank"]))
                self._send_json(code, payload)
                return

            if path == "/api/logs":
                user = self._require_rank(2)
                if not user:
                    return
                q_str = (qs.get("q") or [""])[0].strip()
                level = (qs.get("level") or [""])[0].strip()
                trace_id = (qs.get("trace_id") or [""])[0].strip()
                try:
                    hours = int((qs.get("hours") or ["24"])[0])
                    limit = int((qs.get("limit") or ["35"])[0])
                except ValueError:
                    hours, limit = 24, 35
                code, payload = ctx.glitchtip.search_logs(
                    query=q_str, level=level, trace_id=trace_id, hours=hours, limit=limit
                )
                self._send_json(code, payload)
                return

            if path == "/api/telemetry/failures":
                user = self._require_rank(2)
                if not user:
                    return
                try:
                    days = int((qs.get("days") or ["7"])[0])
                    limit = int((qs.get("limit") or ["80"])[0])
                except ValueError:
                    days, limit = 7, 80
                version = (qs.get("version") or [""])[0].strip()
                action = (qs.get("action") or [""])[0].strip()
                outcome = (qs.get("outcome") or ["all"])[0].strip()
                inc_unrel = (qs.get("include_unreleased") or ["0"])[0].strip().lower() in ("1", "true", "yes")
                self._send_json(
                    HTTPStatus.OK,
                    ctx.store.get_recent_failures(
                        days=days,
                        version=version,
                        action=action,
                        outcome=outcome,
                        include_unreleased=inc_unrel,
                        limit=limit,
                    ),
                )
                return

            if path == "/api/bundles":
                user = self._require_rank(3)
                if not user:
                    return
                try:
                    limit = int((qs.get("limit") or ["40"])[0])
                except ValueError:
                    limit = 40
                self._send_json(
                    HTTPStatus.OK,
                    ctx.bundles.list_recent(limit=limit, include_audit=int(user["tier_rank"]) >= 4),
                )
                return

            if path == "/api/bundles/inspect":
                user = self._require_rank(3)
                if not user:
                    return
                bname = (qs.get("bundle") or [""])[0].strip()
                code, payload = ctx.bundles.inspect_bundle(bname)
                self._send_json(code, payload)
                return

            if path == "/api/bundles/entry":
                user = self._require_rank(3)
                if not user:
                    return
                bname = (qs.get("bundle") or [""])[0].strip()
                entry = (qs.get("entry") or [""])[0].strip()
                code, raw, ctype = ctx.bundles.read_entry_image(bname, entry)
                if code != 200:
                    self._send_json(code, {"error": "bundle_entry_unavailable"})
                    return
                self._send_bytes(
                    HTTPStatus.OK,
                    raw,
                    ctype,
                    cache_control="private, max-age=1800",
                )
                return

            if path == "/api/bundles/download":
                user = self._require_rank(3)
                if not user:
                    return
                bname = (qs.get("bundle") or [""])[0].strip()
                zpath = ctx.bundles.resolve_bundle_path(bname)
                if zpath is None:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "bundle_not_found"})
                    return
                ctx.bundles.record_audit(
                    actor=str(user["login"]),
                    tier=str(user["tier"]),
                    bundle_name=zpath.name,
                    action="download_bundle",
                )
                size = zpath.stat().st_size
                self.send_response(HTTPStatus.OK)
                self._security_headers()
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Disposition", f'attachment; filename="{zpath.name}"')
                self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                with zpath.open("rb") as fh:
                    while True:
                        chunk = fh.read(256 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                return

            if path == "/api/feedback/stats":
                user = self._require_rank(2)
                if not user:
                    return
                code, payload = ctx.feedback.get_stats()
                self._send_json(code, payload)
                return

            if path == "/api/feedback/list":
                user = self._require_rank(2)
                if not user:
                    return
                status = (qs.get("status") or ["all"])[0].strip()
                category = (qs.get("category") or [""])[0].strip()
                module = (qs.get("module") or [""])[0].strip()
                source = (qs.get("source") or [""])[0].strip()
                q = (qs.get("q") or [""])[0].strip()
                try:
                    limit = int((qs.get("limit") or ["50"])[0])
                    offset = int((qs.get("offset") or ["0"])[0])
                except ValueError:
                    limit, offset = 50, 0
                code, payload = ctx.feedback.list_feedbacks(
                    status=status,
                    category=category,
                    module=module,
                    source=source,
                    q=q,
                    limit=limit,
                    offset=offset,
                    tier_rank=int(user["tier_rank"]),
                )
                self._send_json(code, payload)
                return

            if path.startswith("/api/feedback/item/"):
                user = self._require_rank(2)
                if not user:
                    return
                tid = path[len("/api/feedback/item/") :].strip("/")
                code, payload = ctx.feedback.get_feedback(tid, tier_rank=int(user["tier_rank"]))
                self._send_json(code, payload)
                return

            if path.startswith("/api/feedback/attachment/"):
                user = self._require_rank(3)
                if not user:
                    return
                att_id = path[len("/api/feedback/attachment/") :].strip("/")
                code, raw, ctype, cdisp = ctx.feedback.fetch_attachment(att_id)
                if code != 200:
                    self._send_json(code, {"error": "attachment_unavailable"})
                    return
                extra = [("Content-Disposition", cdisp)] if cdisp else None
                self._send_bytes(
                    HTTPStatus.OK,
                    raw,
                    ctype,
                    extra_headers=extra,
                    cache_control="private, max-age=3600",
                )
                return

            if path == "/api/datasets":
                user = self._require_rank(3)
                if not user:
                    return
                self._send_json(
                    HTTPStatus.OK,
                    ctx.datasets.list_datasets(include_audit=int(user["tier_rank"]) >= 4),
                )
                return

            if path == "/api/datasets/items":
                user = self._require_rank(3)
                if not user:
                    return
                ds_id = (qs.get("dataset") or [""])[0].strip()
                split = (qs.get("split") or [""])[0].strip()
                q = (qs.get("q") or [""])[0].strip()
                try:
                    offset = int((qs.get("offset") or ["0"])[0])
                    limit = int((qs.get("limit") or ["24"])[0])
                except ValueError:
                    offset, limit = 0, 24
                code, payload = ctx.datasets.query_items(
                    ds_id, split=split, q=q, offset=offset, limit=limit
                )
                self._send_json(code, payload)
                return

            if path == "/api/datasets/file":
                user = self._require_rank(3)
                if not user:
                    return
                tok = (qs.get("id") or [""])[0].strip()
                fpath, ctype = ctx.datasets.resolve_file(tok)
                if fpath is None:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "dataset_file_not_found"})
                    return
                self._send_bytes(
                    HTTPStatus.OK,
                    fpath.read_bytes(),
                    ctype,
                    cache_control="private, max-age=3600",
                )
                return

            if path == "/api/datasets/download":
                user = self._require_rank(3)
                if not user:
                    return
                ds_id = (qs.get("dataset") or [""])[0].strip()
                zpath, zname, zsha = ctx.datasets.resolve_archive(ds_id)
                if zpath is None:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "dataset_archive_not_found"})
                    return
                ctx.datasets.record_audit(
                    actor=str(user["login"]),
                    tier=str(user["tier"]),
                    dataset_id=ds_id,
                    action="download_zip",
                )
                size = zpath.stat().st_size
                self.send_response(HTTPStatus.OK)
                self._security_headers()
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Disposition", f'attachment; filename="{zname}"')
                self.send_header("Content-Length", str(size))
                if zsha:
                    self.send_header("X-Dataset-SHA256", zsha)
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                with zpath.open("rb") as fh:
                    while True:
                        chunk = fh.read(256 * 1024)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                return

            if path == "/api/samples":
                user = self._require_rank(3)
                if not user:
                    return
                scene = (qs.get("scene") or [""])[0].strip()
                event = (qs.get("event") or [""])[0].strip()
                lighting = (qs.get("lighting") or [""])[0].strip()
                version = (qs.get("version") or [""])[0].strip()
                inc_unrel = (qs.get("include_unreleased") or ["0"])[0].strip().lower() in ("1", "true", "yes")
                try:
                    offset = int((qs.get("offset") or ["0"])[0])
                    limit = int((qs.get("limit") or ["36"])[0])
                except ValueError:
                    offset, limit = 0, 36
                self._send_json(
                    HTTPStatus.OK,
                    ctx.samples.query(
                        scene=scene,
                        event=event,
                        lighting=lighting,
                        version=version,
                        include_unreleased=inc_unrel,
                        offset=offset,
                        limit=limit,
                    ),
                )
                return

            if path == "/api/samples/image":
                user = self._require_rank(3)
                if not user:
                    return
                token = (qs.get("id") or [""])[0].strip()
                img_path, ctype = ctx.samples.resolve_image(token)
                if img_path is None:
                    self._send_json(HTTPStatus.NOT_FOUND, {"error": "sample_not_found"})
                    return
                self._send_bytes(
                    HTTPStatus.OK,
                    img_path.read_bytes(),
                    ctype,
                    cache_control="private, max-age=3600",
                )
                return

            if path == "/api/errors/action":
                user = self._require_rank(3)
                if not user:
                    return
                body = self._read_json_body()
                if body is None:
                    return
                iid = str(body.get("id") or "").strip()
                act = str(body.get("action") or "").strip().lower()
                if act == "status":
                    code, payload = ctx.glitchtip.update_issue_status(iid, str(body.get("status") or ""))
                    self._send_json(code, payload)
                    return
                if act == "note":
                    note_txt = f"[@{user['login']}] {str(body.get('text') or '').strip()}"
                    code, payload = ctx.glitchtip.add_issue_note(iid, note_txt)
                    self._send_json(code, payload)
                    return
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_action"})
                return

            if path == "/mcp":
                self._send_json(
                    HTTPStatus.METHOD_NOT_ALLOWED,
                    {"error": "use_post_for_mcp_streamable_http", "endpoint": f"{ctx.public_origin}/mcp"},
                    extra_headers=[("Allow", "POST, DELETE")],
                )
                return

            if path == "/api/mcp/download":
                sig = (qs.get("sig") or [""])[0].strip()
                payload = ctx.mcp_tokens.verify_download_sig(sig)
                if not payload:
                    self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "invalid_or_expired_download_link"})
                    return
                ok, live_tier = ctx.auth.check_access(str(payload.get("login") or ""))
                if not ok or tier_rank(live_tier) < 3:
                    self._send_json(HTTPStatus.FORBIDDEN, {"error": "insufficient_tier"})
                    return
                kind = str(payload.get("kind") or "")
                target = str(payload.get("target") or "")
                actor = str(payload.get("login") or "")
                if kind == "dataset":
                    zpath, zname, zsha = ctx.datasets.resolve_archive(target)
                    if zpath is None:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "dataset_not_found"})
                        return
                    ctx.datasets.record_audit(actor=actor, tier=live_tier, dataset_id=target, action="mcp_download_zip")
                    size = zpath.stat().st_size
                    self.send_response(HTTPStatus.OK)
                    self._security_headers()
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Disposition", f'attachment; filename="{zname}"')
                    self.send_header("Content-Length", str(size))
                    if zsha:
                        self.send_header("X-Dataset-SHA256", zsha)
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    with zpath.open("rb") as fh:
                        while True:
                            chunk = fh.read(256 * 1024)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                    return
                if kind == "sample":
                    img_p, ctype = ctx.samples.resolve_image(target)
                    if img_p is None:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "sample_not_found"})
                        return
                    self._send_bytes(HTTPStatus.OK, img_p.read_bytes(), ctype, cache_control="private, max-age=600")
                    return
                if kind == "bundle":
                    zpath = ctx.bundles.resolve_bundle_path(target)
                    if zpath is None:
                        self._send_json(HTTPStatus.NOT_FOUND, {"error": "bundle_not_found"})
                        return
                    ctx.bundles.record_audit(actor=actor, tier=live_tier, bundle_name=zpath.name, action="mcp_download_bundle")
                    size = zpath.stat().st_size
                    self.send_response(HTTPStatus.OK)
                    self._security_headers()
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Disposition", f'attachment; filename="{zpath.name}"')
                    self.send_header("Content-Length", str(size))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    with zpath.open("rb") as fh:
                        while True:
                            chunk = fh.read(256 * 1024)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                    return
                if kind == "bundle_entry":
                    code, raw, ctype = ctx.bundles.read_entry_image(target, str(payload.get("entry") or ""))
                    if code != 200:
                        self._send_json(code, {"error": "entry_unavailable"})
                        return
                    self._send_bytes(HTTPStatus.OK, raw, ctype, cache_control="private, max-age=600")
                    return
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_download_kind"})
                return

            if path == "/api/mcp/tokens":
                user = self._require_rank(1)
                if not user:
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "endpoint": f"{ctx.public_origin}/mcp",
                        "tokens": ctx.mcp_tokens.list_tokens(login=str(user["login"])),
                        "requests": ctx.mcp_tokens.list_requests(login=str(user["login"]))[:10],
                    },
                )
                return

            if path == "/api/admin/mcp":
                user = self._require_rank(4)
                if not user:
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "requests": ctx.mcp_tokens.list_requests()[:60],
                        "tokens": ctx.mcp_tokens.list_tokens()[:100],
                        "audit_log": ctx.mcp_tokens.read_recent_audit(limit=50),
                    },
                )
                return

            if path == "/api/admin/access":
                user = self._require_rank(4)
                if not user:
                    return
                self._send_json(HTTPStatus.OK, ctx.auth.get_roster_snapshot())
                return

            if path == "/favicon.ico":
                self._send_bytes(HTTPStatus.NO_CONTENT, b"", "image/x-icon", cache_control="public, max-age=86400")
                return

            if path.startswith("/assets/") or path == "/favicon.svg":
                if self._serve_static_asset(path):
                    return
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "asset_not_found"})
                return

            if path == "/":
                user = self._current_user()
                if not user:
                    self._serve_login_page()
                    return
                index_file = STATIC_DIR / "index.html"
                if not index_file.is_file():
                    self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "missing_ui"})
                    return
                self._send_bytes(
                    HTTPStatus.OK,
                    index_file.read_bytes(),
                    "text/html; charset=utf-8",
                    cache_control="no-cache",
                )
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

        def do_POST(self) -> None:
            parsed = urlsplit(self.path)
            path = parsed.path.rstrip("/") or "/"

            if path == "/mcp":
                user = self._authenticate_mcp_bearer()
                if not user:
                    self._send_json(
                        HTTPStatus.UNAUTHORIZED,
                        {"jsonrpc": "2.0", "id": None, "error": {"code": -32001, "message": "Unauthorized: valid Bearer mpt_... token required"}},
                        extra_headers=[("WWW-Authenticate", 'Bearer realm="maapetit-telemetry-mcp"')],
                    )
                    return
                body = self._read_json_body(max_bytes=131072)
                if body is None:
                    return
                code, resp = handle_mcp_jsonrpc(ctx, user, body)
                if resp is None:
                    self._send_bytes(code, b"", "application/json; charset=utf-8")
                else:
                    self._send_json(code, resp)
                return

            if path == "/api/mcp/tokens":
                user = self._require_rank(1)
                if not user:
                    return
                body = self._read_json_body()
                if body is None:
                    return
                act = str(body.get("action") or "").strip().lower()
                if act == "create":
                    ok, msg, created = ctx.mcp_tokens.create_token(
                        login=str(user["login"]), label=str(body.get("label") or "")
                    )
                    if not ok:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": msg})
                        return
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "created": created,
                            "tokens": ctx.mcp_tokens.list_tokens(login=str(user["login"])),
                        },
                    )
                    return
                if act == "revoke":
                    ok, msg = ctx.mcp_tokens.revoke_token(
                        str(body.get("id") or ""),
                        actor_login=str(user["login"]),
                        is_owner=bool(user.get("is_admin")),
                    )
                    if not ok:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": msg})
                        return
                    self._send_json(
                        HTTPStatus.OK,
                        {"ok": True, "tokens": ctx.mcp_tokens.list_tokens(login=str(user["login"]))},
                    )
                    return
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_action"})
                return

            if path == "/api/access-requests":
                user = self._require_rank(1)
                if not user:
                    return
                body = self._read_json_body()
                if body is None:
                    return
                ok, msg, rec = ctx.mcp_tokens.submit_request(
                    login=str(user["login"]),
                    current_tier=str(user["tier"]),
                    requested_tier=str(body.get("requested_tier") or ""),
                    reason=str(body.get("reason") or ""),
                    source="web",
                )
                if not ok:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": msg})
                    return
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "status_msg": msg,
                        "request": rec,
                        "requests": ctx.mcp_tokens.list_requests(login=str(user["login"]))[:10],
                    },
                )
                return

            if path == "/api/admin/mcp":
                user = self._require_rank(4)
                if not user:
                    return
                body = self._read_json_body()
                if body is None:
                    return
                act = str(body.get("action") or "").strip().lower()
                if act in ("approve_request", "reject_request"):
                    req_id = str(body.get("id") or "").strip()
                    note = str(body.get("note") or "").strip()
                    decision = "approved" if act == "approve_request" else "rejected"
                    ok, msg, rec = ctx.mcp_tokens.decide_request(
                        req_id=req_id, decision=decision, actor=str(user["login"]), note=note
                    )
                    if not ok:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": msg})
                        return
                    if decision == "approved":
                        ctx.auth.mutate_roster(
                            actor=str(user["login"]),
                            action="set_tier",
                            login=str(rec["login"]),
                            tier=str(rec["requested_tier"]),
                            note=f"approved {req_id}" + (f": {note}" if note else ""),
                        )
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "requests": ctx.mcp_tokens.list_requests()[:60],
                            "tokens": ctx.mcp_tokens.list_tokens()[:100],
                            "audit_log": ctx.mcp_tokens.read_recent_audit(limit=50),
                        },
                    )
                    return
                if act == "revoke_token":
                    ok, msg = ctx.mcp_tokens.revoke_token(
                        str(body.get("id") or ""),
                        actor_login=str(user["login"]),
                        is_owner=True,
                    )
                    if not ok:
                        self._send_json(HTTPStatus.BAD_REQUEST, {"error": msg})
                        return
                    self._send_json(
                        HTTPStatus.OK,
                        {
                            "ok": True,
                            "requests": ctx.mcp_tokens.list_requests()[:60],
                            "tokens": ctx.mcp_tokens.list_tokens()[:100],
                            "audit_log": ctx.mcp_tokens.read_recent_audit(limit=50),
                        },
                    )
                    return
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_action"})
                return

            if path == "/auth/logout":
                self._send_json(
                    HTTPStatus.OK,
                    {"ok": True},
                    extra_headers=[("Set-Cookie", ctx.auth.clear_session_cookie())],
                )
                return

            if path == "/api/errors/action":
                user = self._require_rank(3)
                if not user:
                    return
                body = self._read_json_body()
                if body is None:
                    return
                iid = str(body.get("id") or "").strip()
                act = str(body.get("action") or "").strip().lower()
                if act == "status":
                    code, payload = ctx.glitchtip.update_issue_status(iid, str(body.get("status") or ""))
                    self._send_json(code, payload)
                    return
                if act == "note":
                    note_txt = f"[@{user['login']}] {str(body.get('text') or '').strip()}"
                    code, payload = ctx.glitchtip.add_issue_note(iid, note_txt)
                    self._send_json(code, payload)
                    return
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_action"})
                return

            if path == "/api/admin/access":
                user = self._require_rank(4)
                if not user:
                    return
                body = self._read_json_body()
                if body is None:
                    return
                action = str(body.get("action") or "").strip().lower()
                if action == "refresh":
                    ctx.auth.sync_github_roster(force=True)
                    self._send_json(HTTPStatus.OK, ctx.auth.get_roster_snapshot())
                    return
                ok, reason, snapshot = ctx.auth.mutate_roster(
                    actor=str(user["login"]),
                    action=action,
                    login=str(body.get("login") or ""),
                    tier=str(body.get("tier") or ""),
                    note=str(body.get("note") or ""),
                )
                if not ok:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": reason})
                    return
                self._send_json(HTTPStatus.OK, snapshot)
                return

            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

        def do_PATCH(self) -> None:
            parsed = urlsplit(self.path)
            path = parsed.path.rstrip("/") or "/"
            if path.startswith("/api/feedback/item/"):
                user = self._require_rank(3)
                if not user:
                    return
                tid = path[len("/api/feedback/item/") :].strip("/")
                body = self._read_json_body(max_bytes=65536)
                if body is None:
                    return
                code, payload = ctx.feedback.update_feedback(
                    tid, body, tier_rank=int(user["tier_rank"])
                )
                self._send_json(code, payload)
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

        def do_DELETE(self) -> None:
            parsed = urlsplit(self.path)
            path = parsed.path.rstrip("/") or "/"
            if path == "/mcp":
                self._send_bytes(HTTPStatus.NO_CONTENT, b"", "text/plain")
                return
            if path.startswith("/api/feedback/item/"):
                user = self._require_rank(4)
                if not user:
                    return
                tid = path[len("/api/feedback/item/") :].strip("/")
                code, payload = ctx.feedback.delete_feedback(tid)
                self._send_json(code, payload)
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})

        def _handle_oauth_callback(self, qs: dict[str, list[str]]) -> None:
            clear_state = ("Set-Cookie", ctx.auth.clear_state_cookie())
            err = (qs.get("error") or [""])[0].strip()
            if err:
                body = render_gate_html(
                    title="登录已取消 · MaaPetit 遥测看板",
                    badge="授权取消",
                    badge_kind="warn",
                    heading="未完成 GitHub 登录",
                    body_html=(
                        f"<p>GitHub 返回：<code>{escape(err)}</code>。</p>"
                        "<a class='btn' href='/auth/login'>重新登录</a>"
                    ),
                )
                self._send_bytes(HTTPStatus.OK, body, "text/html; charset=utf-8", extra_headers=[clear_state])
                return

            code = (qs.get("code") or [""])[0].strip()
            state = (qs.get("state") or [""])[0].strip()
            if not code or not ctx.auth.verify_oauth_state(self.headers.get("Cookie", ""), state):
                body = render_gate_html(
                    title="会话已过期 · MaaPetit 遥测看板",
                    badge="参数无效",
                    badge_kind="warn",
                    heading="登录状态已失效或过期",
                    body_html=(
                        "<p>请勿重复刷新回调链接，点击下方按钮重新发起 GitHub 登录即可。</p>"
                        "<a class='btn' href='/auth/login'>重新登录</a>"
                    ),
                )
                self._send_bytes(HTTPStatus.BAD_REQUEST, body, "text/html; charset=utf-8", extra_headers=[clear_state])
                return

            try:
                user = ctx.auth.exchange_code_for_user(code)
            except Exception as exc:
                body = render_gate_html(
                    title="登录超时重试 · MaaPetit 遥测看板",
                    badge="网络波动",
                    badge_kind="warn",
                    heading="连接 GitHub 授权服务超时，请点下方重试",
                    body_html=(
                        f"<p>原因：<code>{escape(str(exc)[:120])}</code>（服务器到 GitHub 国际链路偶发波动，已自动重试 3 次）。</p>"
                        "<a class='btn' href='/auth/login'>重新登录</a>"
                    ),
                )
                self._send_bytes(HTTPStatus.OK, body, "text/html; charset=utf-8", extra_headers=[clear_state])
                return

            ok, tier = ctx.auth.check_access(user["login"])
            if not ok:
                body = render_gate_html(
                    title="暂未在白名单内 · MaaPetit 遥测看板",
                    badge="需维护者审批",
                    badge_kind="warn",
                    heading="当前账号暂未开通遥测看板权限",
                    body_html=(
                        f"<p>已登录 GitHub 账号：<strong>@{escape(user['login'])}</strong>。</p>"
                        "<p>遥测看板采用<strong>分级白名单审批制</strong>（L1 贡献者 / L2 核心协作者 / L3 视觉维护者），仅在维护者确认加入对应名单后开放访问。</p>"
                        "<div class='note'>"
                        f"如需开通或调整权限等级，请在开发群联系 <code>@architect9331</code> 并提供你的 GitHub 用户名 <code>@{escape(user['login'])}</code>。"
                        "</div>"
                        "<a class='btn btn-secondary' href='/'>返回首页</a>"
                    ),
                )
                self._send_bytes(
                    HTTPStatus.FORBIDDEN,
                    body,
                    "text/html; charset=utf-8",
                    extra_headers=[clear_state, ("Set-Cookie", ctx.auth.clear_session_cookie())],
                )
                return

            session_cookie = ctx.auth.issue_session_cookie(user, tier)
            self._redirect("/", extra_headers=[clear_state, ("Set-Cookie", session_cookie)])

    return Handler


def main() -> None:
    cfg_path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("MAAPETIT_TELEMETRY_CONFIG")
    cfg = load_config(cfg_path)
    ctx = AppContext(cfg)
    ctx.data_dir.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((ctx.host, ctx.port), make_handler(ctx))
    print(f"MaaPetit telemetry dashboard v2 listening on http://{ctx.host}:{ctx.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
