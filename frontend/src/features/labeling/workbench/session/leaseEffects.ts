import { useEffect } from 'react';
import type { MutableRefObject } from 'react';
import { api } from '../../../../api/client';
import { isItemLocked, isNotFound, lockConflictData } from '../../../../api/errors';
import type { DatasetItem } from '../../../../api/types';
import type { LockState } from '../types';
import type { LeaseBacking, LeaseEvent, LeaseFailureKind, LeaseMachineState } from './leaseMachine';

export interface ClaimAttempt {
  id: number;
  epoch: number;
}

export type ClaimOutcome =
  | { outcome: 'granted'; item: DatasetItem | undefined; attempt: ClaimAttempt }
  | { outcome: 'failed'; err: unknown; attempt: ClaimAttempt };

export interface LeaseEffectDeps {
  machineRef: MutableRefObject<LeaseMachineState>;
  claimAttemptSeqRef: MutableRefObject<number>;
  leaseEpochRef: MutableRefObject<number>;
  pollAttemptRef: MutableRefObject<number>;
  revalidationAttemptRef: MutableRefObject<number>;
  scopeRef: MutableRefObject<{
    activeItemId: number | null;
    isRetainedActive: boolean;
    activeStatus: string;
    isDirty: boolean;
    onServerVersion?: (itemId: number, version: number, mode: 'max' | 'set') => void;
  }>;
  applyEvent: (event: LeaseEvent) => { state: LeaseMachineState; effects: string[] };
  startClaim: (itemId: number, sid: string) => { attempt: ClaimAttempt; result: Promise<ClaimOutcome> };
  isSameScope: (itemId: number, sid: string) => boolean;
  isAlreadyLeased: (itemId: number) => boolean;
  releaseRemote: (itemId: number, sid: string) => void;
  patchItem: (item: DatasetItem) => void;
  notifyLeaseError: (err: unknown) => void;
}

export function classifyClaimFailure(err: unknown): { failure: LeaseFailureKind; lock?: LockState | null } {
  const locked = isItemLocked(err);
  return {
    failure: locked ? 'locked' : isNotFound(err) ? 'not_found' : 'network',
    lock: locked ? lockConflictData(err) : undefined,
  };
}

