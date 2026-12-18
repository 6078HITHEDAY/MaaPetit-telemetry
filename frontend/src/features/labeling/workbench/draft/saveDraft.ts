import type { SaveSnapshot } from '../types';

/**
 * Browsers cap `fetch(..., { keepalive: true })` request bodies at 64KiB and drop anything larger
 * silently. Complex segmentation polygons blow past that easily, so stay a little under the cap.
 */
export const KEEPALIVE_BODY_LIMIT = 60 * 1024;

/** Serialize a detached autosave body from the render-synchronized save snapshot. */
export function buildDraftBody(snapshot: SaveSnapshot, keepLock: boolean): string {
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

/**
 * Return a readable user-facing message for backend 400/422 `invalid_annotation`
 * responses from final server validation. Returns null for unrelated errors
 * (conflicts, auth, network) so existing flows handle them.
 */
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
    if (!detail) return '标注数据校验失败';
    return `标注数据校验失败：${detail}`;
  }
  if (rawError) return `标注数据校验失败：${rawError}`;
  if (typeof candidate.message === 'string' && candidate.message) {
    return `标注数据校验失败：${candidate.message}`;
  }
  return '标注数据校验失败';
}
