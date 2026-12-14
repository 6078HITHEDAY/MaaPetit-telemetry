"""Sanitized GlitchTip issue, detail, log search, and triage client.

Queries local GlitchTip over loopback (with Host header) and strictly strips
personal paths, IPs, user IDs, emails, and tokens before returning any data.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import http.client
import json
import re
import threading
import time
from typing import Any
import urllib.parse

from aggregator import action_meta
from bundles_store import sanitize_multiline_text

_WIN_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s\"'<>|]+")
_UNIX_HOME_RE = re.compile(r"/(?:Users|home)/[^\s\"'<>|]+")
_IPV4_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
_IPV6_RE = re.compile(r"\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{0,4}\b")
_EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
_LONG_HEX_RE = re.compile(r"\b[0-9a-fA-F]{32,}\b")
_UID_RE = re.compile(r"\bUID[:\s=]*\d{5,}\b", re.IGNORECASE)
_BUNDLE_URL_RE = re.compile(r"/files/([a-f0-9]{64}\.zip)\b", re.IGNORECASE)

_TASK_TO_ACTION: dict[str, str] = {
    "fishing_coastal": "maapetit.coastal_fishing",
    "MaaPetit_CoastalFishing": "maapetit.coastal_fishing",
    "fishing_inland_lake": "maapetit.inland_lake_fishing",
    "MaaPetit_InlandLakeFishing": "maapetit.inland_lake_fishing",
    "fishing_bazaar_bridge": "maapetit.bazaar_bridge_fishing",
    "MaaPetit_BazaarBridgeFishing": "maapetit.bazaar_bridge_fishing",
    "tree_chopping": "maapetit.tree_chopping",
    "MaaPetit_TreeChopping": "maapetit.tree_chopping",
    "recipe_explore": "maapetit.recipe_explore",
    "MaaPetit_RecipeExplore": "maapetit.recipe_explore",
    "auto_recovery": "maapetit.auto_recovery",
    "MaaPetit_AutoRecovery": "maapetit.auto_recovery",
    "fishing_spot": "maapetit.fishing",
    "MaaPetit_Fishing": "maapetit.fishing",
    "fishing_planet_pond": "maapetit.planet_pond_fishing",
    "MaaPetit_PlanetPondFishing": "maapetit.planet_pond_fishing",
    "auto_cook": "maapetit.auto_cook",
    "MaaPetit_AutoCook": "maapetit.auto_cook",
    "claim_mail": "maapetit.claim_mail",
    "MaaPetit_ClaimMail": "maapetit.claim_mail",
    "claim_events": "maapetit.claim_events",
    "MaaPetit_ClaimEvents": "maapetit.claim_events",
    "claim_footprints": "maapetit.claim_footprints",
    "MaaPetit_ClaimFootprints": "maapetit.claim_footprints",
    "claim_encyclopedia": "maapetit.claim_encyclopedia",
    "MaaPetit_ClaimEncyclopedia": "maapetit.claim_encyclopedia",
    "claim_bazaar_daily": "maapetit.claim_bazaar_daily",
    "MaaPetit_ClaimBazaarDaily": "maapetit.claim_bazaar_daily",
    "exploration": "maapetit.exploration",
    "MaaPetit_Exploration": "maapetit.exploration",
    "auto_navigate": "maapetit.auto_navigate",
    "MaaPetit_AutoNavigate": "maapetit.auto_navigate",
    "redeem_codes": "maapetit.redeem_codes",
    "MaaPetit_RedeemCodes": "maapetit.redeem_codes",
    "start_game": "maapetit.start_game",
    "close_game": "maapetit.close_game",
    "shop_bulk_buy": "maapetit.shop_bulk_buy",
    "MaaPetit_ShopBulkBuy": "maapetit.shop_bulk_buy",
    "clear_linked_backpack": "maapetit.clear_linked_backpack",
    "MaaPetit_ClearLinkedBackpack": "maapetit.clear_linked_backpack",
}


def sanitize_error_text(text: str, max_len: int = 180) -> str:
    s = str(text or "").replace("\r", " ").replace("\n", " ").strip()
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


def _format_trace_uuid(raw: str) -> str:
    s = re.sub(r"[^0-9a-fA-F]", "", str(raw or "")).lower()
    if len(s) == 32:
        return f"{s[0:8]}-{s[8:12]}-{s[12:16]}-{s[16:20]}-{s[20:32]}"
    return str(raw or "").strip()


def _extract_bundle_name(url: str) -> str:
    m = _BUNDLE_URL_RE.search(str(url or ""))
    return m.group(1) if m else ""


def infer_related_action(title: str) -> tuple[str, str]:
    raw = str(title or "")
    for token, act in _TASK_TO_ACTION.items():
        if token in raw:
            label, _ = action_meta(act)
            return act, label
    if "MaaFramework" in raw or "panic:" in raw.lower():
        return "runtime.core", "客户端 / 框架底层"
    return "", "通用 / 其他"


def _extract_exception_frames(event: dict[str, Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for entry in event.get("entries") or []:
        if not isinstance(entry, dict) or entry.get("type") != "exception":
            continue
        vals = (entry.get("data") or {}).get("values") or []
        for ex in vals[:4]:
            if not isinstance(ex, dict):
                continue
            frames = []
            st = ex.get("stacktrace") if isinstance(ex.get("stacktrace"), dict) else {}
            for fr in (st.get("frames") or [])[-16:]:
                if not isinstance(fr, dict):
                    continue
                frames.append({
                    "filename": sanitize_error_text(str(fr.get("filename") or fr.get("absPath") or ""), 120),
                    "function": sanitize_error_text(str(fr.get("function") or ""), 80),
                    "lineno": fr.get("lineNo") or fr.get("lineno"),
                    "context_line": sanitize_error_text(str(fr.get("contextLine") or ""), 160),
                })
            out.append({
                "type": sanitize_error_text(str(ex.get("type") or "Exception"), 80),
                "value": sanitize_error_text(str(ex.get("value") or ""), 300),
                "frames": frames,
            })
    return out


class GlitchTipClient:
    """Cached, privacy-sanitized GlitchTip issues, details, logs & triage client."""

    def __init__(
        self,
        *,
        host: str = "127.0.0.1",
        port: int = 8400,
        host_header: str = "",
        org: str = "",
        project_id: int = 1,
        token: str = "",
        cache_ttl: float = 90.0,
    ) -> None:
        self.host = host
        self.port = int(port)
        self.host_header = host_header
        self.org = org
        self.project_id = int(project_id)
        self.token = token.strip()
        self.cache_ttl = cache_ttl
        self._lock = threading.Lock()
        self._cache: dict[str, tuple[float, dict[str, Any]]] = {}

    def _http_request_json(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
        timeout: float = 12.0,
    ) -> Any:
        conn = http.client.HTTPConnection(self.host, self.port, timeout=timeout)
        try:
            headers = {
                "Host": self.host_header,
                "Authorization": f"Bearer {self.token}",
                "Accept": "application/json",
                "User-Agent": "MaaPetit-Telemetry-Dashboard/2.0",
            }
            body: bytes | None = None
            if json_body is not None:
                body = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
                headers["Content-Type"] = "application/json"
            conn.request(method, path, body=body, headers=headers)
            resp = conn.getresponse()
            raw = resp.read(6 * 1024 * 1024)
            if resp.status < 200 or resp.status >= 300:
                raise RuntimeError(f"GlitchTip HTTP {resp.status}")
            if not raw:
                return {}
            return json.loads(raw.decode("utf-8", errors="replace"))
        finally:
            conn.close()

    def get_issues(self, status: str = "unresolved", limit: int = 40) -> dict[str, Any]:
        status = status if status in ("unresolved", "resolved", "ignored", "all") else "unresolved"
        limit = max(5, min(60, int(limit)))
        cache_key = f"{status}:{limit}"
        now = time.monotonic()
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached and cached[0] > now:
                return cached[1]

        if not self.token:
            return {
                "available": False,
                "reason": "glitchtip_not_configured",
                "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "total_count": 0,
                "issues": [],
                "by_action": {},
            }

        query_parts = [("project", str(self.project_id)), ("limit", str(limit))]
        if status in ("unresolved", "resolved", "ignored"):
            query_parts.append(("query", f"is:{status}"))
        qs = urllib.parse.urlencode(query_parts)
        path = f"/api/0/organizations/{urllib.parse.quote(self.org)}/issues/?{qs}"

        try:
            raw_list = self._http_request_json("GET", path)
            if not isinstance(raw_list, list):
                raw_list = []
        except Exception as exc:
            with self._lock:
                if cached:
                    return cached[1]
            return {
                "available": False,
                "reason": sanitize_error_text(str(exc), 80),
                "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "total_count": 0,
                "issues": [],
                "by_action": {},
            }

        issues: list[dict[str, Any]] = []
        by_action: dict[str, dict[str, Any]] = {}
        for item in raw_list:
            if not isinstance(item, dict):
                continue
            title_raw = str(item.get("title") or "")
            title = sanitize_error_text(title_raw)
            try:
                count_val = int(item.get("count") or 0)
            except (TypeError, ValueError):
                count_val = 0
            act, act_label = infer_related_action(title_raw)
            entry = {
                "id": str(item.get("id") or ""),
                "short_id": str(item.get("shortId") or ""),
                "title": title,
                "level": str(item.get("level") or "error"),
                "status": str(item.get("status") or status),
                "count": count_val,
                "first_seen": str(item.get("firstSeen") or ""),
                "last_seen": str(item.get("lastSeen") or ""),
                "action": act,
                "action_label": act_label,
            }
            issues.append(entry)
            if act:
                slot = by_action.setdefault(
                    act, {"issue_count": 0, "event_count": 0, "top_short_id": entry["short_id"]}
                )
                slot["issue_count"] += 1
                slot["event_count"] += count_val

        issues.sort(key=lambda x: (-x["count"], x["last_seen"]))
        payload = {
            "available": True,
            "status": status,
            "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "total_count": len(issues),
            "total_issues": len(issues),
            "total_events": sum(i["count"] for i in issues),
            "issues": issues,
            "by_action": by_action,
        }
        with self._lock:
            self._cache[cache_key] = (time.monotonic() + self.cache_ttl, payload)
        return payload

    def get_issue_detail(self, issue_id: str, *, tier_rank: int = 2) -> tuple[int, dict[str, Any]]:
        if not self.token:
            return 503, {"available": False, "error": "glitchtip_not_configured"}
        if not str(issue_id or "").strip().isdigit():
            return 400, {"ok": False, "error": "invalid_issue_id"}
        iid = int(issue_id)

        try:
            issue = self._http_request_json("GET", f"/api/0/issues/{iid}/")
            latest = self._http_request_json("GET", f"/api/0/issues/{iid}/events/latest/")
        except Exception as exc:
            return 502, {"ok": False, "error": sanitize_error_text(str(exc), 100)}

        recent_events: list[dict[str, Any]] = []
        try:
            raw_evs = self._http_request_json("GET", f"/api/0/issues/{iid}/events/?limit=10")
            if isinstance(raw_evs, list):
                for ev in raw_evs:
                    if not isinstance(ev, dict):
                        continue
                    tmap = {
                        str(t.get("key")): str(t.get("value"))
                        for t in (ev.get("tags") or [])
                        if isinstance(t, dict) and t.get("key") != "user.id"
                    }
                    recent_events.append({
                        "event_id": str(ev.get("eventID") or ev.get("id") or "")[:16],
                        "date_created": str(ev.get("dateCreated") or ""),
                        "app_version": tmap.get("app.version") or tmap.get("release") or "",
                        "task_name": tmap.get("task.name") or "",
                        "failure_node": tmap.get("failure.node") or "",
                        "failure_stage": tmap.get("failure.stage") or "",
                        "os": tmap.get("os.name") or "",
                    })
        except Exception:
            pass

        comments: list[dict[str, Any]] = []
        try:
            raw_c = self._http_request_json("GET", f"/api/0/issues/{iid}/comments/")
            if isinstance(raw_c, list):
                for cm in raw_c[:15]:
                    if not isinstance(cm, dict):
                        continue
                    txt = str((cm.get("data") or {}).get("text") or "")
                    comments.append({
                        "id": str(cm.get("id") or ""),
                        "date_created": str(cm.get("dateCreated") or ""),
                        "text": sanitize_multiline_text(txt, 1000),
                    })
        except Exception:
            pass

        tags_clean: dict[str, str] = {}
        for t in (latest.get("tags") or []):
            if not isinstance(t, dict):
                continue
            k = str(t.get("key") or "")
            if not k or k in ("user.id", "server_name"):
                continue
            tags_clean[k] = sanitize_error_text(str(t.get("value") or ""), 120)

        contexts = latest.get("contexts") if isinstance(latest.get("contexts"), dict) else {}
        hw_raw = contexts.get("hardware") if isinstance(contexts.get("hardware"), dict) else {}
        hardware = {
            k: sanitize_error_text(str(v), 80)
            for k, v in hw_raw.items()
            if k in ("os", "cpu", "gpu", "cpu_cores", "memory_total_mb")
        }
        trace_raw = (contexts.get("trace") or {}).get("trace_id") if isinstance(contexts.get("trace"), dict) else ""
        trace_uuid = _format_trace_uuid(str(trace_raw or ""))

        ctx_extra = latest.get("context") if isinstance(latest.get("context"), dict) else {}
        options: dict[str, str] = {}
        diag_meta: dict[str, Any] = {}
        for k, v in ctx_extra.items():
            if k.startswith("option."):
                options[k[len("option."):]] = sanitize_error_text(str(v), 80)
            elif k in (
                "failure.node",
                "failure.stage",
                "failure.duration_ms",
                "task.duration_ms",
                "logs.count",
                "logs.status",
                "attachment.image_count",
                "attachment.bundle_bytes",
            ):
                diag_meta[k] = v

        bundle_name = ""
        if tier_rank >= 3:
            bundle_name = _extract_bundle_name(str(ctx_extra.get("attachment.url") or ""))

        act, act_label = infer_related_action(str(issue.get("title") or ""))
        return 200, {
            "ok": True,
            "issue": {
                "id": str(issue.get("id") or iid),
                "short_id": str(issue.get("shortId") or ""),
                "title": sanitize_error_text(str(issue.get("title") or ""), 240),
                "level": str(issue.get("level") or "error"),
                "status": str(issue.get("status") or ""),
                "count": int(issue.get("count") or 0),
                "first_seen": str(issue.get("firstSeen") or ""),
                "last_seen": str(issue.get("lastSeen") or ""),
                "action": act,
                "action_label": act_label,
                "first_release": str((issue.get("firstRelease") or {}).get("shortVersion") or ""),
                "last_release": str((issue.get("lastRelease") or {}).get("shortVersion") or ""),
            },
            "latest_event": {
                "date_created": str(latest.get("dateCreated") or ""),
                "message": sanitize_error_text(str(latest.get("message") or ""), 300),
                "trace_id": trace_uuid,
                "tags": tags_clean,
                "hardware": hardware,
                "diag_meta": diag_meta,
                "options": options,
                "exceptions": _extract_exception_frames(latest),
                "bundle_name": bundle_name,
            },
            "recent_events": recent_events,
            "comments": comments,
        }

    def search_logs(
        self,
        *,
        query: str = "",
        level: str = "",
        trace_id: str = "",
        hours: int = 24,
        limit: int = 35,
    ) -> tuple[int, dict[str, Any]]:
        if not self.token:
            return 200, {"available": False, "reason": "glitchtip_not_configured", "logs": []}
        limit = max(1, min(80, int(limit)))
        hours = max(1, min(168, int(hours)))
        start_iso = (datetime.now(timezone.utc) - timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")

        params: list[tuple[str, str]] = [
            ("project", str(self.project_id)),
            ("limit", str(limit)),
            ("start", start_iso),
        ]
        if query.strip():
            params.append(("query", query.strip()[:120]))
        if trace_id.strip():
            params.append(("traceId", _format_trace_uuid(trace_id.strip())))
        if level.strip().lower() in ("fatal", "error", "warn", "warning", "info", "debug"):
            params.append(("level", level.strip().lower()))

        qs = urllib.parse.urlencode(params)
        try:
            raw_list = self._http_request_json(
                "GET",
                f"/api/0/organizations/{urllib.parse.quote(self.org)}/logs/?{qs}",
                timeout=14.0,
            )
            if not isinstance(raw_list, list):
                raw_list = []
        except Exception as exc:
            return 200, {"available": False, "reason": sanitize_error_text(str(exc), 90), "logs": []}

        logs_out: list[dict[str, Any]] = []
        for row in raw_list:
            if not isinstance(row, dict):
                continue
            d = row.get("data") if isinstance(row.get("data"), dict) else {}
            logs_out.append({
                "id": str(row.get("id") or ""),
                "timestamp": str(row.get("timestamp") or ""),
                "level": str(row.get("level") or "info"),
                "trace_id": str(row.get("traceID") or ""),
                "task_name": str(d.get("task.name") or ""),
                "failure_node": str(d.get("failure.node") or ""),
                "source": str(d.get("diagnostic.source") or ""),
                "reason": str(d.get("diagnostic.reason") or ""),
                "release": str(d.get("sentry.release") or ""),
                "chunk_index": d.get("log.chunk_index"),
                "chunk_count": d.get("log.chunk_count"),
                "body": sanitize_multiline_text(str(row.get("body") or ""), max_len=14000),
            })

        return 200, {
            "available": True,
            "count": len(logs_out),
            "hours": hours,
            "logs": logs_out,
        }

    def update_issue_status(self, issue_id: str, status: str) -> tuple[int, dict[str, Any]]:
        if not self.token:
            return 503, {"ok": False, "error": "glitchtip_not_configured"}
        if not str(issue_id or "").strip().isdigit():
            return 400, {"ok": False, "error": "invalid_issue_id"}
        st = str(status or "").strip().lower()
        if st not in ("resolved", "unresolved", "ignored"):
            return 400, {"ok": False, "error": "invalid_status"}
        try:
            res = self._http_request_json("PUT", f"/api/0/issues/{int(issue_id)}/", json_body={"status": st})
        except Exception as exc:
            return 502, {"ok": False, "error": sanitize_error_text(str(exc), 90)}
        with self._lock:
            self._cache.clear()
        return 200, {"ok": True, "id": str(res.get("id") or issue_id), "status": str(res.get("status") or st)}

    def add_issue_note(self, issue_id: str, text: str) -> tuple[int, dict[str, Any]]:
        if not self.token:
            return 503, {"ok": False, "error": "glitchtip_not_configured"}
        if not str(issue_id or "").strip().isdigit():
            return 400, {"ok": False, "error": "invalid_issue_id"}
        clean = str(text or "").strip()[:1000]
        if not clean:
            return 400, {"ok": False, "error": "empty_note"}
        try:
            res = self._http_request_json(
                "POST",
                f"/api/0/issues/{int(issue_id)}/comments/",
                json_body={"data": {"text": clean}},
            )
        except Exception as exc:
            return 502, {"ok": False, "error": sanitize_error_text(str(exc), 90)}
        return 200, {"ok": True, "comment": res}
