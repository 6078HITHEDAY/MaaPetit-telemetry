#!/usr/bin/env python3
"""Zero-dependency CLI helper for the maapetit-feedback user agent skill.

Uses Python 3 standard library only. Talks exclusively to https://feedback.maapetit.com.
"""
from __future__ import annotations

import argparse
from datetime import datetime
import json
import mimetypes
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

DEFAULT_BASE_URL = os.environ.get("MAAPETIT_FEEDBACK_URL", "https://feedback.maapetit.com").rstrip("/")
SKILL_VERSION = "1.0.0"

SENSITIVE_PATTERNS = [
    (re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._-]{16,}"), r"\1<REDACTED>"),
    (re.compile(r"(?i)(cdk|token|api[_-]?key|password|secret|cookie)\s*[:=]\s*['\"]?[^\s'\",;]{6,}['\"]?"), r"\1=<REDACTED>"),
]


def sanitize_text(text: str) -> str:
    out = text or ""
    for pat, repl in SENSITIVE_PATTERNS:
        out = pat.sub(repl, out)
    return out


def encode_multipart(fields: dict[str, str], file_paths: list[Path]) -> tuple[bytes, str]:
    boundary = f"----MaaPetitSkill{uuid.uuid4().hex}"
    chunks: list[bytes] = []

    for k, v in fields.items():
        if v is None or v == "":
            continue
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(f'Content-Disposition: form-data; name="{k}"\r\n\r\n'.encode("utf-8"))
        chunks.append(str(v).encode("utf-8"))
        chunks.append(b"\r\n")

    for p in file_paths:
        if not p.is_file():
            raise FileNotFoundError(f"附件不存在：{p}")
        ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
        data = p.read_bytes()
        quoted_name = urllib.parse.quote(p.name)
        chunks.append(f"--{boundary}\r\n".encode("utf-8"))
        chunks.append(
            (
                f'Content-Disposition: form-data; name="files"; '
                f'filename="{p.name.encode("ascii", "ignore").decode("ascii") or "attachment.bin"}"; '
                f"filename*=UTF-8''{quoted_name}\r\n"
            ).encode("utf-8")
        )
        chunks.append(f"Content-Type: {ctype}\r\n\r\n".encode("utf-8"))
        chunks.append(data)
        chunks.append(b"\r\n")

    chunks.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def http_json(req: urllib.request.Request, timeout: int = 60) -> dict:
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        try:
            err_data = json.loads(raw)
        except Exception:
            err_data = {"ok": False, "error": raw or f"HTTP {e.code}"}
        err_data["http_status"] = e.code
        return err_data
    except Exception as e:
        return {"ok": False, "error": f"网络请求失败：{e}"}


def cmd_meta(args: argparse.Namespace) -> int:
    url = f"{args.base_url.rstrip('/')}/api/v1/meta"
    req = urllib.request.Request(url, headers={"User-Agent": f"MaaPetitFeedbackSkill/{SKILL_VERSION}"})
    res = http_json(req, timeout=20)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res.get("ok") else 1


