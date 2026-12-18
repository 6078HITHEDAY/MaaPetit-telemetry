"""Loop-safe concurrency limiters for expensive in-process work."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager
from contextvars import ContextVar
import weakref

# Bound rasterization separately from lightweight API/MCP traffic so only the
# actual CPU/PNG-heavy segmentation mask writes queue behind each other.
_RASTER_SEM_CTX: ContextVar[asyncio.Semaphore | None] = ContextVar(
    "raster_semaphore", default=None
)
_LOOP_RASTER_SEMS: weakref.WeakKeyDictionary[
    asyncio.AbstractEventLoop, dict[int, asyncio.Semaphore]
] = weakref.WeakKeyDictionary()


def raster_concurrency_limit(value: object) -> int:
    try:
        return max(1, min(16, int(value)))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 2


def _loop_raster_semaphore(limit: int) -> asyncio.Semaphore:
    loop = asyncio.get_running_loop()
    by_limit = _LOOP_RASTER_SEMS.setdefault(loop, {})
    sem = by_limit.get(limit)
    if sem is None:
        sem = asyncio.Semaphore(limit)
        by_limit[limit] = sem
    return sem


def get_raster_semaphore(limit: int = 2) -> asyncio.Semaphore:
    """Return the active request's raster semaphore, or a loop-local fallback."""
    bound = _RASTER_SEM_CTX.get()
    if bound is not None:
        return bound
    return _loop_raster_semaphore(raster_concurrency_limit(limit))


@contextmanager
def bind_raster_semaphore(semaphore: asyncio.Semaphore | None) -> Iterator[None]:
    """Expose an app-lifespan semaphore to downstream service calls."""
    if semaphore is None:
        yield
        return
    token = _RASTER_SEM_CTX.set(semaphore)
    try:
        yield
    finally:
        _RASTER_SEM_CTX.reset(token)


@asynccontextmanager
async def raster_slot(limit: int = 2) -> AsyncIterator[None]:
    """Serialize entry into segmentation mask rasterization/PNG write paths."""
    sem = get_raster_semaphore(limit)
    await sem.acquire()
    try:
        yield
    finally:
        sem.release()
