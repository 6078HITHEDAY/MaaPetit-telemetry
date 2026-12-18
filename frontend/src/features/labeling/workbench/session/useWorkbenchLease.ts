import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { api } from '../../../../api/client';
import { isNotFound } from '../../../../api/errors';
import type { DatasetItem } from '../../../../api/types';
import type { ActiveBuffer, LeasePhase } from './leaseMachine';
import { isStatusBlocked } from './leaseMachine';
import { getAnnotationReadOnlyInfo, getItemLeaseState } from './leaseUtils';
import {
  useActivationClaimEffect,
  useHeartbeatEffect,
  usePollLockSyncEffect,
  useRevalidationEffect,
} from './leaseEffects';
import { useLeaseRunner } from './leaseRunner';
import { useRetainedBuffer } from './useRetainedBuffer';
import type { LockState } from '../types';

export interface UseWorkbenchLeaseOptions {
  datasetId: string;
  clientSessionId: string;
  meLogin: string;
  selectedId: number | null;
  setSelectedId: (updater: number | null | ((prev: number | null) => number | null)) => void;
  pendingLocateId: number | null;
  pageActiveItem: DatasetItem | undefined;
  items: DatasetItem[];
  hasItemsPage: boolean;
  isDirty: boolean;
  notify: (msg: string) => void;
  /** Patch the page-backed item in the dataset query cache. */
  patchPageItem: (item: DatasetItem) => void;
  /** Update the draft layer's loaded/version cursor when a claim returns a fresher item. */
  onServerVersion?: (itemId: number, version: number, mode: 'max' | 'set') => void;
}

/**
 * Active Buffer + lease controller. Bridges the pure lease state machine, retained snapshot
 * lifecycle, and side-effect controllers (claim/heartbeat/revalidation); commands are assembled
 * here for the workbench.
 */
