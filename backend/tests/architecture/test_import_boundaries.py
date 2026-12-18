"""Import-boundary guardrails for backend service modules."""

from __future__ import annotations

import ast
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[2] / "app"
SERVICES_DIR = APP_DIR / "services"
API_DIR = APP_DIR / "api"
MCP_DIR = APP_DIR / "mcp"


def _import_targets(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    targets: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            targets.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            if module:
                targets.append(module)
                for alias in node.names:
                    if alias.name != "*":
                        targets.append(f"{module}.{alias.name}")
            else:
                targets.extend(alias.name for alias in node.names)
    return targets


def _is_under(target: str, prefix: str) -> bool:
    return target == prefix or target.startswith(prefix + ".")


def _prefix_offenders(directory: Path, prefix: str) -> list[str]:
    offenders: list[str] = []
    for path in sorted(directory.rglob("*.py")):
        violations = sorted(
            {target for target in _import_targets(path) if _is_under(target, prefix)}
        )
        if violations:
            offenders.append(
                f"{path.relative_to(directory)} -> {', '.join(violations)}"
            )
    return offenders


def _retired_facade_offenders(directory: Path, retired: str) -> list[str]:
    offenders: list[str] = []
    for path in sorted(directory.rglob("*.py")):
        for target in _import_targets(path):
            if retired in target:
                offenders.append(f"{path.relative_to(directory)}: {target}")
    return offenders


def test_services_do_not_import_mcp():
    offenders = _prefix_offenders(SERVICES_DIR, "app.mcp")
    assert offenders == [], (
        "services/ must not depend on app.mcp (reverse dependency):\n"
        + "\n".join(offenders)
    )


def test_services_do_not_import_api():
    offenders = _prefix_offenders(SERVICES_DIR, "app.api")
    assert offenders == [], (
        "services/ must not depend on app.api (reverse dependency):\n"
        + "\n".join(offenders)
    )


def test_mcp_does_not_import_api():
    offenders = _prefix_offenders(MCP_DIR, "app.api")
    assert offenders == [], (
        "app/mcp must not depend on app/api (reverse dependency):\n"
        + "\n".join(offenders)
    )


def test_services_do_not_import_retired_dataset_facade():
    retired = "dataset" + "_" + "service"
    offenders = _retired_facade_offenders(SERVICES_DIR, retired)
    assert offenders == []
    assert not (SERVICES_DIR / f"{retired}.py").exists()


def test_api_and_mcp_do_not_import_retired_dataset_facade():
    retired = "dataset" + "_" + "service"
    offenders = _retired_facade_offenders(API_DIR, retired) + _retired_facade_offenders(
        MCP_DIR, retired
    )
    assert offenders == [], (
        "app/api/ and app/mcp/ must use app.services.dataset.* directly:\n"
        + "\n".join(offenders)
    )
