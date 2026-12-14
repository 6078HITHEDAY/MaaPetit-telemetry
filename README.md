# MaaPetit Telemetry Dashboard & Read-Only Remote MCP

Privacy-first contributor telemetry dashboard, feedback triage board, error/log workbench, private vision dataset vault, and strictly read-only Streamable HTTP MCP server for [MaaPetit](https://github.com/architect9331/MaaPetit).

## Highlights

- **Zero-dependency Python 3 stdlib backend** (`server/`): Runs with Python 3.12+ standard library only (`ThreadingHTTPServer`, `urllib`, `hmac`, `zipfile`, `json`) — no database server or heavy Python frameworks required.
- **Schema-driven React 19 + TypeScript + ECharts frontend** (`web/`): Day (`白昼田园`) and Night (`星海夜航`) dual themes aligned with `maapetit.com`, with declarative metric schemas (`server/telemetry_catalog.json`) plus automatic metric introspection for newly added client telemetry actions.
- **Strict Explicit Tiered Allowlist RBAC**: GitHub OAuth 2.0 authentication with 4 explicit tiers (`L1 contributor` / `L2 core` / `L3 maintainer` / `Owner`) managed live in the Owner panel — no automatic elevation.
- **Privacy & Sanitization by Design**:
  - Client IDs are never exposed; only coarse aggregates, release cohorts, and sanitized fields are returned.
  - GlitchTip stacktraces, structured logs, feedback notes, and failure ZIP text files are sanitized to strip local OS paths, emails, IPs, and player UIDs.
  - Official GitHub Release filtering isolates real user telemetry from local dev builds (`dev` / `0.0.0`).
- **Unified Diagnostics Workbench**:
  - **Overview & Features**: Run volumes, success rates, active installs, latency distributions, and per-action metric drill-downs.
  - **Release Diff**: Side-by-side cohort regression comparison between any two official releases.
  - **Errors, Logs & Failure Bundles**: GlitchTip issue leaderboard & drill-down, structured log search (`trace_id`, level, keyword), recent telemetry failure stream, and L3+ in-memory failure ZIP inspector with download auditing.
  - **Feedback Triage Board**: Live bridge to MaaPetit feedback portal (L2 sanitized read-only, L3 triage & attachments, Owner delete).
  - **Visual Samples & Private Dataset Vault (L3+)**: UID-masked visual telemetry gallery and hand-labeled YOLO/segmentation dataset browser with audited ZIP downloads.
- **Strictly Read-Only Remote Streamable HTTP MCP (`/mcp`)**:
  - Personal Bearer tokens (`mpt_...`, stored as SHA-256 hashes only, max 5 per user, revocable anytime).
  - Dynamically inherits the user's live RBAC tier (`L1` / `L2` / `L3` / `Owner`) on every call — permission changes take effect immediately.
  - Zero write/mutation MCP tools (only a self-service `request_access` queue for L1/L2 users to request tier upgrades from the Owner).
  - Dataset downloads use short-lived (10-minute) HMAC-signed one-off URLs so large archives never bloat LLM context windows.

## Permission Matrix

| Tier | Code | Capabilities |
| --- | --- | --- |
| Contributor | `L1` | Overview, feature health, environment profiles, MCP read-only basics, self-service upgrade request |
| Core Collaborator | `L2` | + Deep action panels, release regression diff, sanitized GlitchTip issues/logs & recent failures, sanitized read-only feedback board |
| Maintainer | `L3` | + UID-masked visual samples, private hand-labeled dataset vault, in-memory failure ZIP inspector, GlitchTip & feedback triage actions |
| Owner | `Owner` | + Tiered allowlist management, MCP token administration, access-request approval queue, destructive feedback deletion |

## Project Structure

```text
server/
  server.py               # HTTP server, REST API, OAuth flow, /mcp routing, static SPA serving
  aggregator.py           # JSONL telemetry aggregation, official release bucketing, dynamic schema engine
  panel_builder.py        # Declarative + auto-introspected panel builder
  telemetry_catalog.json  # Declarative schema for feature tabs, KPIs, funnels, and stop reasons
  auth.py                 # GitHub OAuth 2.0 (with optional relay support) + 4-tier RBAC allowlist
  releases.py             # Official GitHub Release registry & cache
  glitchtip_client.py     # Sanitized GlitchTip issues, events, stacktraces, logs & triage proxy
  feedback_client.py      # Sanitized feedback portal proxy with tier-based redaction
  samples_store.py        # Path-jailed UID-masked visual sample gallery
  bundles_store.py        # Path-jailed in-memory failure diagnostic ZIP inspector + audit log
  datasets_store.py       # Path-jailed L3+ hand-labeled dataset vault + audit log
  mcp_tokens.py           # SHA-256 personal MCP tokens, signed download URLs, access-request queue
  mcp_handler.py          # Read-only MCP JSON-RPC 2.0 (Streamable HTTP) dispatcher
  test_backend.py         # End-to-end backend & RBAC/MCP test suite
web/
  src/                    # React 19 + TypeScript + Vite + ECharts SPA (builds into server/static/)
```

## Quick Start (Local Development)

### 1. Run backend tests

```bash
python server/test_backend.py
```

### 2. Build frontend

```bash
pnpm --dir web install --frozen-lockfile
pnpm --dir web run build
```

This compiles the React SPA into `server/static/`.

### 3. Configure and start server

Copy `config.example.json` to `config.json` and fill in your local paths and credentials:

```bash
cp config.example.json config.json
python server/server.py config.json
```

For local UI testing without GitHub OAuth, you can temporarily set `"dev_bypass_login": "localdev"` and `"dev_bypass_tier": "owner"` in your local `config.json` (never enable `dev_bypass_login` in production).

## Connecting Coding Agents via Remote MCP

After logging in to the dashboard, click **MCP 接入** in the top bar to generate a personal read-only token (`mpt_...`) and copy the ready-to-use configuration:

**JSON (`Cursor` / `Antigravity` / `Codex`):**

```json
{
  "mcpServers": {
    "maapetit-telemetry": {
      "url": "https://telemetry.maapetit.com/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_MPT_TOKEN>"
      }
    }
  }
}
```

**Claude Code CLI:**

```bash
claude mcp add --transport http maapetit-telemetry "https://telemetry.maapetit.com/mcp" --header "Authorization: Bearer <YOUR_MPT_TOKEN>"
```

## Deployment Notes

- Run `python3 /opt/maapetit-telemetry/server/server.py /etc/maapetit-telemetry/config.json` behind Nginx / Caddy TLS termination (`127.0.0.1:19426`).
- Keep `/etc/maapetit-telemetry/config.json` readable only by the service user (`chmod 600`) and store datasets with `chmod 700`.
- If the server sits in a network region with unstable direct connectivity to `github.com`, configure the optional `github_relay_url` and `github_relay_token` fields in `config.json` to route GitHub OAuth & Releases API requests through your own reverse proxy.

## License

Licensed under the [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE).
