"""Regression tests for Docker & Podman dual-runtime container configuration."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest

from app.core.config import INSECURE_SESSION_SECRETS, load_settings


def _repo_root() -> Path:
    """Resolve the repository root independent of the test file's depth."""
    for parent in Path(__file__).resolve().parents:
        if (parent / ".dockerignore").is_file() and (parent / "docker-compose.yml").is_file():
            return parent
    raise AssertionError("repository root with .dockerignore and docker-compose.yml not found")


def _load_compose(compose_path: Path) -> dict[str, Any]:
    """Parse docker-compose.yml structurally via PyYAML."""
    import yaml

    data = yaml.safe_load(compose_path.read_text(encoding="utf-8"))
    assert isinstance(data, dict), "docker-compose.yml must parse to a YAML mapping"
    return data


def _parse_active_env_vars(env_text: str) -> dict[str, str]:
    """Return active (uncommented) KEY=VALUE entries from a dotenv template."""
    entries: dict[str, str] = {}
    for raw_line in env_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        entries[key.strip()] = value.strip()
    return entries


def test_canonical_filenames_preserved():
    root = _repo_root()
    assert (root / "docker-compose.yml").is_file(), "docker-compose.yml must not be renamed"
    assert (root / "backend" / "Dockerfile").is_file(), "backend/Dockerfile must not be renamed"
    assert (root / ".dockerignore").is_file(), ".dockerignore must exist"

    # Keep a single canonical filename per artifact (no breaking renames or shadow files).
    assert not (root / "compose.yaml").exists()
    assert not (root / "backend" / "Containerfile").exists()
    assert not (root / ".containerignore").exists()
    assert not (root / "compose.selinux.override.yaml").exists()


def test_dockerfile_dual_runtime_and_reproducible_uv():
    root = _repo_root()
    text = (root / "backend" / "Dockerfile").read_text(encoding="utf-8")
    lines = text.splitlines()

    from_lines = [line.strip() for line in lines if line.strip().startswith("FROM ")]
    assert from_lines == [
        "FROM docker.io/library/node:22-alpine AS frontend-build",
        "FROM docker.io/library/python:3.12-slim",
    ]
    for from_line in from_lines:
        image_ref = from_line.split()[1]
        assert image_ref.startswith("docker.io/library/"), (
            f"base image {image_ref!r} must be fully qualified for Podman compatibility"
        )

    uv_install_lines = [
        line.strip() for line in lines if "pip install" in line and "uv" in line
    ]
    assert uv_install_lines, "Dockerfile must install uv"
    assert any(
        re.search(r"pip install --no-cache-dir uv==\d+\.\d+\.\d+\b", line)
        for line in uv_install_lines
    ), f"uv must be pinned with --no-cache-dir; got {uv_install_lines!r}"

    uv_sync_lines = [line.strip() for line in lines if line.strip().startswith("RUN uv sync ")]
    assert uv_sync_lines, "Dockerfile must run uv sync"
    assert all(
        "--frozen" in line and "--no-dev" in line and "--no-cache" in line
        for line in uv_sync_lines
    ), f"uv sync must pass --frozen --no-dev --no-cache; got {uv_sync_lines!r}"

    cmd_lines = [line.strip() for line in lines if line.strip().startswith("CMD ")]
    assert cmd_lines and "--proxy-headers" in cmd_lines[-1]

    # Comments stay neutral for both Docker and Podman.
    assert "docker run" in text and "podman run" in text
    assert "docker-compose.yml" in text
    assert "compose.yaml" not in text
    assert "Podman network" not in text


