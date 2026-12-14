"""Read-only Remote Streamable HTTP MCP (JSON-RPC 2.0) endpoint for MaaPetit developers.

Exposes tier-gated, strictly read-only telemetry, error/log, feedback, visual sample,
and hand-labeled dataset tools plus a self-service `request_access` tool for L1/L2
contributors to request tier upgrades from the Owner.
"""

from __future__ import annotations

import json
import time
from typing import Any

from aggregator import filter_dashboard_for_tier

PROTOCOL_VERSION = "2025-03-26"
SERVER_INFO = {"name": "maapetit-telemetry", "version": "2.0.0"}

TOOL_DEFS: list[dict[str, Any]] = [
    {
        "name": "whoami",
        "min_rank": 1,
        "description": "Show your authenticated GitHub identity, current RBAC tier (L1/L2/L3/Owner), unlocked read-only capabilities, and any pending access upgrade request.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "telemetry_overview",
        "min_rank": 1,
        "description": "Get official-release telemetry KPIs, active clients, health/regression alerts, official version shares, and daily trend.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "description": "Lookback window in days (1-30, default 7)."},
                "version": {"type": "string", "description": "Optional exact official version filter (e.g. '0.2.6-beta.5')."},
            },
        },
    },
    {
        "name": "telemetry_features",
        "min_rank": 1,
        "description": "Get per-feature effective success rate, exception rate, median duration, and version regression heatmap matrix.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "description": "Lookback window in days (1-30, default 7)."},
                "version": {"type": "string", "description": "Optional official version filter."},
                "category": {"type": "string", "description": "Optional category filter."},
            },
        },
    },
    {
        "name": "telemetry_env",
        "min_rank": 1,
        "description": "Get anonymous client environment & performance profile (capture/OCR p50 latency, aspect ratio, ONNX provider, OS, CPU cores, HDR).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "description": "Lookback window in days (1-30, default 7)."},
                "version": {"type": "string", "description": "Optional official version filter."},
            },
        },
    },
    {
        "name": "request_access",
        "min_rank": 1,
        "max_rank": 2,
        "description": "Submit a self-service request to upgrade your access tier (e.g., to 'core' L2 for logs/diffs/feedbacks or 'maintainer' L3 for UID-masked visual samples, failure bundles, and hand-labeled training datasets). Requires Owner approval.",
        "inputSchema": {
            "type": "object",
            "required": ["requested_tier", "reason"],
            "properties": {
                "requested_tier": {
                    "type": "string",
                    "enum": ["core", "maintainer"],
                    "description": "Target tier: 'core' (L2) or 'maintainer' (L3, includes datasets).",
                },
                "reason": {
                    "type": "string",
                    "description": "Clear explanation of what you are developing or debugging and why you need this tier.",
                },
            },
        },
    },
    # ---- L2+ (core) ----
    {
        "name": "telemetry_action_detail",
        "min_rank": 2,
        "description": "Auto-introspected numeric metrics (p50/avg/sum) and categorical/boolean A-B breakdowns for any MaaPetit action (works for all current and future tasks).",
        "inputSchema": {
            "type": "object",
            "required": ["action"],
            "properties": {
                "action": {"type": "string", "description": "Action ID such as 'maapetit.coastal_fishing' or 'maapetit.tree_chopping'."},
                "days": {"type": "integer", "description": "Lookback window in days (1-30, default 7)."},
                "version": {"type": "string", "description": "Optional official version filter."},
            },
        },
    },
    {
        "name": "telemetry_panel",
        "min_rank": 2,
        "description": "Get a schema-driven deep-dive panel ('fishing', 'tree_chopping', or 'subsystems').",
        "inputSchema": {
            "type": "object",
            "required": ["panel_id"],
            "properties": {
                "panel_id": {"type": "string", "enum": ["fishing", "tree_chopping", "subsystems"]},
                "days": {"type": "integer", "description": "Lookback window in days (1-30, default 7)."},
                "version": {"type": "string", "description": "Optional official version filter."},
            },
        },
    },
    {
        "name": "telemetry_release_diff",
        "min_rank": 2,
        "description": "Compare two official MaaPetit releases side-by-side (overview, feature deltas, fishing efficiency deltas).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "base_version": {"type": "string", "description": "Baseline version (auto-picks previous if omitted)."},
                "target_version": {"type": "string", "description": "Target version (auto-picks latest if omitted)."},
                "days": {"type": "integer", "description": "Lookback window in days (1-30, default 14)."},
            },
        },
    },
    {
        "name": "telemetry_failures",
        "min_rank": 2,
        "description": "Fetch recent anonymized exception/failed task_summary telemetry records with stop_reason and metrics.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "days": {"type": "integer", "description": "Lookback window in days (1-30, default 7)."},
                "version": {"type": "string", "description": "Optional official version filter."},
                "action": {"type": "string", "description": "Optional action ID filter."},
                "outcome": {"type": "string", "enum": ["exception", "failed", "all"], "description": "Default 'exception'."},
                "limit": {"type": "integer", "description": "Max items (1-100, default 40)."},
            },
        },
    },
    {
        "name": "errors_list",
        "min_rank": 2,
        "description": "List sanitized GlitchTip error issues ranked by occurrence count.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "enum": ["unresolved", "resolved", "ignored", "all"], "description": "Default 'unresolved'."},
                "limit": {"type": "integer", "description": "Max issues (5-60, default 30)."},
            },
        },
    },
    {
        "name": "errors_detail",
        "min_rank": 2,
        "description": "Inspect one GlitchTip issue's sanitized stacktrace, hardware, task options, trace_id, and recent events.",
        "inputSchema": {
            "type": "object",
            "required": ["issue_id"],
            "properties": {
                "issue_id": {"type": "string", "description": "Numeric GlitchTip issue ID from errors_list."},
            },
        },
    },
    {
        "name": "logs_search",
        "min_rank": 2,
        "description": "Search sanitized GlitchTip diagnostic and route_telemetry logs by keyword, level, or trace_id.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "q": {"type": "string", "description": "Keyword filter."},
                "level": {"type": "string", "enum": ["", "error", "warn", "info"]},
                "trace_id": {"type": "string", "description": "Optional trace_id from errors_detail."},
                "hours": {"type": "integer", "description": "Lookback hours (1-168, default 24)."},
                "limit": {"type": "integer", "description": "Max logs (1-50, default 20)."},
            },
        },
    },
    {
        "name": "feedback_stats",
        "min_rank": 2,
        "description": "Get summary counts of user feedbacks from feedback.maapetit.com by status, category, and source.",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "feedback_list",
        "min_rank": 2,
        "description": "List sanitized read-only user feedback tickets from feedback.maapetit.com.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "status": {"type": "string", "description": "Filter status (pending, triaging, need_info, issue_created, resolved, all). Default 'pending'."},
                "category": {"type": "string", "description": "bug, feature, ux, question, or empty."},
                "module": {"type": "string", "description": "Module filter."},
                "q": {"type": "string", "description": "Keyword search."},
                "limit": {"type": "integer", "description": "Max tickets (1-50, default 25)."},
            },
        },
    },
    {
        "name": "feedback_get",
        "min_rank": 2,
        "description": "Read sanitized details of one feedback ticket (description, repro steps, self-check summary, log excerpt, follow-ups).",
        "inputSchema": {
            "type": "object",
            "required": ["ticket_id"],
            "properties": {
                "ticket_id": {"type": "string", "description": "Ticket ID such as FB-20261214-XXXX."},
            },
        },
    },
    # ---- L3+ (maintainer) ----
    {
        "name": "samples_list",
        "min_rank": 3,
        "description": "List UID-masked visual telemetry samples with facets and 10-minute signed download URLs (L3+).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "scene": {"type": "string"},
                "event": {"type": "string"},
                "lighting": {"type": "string"},
                "version": {"type": "string"},
                "limit": {"type": "integer", "description": "Max items (1-36, default 16)."},
            },
        },
    },
    {
        "name": "datasets_list",
        "min_rank": 3,
        "description": "List all UID-masked canonical hand-labeled MaaPetit training datasets (splits, classes, sizes, SHA-256) (L3+).",
        "inputSchema": {"type": "object", "properties": {}},
    },
    {
        "name": "datasets_items",
        "min_rank": 3,
        "description": "Browse image filenames, splits, and parsed YOLO bounding boxes for a hand-labeled dataset (L3+).",
        "inputSchema": {
            "type": "object",
            "required": ["dataset_id"],
            "properties": {
                "dataset_id": {"type": "string", "description": "Dataset ID (e.g. 'coastal_seg_v8', 'pier_seg_v9', 'inland_seg_v6', 'fish_det_v7')."},
                "split": {"type": "string", "description": "Optional split ('train', 'val', 'val_corners')."},
                "q": {"type": "string", "description": "Filename substring filter."},
                "offset": {"type": "integer"},
                "limit": {"type": "integer", "description": "Max items (1-50, default 20)."},
            },
        },
    },
    {
        "name": "datasets_download_url",
        "min_rank": 3,
        "description": "Generate an audited 10-minute signed download URL and curl command for a sanitized hand-labeled dataset ZIP archive (L3+).",
        "inputSchema": {
            "type": "object",
            "required": ["dataset_id"],
            "properties": {
                "dataset_id": {"type": "string", "description": "Dataset ID (e.g. 'inland_seg_v6', 'fish_det_v7')."},
            },
        },
    },
    {
        "name": "bundles_list",
        "min_rank": 3,
        "description": "List recent failure diagnostic ZIP bundles stored on the diagnostics host (L3+).",
        "inputSchema": {
            "type": "object",
            "properties": {
                "limit": {"type": "integer", "description": "Max items (1-50, default 20)."},
            },
        },
    },
    {
        "name": "bundles_inspect",
        "min_rank": 3,
        "description": "Inspect entries inside a failure diagnostic ZIP bundle (sanitized text/JSON previews + 10-minute signed download URL) (L3+).",
        "inputSchema": {
            "type": "object",
            "required": ["bundle_name"],
            "properties": {
                "bundle_name": {"type": "string", "description": "64-hex .zip filename from bundles_list or errors_detail."},
            },
        },
    },
]

