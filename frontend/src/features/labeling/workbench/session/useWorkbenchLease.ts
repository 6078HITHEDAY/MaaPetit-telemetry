import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../../../api/client';
import { isNotFound } from '../../../../api/errors';
import type { DatasetItem } from '../../../../api/types';
import { useRetainedBuffer } from '../dataset/useRetainedBuffer';
import type { LeasePhase, LockState } from '../types';
import {
  classifyClaimFailure,
  useHeartbeatEffect,
  usePollLockSyncEffect,
  useRevalidationEffect,
  type ClaimAttempt,
  type LeaseEffectDeps,
} from './leaseEffects';
import {
  createLeaseMachineState,
  isStatusBlocked,
  reduceLease,
  type LeaseBacking,
  type LeaseEvent,
  type LeaseMachineState,
} from './leaseMachine';
import { getAnnotationReadOnlyInfo, getItemLeaseState } from './leaseUtils';

function releaseKeepaliveRemote(itemId: number, sid: string): void {
  fetch(`/api/datasets/items/${itemId}/release`, {
    method: 'POST',
    credentials: 'include',
    keepalive: true,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Requested-With': 'fetch',
    },
    body: JSON.stringify({ client_session_id: sid }),
  }).catch(() => {});
}

export interface UseWorkbenchLeaseOptions {
  datasetId: string;
  clientSessionId: string;
  meLogin: string;
  selectedId: number | null;
  setSelectedId: (updater: number | null | ((prev: number | null) => number | null)) => void;
  pendingLocateId: number | null;
  setPendingLocateId: (id: number | null) => void;
  pageActiveItem: DatasetItem | undefined;
  items: DatasetItem[];
  hasItemsPage: boolean;
  isDirty: boolean;
  notify: (msg: string) => void;
  patchPageItem: (item: DatasetItem) => void;
  onServerVersion?: (itemId: number, version: number, mode: 'max' | 'set') => void;
  onAutoClaimed?: (item: DatasetItem) => void;
}

/**
 * Active Buffer + lease controller bridging the pure `leaseMachine` reducer, retained snapshots,
 * and background lease effects (claim, poll lock sync, 60s heartbeat, guarded revalidation).
 */