def test_docker_compose_structure_and_dual_runtime_options():
    root = _repo_root()
    compose_path = root / "docker-compose.yml"
    raw_text = compose_path.read_text(encoding="utf-8")
    compose = _load_compose(compose_path)

    services = compose.get("services")
    assert isinstance(services, dict)
    assert {"postgres", "migrate", "backend"}.issubset(services.keys())

    postgres = services["postgres"]
    assert postgres["image"] == "docker.io/library/postgres:16-alpine"

    migrate = services["migrate"]
    assert migrate["build"]["dockerfile"] == "backend/Dockerfile"
    assert migrate["depends_on"]["postgres"]["condition"] == "service_healthy"

    backend = services["backend"]
    assert backend["build"]["dockerfile"] == "backend/Dockerfile"
    assert backend["depends_on"]["postgres"]["condition"] == "service_healthy"
    assert backend["depends_on"]["migrate"]["condition"] == "service_completed_successfully"

    volumes = backend.get("volumes") or []
    expected_mount = "${CONFIG_FILE:-./config.json}:/app/config.json:${CONFIG_MOUNT_OPTS:-ro}"
    assert expected_mount in volumes, (
        f"backend volumes must parameterize config mount options: {volumes!r}"
    )
    for vol in volumes:
        assert ":Z" not in str(vol) and ",Z" not in str(vol), (
            f"never hardcode private SELinux :Z relabel on shared mount: {vol!r}"
        )

    env_file = backend.get("env_file") or []
    assert any(
        isinstance(entry, dict) and entry.get("path") == ".env" and entry.get("required") is False
        for entry in env_file
    ), f"backend env_file must load optional .env: {env_file!r}"

    env = backend.get("environment") or {}
    session_secret_expr = str(env.get("MP_SESSION_SECRET", ""))
    assert session_secret_expr.startswith("${MP_SESSION_SECRET:?"), (
        f"backend must require MP_SESSION_SECRET interpolation, got {session_secret_expr!r}"
    )

    assert "docker-compose.override.yml" in raw_text
    assert "compose.override.yaml" not in raw_text
    assert "Containerfile" not in raw_text


def test_dockerignore_recursive_sensitive_exclusions_and_app_data_preserved():
    root = _repo_root()
    rules = [
        line.strip()
        for line in (root / ".dockerignore").read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    ]
    rule_set = set(rules)

    required_patterns = (
        ".git",
        ".github",
        "**/__pycache__",
        "**/.venv",
        "**/node_modules",
        "frontend/dist",
        "**/*.tsbuildinfo",
        "backend/tests",
        "**/.pytest_cache",
        "**/.env",
        "**/.env.*",
        "**/config.json",
        "**/data",
        "**/*.db",
        "**/*.zip",
    )
    for pattern in required_patterns:
        assert pattern in rule_set, f".dockerignore must exclude {pattern!r}"

    # Tracked static catalog lives in backend/app/data; **/data must not drop it.
    assert (root / "backend" / "app" / "data" / "telemetry_catalog.json").is_file()
    assert "!backend/app/data" in rule_set
    assert "!backend/app/data/**" in rule_set

    idx_data = rules.index("**/data")
    idx_unignore_dir = rules.index("!backend/app/data")
    idx_unignore_tree = rules.index("!backend/app/data/**")
    assert idx_data < idx_unignore_dir < idx_unignore_tree

    # Sensitive exclusions still override even if placed under backend/app/data.
    for sensitive in ("**/.env", "**/.env.*", "**/config.json", "**/*.db", "**/*.zip"):
        assert idx_unignore_tree < rules.index(sensitive), (
            f"{sensitive!r} must remain after !backend/app/data/**"
        )


def test_env_example_session_secret_is_active_and_fail_closed(monkeypatch: pytest.MonkeyPatch):
    root = _repo_root()
    raw_text = (root / "backend" / ".env.example").read_text(encoding="utf-8")
    active = _parse_active_env_vars(raw_text)

    assert "MP_SESSION_SECRET" in active, (
        "backend/.env.example must define an active MP_SESSION_SECRET for docker-compose.yml"
    )
    secret_value = active["MP_SESSION_SECRET"]
    assert secret_value in INSECURE_SESSION_SECRETS, (
        f"template MP_SESSION_SECRET={secret_value!r} must be in INSECURE_SESSION_SECRETS "
        "so accidental production use fails closed"
    )

    # Verify fail-closed behavior end-to-end via load_settings().
    monkeypatch.delenv("CONFIG_PATH", raising=False)
    monkeypatch.setenv("MP_PUBLIC_ORIGIN", "https://telemetry.example.com")
    monkeypatch.setenv("MP_SESSION_SECRET", secret_value)
    with pytest.raises(RuntimeError, match="insecure placeholder"):
        load_settings()

    # Optional overrides stay commented out so they do not shadow config.json.
    for optional_key in ("MP_HOST", "MP_PORT", "MP_DATABASE_URL", "MP_REPO", "CONFIG_MOUNT_OPTS"):
        assert optional_key not in active, (
            f"{optional_key} should be commented out by default in backend/.env.example"
        )

    assert "# CONFIG_MOUNT_OPTS=ro,z" in raw_text
    assert "docker-compose.yml" in raw_text
    assert "compose.yaml" not in raw_text