TOOL_BY_NAME = {t["name"]: t for t in TOOL_DEFS}


def _rpc_result(req_id: Any, result: Any) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _rpc_error(req_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def _tool_text(payload: Any, is_error: bool = False) -> dict[str, Any]:
    return {
        "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False, indent=2)}],
        "isError": is_error,
    }


def _execute_tool(ctx: Any, user: dict[str, Any], name: str, args: dict[str, Any]) -> tuple[bool, Any]:
    rank = int(user["tier_rank"])
    login = str(user["login"])

    if name == "whoami":
        my_reqs = ctx.mcp_tokens.list_requests(login=login)[:5]
        return True, {
            "login": login,
            "tier": user["tier"],
            "tier_code": user["tier_code"],
            "tier_label": user["tier_label"],
            "tier_rank": rank,
            "read_only": True,
            "permissions": user["permissions"],
            "recent_access_requests": my_reqs,
        }

    if name == "telemetry_overview":
        days = int(args.get("days") or 7)
        ver = str(args.get("version") or "").strip()
        d = filter_dashboard_for_tier(ctx.store.get_dashboard(days=days, version=ver), rank)
        return True, {
            "overview": d["overview"],
            "health_alerts": d["health_alerts"],
            "versions": d["versions"][:12],
            "daily_trend": d["daily_trend"],
        }

    if name == "telemetry_features":
        days = int(args.get("days") or 7)
        ver = str(args.get("version") or "").strip()
        cat = str(args.get("category") or "").strip()
        d = filter_dashboard_for_tier(ctx.store.get_dashboard(days=days, version=ver), rank)
        feats = d["features"]
        if cat:
            feats = [f for f in feats if f.get("category") == cat]
        return True, {
            "overview": {"days": d["overview"]["days"], "version_filter": ver},
            "features": feats,
            "version_matrix": d["version_matrix"],
        }

    if name == "telemetry_env":
        days = int(args.get("days") or 7)
        ver = str(args.get("version") or "").strip()
        d = ctx.store.get_dashboard(days=days, version=ver)
        return True, {"days": d["overview"]["days"], "version_filter": ver, "env": d["env"]}

    if name == "request_access":
        ok, msg, rec = ctx.mcp_tokens.submit_request(
            login=login,
            current_tier=str(user["tier"]),
            requested_tier=str(args.get("requested_tier") or ""),
            reason=str(args.get("reason") or ""),
            source="mcp",
        )
        return ok, ({"ok": True, "status_msg": msg, "request": rec} if ok else {"ok": False, "error": msg})

    if name == "telemetry_action_detail":
        action = str(args.get("action") or "").strip()
        days = int(args.get("days") or 7)
        ver = str(args.get("version") or "").strip()
        d = ctx.store.get_dashboard(days=days, version=ver)
        feat = next((f for f in d["features"] if f["action"] == action), None)
        detail = (d.get("action_details") or {}).get(action)
        if not feat and not detail:
            return False, {"error": "action_not_found", "available_actions": [f["action"] for f in d["features"]]}
        return True, {"action": action, "summary": feat, "introspected_metrics": detail}

    if name == "telemetry_panel":
        pid = str(args.get("panel_id") or "").strip()
        days = int(args.get("days") or 7)
        ver = str(args.get("version") or "").strip()
        d = filter_dashboard_for_tier(ctx.store.get_dashboard(days=days, version=ver), rank)
        panel = next((p for p in (d.get("panels") or []) if p.get("id") == pid), None)
        if not panel:
            return False, {"error": "panel_not_found_or_empty", "available_panels": [p["id"] for p in (d.get("panels") or [])]}
        return True, panel

    if name == "telemetry_release_diff":
        days = int(args.get("days") or 14)
        base_v = str(args.get("base_version") or "").strip()
        targ_v = str(args.get("target_version") or "").strip()
        return True, ctx.store.get_release_diff(days=days, base_version=base_v, target_version=targ_v)

    if name == "telemetry_failures":
        return True, ctx.store.get_recent_failures(
            days=int(args.get("days") or 7),
            version=str(args.get("version") or "").strip(),
            action=str(args.get("action") or "").strip(),
            outcome=str(args.get("outcome") or "exception").strip(),
            limit=min(100, int(args.get("limit") or 40)),
        )

    if name == "errors_list":
        return True, ctx.glitchtip.get_issues(
            status=str(args.get("status") or "unresolved").strip(),
            limit=int(args.get("limit") or 30),
        )

    if name == "errors_detail":
        code, payload = ctx.glitchtip.get_issue_detail(str(args.get("issue_id") or ""), tier_rank=rank)
        return code == 200, payload

    if name == "logs_search":
        code, payload = ctx.glitchtip.search_logs(
            query=str(args.get("q") or ""),
            level=str(args.get("level") or ""),
            trace_id=str(args.get("trace_id") or ""),
            hours=int(args.get("hours") or 24),
            limit=min(50, int(args.get("limit") or 20)),
        )
        return code == 200, payload

    if name == "feedback_stats":
        code, payload = ctx.feedback.get_stats()
        return code == 200, payload

    if name == "feedback_list":
        # Strictly pass tier_rank=min(rank, 2) on read-only MCP so contact/internal notes stay extra-safe
        code, payload = ctx.feedback.list_feedbacks(
            status=str(args.get("status") or "pending"),
            category=str(args.get("category") or ""),
            module=str(args.get("module") or ""),
            q=str(args.get("q") or ""),
            limit=min(50, int(args.get("limit") or 25)),
            tier_rank=min(rank, 2),
        )
        return code == 200, payload

    if name == "feedback_get":
        code, payload = ctx.feedback.get_feedback(str(args.get("ticket_id") or ""), tier_rank=min(rank, 2))
        return code == 200, payload

    if name == "samples_list":
        res = ctx.samples.query(
            scene=str(args.get("scene") or ""),
            event=str(args.get("event") or ""),
            lighting=str(args.get("lighting") or ""),
            version=str(args.get("version") or ""),
            limit=min(36, int(args.get("limit") or 16)),
        )
        for it in res.get("items") or []:
            sig = ctx.mcp_tokens.issue_download_sig(kind="sample", target=it["id"], login=login)
            it["signed_url"] = f"{ctx.public_origin}/api/mcp/download?sig={sig}"
        return True, res

    if name == "datasets_list":
        return True, ctx.datasets.list_datasets(include_audit=False)

    if name == "datasets_items":
        code, payload = ctx.datasets.query_items(
            str(args.get("dataset_id") or ""),
            split=str(args.get("split") or ""),
            q=str(args.get("q") or ""),
            offset=int(args.get("offset") or 0),
            limit=min(50, int(args.get("limit") or 20)),
        )
        return code == 200, payload

    if name == "datasets_download_url":
        ds_id = str(args.get("dataset_id") or "").strip()
        zpath, zname, zsha = ctx.datasets.resolve_archive(ds_id)
        if zpath is None:
            return False, {"error": "dataset_not_found"}
        sig = ctx.mcp_tokens.issue_download_sig(kind="dataset", target=ds_id, login=login)
        url = f"{ctx.public_origin}/api/mcp/download?sig={sig}"
        return True, {
            "dataset_id": ds_id,
            "filename": zname,
            "size_bytes": zpath.stat().st_size,
            "sha256": zsha,
            "expires_in_seconds": 600,
            "download_url": url,
            "curl_command": f'curl -fSL "{url}" -o "{zname}"',
        }

    if name == "bundles_list":
        return True, ctx.bundles.list_recent(limit=min(50, int(args.get("limit") or 20)), include_audit=False)

    if name == "bundles_inspect":
        bname = str(args.get("bundle_name") or "").strip()
        code, payload = ctx.bundles.inspect_bundle(bname)
        if code == 200 and isinstance(payload.get("bundle"), dict):
            sig = ctx.mcp_tokens.issue_download_sig(kind="bundle", target=bname, login=login)
            payload["bundle"]["signed_download_url"] = f"{ctx.public_origin}/api/mcp/download?sig={sig}"
            for entry in payload["bundle"].get("entries") or []:
                if entry.get("kind") == "image":
                    esig = ctx.mcp_tokens.issue_download_sig(
                        kind="bundle_entry", target=bname, login=login, entry=entry["path"]
                    )
                    entry["signed_url"] = f"{ctx.public_origin}/api/mcp/download?sig={esig}"
        return code == 200, payload

    return False, {"error": f"unknown_tool:{name}"}


def handle_mcp_jsonrpc(ctx: Any, user: dict[str, Any], msg: dict[str, Any]) -> tuple[int, dict[str, Any] | None]:
    """Process one JSON-RPC 2.0 MCP message and return (http_status, response_dict_or_None)."""
    if not isinstance(msg, dict) or msg.get("jsonrpc") != "2.0":
        return 400, _rpc_error(None, -32600, "Invalid JSON-RPC 2.0 request")

    method = str(msg.get("method") or "")
    req_id = msg.get("id")
    params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

    # Notifications have no id and expect 202 Accepted with empty body
    if req_id is None and method.startswith("notifications/"):
        return 202, None

    if method == "initialize":
        return 200, _rpc_result(
            req_id,
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": SERVER_INFO,
                "instructions": (
                    f"Authenticated as @{user['login']} ({user['tier_code']} · {user['tier_label']}). "
                    "This MCP server is strictly READ-ONLY. All telemetry defaults to official GitHub Releases only. "
                    "If you need higher-tier access (e.g., L3 hand-labeled datasets), call `request_access`."
                ),
            },
        )

    if method == "ping":
        return 200, _rpc_result(req_id, {})

    if method == "tools/list":
        rank = int(user["tier_rank"])
        tools = []
        for t in TOOL_DEFS:
            if rank < int(t.get("min_rank", 1)):
                continue
            max_r = t.get("max_rank")
            if max_r is not None and rank > int(max_r):
                continue
            tools.append({
                "name": t["name"],
                "description": t["description"],
                "inputSchema": t["inputSchema"],
            })
        return 200, _rpc_result(req_id, {"tools": tools})

    if method == "tools/call":
        name = str(params.get("name") or "").strip()
        args = params.get("arguments") if isinstance(params.get("arguments"), dict) else {}
        tdef = TOOL_BY_NAME.get(name)
        if not tdef:
            return 200, _rpc_result(req_id, _tool_text({"error": f"unknown_tool:{name}"}, is_error=True))
        rank = int(user["tier_rank"])
        if rank < int(tdef.get("min_rank", 1)):
            return 200, _rpc_result(
                req_id,
                _tool_text(
                    {
                        "error": "insufficient_tier",
                        "your_tier": user["tier_code"],
                        "required_rank": tdef["min_rank"],
                        "hint": "Call `request_access` to request an upgrade from the Owner.",
                    },
                    is_error=True,
                ),
            )
        t0 = time.monotonic()
        try:
            ok, payload = _execute_tool(ctx, user, name, args)
        except Exception as exc:
            ok, payload = False, {"error": f"{type(exc).__name__}: {str(exc)[:180]}"}
        dur_ms = int((time.monotonic() - t0) * 1000)
        args_hint = ", ".join(f"{k}={str(v)[:30]}" for k, v in list(args.items())[:4])
        ctx.mcp_tokens.record_mcp_call(
            login=str(user["login"]),
            tier=str(user["tier"]),
            tool=name,
            ok=ok,
            duration_ms=dur_ms,
            args_hint=args_hint,
        )
        return 200, _rpc_result(req_id, _tool_text(payload, is_error=not ok))

    return 200, _rpc_error(req_id, -32601, f"Method not found: {method}")
