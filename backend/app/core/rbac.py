"""Strict 4-tier RBAC definitions matching MaaPetit Telemetry permissions."""

from __future__ import annotations

from typing import Any

TIERS: dict[str, dict[str, Any]] = {
    "contributor": {
        "rank": 1,
        "code": "L1",
        "label": "贡献者",
        "desc": "总览趋势、全功能健康与版本矩阵、环境与性能画像 + 已清洗数据集在线协同打标（提交复核）",
    },
    "core": {
        "rank": 2,
        "code": "L2",
        "label": "核心协作者",
        "desc": "含 L1 + 钓鱼漏斗、砍树白线 A/B、双版本 Diff、脱敏故障排行与只读反馈看板",
    },
    "maintainer": {
        "rank": 3,
        "code": "L3",
        "label": "视觉维护者",
        "desc": "含 L1/L2 + 脱敏视觉样本库 + 在线清洗与打标工作台 + 反馈看板协作分诊 + 私有手标训练数据集库",
    },
    "owner": {
        "rank": 4,
        "code": "Owner",
        "label": "所有者",
        "desc": "全部数据视图 + 后端管理台 + 分级名单审批 + 安全审计与运维管控",
    },
}

ASSIGNABLE_TIERS: tuple[str, ...] = ("contributor", "core", "maintainer")

REPO_ROLE_RANK: dict[str, int] = {
    "read": 1,
    "pull": 1,
    "triage": 2,
    "write": 3,
    "push": 3,
    "maintain": 4,
    "admin": 5,
}


def normalize_repo_role(raw_role: str = "", permissions: dict[str, Any] | None = None) -> str:
    """Normalize a GitHub repository role name or permissions map to a canonical role."""
    role = str(raw_role or "").strip().lower()
    alias = {"pull": "read", "push": "write"}
    role = alias.get(role, role)
    if role in ("admin", "maintain", "write", "triage", "read"):
        return role
    if isinstance(permissions, dict):
        if permissions.get("admin"):
            return "admin"
        if permissions.get("maintain"):
            return "maintain"
        if permissions.get("push") or permissions.get("write"):
            return "write"
        if permissions.get("triage"):
            return "triage"
        if permissions.get("pull") or permissions.get("read"):
            return "read"
    return ""


def suggest_tier_for_repo_member(
    *,
    is_collaborator: bool = False,
    repo_role: str = "",
    is_contributor: bool = False,
    is_pr_author: bool = False,
    contributions: int = 0,
    core_min_contributions: int = 15,
) -> str | None:
    """Map GitHub repository membership & contributions to an initial platform LV tier."""
    role = normalize_repo_role(repo_role)
    if role in ("admin", "maintain"):
        return "maintainer"
    if role in ("write", "triage") or (is_collaborator and not role):
        return "core"
    if is_contributor and int(contributions or 0) >= max(1, int(core_min_contributions)):
        return "core"
    if is_contributor or is_pr_author or is_collaborator or role == "read":
        return "contributor"
    return None


def tier_rank(tier: str) -> int:
    return int(TIERS.get(str(tier or "").strip().lower(), {}).get("rank", 0))


def tier_meta(tier: str) -> dict[str, Any]:
    key = str(tier or "").strip().lower()
    return TIERS.get(key, {"rank": 0, "code": "None", "label": "未授权", "desc": ""})


def permissions_for_tier(tier: str) -> dict[str, bool]:
    r = tier_rank(tier)
    return {
        # L1+
        "overview": r >= 1,
        "features": r >= 1,
        "env": r >= 1,
        "datasets": r >= 1,
        "annotate": r >= 1,
        # L2+
        "fishing_deep": r >= 2,
        "tree_ab": r >= 2,
        "release_diff": r >= 2,
        "errors": r >= 2,
        "feedback_read": r >= 2,
        # L3+ (curation, review, raw samples, dataset management & release, triage)
        "errors_triage": r >= 3,
        "bundles": r >= 3,
        "feedback_triage": r >= 3,
        "samples": r >= 3,
        "curate": r >= 3,
        "annotation_review": r >= 3,
        "dataset_manage": r >= 3,
        "dataset_release": r >= 3,
        # Owner only
        "feedback_delete": r >= 4,
        "admin": r >= 4,
        "quarantine_purge": r >= 4,
        "force_unlock": r >= 4,
        "system_admin": r >= 4,
    }
