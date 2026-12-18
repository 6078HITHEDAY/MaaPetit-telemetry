import type { DatasetItem } from '../../../../api/types';
import {
  isHumanAnnotationProtected,
  isItemLocked,
  isNotFound,
  isStatusConflict,
  isVersionConflict,
  lockConflictData,
  type ApiLockConflict,
} from '../../../../api/errors';
import type { ConflictModalState } from '../types';

export type SubmitErrorClassification =
  | { kind: 'annotation_protected'; item?: DatasetItem }
  | { kind: 'status_conflict'; item: DatasetItem }
  | { kind: 'version_conflict'; item: DatasetItem; serverVersion: number }
  | { kind: 'item_locked'; lock: ApiLockConflict }
  | { kind: 'not_found' }
  | { kind: 'other' };

export interface ErrorItemScope {
  itemId: number;
  datasetId?: string;
  clientSessionId?: string;
  seq?: number;
  epoch?: number;
}

const errorItemScopes = new WeakMap<object, ErrorItemScope>();

export function tagErrorScope(err: unknown, scope: ErrorItemScope): void {
  if (err && (typeof err === 'object' || typeof err === 'function')) {
    errorItemScopes.set(err as object, scope);
  }
}

export function getErrorScope(err: unknown): ErrorItemScope | undefined {
  if (!err || (typeof err !== 'object' && typeof err !== 'function')) return undefined;
  return errorItemScopes.get(err as object);
}

export function classifySubmitError(err: unknown): SubmitErrorClassification {
  if (isHumanAnnotationProtected(err)) {
    const item = err.data?.item as DatasetItem | undefined;
    return item ? { kind: 'annotation_protected', item } : { kind: 'annotation_protected' };
  }
  if (isStatusConflict(err) && err.data?.item) {
    return { kind: 'status_conflict', item: err.data.item as DatasetItem };
  }
  if (isVersionConflict(err) && err.data?.item) {
    const item = err.data.item as DatasetItem;
    const serverVersion = Number(err.data.server_version ?? item.annotation_version ?? 0);
    return { kind: 'version_conflict', item, serverVersion };
  }
  if (isItemLocked(err)) {
    const lock = lockConflictData(err) ?? { owner: '', sameUserOtherTab: false, expiresAt: 0 };
    return { kind: 'item_locked', lock };
  }
  if (isNotFound(err)) {
    return { kind: 'not_found' };
  }
  return { kind: 'other' };
}

export type ConflictBlockReason = 'approved' | 'reject' | 'same_version' | 'lock' | null;

/**
 * Pure conflict-resolution guard: determines whether merge/overwrite buttons must be blocked.
 * Always blocks when `serverItem.status === 'approved'` (prevents silently downgrading approved
 * items back to annotating) or when the failing intent was `'reject'` ("needs changes").
 */
export function getConflictResolutionGuard(
  conflictModal: ConflictModalState | null,
  lockedByOther: boolean,
): { blocked: boolean; reason: ConflictBlockReason } {
  if (!conflictModal) return { blocked: false, reason: null };
  if (conflictModal.serverVersion === conflictModal.baseVersion) {
    return { blocked: true, reason: 'same_version' };
  }
  if (conflictModal.serverItem.status === 'approved') {
    return { blocked: true, reason: 'approved' };
  }
  if (conflictModal.intent === 'reject') {
    return { blocked: true, reason: 'reject' };
  }
  if (lockedByOther) {
    return { blocked: true, reason: 'lock' };
  }
  return { blocked: false, reason: null };
}
