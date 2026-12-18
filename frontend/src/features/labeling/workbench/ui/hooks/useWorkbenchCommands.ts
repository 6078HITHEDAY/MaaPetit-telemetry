import { useCallback, useMemo } from 'react';
import type { DatasetItem } from '../../../../../api/types';
import type { WorkbenchState } from '../../session';
import type { WorkbenchShortcutCommands } from '../../shortcuts';

/**
 * Page navigation/action commands with pre-action brush abort wiring.
 *
 * - Every paging/claim/verify/save/switch command aborts a live brush stroke first so the
 *   offscreen bitmap is never stranded by navigation or a save.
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
  abortActiveStroke,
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
  abortActiveStroke: () => void;
  saveDraftNow: (keepLock?: boolean, preserveRetained?: boolean) => Promise<boolean>;
  actualSize: () => void;
}) {
  const { setPendingSwitchId } = state;

  const wrappedSave = useCallback(
    (keepLock?: boolean, preserveRetained?: boolean) => {
      abortActiveStroke();
      return saveDraftNow(keepLock, preserveRetained);
    },
    [abortActiveStroke, saveDraftNow],
  );

  const wrappedGoPrev = useCallback(() => {
    abortActiveStroke();
    goPrev();
  }, [abortActiveStroke, goPrev]);

  const wrappedGoNext = useCallback(() => {
    abortActiveStroke();
    goNext();
  }, [abortActiveStroke, goNext]);

  const wrappedClaimNext = useCallback(() => {
    abortActiveStroke();
    return claimNextAndSelect();
  }, [abortActiveStroke, claimNextAndSelect]);

  const wrappedVerifyAndNext = useCallback(() => {
    abortActiveStroke();
    return verifyAndNext();
  }, [abortActiveStroke, verifyAndNext]);

  const wrappedChangePage = useCallback(
    (nextOffset: number, select: 'first' | 'last') => {
      abortActiveStroke();
      return changePage(nextOffset, select);
    },
    [abortActiveStroke, changePage],
  );

  const wrappedStatusFilterChange = useCallback(
    (nextFilter: string) => {
      abortActiveStroke();
      return handleStatusFilterChange(nextFilter);
    },
    [abortActiveStroke, handleStatusFilterChange],
  );

  const wrappedLeaveTo = useCallback(
    (path: string) => {
      abortActiveStroke();
      return leaveTo(path);
    },
    [abortActiveStroke, leaveTo],
  );

  const requestSwitchToItem = useCallback(
    (targetId: number) => {
      if (targetId === selectedId) return Promise.resolve();
      abortActiveStroke();
      if (isDirty && activeItem && saveBlocked) {
        // A blocked draft cannot be saved; show the confirm modal so the user can explicitly
        // discard it instead of being trapped or losing edits silently.
        setPendingSwitchId(targetId);
        return Promise.resolve();
      }
      return switchToItem(targetId);
    },
    [abortActiveStroke, activeItem, isDirty, saveBlocked, selectedId, setPendingSwitchId, switchToItem],
  );

  const shortcutCommands: WorkbenchShortcutCommands = useMemo(
    () => ({
      saveDraftNow: wrappedSave,
      goPrev: wrappedGoPrev,
      goNext: wrappedGoNext,
      claimNextAndSelect: wrappedClaimNext,
      verifyAndNext: wrappedVerifyAndNext,
      actualSize,
      abortStroke: abortActiveStroke,
    }),
    [
      abortActiveStroke,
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
