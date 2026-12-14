"""Tests for GitHub OAuth callback, 4-tier RBAC, Owner admin endpoints, and audit logs."""

from __future__ import annotations

import pytest


@pytest.mark.asyncio
async def test_oauth_flow_and_rbac_matrix(test_env):
    client = test_env["client"]
    cookie_for = test_env["cookie_for"]

    # Unauthenticated -> 401
    r = await client.get("/api/me")
    assert r.status_code == 401

    # Start OAuth -> sets state cookie & redirects to GitHub
    r_login = await client.get("/auth/github/login", follow_redirects=False)
    assert r_login.status_code == 302
    assert "github.com/login/oauth/authorize" in r_login.headers["location"]
    state_cookie = r_login.cookies.get("mp_telemetry_oauth_state")
    assert state_cookie

    # Callback with valid code & state -> logs in alice_maint (L3)
    r_cb = await client.get(
        f"/auth/github/callback?code=abc&state={state_cookie}",
        cookies={"mp_telemetry_oauth_state": state_cookie},
        follow_redirects=False,
    )
    assert r_cb.status_code == 302
    assert r_cb.cookies.get("mp_telemetry_session")

    # Verify /api/me for each tier
    for login, tier, expected_rank in [
        ("carol_contrib", "contributor", 1),
        ("bob_core", "core", 2),
        ("alice_maint", "maintainer", 3),
        ("architect9331", "owner", 4),
    ]:
        me = await client.get("/api/me", cookies=cookie_for(login, tier))
        assert me.status_code == 200
        body = me.json()
        assert body["tier_rank"] == expected_rank

    # Non-owner blocked from /api/admin/*
    for login, tier in [("carol_contrib", "contributor"), ("bob_core", "core"), ("alice_maint", "maintainer")]:
        res = await client.get("/api/admin/access", cookies=cookie_for(login, tier))
        assert res.status_code == 403

    owner_cookies = cookie_for("architect9331", "owner")

    # Sync GitHub candidates and verify non-bot candidates appear
    r_sync = await client.post(
        "/api/admin/access",
        json={"action": "sync_candidates"},
        cookies=owner_cookies,
    )
    assert r_sync.status_code == 200
    cand_logins = {c["login"] for c in r_sync.json()["candidates"]}
    assert "new_contrib" in cand_logins
    assert "pr_helper" in cand_logins
    assert "dependabot[bot]" not in cand_logins

    # Approve candidate as L2, then block, then unblock
    r_add = await client.post(
        "/api/admin/access",
        json={"action": "set_tier", "login": "new_contrib", "tier": "core", "note": "promoted"},
        cookies=owner_cookies,
    )
    assert r_add.status_code == 200
    assert any(m["login"] == "new_contrib" and m["tier"] == "core" for m in r_add.json()["members"])

    r_blk = await client.post(
        "/api/admin/access",
        json={"action": "block", "login": "new_contrib", "note": "test block"},
        cookies=owner_cookies,
    )
    assert r_blk.status_code == 200
    assert "new_contrib" in r_blk.json()["blocked"]
    # Blocked user immediately loses /api/me access even with existing cookie
    assert (await client.get("/api/me", cookies=cookie_for("new_contrib", "core"))).status_code == 401


@pytest.mark.asyncio
async def test_access_requests_health_catalog_and_audit(test_env):
    client = test_env["client"]
    cookie_for = test_env["cookie_for"]
    l1_cookies = cookie_for("carol_contrib", "contributor")
    owner_cookies = cookie_for("architect9331", "owner")

    # L1 submits upgrade request
    r_req = await client.post(
        "/api/access-requests",
        json={"requested_tier": "maintainer", "reason": "Need dataset labeling access"},
        cookies=l1_cookies,
    )
    assert r_req.status_code == 201
    req_id = r_req.json()["request"]["id"]

    # Owner approves via /api/admin/mcp
    r_app = await client.post(
        "/api/admin/mcp",
        json={"action": "approve_request", "request_id": req_id, "note": "approved"},
        cookies=owner_cookies,
    )
    assert r_app.status_code == 200
    # carol_contrib is now L3 immediately
    me_after = (await client.get("/api/me", cookies=l1_cookies)).json()
    assert me_after["tier"] == "maintainer"
    assert me_after["tier_rank"] == 3

    # Owner health check & catalog override
    r_health = await client.get("/api/admin/health", cookies=owner_cookies)
    assert r_health.status_code == 200
    assert r_health.json()["database"]["ok"] is True

    r_cat = await client.put(
        "/api/admin/catalog",
        json={"section": "actions", "key": "future_mining", "value": {"label": "自动挖矿", "category": "采集"}},
        cookies=owner_cookies,
    )
    assert r_cat.status_code == 200
    assert r_cat.json()["catalog"]["actions"]["future_mining"]["label"] == "自动挖矿"

    # Unified audit log JSON & CSV export
    r_aud = await client.get("/api/admin/audit?limit=20", cookies=owner_cookies)
    assert r_aud.status_code == 200
    assert r_aud.json()["total"] >= 3

    r_csv = await client.get("/api/admin/audit?format=csv", cookies=owner_cookies)
    assert r_csv.status_code == 200
    assert "actor,actor_tier,category,action" in r_csv.text
