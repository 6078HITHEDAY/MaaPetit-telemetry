import { useEffect } from 'react';
import type { MutableRefObject } from 'react';
import { api } from '../../../../api/client';
import type { DatasetItem } from '../../../../api/types';
import { isStatusBlocked } from './leaseMachine';
import type { LeaseRunner } from './leaseRunner';
import { claimFailedEvent, classifyClaimFailure } from './leaseRunner';

type ServerVersionSink = MutableRefObject<
  ((itemId: number, version: number, mode: 'max' | 'set') => void) | undefined
>;

export interface ActivationClaimEffectOptions {
  runner: LeaseRunner;
  clientSessionId: string;
  activeItem: DatasetItem | undefined;
  activeItemId: number | null;
  activeStatus: string;
  isRetainedActive: boolean;
  onServerVersionRef: ServerVersionSink;
  notifyLeaseError: (err: unknown) => void;
  patchItem: (item: DatasetItem) => void;
}

/**
 * Active buffer sync: claims on selection and verifies retained snapshots. Temporarily retained
 * off-page targets adopted via `adoptLease` are already verified by the machine and never re-claim.
 */
export function useActivationClaimEffect({
  runner,
  clientSessionId,
  activeItem,
  activeItemId,
  activeStatus,
  isRetainedActive,
  onServerVersionRef,
  notifyLeaseError,
  patchItem,
}: ActivationClaimEffectOptions) {
  const {
    applyEvent,
    startClaim,
    isSameScope,
    isAlreadyLeased,
    releaseRemote,
    machineRef,
    hasLeaseRef,
    claimedItemIdRef,
    claimAttemptSeqRef,
    leaseEpochRef,
    isDirtyRef,
    currentLeaseViewRef,
    intentionallyReleasedRef,
  } = runner;

  useEffect(() => {
    const heldBefore = hasLeaseRef.current ? claimedItemIdRef.current : null;
    const result = applyEvent({
      type: 'activate',
      item: activeItem,
      backing: isRetainedActive ? 'retained' : 'page',
    });
    // Any local lease the transition dropped (approved target, retained/blocked snapshot, cleared
    // selection) must also be released on the server instead of lingering for the full TTL.
    if (heldBefore !== null) {
      const stillHeld = result.state.hasLease && result.state.claimedItemId === heldBefore;
      const verifyingSame =
        result.state.buffer.leaseState === 'verifying' && activeItemId === heldBefore;
      if (!stillHeld && !verifyingSame) {
        releaseRemote(heldBefore, clientSessionId);
      }
    }
    if (!result.effects.length || activeItemId === null) return;
    const itemId = activeItemId;
    const isRetained = isRetainedActive;
    let cancelled = false;

    const { attempt, result: claimResult } = startClaim(itemId, clientSessionId);

    // A newer external-lock, lease-invalidation or revalidation decision may have landed while
    // this claim was in flight. A stale grant must never resurrect `leased` or clear that state.
    const grantSupersededByState = () => {
      const current = machineRef.current;
      return (
        current.lockState !== null || current.leaseInvalid || current.needsRevalidation
      );
    };
    const rejectSupersededGrant = () => {
      if (claimedItemIdRef.current === itemId) applyEvent({ type: 'clearLease', itemId });
      applyEvent({ type: 'retainedSnapshotCleared', itemId });
      releaseRemote(itemId, clientSessionId);
    };

    const adoptClaimResult = (item: DatasetItem | undefined, retained: boolean) => {
      // Never lease an approved item (or a retained snapshot that became review-blocked).
      if (item && (item.status === 'approved' || (retained && isStatusBlocked(item.status)))) {
        patchItem(item);
        releaseRemote(itemId, clientSessionId);
        return;
      }
      applyEvent({ type: 'claimSucceeded', itemId, retained });
      if (item) {
        if (!isDirtyRef.current) {
          onServerVersionRef.current?.(itemId, item.annotation_version || 0, 'max');
        }
        patchItem(item);
      }
    };

    void claimResult.then((outcome) => {
      const stillCurrent = isSameScope(itemId, clientSessionId);
      const alreadyLeased = isAlreadyLeased(itemId);
      const newerAttempt = attempt.id !== claimAttemptSeqRef.current;
      const attemptStale = attempt.epoch !== leaseEpochRef.current;

      if (outcome.outcome === 'failed') {
        if (cancelled) return;
        if (newerAttempt || attemptStale || alreadyLeased) {
          // A newer claim/lease owns the active item; an old failure must not clear it.
          return;
        }
        const { event, shouldNotify } = claimFailedEvent(
          itemId,
          isRetained ? 'retained' : 'page',
          outcome.err,
        );
        applyEvent(event);
        if (shouldNotify) notifyLeaseError(outcome.err);
        return;
      }

      const resItem = outcome.item;
      if (cancelled || newerAttempt || attemptStale) {
        // The activation effect re-ran, a newer claim owns the item, or lease ownership moved on
        // while this claim was in flight. Never overwrite the newer decision; adopt only when
        // this is still a valid, wanted grant and no newer request is handling it.
        if (alreadyLeased) return;
        if (stillCurrent && newerAttempt) return;
        if (grantSupersededByState()) {
          rejectSupersededGrant();
          return;
        }
        const view = currentLeaseViewRef.current;
        const viewMatches = view.activeItemId === itemId;
        const nowRetained = view.isRetained && viewMatches;
        const nowApproved =
          (viewMatches && view.status === 'approved') || resItem?.status === 'approved';
        const nowBlockedRetained =
          nowRetained && (view.blocked || isStatusBlocked(resItem?.status));
        const releasedNow = intentionallyReleasedRef.current.has(itemId);
        if (stillCurrent && !releasedNow && !nowApproved && !nowBlockedRetained) {
          adoptClaimResult(resItem, nowRetained);
        } else {
          if (claimedItemIdRef.current === itemId) applyEvent({ type: 'clearLease', itemId });
          applyEvent({ type: 'retainedSnapshotCleared', itemId });
          releaseRemote(itemId, clientSessionId);
        }
        return;
      }
      // The item may have been handed off while the claim was in flight; release it instead
      // of resurrecting the lease.
      if (isRetained && intentionallyReleasedRef.current.has(itemId)) {
        if (claimedItemIdRef.current === itemId) applyEvent({ type: 'clearLease', itemId });
        applyEvent({ type: 'retainedSnapshotCleared', itemId });
        releaseRemote(itemId, clientSessionId);
        return;
      }
      if (grantSupersededByState()) {
        rejectSupersededGrant();
        return;
      }
      adoptClaimResult(resItem, isRetained);
    });

    return () => {
      cancelled = true;
    };
    // This effect must run only when the active buffer identity/backing changes, matching the
    // previous controller behavior; callbacks/refs above are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeItemId,
    activeStatus,
    isRetainedActive,
    clientSessionId,
    applyEvent,
    startClaim,
    isSameScope,
    isAlreadyLeased,
    releaseRemote,
    notifyLeaseError,
    patchItem,
  ]);
}