def cmd_submit(args: argparse.Namespace) -> int:
    fields: dict[str, str] = {}
    if args.json_file:
        jdata = json.loads(Path(args.json_file).read_text(encoding="utf-8"))
        for k, v in jdata.items():
            if v is not None:
                fields[k] = v if isinstance(v, str) else json.dumps(v, ensure_ascii=False)

    overrides = {
        "category": args.category,
        "module": args.module,
        "title": args.title,
        "app_version": args.version,
        "os_info": args.os_info,
        "display_info": args.display_info,
        "description": args.description,
        "repro_steps": args.repro,
        "expected_vs_actual": args.expected,
        "self_check_summary": args.self_check,
        "log_excerpt": args.log_excerpt,
        "contact": args.contact,
    }
    for k, v in overrides.items():
        if v:
            fields[k] = v

    if args.log_file:
        raw_log = Path(args.log_file).read_text(encoding="utf-8", errors="replace")
        fields["log_excerpt"] = raw_log[-20000:]

    if not fields.get("os_info"):
        fields["os_info"] = f"{platform.system()} {platform.release()} ({platform.machine()})"

    for k in ("description", "repro_steps", "expected_vs_actual", "self_check_summary", "log_excerpt"):
        if fields.get(k):
            fields[k] = sanitize_text(fields[k])

    fields["source"] = "user-agent-skill"
    fields["agent_meta"] = json.dumps({"skill": "maapetit-feedback", "skill_version": SKILL_VERSION}, ensure_ascii=False)

    file_paths = [Path(p) for p in (args.attach or [])]
    body, ctype = encode_multipart(fields, file_paths)
    url = f"{args.base_url.rstrip('/')}/api/v1/feedback"
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": ctype,
            "User-Agent": f"MaaPetitFeedbackSkill/{SKILL_VERSION}",
        },
    )
    res = http_json(req, timeout=120)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res.get("ok") else 1


def cmd_status(args: argparse.Namespace) -> int:
    q = urllib.parse.urlencode({"token": args.token})
    url = f"{args.base_url.rstrip('/')}/api/v1/feedback/{urllib.parse.quote(args.ticket)}?{q}"
    req = urllib.request.Request(url, headers={"User-Agent": f"MaaPetitFeedbackSkill/{SKILL_VERSION}"})
    res = http_json(req, timeout=30)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res.get("ok") else 1


def cmd_followup(args: argparse.Namespace) -> int:
    fields = {"message": sanitize_text(args.message or ""), "token": args.token}
    file_paths = [Path(p) for p in (args.attach or [])]
    body, ctype = encode_multipart(fields, file_paths)
    q = urllib.parse.urlencode({"token": args.token})
    url = f"{args.base_url.rstrip('/')}/api/v1/feedback/{urllib.parse.quote(args.ticket)}/followup?{q}"
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": ctype,
            "User-Agent": f"MaaPetitFeedbackSkill/{SKILL_VERSION}",
        },
    )
    res = http_json(req, timeout=120)
    print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0 if res.get("ok") else 1


