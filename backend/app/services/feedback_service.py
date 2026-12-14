"""Async sanitized Feedback portal bridge service."""

from __future__ import annotations

import json
from pathlib import Path
import re
import time
from typing import Any
from urllib.parse import quote

import httpx

from app.core.config import Settings
from app.core.security import sanitize_ticket_for_tier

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
ALLOWED_PRIORITIES = {"low", "normal", "high", "critical"}


class FeedbackService:
    def __init__(self, settings: Settings, http_client: httpx.AsyncClient | None = None) -> None:
        self.cfg = settings.feedback
        self._http_client = http_client
        self._mock_data: dict[str, Any] | None = None
        if self.cfg.mock_file:
            mf = Path(self.cfg.mock_file)
            if mf.is_file():
                try:
                    self._mock_data = json.loads(mf.read_text(encoding="utf-8"))
                except Exception:
                    self._mock_data = None

    def _resolve_upstream(self) -> tuple[str, str]:
        if self.cfg.base_url.strip() and self.cfg.admin_token.strip():
            return self.cfg.base_url.strip().rstrip("/"), self.cfg.admin_token.strip()
        if self.cfg.config_path:
            cp = Path(self.cfg.config_path)
            if cp.is_file():
                try:
                    raw = json.loads(cp.read_text(encoding="utf-8"))
                    host = str(raw.get("host") or "127.0.0.1").strip()
                    if host in ("0.0.0.0", "::", ""):
                        host = "127.0.0.1"
                    port = int(raw.get("port") or 19425)
                    tok = str(raw.get("admin_token") or "").strip()
                    base = self.cfg.base_url.strip() or f"http://{host}:{port}"
                    return base.rstrip("/"), self.cfg.admin_token.strip() or tok
                except Exception:
                    pass
        return "", ""

    @property
    def configured(self) -> bool:
        if self._mock_data is not None:
            return True
        base, tok = self._resolve_upstream()
        return bool(base and tok)

    async def _request_json(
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
        params = {k: str(v) for k, v in (query or {}).items() if v is not None and str(v) != ""}
        headers = {
            "Authorization": f"Bearer {tok}",
            "Accept": "application/json",
            "User-Agent": "MaaPetit-Telemetry-Dashboard/3.0",
        }
        url = f"{base}{path}"
        try:
            if self._http_client is not None:
                resp = await self._http_client.request(method, url, params=params or None, json=body, headers=headers, timeout=timeout)
            else:
                async with httpx.AsyncClient(timeout=timeout) as client:
                    resp = await client.request(method, url, params=params or None, json=body, headers=headers)
            data = resp.json() if resp.content else {}
            if isinstance(data, dict) and 200 <= resp.status_code < 300:
                data.setdefault("available", True)
            return resp.status_code, data if isinstance(data, dict) else {"ok": True, "data": data}
        except Exception as exc:
            return 502, {"ok": False, "available": False, "error": f"upstream_error: {type(exc).__name__}"}

    async def health(self) -> dict[str, Any]:
        if not self.configured:
            return {"configured": False, "ok": False, "reason": "not_configured"}
        code, _ = await self.get_stats()
        return {"configured": True, "ok": code == 200, "status_code": code}

    async def get_stats(self) -> tuple[int, dict[str, Any]]:
        if self._mock_data is not None:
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
            return 200, {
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
        return await self._request_json("GET", "/api/v1/admin/stats")

    async def list_feedbacks(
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
            return 200, {"ok": True, "available": True, "total": total, "limit": limit, "offset": offset, "items": page}

        code, data = await self._request_json(
            "GET",
            "/api/v1/admin/feedbacks",
            query={"status": status or "all", "category": category, "module": module, "source": source, "q": q, "limit": limit, "offset": offset},
        )
        if code == 200 and isinstance(data.get("items"), list):
            data["items"] = [sanitize_ticket_for_tier(it, tier_rank) for it in data["items"]]
        return code, data

    async def get_feedback(self, ticket_id: str, *, tier_rank: int = 2) -> tuple[int, dict[str, Any]]:
        tid = ticket_id.strip()
        if not TICKET_ID_RE.match(tid):
            return 400, {"ok": False, "error": "invalid_ticket_id"}
        if self._mock_data is not None:
            for it in self._mock_data.get("items") or []:
                if it.get("ticket_id") == tid:
                    return 200, {"ok": True, "available": True, "ticket": sanitize_ticket_for_tier(it, tier_rank)}
            return 404, {"ok": False, "error": "not_found"}

        code, data = await self._request_json("GET", f"/api/v1/admin/feedbacks/{quote(tid)}")
        if code == 200 and isinstance(data.get("ticket"), dict):
            data["ticket"] = sanitize_ticket_for_tier(data["ticket"], tier_rank)
        return code, data

    async def update_feedback(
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
                    return 200, {"ok": True, "available": True, "ticket": sanitize_ticket_for_tier(it, tier_rank)}
            return 404, {"ok": False, "error": "not_found"}

        code, data = await self._request_json("PATCH", f"/api/v1/admin/feedbacks/{quote(tid)}", body=clean)
        if code == 200 and isinstance(data.get("ticket"), dict):
            data["ticket"] = sanitize_ticket_for_tier(data["ticket"], tier_rank)
        return code, data

    async def delete_feedback(self, ticket_id: str) -> tuple[int, dict[str, Any]]:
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
        return await self._request_json("DELETE", f"/api/v1/admin/feedbacks/{quote(tid)}")

    async def fetch_attachment(self, att_id: str) -> tuple[int, bytes, str, str]:
        aid = att_id.strip()
        if not ATT_ID_RE.match(aid):
            return 400, b"", "application/octet-stream", ""
        if self._mock_data is not None:
            return 404, b"", "application/octet-stream", ""
        base, tok = self._resolve_upstream()
        if not base or not tok:
            return 503, b"", "application/octet-stream", ""
        url = f"{base}/api/v1/admin/attachments/{quote(aid)}"
        headers = {"Authorization": f"Bearer {tok}", "User-Agent": "MaaPetit-Telemetry-Dashboard/3.0"}
        try:
            if self._http_client is not None:
                resp = await self._http_client.get(url, headers=headers, timeout=20.0)
            else:
                async with httpx.AsyncClient(timeout=20.0) as client:
                    resp = await client.get(url, headers=headers)
            ctype = resp.headers.get("Content-Type") or "application/octet-stream"
            cdisp = resp.headers.get("Content-Disposition") or "inline"
            return resp.status_code, resp.content[: 28 * 1024 * 1024], ctype, cdisp
        except Exception:
            return 502, b"", "application/octet-stream", ""