export interface PollLockSyncEffectOptions {
  runner: LeaseRunner;
  clientSessionId: string;
  activeItemId: number | null;
  isRetainedActive: boolean;
  activeLockOwner: string;
  activeLockSid: string;
  activeLockExp: number;
  activeStatus: string;
  meLogin: string;
  onServerVersionRef: ServerVersionSink;
  notifyLeaseError: (err: unknown) => void;
  patchItem: (item: DatasetItem) => void;
}

/** Poll lock sync: external lock detection and idle auto-reclaim. */
export function usePollLockSyncEffect({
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
}: PollLockSyncEffectOptions) {
  const {
    applyEvent,
    startClaim,
    isSameScope,
    isAlreadyLeased,
    isAttemptSuperseded,
    releaseRemote,
    machineRef,
    hasLeaseRef,
    intentionallyReleasedRef,
    reclaimInFlightRef,
    claimAttemptSeqRef,
    leaseEpochRef,
    pollAttemptRef,
    revalidationAttemptRef,
    isDirtyRef,
    currentLeaseViewRef,
  } = runner;

  useEffect(() => {
    // Retained snapshots are not in the polled page; their lock fields are stale and must not
    // drive lock-state sync (the active-buffer effect verifies retained ownership directly).
    if (activeItemId === null || isRetainedActive) return;
    const itemId = activeItemId;
    const owner = activeLockOwner;
    const sid = activeLockSid;
    const otherLocked = Boolean(owner && (owner !== meLogin || (sid && sid !== clientSessionId)));
    if (otherLocked) {
      applyEvent({
        type: 'externalLock',
        itemId,
        lock: { owner, sameUserOtherTab: owner === meLogin, expiresAt: activeLockExp },
      });
      return;
    }

    applyEvent({ type: 'clearLock' });
    // Never auto-reclaim an item whose lease we deliberately released (submit / reject /
    // rollback), one awaiting review/approved, or one currently being revalidated. Without the
    // revalidation guard, poll auto-reclaim and guarded revalidation could race two claimItem POSTs.
    const machineNow = machineRef.current;
    const autoClaimAllowed =
      !isStatusBlocked(activeStatus) &&
      !machineNow.leaseInvalid &&
      !intentionallyReleasedRef.current.has(itemId);
    const revalidationPending =
      machineNow.needsRevalidation || revalidationAttemptRef.current !== 0;
    const phase = machineNow.buffer.leaseState;
    if (
      !owner &&
      !hasLeaseRef.current &&
      !reclaimInFlightRef.current &&
      !revalidationPending &&
      phase !== 'claiming' &&
      phase !== 'verifying' &&
      autoClaimAllowed
    ) {
      let cancelled = false;
      applyEvent({ type: 'reclaimStarted', itemId });
      const { attempt, result } = startClaim(itemId, clientSessionId);
      pollAttemptRef.current = attempt.id;
      // A newer external lock / lease invalidation / revalidation decision may have landed while
      // this poll claim was in flight; never let a stale poll grant overwrite it.
      const pollGrantSupersededByState = () => {
        const current = machineRef.current;
        return (
          current.lockState !== null || current.leaseInvalid || current.needsRevalidation
        );
      };
      const adoptPollResult = (item: DatasetItem | undefined, patch = true) => {
        if (item && isStatusBlocked(item.status)) {
          if (patch) patchItem(item);
          releaseRemote(itemId, clientSessionId);
          return;
        }
        applyEvent({ type: 'claimSucceeded', itemId, retained: false });
        if (item) {
          if (!isDirtyRef.current) {
            onServerVersionRef.current?.(itemId, item.annotation_version || 0, 'max');
          }
          if (patch) patchItem(item);
        }
      };
      void result
        .then((outcome) => {
          if (outcome.outcome === 'failed') {
            if (cancelled) return;
            if (isAttemptSuperseded(outcome.attempt) || isAlreadyLeased(itemId)) {
              // Stale poll failure: a newer claim/lease already succeeded or superseded this attempt.
              return;
            }
            if (!isSameScope(itemId, clientSessionId)) return;
            const { event, shouldNotify } = claimFailedEvent(itemId, 'page', outcome.err);
            applyEvent(event);
            if (shouldNotify) notifyLeaseError(outcome.err);
            return;
          }
          const resItem = outcome.item;
          const stillCurrent = isSameScope(itemId, clientSessionId);
          const alreadyLeased = isAlreadyLeased(itemId);
          const newerAttempt = attempt.id !== claimAttemptSeqRef.current;
          const epochChanged = attempt.epoch !== leaseEpochRef.current;
          if (cancelled || newerAttempt || epochChanged) {
            // A poll updating lock fields may re-run this effect while the claim is in flight, or
            // a newer claim/revalidation may have taken ownership. Never overwrite a newer lease
            // decision; release only a grant that is no longer wanted.
            if (alreadyLeased) return;
            if (stillCurrent && newerAttempt) return;
            const view = currentLeaseViewRef.current;
            const scopeBlocked =
              (view.activeItemId === itemId && isStatusBlocked(view.status)) ||
              isStatusBlocked(resItem?.status);
            if (stillCurrent && pollGrantSupersededByState()) {
              releaseRemote(itemId, clientSessionId);
              return;
            }
            if (stillCurrent && !intentionallyReleasedRef.current.has(itemId) && !scopeBlocked) {
              adoptPollResult(resItem, !newerAttempt && !epochChanged);
            } else {
              releaseRemote(itemId, clientSessionId);
            }
            return;
          }
          if (!isSameScope(itemId, clientSessionId)) {
            if (!alreadyLeased) releaseRemote(itemId, clientSessionId);
            return;
          }
          if (pollGrantSupersededByState()) {
            releaseRemote(itemId, clientSessionId);
            return;
          }
          adoptPollResult(resItem);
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
    startClaim,
    isSameScope,
    isAlreadyLeased,
    isAttemptSuperseded,
    releaseRemote,
    notifyLeaseError,
    patchItem,
  ]);
}

export interface HeartbeatEffectOptions {
  runner: LeaseRunner;
  activeItemId: number | null;
  clientSessionId: string;
  notifyLeaseError: (err: unknown) => void;
}

/** 60-second heartbeat to renew the active 180s lease while the tab is visible. */
export function useHeartbeatEffect({
  runner,
  activeItemId,
  clientSessionId,
  notifyLeaseError,
}: HeartbeatEffectOptions) {
  const {
    applyEvent,
    mountedRef,
    currentItemIdRef,
    clientSessionIdRef,
    hasLeaseRef,
    claimedItemIdRef,
    leaseEpochRef,
  } = runner;

  useEffect(() => {
    if (!activeItemId) return;
    const itemId = activeItemId;
    const sid = clientSessionId;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (
        cancelled ||
        !mountedRef.current ||
        currentItemIdRef.current !== itemId ||
        clientSessionIdRef.current !== sid ||
        !hasLeaseRef.current ||
        claimedItemIdRef.current !== itemId ||
        document.visibilityState !== 'visible'
      ) {
        return;
      }
      const epochAtSend = leaseEpochRef.current;
      void api
        .claimItem({ itemId, clientSessionId: sid })
        .then(() => {
          if (
            cancelled ||
            epochAtSend !== leaseEpochRef.current ||
            !mountedRef.current ||
            currentItemIdRef.current !== itemId ||
            clientSessionIdRef.current !== sid ||
            claimedItemIdRef.current !== itemId
          ) {
            return;
          }
          applyEvent({ type: 'heartbeatSucceeded', itemId });
        })
        .catch((err) => {
          if (
            cancelled ||
            epochAtSend !== leaseEpochRef.current ||
            !mountedRef.current ||
            currentItemIdRef.current !== itemId ||
            clientSessionIdRef.current !== sid ||
            claimedItemIdRef.current !== itemId
          ) {
            return;
          }
          const { failure, lock } = classifyClaimFailure(err);
          if (failure === 'locked') {
            applyEvent({ type: 'heartbeatFailed', itemId, failure, lock });
            return;
          }
          // Non-409 renewal failure: invalidate the lease belief so editing stops immediately
          // (read-only `released` phase) and queue a guarded revalidation retry.
          applyEvent({ type: 'heartbeatFailed', itemId, failure });
          notifyLeaseError(err);
        });
    }, 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    activeItemId,
    clientSessionId,
    applyEvent,
    notifyLeaseError,
    mountedRef,
    currentItemIdRef,
    clientSessionIdRef,
    hasLeaseRef,
    claimedItemIdRef,
    leaseEpochRef,
  ]);
}

export interface RevalidationEffectOptions {
  runner: LeaseRunner;
  needsRevalidation: boolean;
  activeItemId: number | null;
  clientSessionId: string;
  isRetainedActive: boolean;
  onServerVersionRef: ServerVersionSink;
  notifyLeaseError: (err: unknown) => void;
  patchItem: (item: DatasetItem) => void;
}

/** Guarded revalidation after a transient heartbeat failure (5s retry + tab visibility). */
export function useRevalidationEffect({
  runner,
  needsRevalidation,
  activeItemId,
  clientSessionId,
  isRetainedActive,
  onServerVersionRef,
  notifyLeaseError,
  patchItem,
}: RevalidationEffectOptions) {
  const {
    applyEvent,
    startClaim,
    isSameScope,
    isAlreadyLeased,
    isAttemptSuperseded,
    releaseRemote,
    machineRef,
    intentionallyReleasedRef,
    claimAttemptSeqRef,
    revalidationAttemptRef,
    mountedRef,
    currentItemIdRef,
    clientSessionIdRef,
    activeItemRef,
    isDirtyRef,
    currentLeaseViewRef,
  } = runner;

  useEffect(() => {
    if (!needsRevalidation || activeItemId === null) return;
    const itemId = activeItemId;
    const sid = clientSessionId;
    let active = true;
    let inFlight = false;
    let timer: number | null = null;
    let activeAttemptId = 0;

    const clearActiveAttempt = () => {
      if (activeAttemptId !== 0 && revalidationAttemptRef.current === activeAttemptId) {
        revalidationAttemptRef.current = 0;
      }
      activeAttemptId = 0;
    };

    const schedule = (delay: number) => {
      if (!active) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        attempt();
      }, delay);
    };

    const attempt = () => {
      if (!active || inFlight || !mountedRef.current) return;
      if (revalidationAttemptRef.current !== 0) return;
      if (currentItemIdRef.current !== itemId || clientSessionIdRef.current !== sid) return;
      if (!machineRef.current.needsRevalidation) return;
      if (intentionallyReleasedRef.current.has(itemId)) return;
      const view = currentLeaseViewRef.current;
      if (view.activeItemId !== itemId || view.status === 'approved') return;
      if (document.visibilityState !== 'visible') {
        schedule(5_000);
        return;
      }
      inFlight = true;
      const { attempt: claimAttempt, result } = startClaim(itemId, sid);
      activeAttemptId = claimAttempt.id;
      revalidationAttemptRef.current = claimAttempt.id;
      void result.then((outcome) => {
        inFlight = false;
        clearActiveAttempt();
        if (outcome.outcome === 'failed') {
          const err = outcome.err;
          if (!active || !mountedRef.current) return;
          if (currentItemIdRef.current !== itemId || clientSessionIdRef.current !== sid) return;
          if (!machineRef.current.needsRevalidation) return;
          if (isAlreadyLeased(itemId)) return;
          if (isAttemptSuperseded(claimAttempt)) {
            // A newer lease decision superseded this attempt; do not let its failure clear it.
            return;
          }
          const { failure, lock } = classifyClaimFailure(err);
          if (failure === 'locked') {
            applyEvent({
              type: 'claimFailed',
              itemId,
              backing: currentLeaseViewRef.current.isRetained ? 'retained' : 'page',
              failure,
              lock,
            });
            return;
          }
          if (failure === 'not_found') {
            // Deleted/missing item is terminal: stop retrying and stay read-only (`released`).
            applyEvent({
              type: 'claimFailed',
              itemId,
              backing: currentLeaseViewRef.current.isRetained ? 'retained' : 'page',
              failure,
            });
            notifyLeaseError(err);
            return;
          }
          notifyLeaseError(err);
          schedule(5_000);
          return;
        }

        const sameScope = isSameScope(itemId, sid);
        const stillActive = sameScope && activeItemRef.current?.id === itemId;
        const responseItem = outcome.item;
        const currentView = currentLeaseViewRef.current;
        const explicitReject =
          !sameScope ||
          !stillActive ||
          intentionallyReleasedRef.current.has(itemId) ||
          responseItem?.status === 'approved' ||
          currentView.status === 'approved' ||
          (currentView.isRetained &&
            currentView.activeItemId === itemId &&
            isStatusBlocked(currentView.status));
        const alreadyHeld = sameScope && isAlreadyLeased(itemId);
        if (explicitReject) {
          if (responseItem && sameScope && stillActive) patchItem(responseItem);
          if (!alreadyHeld) {
            const newerAttempt = claimAttempt.id !== claimAttemptSeqRef.current;
            const rejectingByState =
              intentionallyReleasedRef.current.has(itemId) ||
              responseItem?.status === 'approved' ||
              currentView.status === 'approved' ||
              (currentView.isRetained &&
                currentView.activeItemId === itemId &&
                isStatusBlocked(currentView.status));
            if (!(newerAttempt && sameScope && stillActive && !rejectingByState)) {
              releaseRemote(itemId, sid);
            }
          }
          return;
        }
        if (alreadyHeld) {
          // Another guarded path already restored this lease; ignore the duplicate grant.
          return;
        }
        const superseded = !active || isAttemptSuperseded(claimAttempt);
        if (superseded) {
          // A newer lease decision (external lock, lease invalidation, newer claim) won the race.
          // Never resurrect an older revalidation grant over it.
          return;
        }
        const retainedNow = currentView.isRetained && currentView.activeItemId === itemId;
        applyEvent({ type: 'claimSucceeded', itemId, retained: retainedNow });
        if (responseItem) {
          if (!isDirtyRef.current) {
            onServerVersionRef.current?.(itemId, responseItem.annotation_version || 0, 'max');
          }
          patchItem(responseItem);
        }
      });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      attempt();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    schedule(5_000);
    return () => {
      active = false;
      clearActiveAttempt();
      if (timer !== null) window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
    // isRetainedActive is intentionally part of the restart contract (backing change cancels an
    // in-flight revalidation attempt).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    needsRevalidation,
    activeItemId,
    clientSessionId,
    applyEvent,
    startClaim,
    isSameScope,
    isAlreadyLeased,
    isAttemptSuperseded,
    releaseRemote,
    notifyLeaseError,
    patchItem,
    isRetainedActive,
  ]);
}