/** Poll lock sync: external lock detection & idle auto-reclaim (including clean `in_review`). */
export function usePollLockSyncEffect({
  deps,
  activeItemId,
  activeLockOwner,
  activeLockSid,
  activeLockExp,
  activeStatus,
  isRetainedActive,
  meLogin,
  clientSessionId,
}: {
  deps: LeaseEffectDeps;
  activeItemId: number | null;
  activeLockOwner: string;
  activeLockSid: string;
  activeLockExp: number;
  activeStatus: string;
  isRetainedActive: boolean;
  meLogin: string;
  clientSessionId: string;
}) {
  const {
    machineRef,
    claimAttemptSeqRef,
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
  } = deps;

  useEffect(() => {
    if (activeItemId === null || isRetainedActive) return;
    const itemId = activeItemId;
    const otherLocked = Boolean(
      activeLockOwner && (activeLockOwner !== meLogin || (activeLockSid && activeLockSid !== clientSessionId)),
    );
    if (otherLocked) {
      applyEvent({
        type: 'externalLock',
        itemId,
        lock: { owner: activeLockOwner, sameUserOtherTab: activeLockOwner === meLogin, expiresAt: activeLockExp },
      });
      return;
    }

    applyEvent({ type: 'clearLock', itemId });
    const m = machineRef.current;
    const approvedLocked = activeStatus === 'approved' && m.approvedEditItemId !== itemId;
    const autoClaimAllowed =
      !approvedLocked && !m.leaseInvalid && !m.intentionallyReleased.has(itemId);
    const revalidationPending = m.needsRevalidation || revalidationAttemptRef.current !== 0;
    const phase = m.buffer.leaseState;
    if (
      !activeLockOwner &&
      !m.hasLease &&
      !m.reclaimInFlight &&
      !revalidationPending &&
      phase !== 'claiming' &&
      phase !== 'verifying' &&
      autoClaimAllowed
    ) {
      let cancelled = false;
      applyEvent({ type: 'reclaimStarted', itemId });
      const { attempt, result } = startClaim(itemId, clientSessionId);
      pollAttemptRef.current = attempt.id;
      void result
        .then((outcome) => {
          if (outcome.outcome === 'failed') {
            if (cancelled || attempt.id !== claimAttemptSeqRef.current || isAlreadyLeased(itemId)) return;
            if (!isSameScope(itemId, clientSessionId)) return;
            const { failure, lock } = classifyClaimFailure(outcome.err);
            applyEvent({ type: 'claimFailed', itemId, backing: 'page', failure, lock });
            if (failure !== 'locked') notifyLeaseError(outcome.err);
            return;
          }
          const resItem = outcome.item;
          const approvedLockedAfter =
            resItem?.status === 'approved' && machineRef.current.approvedEditItemId !== itemId;
          if (
            cancelled ||
            !isSameScope(itemId, clientSessionId) ||
            machineRef.current.intentionallyReleased.has(itemId) ||
            approvedLockedAfter ||
            machineRef.current.lockState !== null ||
            machineRef.current.leaseInvalid
          ) {
            if (approvedLockedAfter && resItem && isSameScope(itemId, clientSessionId)) patchItem(resItem);
            if (!isAlreadyLeased(itemId)) releaseRemote(itemId, clientSessionId);
            return;
          }
          applyEvent({ type: 'claimSucceeded', itemId, retained: false });
          if (resItem) {
            if (!scopeRef.current.isDirty) {
              scopeRef.current.onServerVersion?.(itemId, resItem.annotation_version || 0, 'max');
            }
            patchItem(resItem);
          }
        })
        .finally(() => {
          if (pollAttemptRef.current === attempt.id) {
            pollAttemptRef.current = 0;
            applyEvent({ type: 'reclaimFinished', itemId });
          }
        });
      return () => {
        cancelled = true;
      };
    }
  }, [
    activeItemId,
    activeLockOwner,
    activeLockSid,
    activeLockExp,
    activeStatus,
    clientSessionId,
    isRetainedActive,
    meLogin,
    applyEvent,
    claimAttemptSeqRef,
    isAlreadyLeased,
    isSameScope,
    machineRef,
    notifyLeaseError,
    patchItem,
    pollAttemptRef,
    releaseRemote,
    revalidationAttemptRef,
    scopeRef,
    startClaim,
  ]);
}

