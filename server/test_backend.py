import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import aggregator
import auth
import datasets_store
import feedback_client
import mcp_handler
import mcp_tokens
import releases
import samples_store


def main() -> None:
    with tempfile.TemporaryDirectory() as td:
        tdp = Path(td)
        a = auth.ContributorAuth(
            public_origin="https://telemetry.maapetit.com",
            session_secret="test-secret",
            github_client_id="cid",
            github_client_secret="csec",
            roster_file=tdp / "access_roster.json",
        )
        assert a.check_access("architect9331") == (True, "owner")
        assert a.check_access("random_stranger") == (False, "not_in_allowlist")

        ok, _, _ = a.mutate_roster(
            actor="architect9331", action="set_tier", login="alice_maint", tier="maintainer", note="initial"
        )
        assert ok and a.check_access("Alice_Maint") == (True, "maintainer")
        ok, _, _ = a.mutate_roster(
            actor="architect9331", action="set_tier", login="bob_core", tier="core", note="initial"
        )
        assert ok and a.check_access("bob_core") == (True, "core")
        ok, _, _ = a.mutate_roster(
            actor="architect9331", action="set_tier", login="carol_contrib", tier="contributor", note="initial"
        )
        assert ok and a.check_access("carol_contrib") == (True, "contributor")

        ok, _, snap = a.mutate_roster(
            actor="architect9331", action="set_tier", login="testdev", tier="core", note="approved"
        )
        assert ok and a.check_access("testdev") == (True, "core")
        ok, _, _ = a.mutate_roster(actor="architect9331", action="remove", login="testdev")
        assert ok and a.check_access("testdev") == (False, "not_in_allowlist")

        tdir = tdp / "telemetry"
        tdir.mkdir()
        lines = [
            {
                "ts": "2026-12-14T10:00:00Z",
                "kind": "task_summary",
                "version": "0.2.6-beta.5",
                "client": "aaa",
                "data": {
                    "action": "maapetit.tree_chopping",
                    "outcome": "completed",
                    "duration_s": 180,
                    "metrics": {
                        "route_style": "line",
                        "line_detector": "ai",
                        "seg_backend": "dml",
                        "trees_chopped": 14,
                        "grid_steps": 90,
                        "observe_ms_p50": 24.5,
                        "stop_reason": "route_end",
                    },
                },
            },
            {
                "ts": "2026-12-14T10:10:00Z",
                "kind": "task_summary",
                "version": "0.2.6-beta.5",
                "client": "bbb",
                "data": {
                    "action": "maapetit.tree_chopping",
                    "outcome": "failed",
                    "duration_s": 80,
                    "metrics": {
                        "route_style": "line",
                        "line_detector": "cv",
                        "seg_backend": "cv",
                        "trees_chopped": 4,
                        "grid_steps": 35,
                        "observe_ms_p50": 9.2,
                        "stop_reason": "line_lost",
                    },
                },
            },
            {
                "ts": "2026-12-14T10:20:00Z",
                "kind": "env_profile",
                "version": "0.2.6-beta.5",
                "client": "aaa",
                "data": {
                    "os": "windows",
                    "os_major": "win11",
                    "cpu_cores": 16,
                    "ort_provider": "dml",
                    "aspect": "16:9",
                    "frame_wh": [1920, 1080],
                    "capture_ms_p50": 12.1,
                },
            },
            # Unreleased / custom versions that MUST be filtered out by default
            {
                "ts": "2026-12-14T10:22:00Z",
                "kind": "task_summary",
                "version": "100.0.3",
                "client": "unrel1",
                "data": {"action": "maapetit.tree_chopping", "outcome": "failed", "duration_s": 10},
            },
            {
                "ts": "2026-12-14T10:23:00Z",
                "kind": "task_summary",
                "version": "0.2.6-beta.4custom.1",
                "client": "unrel2",
                "data": {"action": "maapetit.tree_chopping", "outcome": "failed", "duration_s": 10},
            },
            # Brand-new unknown future action to verify zero-code auto-discovery & introspection
            {
                "ts": "2026-12-14T10:25:00Z",
                "kind": "task_summary",
                "version": "0.2.6-beta.5",
                "client": "future1",
                "data": {
                    "action": "maapetit.future_mining",
                    "outcome": "completed",
                    "duration_s": 88,
                    "metrics": {"ores": 14, "pickaxe_mode": "ai_v2", "turbo": True},
                },
            },
        ]
        (tdir / "20261214.jsonl").write_text("\n".join(json.dumps(x) for x in lines), encoding="utf-8")
        reg = releases.ReleaseRegistry(enable_network_sync=False)
        assert reg.is_published("0.2.6-beta.5") and not reg.is_published("100.0.3") and not reg.is_published("0.2.6-beta.4custom.1")
        st = aggregator.TelemetryStore(tdir, release_registry=reg)
        dash = st.get_dashboard(days=7)
        assert dash["overview"]["filtered_unreleased_events"] == 2
        vers = {v["version"] for v in dash["versions"]}
        assert "0.2.6-beta.5" in vers and "100.0.3" not in vers and "0.2.6-beta.4custom.1" not in vers
        assert "maapetit.future_mining" in dash["action_details"]
        fm = dash["action_details"]["maapetit.future_mining"]
        assert any(n["key"] == "ores" and n["sum"] == 14.0 for n in fm["numeric"])
        assert any(c["key"] == "pickaxe_mode" for c in fm["categorical"])
        panel_ids_l2 = [p["id"] for p in dash["panels"]]
        assert "tree_chopping" in panel_ids_l2
        assert len(dash["tree_chopping"]["white_line_ab"]) == 2
        assert dash["env"]["os_major"]["win11"] == 1
        assert dash["env"]["ort_provider"]["dml"] == 1
        l1 = aggregator.filter_dashboard_for_tier(dash, 1)
        assert "fishing" not in l1 and "tree_chopping" not in l1 and "action_details" not in l1 and "features" in l1
        assert all(p["min_rank"] <= 1 for p in l1["panels"])

        sdir = tdp / "coastal-samples" / "tree_startup" / "day_bright"
        sdir.mkdir(parents=True)
        (sdir / "20261214-070730_v0.2.6-beta.5_fb307f27c3dd_60ebb81bf5f4.jpg").write_bytes(b"\xff\xd8\xff\xd9")
        ss = samples_store.VisualSampleStore(tdp / "coastal-samples")
        res = ss.query()
        assert res["total_all"] == 1
        assert "fb307f27c3dd" not in json.dumps(res)
        img_p, ctype = ss.resolve_image(res["items"][0]["id"])
        assert img_p is not None and ctype == "image/jpeg"

        # FeedbackClient RBAC sanitization & CRUD test
        fb_mock = tdp / "fb_mock.json"
        fb_mock.write_text(
            json.dumps(
                {
                    "items": [
                        {
                            "ticket_id": "FB-20261214-ABCD",
                            "category": "bug",
                            "module": "fishing",
                            "title": "Test bug",
                            "description": "Details",
                            "contact": "qq123456",
                            "lookup_token": "secret_tok",
                            "status_url": "https://feedback.maapetit.com/t/FB-20261214-ABCD?token=secret_tok",
                            "ip_hash": "deadbeef",
                            "maintainer_note": "private note",
                            "status": "pending",
                            "priority": "normal",
                            "source": "web",
                            "attachments": [],
                            "followups": [],
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        fc = feedback_client.FeedbackClient(mock_file=fb_mock)
        code, st_res = fc.get_stats()
        assert code == 200 and st_res["stats"]["total"] == 1
        # L2 should NOT see contact, lookup_token, status_url, ip_hash, maintainer_note
        code, d_l2 = fc.get_feedback("FB-20261214-ABCD", tier_rank=2)
        assert code == 200
        t_l2 = d_l2["ticket"]
        assert t_l2["contact"] == "" and t_l2["maintainer_note"] == ""
        assert "lookup_token" not in t_l2 and "status_url" not in t_l2 and "ip_hash" not in t_l2
        # L3 sees contact & maintainer_note, still no lookup_token/status_url
        code, d_l3 = fc.get_feedback("FB-20261214-ABCD", tier_rank=3)
        t_l3 = d_l3["ticket"]
        assert t_l3["contact"] == "qq123456" and t_l3["maintainer_note"] == "private note"
        assert "lookup_token" not in t_l3 and "status_url" not in t_l3
        # Owner sees status_url
        code, d_own = fc.get_feedback("FB-20261214-ABCD", tier_rank=4)
        assert "status_url" in d_own["ticket"]
        # Update & delete
        code, upd = fc.update_feedback("FB-20261214-ABCD", {"status": "triaging", "public_reply": "checking"}, tier_rank=3)
        assert code == 200 and upd["ticket"]["status"] == "triaging"
        code, deleted = fc.delete_feedback("FB-20261214-ABCD")
        assert code == 200 and deleted["deleted"] == "FB-20261214-ABCD"

        # DatasetVaultStore unit test (opaque tokens, YOLO parse, path jail, audit)
        ds_root = tdp / "datasets"
        (ds_root / "fish_det_v7" / "images" / "val").mkdir(parents=True)
        (ds_root / "fish_det_v7" / "labels" / "val").mkdir(parents=True)
        (ds_root / "archives").mkdir(parents=True)
        (ds_root / "fish_det_v7" / "images" / "val" / "s1.jpg").write_bytes(b"\xff\xd8\xff\xd9")
        (ds_root / "fish_det_v7" / "labels" / "val" / "s1.txt").write_text("1 0.5 0.5 0.1 0.1\n", encoding="utf-8")
        (ds_root / "archives" / "fish_det_v7.zip").write_bytes(b"PK\x05\x06" + b"\x00" * 18)
        (ds_root / "manifest.json").write_text(
            json.dumps(
                {
                    "datasets": [
                        {
                            "id": "fish_det_v7",
                            "title": "Fish Det v7",
                            "subtitle": "test",
                            "task_type": "det",
                            "classes": [{"id": 1, "name": "gold_fish", "label": "金边鱼影", "color": [250, 204, 21, 240]}],
                            "splits": {"val": 1},
                            "total_images": 1,
                            "uid_masked": True,
                            "updated_at": "2026-12-14T00:00:00Z",
                            "zip_filename": "fish_det_v7.zip",
                            "zip_size_bytes": 22,
                            "zip_sha256": "abc123",
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        dvs = datasets_store.DatasetVaultStore(ds_root, audit_file=tdp / "ds_audit.jsonl")
        assert len(dvs.list_datasets()["datasets"]) == 1
        code, qres = dvs.query_items("fish_det_v7", split="val")
        assert code == 200 and qres["total_matched"] == 1 and qres["items"][0]["boxes"][0]["cls"] == 1
        fp, ctype = dvs.resolve_file(qres["items"][0]["image_token"])
        assert fp is not None and ctype == "image/jpeg"
        zp, zn, zsha = dvs.resolve_archive("fish_det_v7")
        assert zp is not None and zn == "fish_det_v7.zip" and zsha == "abc123"
        dvs.record_audit("alice_maint", "maintainer", "fish_det_v7")
        assert dvs.list_datasets(include_audit=True)["audit_log"][0]["actor"] == "alice_maint"

        # MCP PAT, signed download, access request queue & tier-gated JSON-RPC test
        mts = mcp_tokens.McpTokenStore(
            tokens_file=tdp / "mcp_tokens.json",
            requests_file=tdp / "access_requests.json",
            audit_file=tdp / "mcp_audit.jsonl",
            session_secret="test-secret-xyz",
        )
        ok, _, created = mts.create_token("carol_contrib", "Cursor")
        assert ok and created["token"].startswith("mpt_")
        ver = mts.verify_bearer(f"Bearer {created['token']}")
        assert ver is not None and ver[0] == "carol_contrib"

        class _DummyCtx:
            public_origin = "https://telemetry.maapetit.com"
            store = st
            samples = ss
            datasets = dvs
            mcp_tokens = mts

        l1_user = {
            "login": "carol_contrib",
            "tier": "contributor",
            "tier_rank": 1,
            "tier_code": "L1",
            "tier_label": "贡献者",
            "permissions": auth.permissions_for_tier("contributor"),
        }
        code, r_init = mcp_handler.handle_mcp_jsonrpc(
            _DummyCtx(), l1_user, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}
        )
        assert code == 200 and r_init and r_init["result"]["serverInfo"]["name"] == "maapetit-telemetry"

        code, r_list = mcp_handler.handle_mcp_jsonrpc(
            _DummyCtx(), l1_user, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}
        )
        l1_tool_names = {t["name"] for t in r_list["result"]["tools"]}
        assert "telemetry_overview" in l1_tool_names and "request_access" in l1_tool_names
        assert "datasets_list" not in l1_tool_names and "errors_list" not in l1_tool_names

        # L1 attempting to call L3 tool directly -> blocked
        code, r_denied = mcp_handler.handle_mcp_jsonrpc(
            _DummyCtx(), l1_user, {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "datasets_list", "arguments": {}}}
        )
        assert r_denied["result"]["isError"] is True and "insufficient_tier" in r_denied["result"]["content"][0]["text"]

        # L1 submits self-service request_access via MCP -> lands in Owner pending queue
        code, r_req = mcp_handler.handle_mcp_jsonrpc(
            _DummyCtx(),
            l1_user,
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "request_access", "arguments": {"requested_tier": "maintainer", "reason": "Training fish det model"}}},
        )
        assert r_req["result"]["isError"] is False
        pending = mts.list_requests(status="pending")
        assert len(pending) == 1 and pending[0]["login"] == "carol_contrib" and pending[0]["source"] == "mcp"

        # L3 calling datasets_download_url -> returns signed URL & verifiable signature
        l3_user = {
            "login": "alice_maint",
            "tier": "maintainer",
            "tier_rank": 3,
            "tier_code": "L3",
            "tier_label": "视觉维护者",
            "permissions": auth.permissions_for_tier("maintainer"),
        }
        code, r_dl = mcp_handler.handle_mcp_jsonrpc(
            _DummyCtx(),
            l3_user,
            {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "datasets_download_url", "arguments": {"dataset_id": "fish_det_v7"}}},
        )
        dl_data = json.loads(r_dl["result"]["content"][0]["text"])
        assert "download_url" in dl_data and "sig=" in dl_data["download_url"]
        sig_val = dl_data["download_url"].split("sig=", 1)[1]
        assert mts.verify_download_sig(sig_val)["target"] == "fish_det_v7"

        # Revoke token -> verify fails immediately
        ok, _ = mts.revoke_token(created["id"], actor_login="carol_contrib")
        assert ok and mts.verify_bearer(f"Bearer {created['token']}") is None

        print(f"ALL_BACKEND_TESTS_PASSED members={len(snap['members'])}")


if __name__ == "__main__":
    main()
