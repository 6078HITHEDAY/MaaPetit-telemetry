import { useCallback, useMemo } from 'react';
import type { DatasetItem } from '../../../../../api/types';
import type { WorkbenchState } from '../../session';
import type { WorkbenchShortcutCommands } from '../../shortcuts';

/**
 * Page navigation/action commands.
 *
 * - When the active item became save-blocked (external lock, view-only status, invalid lease or
 *   pending revalidation) while a dirty draft exists, an item switch opens the confirm modal
 *   instead of failing inside `saveDraftNow()`; filter/page/claim/leave flows queue the same
 *   explicit-discard confirmation.
 */
export function useWorkbenchCommands({
  state,
  activeItem,
  selectedId,
  isDirty,
  saveBlocked,
  switchToItem,
  discardPendingSwitch,
  saveAndSwitch,
  changePage,
  goPrev,
  goNext,
  claimNextAndSelect,
  verifyAndNext,
  handleStatusFilterChange,
  leaveTo,
  saveDraftNow,
  actualSize,
}: {
  state: Pick<WorkbenchState, 'setPendingSwitchId'>;
  activeItem: DatasetItem | undefined;
  selectedId: number | null;
  isDirty: boolean;
  saveBlocked: boolean;
  switchToItem: (targetId: number) => Promise<void>;
  discardPendingSwitch: () => void;
  saveAndSwitch: () => Promise<void>;
  changePage: (nextOffset: number, select: 'first' | 'last') => Promise<void>;
  goPrev: () => void;
  goNext: () => void;
  claimNextAndSelect: () => Promise<void>;
  verifyAndNext: () => Promise<void>;
  handleStatusFilterChange: (nextFilter: string) => Promise<void>;
  leaveTo: (path: string) => Promise<void>;
  saveDraftNow: (keepLock?: boolean, preserveRetained?: boolean) => Promise<boolean>;
  actualSize: () => void;
}) {
  const { setPendingSwitchId } = state;

  const wrappedSave = useCallback(
    (keepLock?: boolean, preserveRetained?: boolean) => saveDraftNow(keepLock, preserveRetained),
    [saveDraftNow],
  );

  const wrappedGoPrev = goPrev;
  const wrappedGoNext = goNext;
  const wrappedClaimNext = claimNextAndSelect;
  const wrappedVerifyAndNext = verifyAndNext;
  const wrappedChangePage = changePage;
  const wrappedStatusFilterChange = handleStatusFilterChange;
  const wrappedLeaveTo = leaveTo;

  const requestSwitchToItem = useCallback(
    (targetId: number) => {
      if (targetId === selectedId) return Promise.resolve();
      if (isDirty && activeItem && saveBlocked) {
        // A blocked draft cannot be saved; show the confirm modal so the user can explicitly
        // discard it instead of being trapped or losing edits silently.
        setPendingSwitchId(targetId);
        return Promise.resolve();
      }
      return switchToItem(targetId);
    },
    [activeItem, isDirty, saveBlocked, selectedId, setPendingSwitchId, switchToItem],
  );

  const shortcutCommands: WorkbenchShortcutCommands = useMemo(
    () => ({
      saveDraftNow: wrappedSave,
      goPrev: wrappedGoPrev,
      goNext: wrappedGoNext,
      claimNextAndSelect: wrappedClaimNext,
      verifyAndNext: wrappedVerifyAndNext,
      actualSize,
    }),
    [
      actualSize,
      wrappedClaimNext,
      wrappedGoNext,
      wrappedGoPrev,
      wrappedSave,
      wrappedVerifyAndNext,
    ],
  );

  return {
    shortcutCommands,
    saveDraftNow: wrappedSave,
    goPrev: wrappedGoPrev,
    goNext: wrappedGoNext,
    claimNextAndSelect: wrappedClaimNext,
    verifyAndNext: wrappedVerifyAndNext,
    changePage: wrappedChangePage,
    handleStatusFilterChange: wrappedStatusFilterChange,
    leaveTo: wrappedLeaveTo,
    requestSwitchToItem,
    discardPendingSwitch,
    saveAndSwitch,
    actualSize,
  };
}

export type WorkbenchPageCommands = ReturnType<typeof useWorkbenchCommands>;
