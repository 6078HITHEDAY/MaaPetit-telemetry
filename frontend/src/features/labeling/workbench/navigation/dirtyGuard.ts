import type { DatasetItem } from '../../../../api/types';

export type DirtyGuardOutcome = 'proceed' | 'stop' | 'stale' | 'ask';

export interface DirtyGuardOptions {
  isDirty: boolean;
  activeItem: DatasetItem | undefined;
  /** Actual other-lock; only this bypasses dirty-draft guards (transient read-only states do not). */
  draftLockedByOther: boolean;
  autoSave: boolean;
  saveDraftNow: (keepLock?: boolean, preserveRetained?: boolean) => Promise<boolean>;
  notify: (msg: string) => void;
  /** Message shown when autosave is off and this navigation cannot ask for confirmation. */
  unsavedMessage: string;
  /** Optional switch-confirmation handoff for row switching with autosave off. */
  requestSwitch?: { targetId: number; setPendingSwitchId: (id: number) => void };
  /** Optional explicit-discard handoff for save-blocked drafts on page/filter/claim/leave flows. */
  requestDiscardConfirm?: () => void;
  /** Whether the navigation sequence is still current after an async save. */
  isSeqCurrent: () => boolean;
}

/**
 * Unified dirty-draft guard for tab/filter/page/claim-next navigation. Returns:
 * - `proceed`: clean or autosaved successfully while still current;
 * - `stop`: autosave failed or manual navigation was blocked with a notice;
 * - `stale`: a newer navigation sequence superseded the async save;
 * - `ask`: the caller should open the save/discard confirmation modal.
 */
export async function guardDirtyDraft({
  isDirty,
  activeItem,
  draftLockedByOther,
  autoSave,
  saveDraftNow,
  notify,
  unsavedMessage,
  requestSwitch,
  requestDiscardConfirm,
  isSeqCurrent,
}: DirtyGuardOptions): Promise<DirtyGuardOutcome> {
  if (!isDirty || !activeItem) return 'proceed';
  if (draftLockedByOther) {
    // Save-blocked drafts cannot be flushed: ask for explicit confirmation instead of silently
    // dropping edits or looping on a save that can never succeed.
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
  notify(unsavedMessage);
  return 'stop';
}
