import type { DatasetItem } from '../../../../api/types';

export type DirtyGuardOutcome = 'proceed' | 'stop' | 'stale' | 'ask';

export interface DirtyGuardOptions {
  isDirty: boolean;
  activeItem: DatasetItem | undefined;
  /** True whenever saving is impossible (lockedByOther, approved, leaseInvalid, needsRevalidation). */
  saveBlocked: boolean;
  autoSave: boolean;
  saveDraftNow: (keepLock?: boolean, preserveRetained?: boolean) => Promise<boolean>;
  notify: (msg: string) => void;
  unsavedMessage: string;
  requestSwitch?: { targetId: number; setPendingSwitchId: (id: number) => void };
  requestDiscardConfirm?: () => void;
  isSeqCurrent: () => boolean;
}

/**
 * Unified dirty-draft guard for row/filter/page/claim/leave navigation.
 * When `saveBlocked` is true (including 404 `leaseInvalid`), opens an explicit discard confirm
 * modal instead of deadlocking in a failing auto-save loop.
 */
export async function guardDirtyDraft({
  isDirty,
  activeItem,
  saveBlocked,
  autoSave,
  saveDraftNow,
  notify,
  unsavedMessage,
  requestSwitch,
  requestDiscardConfirm,
  isSeqCurrent,
}: DirtyGuardOptions): Promise<DirtyGuardOutcome> {
  if (!isDirty || !activeItem) return 'proceed';
  if (saveBlocked) {
    if (requestSwitch) {
      requestSwitch.setPendingSwitchId(requestSwitch.targetId);
      return 'ask';
    }
    if (requestDiscardConfirm) {
      requestDiscardConfirm();
      return 'ask';
    }
    notify(unsavedMessage);
    return 'stop';
  }
  if (autoSave) {
    const ok = await saveDraftNow(true, true);
    if (!ok) return 'stop';
    if (!isSeqCurrent()) return 'stale';
    return 'proceed';
  }
  if (requestSwitch) {
    requestSwitch.setPendingSwitchId(requestSwitch.targetId);
    return 'ask';
  }
  if (requestDiscardConfirm) {
    requestDiscardConfirm();
    return 'ask';
  }
  notify(unsavedMessage);
  return 'stop';
}