export function useWorkbenchLease({
  datasetId,
  clientSessionId,
  meLogin,
  selectedId,
  setSelectedId,
  pendingLocateId,
  pageActiveItem,
  items,
  hasItemsPage,
  isDirty,
  notify,
  patchPageItem,
  onServerVersion,
}: UseWorkbenchLeaseOptions) {
  const retainedBuffer = useRetainedBuffer({ datasetId, selectedId, pageActiveItem, items });
  const {
    retainedItem,
    activeItem,
    isRetainedActive,
    patchRetainedItem,
    retainVerifiedItem,
    clearRetainedSnapshotState,
  } = retainedBuffer;
  const activeItemId = activeItem?.id ?? null;
  const activeStatus = activeItem?.status || '';
  const activeStatusBlocked = isStatusBlocked(activeStatus);

  const runner = useLeaseRunner({
    clientSessionId,
    isDirty,
    activeItemId,
    activeItem,
    isRetainedActive,
    activeStatus,
    activeStatusBlocked,
  });
  const {
    machine,
    mountedRef,
    isDirtyRef,
    activeItemRef,
    applyEvent,
    releaseKeepaliveRemote,
    hasLeaseRef,
    claimedItemIdRef,
    intentionallyReleasedRef,
  } = runner;

  const didInitialSelectionRef = useRef(false);
  const prevDatasetIdRef = useRef(datasetId);
  const patchPageItemRef = useRef(patchPageItem);
  const onServerVersionRef = useRef(onServerVersion);
  const pageActiveItemRef = useRef(pageActiveItem);
  const isRetainedActiveRef = useRef(isRetainedActive);
  // Mirror latest callbacks/values after commit so refs are never written during render.
  useLayoutEffect(() => {
    patchPageItemRef.current = patchPageItem;
    onServerVersionRef.current = onServerVersion;
    pageActiveItemRef.current = pageActiveItem;
    isRetainedActiveRef.current = isRetainedActive;
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, [mountedRef]);

  // Defensive reset when the route switches dataset without unmounting this hook instance.
  useEffect(() => {
    if (prevDatasetIdRef.current === datasetId) return;
    prevDatasetIdRef.current = datasetId;
    didInitialSelectionRef.current = false;
    applyEvent({ type: 'reset' });
  }, [datasetId, applyEvent]);

  // Select once on initial load (or after deep-link location). Latch only when a non-empty page
  // has arrived (so an initially empty queued-elsewhere page retries on a later poll), and never
  // replace an existing selection just because a poll dropped it.
  useEffect(() => {
    if (didInitialSelectionRef.current || pendingLocateId !== null || !hasItemsPage) return;
    if (items.length === 0) return;
    didInitialSelectionRef.current = true;
    if (selectedId !== null) return;
    setSelectedId(items[0].id);
  }, [hasItemsPage, items, pendingLocateId, selectedId, setSelectedId]);

  const patchItem = useCallback(
    (item: DatasetItem) => {
      patchRetainedItem(item);
      patchPageItemRef.current(item);
    },
    [patchRetainedItem],
  );

  const clearRetainedSnapshot = useCallback(
    (itemId?: number) => {
      const targetId = itemId ?? selectedId;
      if (targetId !== null) {
        applyEvent({ type: 'retainedSnapshotCleared', itemId: targetId });
      }
      clearRetainedSnapshotState(itemId);
    },
    [applyEvent, clearRetainedSnapshotState, selectedId],
  );

  // Throttle error toasts so 6s polling / 60s heartbeat failures cannot spam notices.
  const lastLeaseErrorNoticeAtRef = useRef(0);
  const notifyLeaseError = useCallback(
    (err: unknown) => {
      const now = Date.now();
      if (now - lastLeaseErrorNoticeAtRef.current < 10_000) return;
      lastLeaseErrorNoticeAtRef.current = now;
      notify(isNotFound(err) ? '样本不存在或已被删除，租约校验失败' : '租约校验失败，请检查网络或稍后重试');
    },
    [notify],
  );

  const activeLockOwner = activeItem?.lock_owner || '';
  const activeLockSid = activeItem?.lock_session_id || '';
  const activeLockExp = activeItem?.lock_expires_at || 0;

  useActivationClaimEffect({
    runner,
    clientSessionId,
    activeItem,
    activeItemId,
    activeStatus,
    isRetainedActive,
    onServerVersionRef,
    notifyLeaseError,
    patchItem,
  });
  usePollLockSyncEffect({
    runner,
    clientSessionId,
    activeItemId,
    isRetainedActive,
    activeLockOwner,
    activeLockSid,
    activeLockExp,
    activeStatus,
    meLogin,
    onServerVersionRef,
    notifyLeaseError,
    patchItem,
  });
  useHeartbeatEffect({ runner, activeItemId, clientSessionId, notifyLeaseError });
  useRevalidationEffect({
    runner,
    needsRevalidation: machine.needsRevalidation,
    activeItemId,
    clientSessionId,
    isRetainedActive,
    onServerVersionRef,
    notifyLeaseError,
    patchItem,
  });

  // --- Public commands ---
  const markIntentionalRelease = useCallback(
    (itemId: number) => {
      applyEvent({ type: 'markIntentionalRelease', itemId });
    },
    [applyEvent],
  );

  const clearLease = useCallback(
    (itemId?: number) => {
      applyEvent({ type: 'clearLease', itemId });
    },
    [applyEvent],
  );

  const markLeaseInvalid = useCallback(
    (itemId: number) => {
      applyEvent({ type: 'markLeaseInvalid', itemId });
    },
    [applyEvent],
  );

  const markLeaseHeld = useCallback(
    (itemId: number) => {
      applyEvent({ type: 'setLeaseHeld', itemId });
    },
    [applyEvent],
  );

  const markLockedByOther = useCallback(
    (lock: LockState, itemId?: number) => {
      applyEvent({ type: 'itemLocked', lock, itemId });
    },
    [applyEvent],
  );

  const clearLockState = useCallback(() => {
    applyEvent({ type: 'clearLock' });
  }, [applyEvent]);

  const adoptLease = useCallback(
    (itemId: number, item?: DatasetItem, options?: { version?: 'max' | 'set' | null }) => {
      // A claimed target that is not already the active page-backed item is installed as a
      // verified temporary retained buffer so the active buffer never flickers through undefined
      // while the destination page loads. When the page arrives, `syncPageItem` swaps to `page`.
      const pageBackedActiveSameItem =
        item !== undefined &&
        pageActiveItemRef.current?.id === itemId &&
        !isRetainedActiveRef.current;
      const retained = item !== undefined && !pageBackedActiveSameItem;
      if (retained) retainVerifiedItem(item);
      applyEvent({ type: 'adoptLease', itemId, retained });
      if (item) {
        patchItem(item);
        if (!isDirtyRef.current) {
          if (options?.version === 'max') {
            onServerVersionRef.current?.(itemId, item.annotation_version || 0, 'max');
          } else if (options?.version === 'set') {
            onServerVersionRef.current?.(itemId, item.annotation_version || 0, 'set');
          }
        }
      }
    },
    [applyEvent, isDirtyRef, patchItem, retainVerifiedItem],
  );

  const releaseCurrentIfClean = useCallback(
    async (itemId: number) => {
      if (hasLeaseRef.current && claimedItemIdRef.current === itemId) {
        applyEvent({ type: 'clearLease', itemId });
        await api.releaseItem({ itemId, clientSessionId }).catch(() => {});
      }
    },
    [applyEvent, claimedItemIdRef, clientSessionId, hasLeaseRef],
  );

  const releaseLeaseForSwitch = useCallback(
    (keepId: number | null, previousId: number | null) => {
      if (previousId !== null && previousId !== keepId) {
        applyEvent({ type: 'markIntentionalRelease', itemId: previousId });
      }
      const heldId = hasLeaseRef.current ? claimedItemIdRef.current : null;
      if (heldId !== null && heldId !== keepId) {
        applyEvent({ type: 'markIntentionalRelease', itemId: heldId });
        void releaseCurrentIfClean(heldId);
      }
    },
    [applyEvent, claimedItemIdRef, hasLeaseRef, releaseCurrentIfClean],
  );

  const releaseKeepalive = useCallback(
    (itemId: number, sid: string) => {
      applyEvent({ type: 'clearLease', itemId });
      releaseKeepaliveRemote(itemId, sid);
    },
    [applyEvent, releaseKeepaliveRemote],
  );

  const isLeaseHeld = useCallback(() => hasLeaseRef.current, [hasLeaseRef]);
  const isMounted = useCallback(() => mountedRef.current, [mountedRef]);
  const getClaimedItemId = useCallback(() => claimedItemIdRef.current, [claimedItemIdRef]);
  const isLeaseHeldFor = useCallback(
    (itemId: number) => hasLeaseRef.current && claimedItemIdRef.current === itemId,
    [claimedItemIdRef, hasLeaseRef],
  );
  const isCurrentItem = useCallback(
    (itemId: number) => {
      return claimedItemIdRef.current !== null
        ? claimedItemIdRef.current === itemId
        : activeItemRef.current?.id === itemId;
    },
    [activeItemRef, claimedItemIdRef],
  );
  const isActiveItem = useCallback(
    (itemId: number) => activeItemRef.current?.id === itemId,
    [activeItemRef],
  );
  const isIntentionallyReleased = useCallback(
    (itemId: number) => intentionallyReleasedRef.current.has(itemId),
    [intentionallyReleasedRef],
  );

  // --- Derived presentation/session state ---
  const pageLease = pageActiveItem
    ? getItemLeaseState(pageActiveItem, meLogin, clientSessionId)
    : null;
  const lockState = machine.lockState;
  const lockedByOther = Boolean(lockState || pageLease?.otherUser || pageLease?.otherTab);
  const lockOwnerDisplay = lockState?.owner || (pageLease?.active ? pageLease.owner : '') || '';
  const isSameUserOtherTab = Boolean(lockState?.sameUserOtherTab || pageLease?.otherTab);
  const retainedLeaseVerified = Boolean(
    isRetainedActive && activeItem && machine.retainedVerifiedId === activeItem.id,
  );
  const retainedReadOnly = isRetainedActive && !retainedLeaseVerified;
  const backing = isRetainedActive ? 'retained' : 'page';
  const activeBuffer: ActiveBuffer = {
    activeItem,
    backing,
    leaseState: machine.buffer.leaseState,
  };
  const leaseState: LeasePhase = machine.buffer.leaseState;
  const annotationReadOnlyInfo = getAnnotationReadOnlyInfo({
    status: activeItem?.status,
    lockedByOther,
    retainedReadOnly,
    leaseState,
  });

  return {
    // Active buffer + derived item
    activeItem,
    retainedItem,
    isRetainedActive,
    activeBuffer,
    backing,
    leaseState,
    retainedLeaseVerifiedId: machine.retainedVerifiedId,
    retainedReadOnly,
    lockedByOther,
    lockOwnerDisplay,
    isSameUserOtherTab,
    lockState,
    hasLease: machine.hasLease,
    needsRevalidation: machine.needsRevalidation,
    leaseInvalid: machine.leaseInvalid,
    annotationReadOnly: annotationReadOnlyInfo.readOnly,
    annotationReadOnlyReasons: annotationReadOnlyInfo.reasons,
    statusBlocked: annotationReadOnlyInfo.statusBlocked,
    // Commands
    patchItem,
    clearRetainedSnapshot,
    markIntentionalRelease,
    clearLease,
    markLeaseInvalid,
    markLeaseHeld,
    markLockedByOther,
    clearLockState,
    adoptLease,
    releaseCurrentIfClean,
    releaseLeaseForSwitch,
    releaseKeepalive,
    isLeaseHeld,
    isMounted,
    getClaimedItemId,
    isLeaseHeldFor,
    isCurrentItem,
    isActiveItem,
    isIntentionallyReleased,
  };
}

export type WorkbenchLease = ReturnType<typeof useWorkbenchLease>;
