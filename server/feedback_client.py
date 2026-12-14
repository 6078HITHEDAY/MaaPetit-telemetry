"""Bridge client from MaaPetit Telemetry Dashboard to local maapetit-feedback service.

Reads feedback service connection info either from explicit telemetry config keys
or from an optional feedback config file (`feedback.config_path`).
Supports an optional local JSON snapshot file (`feedback_mock_file`) for offline preview.
"""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

TICKET_ID_RE = re.compile(r"^FB-\d{8}-[A-Z0-9]{4,8}$")
ATT_ID_RE = re.compile(r"^[a-f0-9]{24,32}$")

ALLOWED_STATUSES = {
    "pending": "待处理",
    "triaging": "排查中",
    "need_info": "需要补充信息",
    "issue_created": "已转 GitHub Issue",
    "duplicate": "重复已合并",
    "resolved": "已解决",
    "ignored": "已忽略",
}

ALLOWED_CATEGORIES = {
    "bug": "Bug 报错",
    "feature": "功能建议",
    "ux": "体验优化",
    "question": "使用咨询",
}

ALLOWED_PRIORITIES = {"low", "normal", "high", "critical"}


def sanitize_ticket_for_tier(ticket: dict[str, Any], tier_rank: int) -> dict[str, Any]:
    """Strip sensitive submitter fields according to viewer RBAC rank.

    - rank 2 (L2 core): read-only sanitized ticket; no contact, lookup_token,
      status_url, ip_hash, maintainer_note, or attachment download capability.
    - rank 3 (L3 maintainer): triage access + attachments + maintainer_note + contact,
      but no lookup_token / status_url (owner-only).
    - rank 4 (Owner): full metadata including status_url.
    """
    out = dict(ticket)
    out.pop("ip_hash", None)
    if tier_rank < 4:
        out.pop("lookup_token", None)
        out.pop("status_url", None)
    if tier_rank < 3:
        out["contact"] = ""
        out["maintainer_note"] = ""
    return out