export function useWorkbenchLease({
  datasetId,
  clientSessionId,
  meLogin,
  selectedId,
  setSelectedId,
  pendingLocateId,
  setPendingLocateId,
  pageActiveItem,
  items,
  hasItemsPage,
  isDirty,
  notify,
  patchPageItem,
  onServerVersion,
  onAutoClaimed,
}: UseWorkbenchLeaseOptions) {
  const retained = useRetainedBuffer({ datasetId, selectedId, pageActiveItem });
  const {
    retainedItem,
    activeItem,
    isRetainedActive,
    patchRetainedItem,
    retainVerifiedItem,
    clearRetainedSnapshotState,
  } = retained;

  const activeItemId = activeItem?.id ?? null;
  const activeStatus = activeItem?.status || '';

  const machineRef = useRef<LeaseMachineState>(createLeaseMachineState());
  const [machine, setMachine] = useState<LeaseMachineState>(machineRef.current);
  const claimAttemptSeqRef = useRef(0);
  const leaseEpochRef = useRef(0);
  const pollAttemptRef = useRef(0);
  const revalidationAttemptRef = useRef(0);
  const mountedRef = useRef(true);
  const didInitialSelectionRef = useRef(false);
  const prevDatasetIdRef = useRef(datasetId);

  const scopeRef = useRef({
    activeItemId,
    activeItem,
    selectedId,
    isRetainedActive,
    activeStatus,
    clientSessionId,
    isDirty,
    pageActiveItem,
    patchPageItem,
    onServerVersion,
    onAutoClaimed,
    notify,
  });

  useLayoutEffect(() => {
    scopeRef.current = {
      activeItemId,
      activeItem,
      selectedId,
      isRetainedActive,
      activeStatus,
      clientSessionId,
      isDirty,
      pageActiveItem,
      patchPageItem,
      onServerVersion,
      onAutoClaimed,
      notify,
    };
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const commitMachine = useCallback((next: LeaseMachineState) => {
    const prev = machineRef.current;
    const ownershipChanged =
      prev.hasLease !== next.hasLease ||
      prev.claimedItemId !== next.claimedItemId ||
      prev.needsRevalidation !== next.needsRevalidation ||
      prev.leaseInvalid !== next.leaseInvalid ||
      prev.retainedVerifiedId !== next.retainedVerifiedId ||
      prev.buffer.activeItem?.id !== next.buffer.activeItem?.id ||
      prev.buffer.backing !== next.buffer.backing ||
      prev.buffer.leaseState !== next.buffer.leaseState ||
      prev.intentionallyReleased !== next.intentionallyReleased ||
      prev.approvedEditItemId !== next.approvedEditItemId ||
      prev.lockState !== next.lockState;
    if (ownershipChanged) leaseEpochRef.current += 1;
    machineRef.current = next;
    setMachine(next);
  }, []);

  const applyEvent = useCallback(
    (event: LeaseEvent) => {
      const result = reduceLease(machineRef.current, event);
      if (result.state !== machineRef.current) commitMachine(result.state);
      return result;
    },
    [commitMachine],
  );

  const isSameScope = useCallback(
    (itemId: number, sid: string) =>
      mountedRef.current &&
      scopeRef.current.activeItemId === itemId &&
      scopeRef.current.clientSessionId === sid,
    [],
  );

  const isAlreadyLeased = useCallback(
    (itemId: number) => machineRef.current.hasLease && machineRef.current.claimedItemId === itemId,
    [],
  );

  const releaseRemote = useCallback((itemId: number, sid: string) => {
    void api.releaseItem({ itemId, clientSessionId: sid }).catch(() => {});
  }, []);

  const patchItem = useCallback(
    (item: DatasetItem) => {
      patchRetainedItem(item);
      scopeRef.current.patchPageItem(item);
    },
    [patchRetainedItem],
  );

  const notifyLeaseError = useCallback((err: unknown) => {
    if (isNotFound(err)) {
      scopeRef.current.notify('样本不存在或已被删除');
    } else {
      scopeRef.current.notify('获取编辑锁失败，将自动重试或可点击重试');
    }
  }, []);

  const startClaim = useCallback((itemId: number, sid: string) => {
    claimAttemptSeqRef.current += 1;
    const attempt: ClaimAttempt = { id: claimAttemptSeqRef.current, epoch: leaseEpochRef.current };
    const result = api
      .claimItem({ itemId, clientSessionId: sid })
      .then((res) => ({ outcome: 'granted' as const, item: res.item, attempt }))
      .catch((err: unknown) => ({ outcome: 'failed' as const, err, attempt }));
    return { attempt, result };
  }, []);

  const executeClaim = useCallback(
    (itemId: number, backing: LeaseBacking, sid: string) => {
      const isRetained = backing === 'retained';
      const { attempt, result } = startClaim(itemId, sid);
      let cancelled = false;

      const adoptGrant = (resItem: DatasetItem | undefined, retainedNow: boolean) => {
        const approvedUnlocked = machineRef.current.approvedEditItemId === itemId;
        const approvedLocked = resItem?.status === 'approved' && !approvedUnlocked;
        if (resItem && (approvedLocked || (retainedNow && isStatusBlocked(resItem.status) && !approvedUnlocked))) {
          patchItem(resItem);
          releaseRemote(itemId, sid);
          return;
        }
        applyEvent({ type: 'claimSucceeded', itemId, retained: retainedNow });
        if (resItem) {
          if (!scopeRef.current.isDirty) {
            scopeRef.current.onServerVersion?.(itemId, resItem.annotation_version || 0, 'max');
          }
          patchItem(resItem);
        }
      };

      void result.then((outcome) => {
        const stillCurrent = isSameScope(itemId, sid);
        const alreadyLeased = isAlreadyLeased(itemId);
        const newerAttempt = attempt.id !== claimAttemptSeqRef.current;
        const attemptStale = attempt.epoch !== leaseEpochRef.current;

        if (outcome.outcome === 'failed') {
          if (cancelled || newerAttempt || attemptStale || alreadyLeased || !stillCurrent) return;
          const { failure, lock } = classifyClaimFailure(outcome.err);
          applyEvent({ type: 'claimFailed', itemId, backing, failure, lock });
          if (failure !== 'locked') notifyLeaseError(outcome.err);
          return;
        }

        const resItem = outcome.item;
        const current = machineRef.current;
        const supersededByState = current.lockState !== null || current.leaseInvalid;
        if (cancelled || newerAttempt || attemptStale) {
          if (alreadyLeased || (stillCurrent && newerAttempt)) return;
          const nowRetained = scopeRef.current.isRetainedActive && scopeRef.current.activeItemId === itemId;
          const approvedUnlocked = current.approvedEditItemId === itemId;
          const nowApproved =
            !approvedUnlocked &&
            ((scopeRef.current.activeItemId === itemId && scopeRef.current.activeStatus === 'approved') ||
              resItem?.status === 'approved');
          const nowBlockedRetained =
            nowRetained &&
            !approvedUnlocked &&
            isStatusBlocked(resItem?.status ?? scopeRef.current.activeStatus);
          if (
            stillCurrent &&
            !supersededByState &&
            !current.intentionallyReleased.has(itemId) &&
            !nowApproved &&
            !nowBlockedRetained
          ) {
            adoptGrant(resItem, nowRetained);
          } else {
            if (current.claimedItemId === itemId) applyEvent({ type: 'clearLease', itemId });
            applyEvent({ type: 'retainedSnapshotCleared', itemId });
            releaseRemote(itemId, sid);
          }
          return;
        }

        if ((isRetained && current.intentionallyReleased.has(itemId)) || supersededByState) {
          if (current.claimedItemId === itemId) applyEvent({ type: 'clearLease', itemId });
          applyEvent({ type: 'retainedSnapshotCleared', itemId });
          releaseRemote(itemId, sid);
          return;
        }
        adoptGrant(resItem, isRetained);
      });

      return () => {
        cancelled = true;
      };
    },
    [applyEvent, isAlreadyLeased, isSameScope, notifyLeaseError, patchItem, releaseRemote, startClaim],
  );

  // Reset on dataset switch
  useEffect(() => {
    if (prevDatasetIdRef.current === datasetId) return;
    prevDatasetIdRef.current = datasetId;
    didInitialSelectionRef.current = false;
    applyEvent({ type: 'reset' });
  }, [datasetId, applyEvent]);

  // Auto-claim an unclaimed workable item on initial entry (when no `?item=` deep link
  // is present) so concurrent annotators self-partition instead of colliding on items[0].
  // Falls back cleanly to items[0] when the dataset has no claimable items left.
  useEffect(() => {
    if (didInitialSelectionRef.current || pendingLocateId !== null || !hasItemsPage) return;
    if (items.length === 0) return;
    didInitialSelectionRef.current = true;
    if (selectedId !== null) return;

    const fallbackId = items[0].id;
    const sid = clientSessionId;
    const dsId = datasetId;
    const pageItemIds = new Set(items.map((it) => it.id));
    let cancelled = false;

    void api
      .claimNextItem({ datasetId: dsId, clientSessionId: sid })
      .then((res) => {
        const claimed = !res.empty && res.item ? res.item : null;
        if (cancelled || !mountedRef.current || scopeRef.current.selectedId !== null) {
          if (claimed) releaseRemote(claimed.id, sid);
          return;
        }
        if (claimed) {
          const isOffPage = !pageItemIds.has(claimed.id);
          if (isOffPage) retainVerifiedItem(claimed);
          applyEvent({ type: 'adoptLease', itemId: claimed.id, retained: isOffPage });
          patchItem(claimed);
          scopeRef.current.onServerVersion?.(claimed.id, claimed.annotation_version || 0, 'set');
          setSelectedId(claimed.id);
          setPendingLocateId(isOffPage ? claimed.id : null);
          scopeRef.current.onAutoClaimed?.(claimed);
          if (claimed.id !== fallbackId) {
            scopeRef.current.notify(`已自动领取空闲样本 ${claimed.name}`);
          }
          return;
        }
        setSelectedId(fallbackId);
      })
      .catch(() => {
        if (cancelled || !mountedRef.current || scopeRef.current.selectedId !== null) return;
        setSelectedId(fallbackId);
      });

    return () => {
      cancelled = true;
    };
  }, [
    applyEvent,
    clientSessionId,
    datasetId,
    hasItemsPage,
    items,
    patchItem,
    pendingLocateId,
    releaseRemote,
    retainVerifiedItem,
    selectedId,
    setPendingLocateId,
    setSelectedId,
  ]);

  // Activation claim / retained verification
  useEffect(() => {
    const heldBefore = machineRef.current.hasLease ? machineRef.current.claimedItemId : null;
    const backing: LeaseBacking = isRetainedActive ? 'retained' : 'page';
    const result = applyEvent({ type: 'activate', item: activeItem, backing });
    if (heldBefore !== null) {
      const stillHeld = result.state.hasLease && result.state.claimedItemId === heldBefore;
      const verifyingSame = result.state.buffer.leaseState === 'verifying' && activeItemId === heldBefore;
      if (!stillHeld && !verifyingSame) releaseRemote(heldBefore, clientSessionId);
    }
    if (!result.effects.length || activeItemId === null) return;
    return executeClaim(activeItemId, backing, clientSessionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeItemId, activeStatus, isRetainedActive, clientSessionId, applyEvent, executeClaim, releaseRemote]);

  const effectDeps: LeaseEffectDeps = useMemo(
    () => ({
      machineRef,
      claimAttemptSeqRef,
      leaseEpochRef,
      pollAttemptRef,
      revalidationAttemptRef,
      scopeRef,
      applyEvent,
      startClaim,
      isSameScope,
      isAlreadyLeased,
      releaseRemote,
      patchItem,
      notifyLeaseError,
    }),
    [applyEvent, isAlreadyLeased, isSameScope, notifyLeaseError, patchItem, releaseRemote, startClaim],
  );

  usePollLockSyncEffect({
    deps: effectDeps,
    activeItemId,
    activeLockOwner: pageActiveItem?.lock_owner || '',
    activeLockSid: pageActiveItem?.lock_session_id || '',
    activeLockExp: pageActiveItem?.lock_expires_at || 0,
    activeStatus,
    isRetainedActive,
    meLogin,
    clientSessionId,
  });

  useHeartbeatEffect({ deps: effectDeps, activeItemId, clientSessionId });

  useRevalidationEffect({
    deps: effectDeps,
    needsRevalidation: machine.needsRevalidation,
    activeItemId,
    isRetainedActive,
    clientSessionId,
  });

  // --- Commands ---
  const retryClaim = useCallback(() => {
    const id = scopeRef.current.activeItemId;
    if (id === null) return;
    const res = applyEvent({ type: 'retryClaim', itemId: id });
    if (res.effects.length > 0) {
      executeClaim(id, res.state.buffer.backing, scopeRef.current.clientSessionId);
    }
  }, [applyEvent, executeClaim]);

  const clearRetainedSnapshot = useCallback(
    (itemId?: number) => {
      const targetId = itemId ?? selectedId;
      if (targetId !== null) applyEvent({ type: 'retainedSnapshotCleared', itemId: targetId });
      clearRetainedSnapshotState(itemId);
    },
    [applyEvent, clearRetainedSnapshotState, selectedId],
  );

  const markIntentionalRelease = useCallback(
    (itemId: number) => applyEvent({ type: 'markIntentionalRelease', itemId }),
    [applyEvent],
  );
  const clearLease = useCallback((itemId?: number) => applyEvent({ type: 'clearLease', itemId }), [applyEvent]);
  const markLeaseInvalid = useCallback((itemId: number) => applyEvent({ type: 'markLeaseInvalid', itemId }), [applyEvent]);
  const markLeaseHeld = useCallback((itemId: number) => applyEvent({ type: 'setLeaseHeld', itemId }), [applyEvent]);
  const markLockedByOther = useCallback(
    (lock: LockState, itemId?: number) => applyEvent({ type: 'itemLocked', lock, itemId }),
    [applyEvent],
  );

  const adoptLease = useCallback(
    (
      itemId: number,
      item?: DatasetItem,
      options?: { version?: 'max' | 'set' | null; allowApprovedEdit?: boolean },
    ) => {
      const pageMatches = scopeRef.current.pageActiveItem?.id === itemId;
      const isOffPage = item !== undefined && !pageMatches;
      if (isOffPage) retainVerifiedItem(item);
      applyEvent({
        type: 'adoptLease',
        itemId,
        retained: isOffPage,
        allowApprovedEdit: options?.allowApprovedEdit,
      });
      if (item) {
        patchItem(item);
        if (!scopeRef.current.isDirty && options?.version) {
          scopeRef.current.onServerVersion?.(itemId, item.annotation_version || 0, options.version);
        }
      }
    },
    [applyEvent, patchItem, retainVerifiedItem],
  );

  const releaseCurrentIfClean = useCallback(
    async (itemId: number) => {
      if (machineRef.current.hasLease && machineRef.current.claimedItemId === itemId) {
        applyEvent({ type: 'clearLease', itemId });
        await api.releaseItem({ itemId, clientSessionId }).catch(() => {});
      }
    },
    [applyEvent, clientSessionId],
  );

  const releaseLeaseForSwitch = useCallback(
    (keepId: number | null, previousId: number | null) => {
      if (previousId !== null && previousId !== keepId) {
        applyEvent({ type: 'markIntentionalRelease', itemId: previousId });
      }
      const heldId = machineRef.current.hasLease ? machineRef.current.claimedItemId : null;
      if (heldId !== null && heldId !== keepId) {
        applyEvent({ type: 'markIntentionalRelease', itemId: heldId });
        void releaseCurrentIfClean(heldId);
      }
    },
    [applyEvent, releaseCurrentIfClean],
  );

  const releaseKeepalive = useCallback(
    (itemId: number, sid: string) => {
      applyEvent({ type: 'clearLease', itemId });
      releaseKeepaliveRemote(itemId, sid);
    },
    [applyEvent],
  );

  const isLeaseHeldFor = useCallback(
    (itemId: number) => machineRef.current.hasLease && machineRef.current.claimedItemId === itemId,
    [],
  );
  const isMounted = useCallback(() => mountedRef.current, []);
  const isActiveItem = useCallback((itemId: number) => scopeRef.current.activeItemId === itemId, []);
  const isCurrentItem = useCallback(
    (itemId: number) =>
      machineRef.current.claimedItemId !== null
        ? machineRef.current.claimedItemId === itemId
        : scopeRef.current.activeItemId === itemId,
    [],
  );
  const isIntentionallyReleased = useCallback(
    (itemId: number) => machineRef.current.intentionallyReleased.has(itemId),
    [],
  );

  const pageLease = pageActiveItem ? getItemLeaseState(pageActiveItem, meLogin, clientSessionId) : null;
  const lockState = machine.lockState;
  const lockedByOther = Boolean(lockState || pageLease?.otherUser || pageLease?.otherTab);
  const lockOwnerDisplay = lockState?.owner || (pageLease?.active ? pageLease.owner : '') || '';
  const isSameUserOtherTab = Boolean(lockState?.sameUserOtherTab || pageLease?.otherTab);
  const retainedLeaseVerified = Boolean(
    isRetainedActive && activeItem && machine.retainedVerifiedId === activeItem.id,
  );
  const retainedReadOnly = isRetainedActive && !retainedLeaseVerified;
  const leaseState: LeasePhase = machine.buffer.leaseState;
  const approvedEditUnlocked = Boolean(
    activeItem && activeItem.status === 'approved' && machine.approvedEditItemId === activeItem.id,
  );
  const annotationReadOnlyInfo = getAnnotationReadOnlyInfo({
    status: activeItem?.status,
    lockedByOther,
    retainedReadOnly,
    leaseState,
    approvedEditable: approvedEditUnlocked,
  });

  return {
    activeItem,
    retainedItem,
    isRetainedActive,
    leaseState,
    retainedReadOnly,
    lockedByOther,
    lockOwnerDisplay,
    isSameUserOtherTab,
    lockState,
    hasLease: machine.hasLease,
    needsRevalidation: machine.needsRevalidation,
    leaseInvalid: machine.leaseInvalid,
    approvedEditUnlocked,
    annotationReadOnly: annotationReadOnlyInfo.readOnly,
    statusBlocked: annotationReadOnlyInfo.statusBlocked,
    retryClaim,
    patchItem,
    clearRetainedSnapshot,
    markIntentionalRelease,
    clearLease,
    markLeaseInvalid,
    markLeaseHeld,
    markLockedByOther,
    adoptLease,
    releaseCurrentIfClean,
    releaseLeaseForSwitch,
    releaseKeepalive,
    isLeaseHeldFor,
    isMounted,
    isActiveItem,
    isCurrentItem,
    isIntentionallyReleased,
  };
}

export type WorkbenchLease = ReturnType<typeof useWorkbenchLease>;
