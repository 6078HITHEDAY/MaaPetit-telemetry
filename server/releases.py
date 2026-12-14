"""Official GitHub Release registry for filtering out unreleased/custom builds.

Keeps an in-memory + on-disk cache of published GitHub Releases for `architect9331/MaaPetit`
(ignoring drafts). Automatically discovers future releases every 15 minutes with zero manual
maintenance, and falls back seamlessly to the cached + seeded list if GitHub API is unreachable.
"""

from __future__ import annotations

import json
import threading
import time
import urllib.request
from pathlib import Path
from typing import Any

# Seeded from published GitHub Releases as of 2026-12-14 (offline fallback).
SEED_OFFICIAL_RELEASES: tuple[str, ...] = (
    "0.2.6-beta.5",
    "0.2.6-beta.4",
    "0.2.6-beta.3",
    "0.2.6-beta.2",
    "0.2.6-beta.1",
    "0.2.5",
    "0.2.5-beta.1",
    "0.2.4",
    "0.2.3",
    "0.2.2",
    "0.2.1",
    "0.2.0",
    "0.1.19-beta.1",
    "0.1.18",
    "0.1.17",
    "0.1.17-beta.1",
    "0.1.16",
    "0.1.15",
    "0.1.14",
    "0.1.13",
    "0.1.12",
    "0.1.11",
    "0.1.10",
    "0.1.9",
    "0.1.8",
    "0.1.7",
    "0.1.6",
    "0.1.5",
    "0.1.4",
    "0.1.3",
    "0.1.2",
    "0.1.1",
    "0.1.0",
)


def normalize_version(version: str) -> str:
    return str(version or "").strip().lstrip("vV")


class ReleaseRegistry:
    def __init__(
        self,
        *,
        repo: str = "architect9331/MaaPetit",
        cache_file: str | Path | None = None,
        github_api_token: str = "",
        github_relay_url: str = "",
        github_relay_token: str = "",
        ttl_seconds: float = 900.0,
        enable_network_sync: bool = True,
    ) -> None:
        self.repo = repo.strip()
        self.cache_file = Path(cache_file) if cache_file else None
        self.github_api_token = github_api_token.strip()
        self.github_relay_url = github_relay_url.strip().rstrip("/")
        self.github_relay_token = github_relay_token.strip()
        self.ttl_seconds = float(ttl_seconds)
        self.enable_network_sync = enable_network_sync

        self._lock = threading.Lock()
        self._versions: set[str] = {normalize_version(v).lower() for v in SEED_OFFICIAL_RELEASES}
        self._synced_at: float = 0.0
        self._syncing: bool = False
        self._last_error: str = ""
        self._load_cache()

    def _load_cache(self) -> None:
        if not self.cache_file or not self.cache_file.is_file():
            return
        try:
            data = json.loads(self.cache_file.read_text(encoding="utf-8"))
            tags = data.get("releases") if isinstance(data, dict) else None
            if isinstance(tags, list):
                for t in tags:
                    norm = normalize_version(str(t)).lower()
                    if norm:
                        self._versions.add(norm)
            self._synced_at = float(data.get("synced_at") or 0.0) if isinstance(data, dict) else 0.0
        except Exception:
            pass

    def _save_cache(self, versions: set[str], synced_at: float) -> None:
        if not self.cache_file:
            return
        try:
            self.cache_file.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.cache_file.with_suffix(".tmp")
            tmp.write_text(
                json.dumps(
                    {
                        "repo": self.repo,
                        "synced_at": int(synced_at),
                        "releases": sorted(versions),
                    },
                    ensure_ascii=False,
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )
            tmp.replace(self.cache_file)
        except Exception:
            pass

    def _fetch_from_github(self) -> None:
        fetched: set[str] = set()
        err = ""
        try:
            for page in range(1, 4):
                headers = {
                    "Accept": "application/vnd.github+json",
                    "User-Agent": "MaaPetit-Telemetry-Dashboard/2.0",
                }
                if self.github_relay_url and self.github_relay_token:
                    url = f"{self.github_relay_url}/api/repos/{self.repo}/releases?per_page=100&page={page}"
                    headers["X-Relay-Token"] = self.github_relay_token
                else:
                    url = f"https://api.github.com/repos/{self.repo}/releases?per_page=100&page={page}"
                if self.github_api_token:
                    headers["Authorization"] = f"Bearer {self.github_api_token}"
                req = urllib.request.Request(url, headers=headers, method="GET")
                with urllib.request.urlopen(req, timeout=8) as resp:
                    items = json.loads(resp.read(2 * 1024 * 1024).decode("utf-8", errors="replace"))
                if not isinstance(items, list) or not items:
                    break
                for rel in items:
                    if not isinstance(rel, dict) or rel.get("draft"):
                        continue
                    tag = normalize_version(str(rel.get("tag_name") or "")).lower()
                    if tag:
                        fetched.add(tag)
                if len(items) < 100:
                    break
        except Exception as exc:
            err = f"{type(exc).__name__}: {str(exc)[:100]}"

        now = time.time()
        with self._lock:
            self._syncing = False
            self._last_error = err
            if fetched:
                self._versions.update(fetched)
                self._synced_at = now
                snapshot = set(self._versions)
            else:
                snapshot = None
        if snapshot is not None:
            self._save_cache(snapshot, now)

    def maybe_refresh_async(self, force: bool = False) -> None:
        if not self.enable_network_sync or not self.repo:
            return
        now = time.time()
        with self._lock:
            if self._syncing:
                return
            if not force and self._synced_at and (now - self._synced_at) < self.ttl_seconds:
                return
            self._syncing = True
        threading.Thread(target=self._fetch_from_github, daemon=True).start()

    def is_published(self, version: str) -> bool:
        self.maybe_refresh_async(force=False)
        norm = normalize_version(version).lower()
        if not norm:
            return False
        with self._lock:
            return norm in self._versions

    def official_set(self) -> frozenset[str]:
        self.maybe_refresh_async(force=False)
        with self._lock:
            return frozenset(self._versions)

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "repo": self.repo,
                "count": len(self._versions),
                "synced_at": int(self._synced_at),
                "last_error": self._last_error,
            }