/** 60-second heartbeat to renew the active lease while the tab is visible. */
export function useHeartbeatEffect({
  deps,
  activeItemId,
  clientSessionId,
}: {
  deps: LeaseEffectDeps;
  activeItemId: number | null;
  clientSessionId: string;
}) {
  const { machineRef, leaseEpochRef, applyEvent, isSameScope, notifyLeaseError } = deps;

  useEffect(() => {
    if (!activeItemId) return;
    const itemId = activeItemId;
    const sid = clientSessionId;
    let cancelled = false;
    const timer = window.setInterval(() => {
      const m = machineRef.current;
      if (
        cancelled ||
        !isSameScope(itemId, sid) ||
        !m.hasLease ||
        m.claimedItemId !== itemId ||
        document.visibilityState !== 'visible'
      ) {
        return;
      }
      const epochAtSend = leaseEpochRef.current;
      void api
        .claimItem({ itemId, clientSessionId: sid })
        .then(() => {
          if (cancelled || epochAtSend !== leaseEpochRef.current || !isSameScope(itemId, sid)) return;
          applyEvent({ type: 'heartbeatSucceeded', itemId });
        })
        .catch((err) => {
          if (cancelled || epochAtSend !== leaseEpochRef.current || !isSameScope(itemId, sid)) return;
          const { failure, lock } = classifyClaimFailure(err);
          applyEvent({ type: 'heartbeatFailed', itemId, failure, lock });
          if (failure !== 'locked') notifyLeaseError(err);
        });
    }, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeItemId, clientSessionId, applyEvent, isSameScope, leaseEpochRef, machineRef, notifyLeaseError]);
}

/** Guarded revalidation retry covering both transient initial claim failures & heartbeat failures. */
export function useRevalidationEffect({
  deps,
  needsRevalidation,
  activeItemId,
  isRetainedActive,
  clientSessionId,
}: {
  deps: LeaseEffectDeps;
  needsRevalidation: boolean;
  activeItemId: number | null;
  isRetainedActive: boolean;
  clientSessionId: string;
}) {
  const {
    machineRef,
    claimAttemptSeqRef,
    revalidationAttemptRef,
    scopeRef,
    applyEvent,
    startClaim,
    isSameScope,
    isAlreadyLeased,
    releaseRemote,
    patchItem,
    notifyLeaseError,
  } = deps;

  useEffect(() => {
    if (!needsRevalidation || activeItemId === null) return;
    const itemId = activeItemId;
    const sid = clientSessionId;
    let active = true;
    let inFlight = false;
    let timer: number | null = null;

    const schedule = (ms: number) => {
      if (!active || timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        attempt();
      }, ms);
    };

    const attempt = () => {
      if (!active || inFlight || !isSameScope(itemId, sid)) return;
      if (document.visibilityState !== 'visible') return;
      if (!machineRef.current.needsRevalidation || isAlreadyLeased(itemId)) return;
      inFlight = true;
      const { attempt: claimAttempt, result } = startClaim(itemId, sid);
      revalidationAttemptRef.current = claimAttempt.id;
      void result.then((outcome) => {
        inFlight = false;
        if (revalidationAttemptRef.current === claimAttempt.id) revalidationAttemptRef.current = 0;
        if (outcome.outcome === 'failed') {
          if (!active || !isSameScope(itemId, sid) || !machineRef.current.needsRevalidation || isAlreadyLeased(itemId)) {
            return;
          }
          const { failure, lock } = classifyClaimFailure(outcome.err);
          const backing: LeaseBacking = scopeRef.current.isRetainedActive ? 'retained' : 'page';
          if (failure === 'locked' || failure === 'not_found') {
            applyEvent({ type: 'claimFailed', itemId, backing, failure, lock });
            if (failure === 'not_found') notifyLeaseError(outcome.err);
            return;
          }
          schedule(5_000);
          return;
        }
        const resItem = outcome.item;
        const stillCurrent = isSameScope(itemId, sid);
        const approvedUnlocked = machineRef.current.approvedEditItemId === itemId;
        const nowApproved =
          !approvedUnlocked &&
          (resItem?.status === 'approved' || scopeRef.current.activeStatus === 'approved');
        if (!stillCurrent || machineRef.current.intentionallyReleased.has(itemId) || nowApproved) {
          if (resItem && stillCurrent) patchItem(resItem);
          if (!isAlreadyLeased(itemId)) releaseRemote(itemId, sid);
          return;
        }
        if (!active || claimAttempt.id !== claimAttemptSeqRef.current) return;
        const retainedNow = scopeRef.current.isRetainedActive && scopeRef.current.activeItemId === itemId;
        applyEvent({ type: 'claimSucceeded', itemId, retained: retainedNow });
        if (resItem) {
          if (!scopeRef.current.isDirty) {
            scopeRef.current.onServerVersion?.(itemId, resItem.annotation_version || 0, 'max');
          }
          patchItem(resItem);
        }
      });
    };

    const onVis = () => {
      if (document.visibilityState !== 'visible') return;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      attempt();
    };
    document.addEventListener('visibilitychange', onVis);
    schedule(5_000);
    return () => {
      active = false;
      revalidationAttemptRef.current = 0;
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [
    needsRevalidation,
    activeItemId,
    isRetainedActive,
    clientSessionId,
    applyEvent,
    claimAttemptSeqRef,
    isAlreadyLeased,
    isSameScope,
    machineRef,
    notifyLeaseError,
    patchItem,
    releaseRemote,
    revalidationAttemptRef,
    scopeRef,
    startClaim,
  ]);
}