def cmd_check_env(args: argparse.Namespace) -> int:
    root = Path(args.dir).expanduser().resolve()
    info: dict[str, object] = {
        "os": f"{platform.system()} {platform.release()} ({platform.machine()})",
        "dir_exists": root.is_dir(),
        "protected_path_warning": any(
            seg in str(root).lower() for seg in ("program files", "\\windows\\", "/usr/")
        ),
        "app_version": "",
        "bundled_python": None,
        "has_changes_json": (root / "changes.json").exists(),
        "recent_exported_zips": [],
        "recent_logs": [],
    }
    if not root.is_dir():
        print(json.dumps(info, ensure_ascii=False, indent=2))
        return 1

    # Detect version from interface.json or client/package.json
    for cand in (root / "interface.json", root / "resource" / "interface.json"):
        if cand.is_file():
            try:
                data = json.loads(cand.read_text(encoding="utf-8"))
                if data.get("version"):
                    info["app_version"] = str(data["version"])
                    break
            except Exception:
                pass

    # Check bundled python
    py_exe = root / "python" / "python.exe"
    if py_exe.is_file():
        try:
            proc = subprocess.run(
                [str(py_exe), "-c", "import sys;print(sys.version.split()[0])"],
                capture_output=True,
                text=True,
                timeout=8,
            )
            info["bundled_python"] = {
                "exists": True,
                "returncode": proc.returncode,
                "version": proc.stdout.strip(),
                "stderr": proc.stderr.strip()[:300],
            }
        except Exception as e:
            info["bundled_python"] = {"exists": True, "error": str(e)}
    else:
        info["bundled_python"] = {"exists": False}

    # Find recent exported log zips in install dir, Desktop, Downloads
    zips = []
    search_dirs = [root, root / "debug", root / "logs", Path.home() / "Desktop", Path.home() / "Downloads"]
    for sd in search_dirs:
        if not sd.is_dir():
            continue
        for p in sd.glob("*log*.zip"):
            try:
                st = p.stat()
                zips.append((st.st_mtime, str(p), st.st_size))
            except OSError:
                pass
        for p in sd.glob("*MaaPetit*.zip"):
            if "win-x86_64" in p.name.lower():
                continue
            try:
                st = p.stat()
                zips.append((st.st_mtime, str(p), st.st_size))
            except OSError:
                pass
    zips.sort(reverse=True)
    seen = set()
    recent_zips = []
    for mt, p, sz in zips:
        if p in seen:
            continue
        seen.add(p)
        recent_zips.append(
            {
                "path": p,
                "size_mb": round(sz / (1024 * 1024), 2),
                "modified": datetime.fromtimestamp(mt).strftime("%Y-%m-%d %H:%M:%S"),
            }
        )
        if len(recent_zips) >= 5:
            break
    info["recent_exported_zips"] = recent_zips

    # Find recent log files inside install dir
    logs = []
    for log_dir in (root / "debug", root / "logs"):
        if not log_dir.is_dir():
            continue
        for p in log_dir.glob("*.log"):
            try:
                st = p.stat()
                logs.append((st.st_mtime, str(p), st.st_size))
            except OSError:
                pass
    logs.sort(reverse=True)
    info["recent_logs"] = [
        {
            "path": p,
            "size_kb": round(sz / 1024, 1),
            "modified": datetime.fromtimestamp(mt).strftime("%Y-%m-%d %H:%M:%S"),
        }
        for mt, p, sz in logs[:5]
    ]

    print(json.dumps(info, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="MaaPetit Feedback Skill CLI")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help="Feedback service base URL")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_meta = sub.add_parser("meta", help="Fetch live categories, modules, and attachment limits from server")
    p_meta.set_defaults(func=cmd_meta)

    p_sub = sub.add_parser("submit", help="Submit a new feedback ticket")
    p_sub.add_argument("--json-file", help="Load fields from a JSON file")
    p_sub.add_argument("--category", help="Feedback category (see `meta` subcommand)")
    p_sub.add_argument("--module")
    p_sub.add_argument("--title")
    p_sub.add_argument("--version")
    p_sub.add_argument("--os-info")
    p_sub.add_argument("--display-info")
    p_sub.add_argument("--description")
    p_sub.add_argument("--repro")
    p_sub.add_argument("--expected")
    p_sub.add_argument("--self-check")
    p_sub.add_argument("--log-excerpt")
    p_sub.add_argument("--log-file", help="Read tail of a text log file into log_excerpt (auto-sanitized)")
    p_sub.add_argument("--contact")
    p_sub.add_argument("--attach", action="append", help="Attach a screenshot or exported log zip (repeatable)")
    p_sub.set_defaults(func=cmd_submit)

    p_st = sub.add_parser("status", help="Check status of an existing feedback ticket")
    p_st.add_argument("--ticket", required=True, help="Ticket ID, e.g. FB-20261211-XXXX")
    p_st.add_argument("--token", required=True, help="Lookup token returned on submission")
    p_st.set_defaults(func=cmd_status)

    p_fu = sub.add_parser("followup", help="Append follow-up message or attachments to a ticket")
    p_fu.add_argument("--ticket", required=True)
    p_fu.add_argument("--token", required=True)
    p_fu.add_argument("--message", default="")
    p_fu.add_argument("--attach", action="append")
    p_fu.set_defaults(func=cmd_followup)

    p_env = sub.add_parser("check-env", help="Read-only inspection of a local MaaPetit directory")
    p_env.add_argument("dir", help="Path to local MaaPetit folder")
    p_env.set_defaults(func=cmd_check_env)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
