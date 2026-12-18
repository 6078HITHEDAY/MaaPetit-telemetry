import type { SaveSnapshot } from '../types';
import { KEEPALIVE_BODY_LIMIT } from '../workbenchUtils';

export { KEEPALIVE_BODY_LIMIT };

/**
 * Serialize a detached autosave body from the latest save snapshot.
 * Returns `null` if `taskType` is missing/unknown so a page/filter transition can NEVER submit
 * empty `{ boxes: [], polygons: [] }` and wipe existing annotations.
 */
export function buildDraftBody(snapshot: SaveSnapshot, keepLock: boolean): string | null {
  if (snapshot.taskType !== 'yolo' && snapshot.taskType !== 'seg') {
    return null;
  }
  return JSON.stringify({
    boxes: snapshot.taskType === 'yolo' ? snapshot.boxes : [],
    polygons: snapshot.taskType === 'seg' ? snapshot.polygons : [],
    as_draft: true,
    auto_approve: false,
    keep_lock: keepLock,
    base_version: snapshot.baseVersion,
    client_session_id: snapshot.clientSessionId,
  });
}

/** Readable user-facing message for backend 400/422 `invalid_annotation` responses. */
export function annotationErrorNotice(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const candidate = err as {
    message?: unknown;
    status?: unknown;
    data?: { error?: unknown } | null;
  };
  const status = typeof candidate.status === 'number' ? candidate.status : NaN;
  if (status !== 400 && status !== 422) return null;
  const rawError = typeof candidate.data?.error === 'string' ? candidate.data.error : '';
  if (rawError.startsWith('invalid_annotation:')) {
    const detail = rawError.slice('invalid_annotation:'.length).trim();
    return detail ? `标注数据校验失败：${detail}` : '标注数据校验失败';
  }
  if (rawError) return `标注数据校验失败：${rawError}`;
  if (typeof candidate.message === 'string' && candidate.message) {
    return `标注数据校验失败：${candidate.message}`;
  }
  return '标注数据校验失败';
}