class FeedbackClient:
    def __init__(
        self,
        *,
        base_url: str = "",
        admin_token: str = "",
        config_path: str | Path = "",
        mock_file: str | Path = "",
    ) -> None:
        self._explicit_base_url = base_url.strip().rstrip("/")
        self._explicit_token = admin_token.strip()
        self._config_path = Path(config_path) if config_path else None
        self._mock_file = Path(mock_file) if mock_file else None
        self._mock_data: dict[str, Any] | None = None
        if self._mock_file and self._mock_file.is_file():
            try:
                self._mock_data = json.loads(self._mock_file.read_text(encoding="utf-8"))
            except Exception:
                self._mock_data = None

    def _resolve_upstream(self) -> tuple[str, str]:
        if self._explicit_base_url and self._explicit_token:
            return self._explicit_base_url, self._explicit_token
        if self._config_path and self._config_path.is_file():
            try:
                cfg = json.loads(self._config_path.read_text(encoding="utf-8"))
                host = str(cfg.get("host") or "127.0.0.1").strip()
                if host in ("0.0.0.0", "::", ""):
                    host = "127.0.0.1"
                port = int(cfg.get("port") or 19425)
                token = str(cfg.get("admin_token") or "").strip()
                base = self._explicit_base_url or f"http://{host}:{port}"
                tok = self._explicit_token or token
                return base.rstrip("/"), tok
            except Exception:
                pass
        return "", ""

    @property
    def configured(self) -> bool:
        if self._mock_data is not None:
            return True
        base, tok = self._resolve_upstream()
        return bool(base and tok)

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        query: dict[str, Any] | None = None,
        body: dict[str, Any] | None = None,
        timeout: float = 8.0,
    ) -> tuple[int, dict[str, Any]]:
        base, tok = self._resolve_upstream()
        if not base or not tok:
            return 503, {"ok": False, "available": False, "error": "feedback_not_configured"}
        url = f"{base}{path}"
        if query:
            clean = {k: str(v) for k, v in query.items() if v is not None and str(v) != ""}
            if clean:
                url = f"{url}?{urllib.parse.urlencode(clean)}"
        headers = {
            "Authorization": f"Bearer {tok}",
            "Accept": "application/json",
            "User-Agent": "MaaPetit-Telemetry-Dashboard/2.0",
        }
        raw_body: bytes | None = None
        if body is not None:
            raw_body = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json; charset=utf-8"

        req = urllib.request.Request(url, data=raw_body, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                data = json.loads(resp.read(8 * 1024 * 1024).decode("utf-8", errors="replace"))
                if isinstance(data, dict):
                    data.setdefault("available", True)
                return resp.status, data
        except urllib.error.HTTPError as e:
            try:
                err_payload = json.loads(e.read(256 * 1024).decode("utf-8", errors="replace"))
            except Exception:
                err_payload = {"ok": False, "error": f"upstream_http_{e.code}"}
            return e.code, err_payload
        except Exception as e:
            return 502, {"ok": False, "available": False, "error": f"upstream_error: {type(e).__name__}"}

    # ------------------------------------------------------------------ #
    # Mock mode helpers (local offline preview & unit tests)
    # ------------------------------------------------------------------ #
    def _mock_stats(self) -> dict[str, Any]:
        assert self._mock_data is not None
        items: list[dict[str, Any]] = self._mock_data.get("items") or []
        by_status: dict[str, int] = {}
        by_cat: dict[str, int] = {}
        by_src: dict[str, int] = {}
        att_cnt = 0
        att_bytes = 0
        for it in items:
            st = str(it.get("status") or "pending")
            cat = str(it.get("category") or "bug")
            src = str(it.get("source") or "web")
            by_status[st] = by_status.get(st, 0) + 1
            by_cat[cat] = by_cat.get(cat, 0) + 1
            by_src[src] = by_src.get(src, 0) + 1
            for a in it.get("attachments") or []:
                att_cnt += 1
                att_bytes += int(a.get("size_bytes") or 0)
        return {
            "ok": True,
            "available": True,
            "stats": {
                "total": len(items),
                "by_status": by_status,
                "by_category": by_cat,
                "by_source": by_src,
                "attachments_count": att_cnt,
                "attachments_bytes": att_bytes,
            },
        }

    # ------------------------------------------------------------------ #
    # Public API methods
    # ------------------------------------------------------------------ #
    def get_stats(self) -> tuple[int, dict[str, Any]]:
        if self._mock_data is not None:
            return 200, self._mock_stats()
        return self._request_json("GET", "/api/v1/admin/stats")

    def list_feedbacks(
        self,
        *,
        status: str = "all",
        category: str = "",
        module: str = "",
        source: str = "",
        q: str = "",
        limit: int = 50,
        offset: int = 0,
        tier_rank: int = 2,
    ) -> tuple[int, dict[str, Any]]:
        limit = max(1, min(int(limit), 100))
        offset = max(0, int(offset))
        if self._mock_data is not None:
            items: list[dict[str, Any]] = list(self._mock_data.get("items") or [])
            if status and status != "all":
                wanted = {s.strip() for s in status.split(",") if s.strip()}
                items = [x for x in items if x.get("status") in wanted]
            if category and category != "all":
                items = [x for x in items if x.get("category") == category]
            if module and module != "all":
                items = [x for x in items if x.get("module") == module]
            if source and source != "all":
                items = [x for x in items if x.get("source") == source]
            if q:
                ql = q.lower()
                items = [
                    x
                    for x in items
                    if ql in str(x.get("ticket_id", "")).lower()
                    or ql in str(x.get("title", "")).lower()
                    or ql in str(x.get("description", x.get("description_preview", ""))).lower()
                ]
            total = len(items)
            page = [sanitize_ticket_for_tier(x, tier_rank) for x in items[offset : offset + limit]]
            return 200, {
                "ok": True,
                "available": True,
                "total": total,
                "limit": limit,
                "offset": offset,
                "items": page,
            }

        code, data = self._request_json(
            "GET",
            "/api/v1/admin/feedbacks",
            query={
                "status": status or "all",
                "category": category,
                "module": module,
                "source": source,
                "q": q,
                "limit": limit,
                "offset": offset,
            },
        )
        if code == 200 and isinstance(data.get("items"), list):
            data["items"] = [sanitize_ticket_for_tier(it, tier_rank) for it in data["items"]]
        return code, data

    def get_feedback(self, ticket_id: str, *, tier_rank: int = 2) -> tuple[int, dict[str, Any]]:
        tid = ticket_id.strip()
        if not TICKET_ID_RE.match(tid):
            return 400, {"ok": False, "error": "invalid_ticket_id"}
        if self._mock_data is not None:
            for it in self._mock_data.get("items") or []:
                if it.get("ticket_id") == tid:
                    return 200, {
                        "ok": True,
                        "available": True,
                        "ticket": sanitize_ticket_for_tier(it, tier_rank),
                    }
            return 404, {"ok": False, "error": "not_found"}

        code, data = self._request_json("GET", f"/api/v1/admin/feedbacks/{urllib.parse.quote(tid)}")
        if code == 200 and isinstance(data.get("ticket"), dict):
            data["ticket"] = sanitize_ticket_for_tier(data["ticket"], tier_rank)
        return code, data

    def update_feedback(
        self,
        ticket_id: str,
        patch: dict[str, Any],
        *,
        tier_rank: int = 3,
    ) -> tuple[int, dict[str, Any]]:
        tid = ticket_id.strip()
        if not TICKET_ID_RE.match(tid):
            return 400, {"ok": False, "error": "invalid_ticket_id"}
        clean: dict[str, Any] = {}
        if "status" in patch and patch["status"] is not None:
            st = str(patch["status"]).strip().lower()
            if st not in ALLOWED_STATUSES:
                return 400, {"ok": False, "error": "invalid_status"}
            clean["status"] = st
        if "priority" in patch and patch["priority"] is not None:
            pr = str(patch["priority"]).strip().lower()
            if pr not in ALLOWED_PRIORITIES:
                return 400, {"ok": False, "error": "invalid_priority"}
            clean["priority"] = pr
        if "github_issue_url" in patch and patch["github_issue_url"] is not None:
            clean["github_issue_url"] = str(patch["github_issue_url"]).strip()[:300]
        if "github_issue_number" in patch:
            clean["github_issue_number"] = patch["github_issue_number"]
        if "maintainer_note" in patch and patch["maintainer_note"] is not None:
            clean["maintainer_note"] = str(patch["maintainer_note"]).strip()[:10000]
        if "public_reply" in patch and patch["public_reply"] is not None:
            clean["public_reply"] = str(patch["public_reply"]).strip()[:5000]

        if self._mock_data is not None:
            for it in self._mock_data.get("items") or []:
                if it.get("ticket_id") == tid:
                    it.update(clean)
                    if "status" in clean:
                        it["status_label"] = ALLOWED_STATUSES.get(clean["status"], clean["status"])
                    it["updated_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                    return 200, {
                        "ok": True,
                        "available": True,
                        "ticket": sanitize_ticket_for_tier(it, tier_rank),
                    }
            return 404, {"ok": False, "error": "not_found"}

        code, data = self._request_json(
            "PATCH",
            f"/api/v1/admin/feedbacks/{urllib.parse.quote(tid)}",
            body=clean,
        )
        if code == 200 and isinstance(data.get("ticket"), dict):
            data["ticket"] = sanitize_ticket_for_tier(data["ticket"], tier_rank)
        return code, data

    def delete_feedback(self, ticket_id: str) -> tuple[int, dict[str, Any]]:
        tid = ticket_id.strip()
        if not TICKET_ID_RE.match(tid):
            return 400, {"ok": False, "error": "invalid_ticket_id"}
        if self._mock_data is not None:
            items = self._mock_data.get("items") or []
            before = len(items)
            self._mock_data["items"] = [x for x in items if x.get("ticket_id") != tid]
            if len(self._mock_data["items"]) == before:
                return 404, {"ok": False, "error": "not_found"}
            return 200, {"ok": True, "deleted": tid}
        return self._request_json("DELETE", f"/api/v1/admin/feedbacks/{urllib.parse.quote(tid)}")

    def fetch_attachment(self, att_id: str) -> tuple[int, bytes, str, str]:
        """Returns (status_code, body_bytes, content_type, content_disposition)."""
        aid = att_id.strip()
        if not ATT_ID_RE.match(aid):
            return 400, b"", "application/octet-stream", ""
        if self._mock_data is not None:
            return 404, b"", "application/octet-stream", ""
        base, tok = self._resolve_upstream()
        if not base or not tok:
            return 503, b"", "application/octet-stream", ""
        url = f"{base}/api/v1/admin/attachments/{urllib.parse.quote(aid)}"
        req = urllib.request.Request(
            url,
            headers={
                "Authorization": f"Bearer {tok}",
                "User-Agent": "MaaPetit-Telemetry-Dashboard/2.0",
            },
            method="GET",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                raw = resp.read(28 * 1024 * 1024)
                ctype = resp.headers.get("Content-Type") or "application/octet-stream"
                cdisp = resp.headers.get("Content-Disposition") or "inline"
                return resp.status, raw, ctype, cdisp
        except urllib.error.HTTPError as e:
            return e.code, b"", "application/octet-stream", ""
        except Exception:
            return 502, b"", "application/octet-stream", ""
