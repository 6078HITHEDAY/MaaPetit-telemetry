import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../../../api/client';
import { isItemLocked, isNotFound, lockConflictData } from '../../../../api/errors';
import type { DatasetItem } from '../../../../api/types';
import type { LockState } from '../types';
import { createLeaseMachineState, reduceLease } from './leaseMachine';
import type { LeaseBacking, LeaseEvent, LeaseFailureKind, LeaseMachineState } from './leaseMachine';

export interface ClaimAttempt {
  id: number;
  epoch: number;
}

export interface LeaseView {
  activeItemId: number | null;
  isRetained: boolean;
  status: string;
  blocked: boolean;
}

export type ClaimOutcome =
  | { outcome: 'granted'; item: DatasetItem | undefined; attempt: ClaimAttempt }
  | { outcome: 'failed'; err: unknown; attempt: ClaimAttempt };

export interface ClaimFailureInfo {
  failure: LeaseFailureKind;
  lock?: LockState | null;
}

/** Shared classification for claim/heartbeat/revalidation failures. */
export function classifyClaimFailure(err: unknown): ClaimFailureInfo {
  const locked = isItemLocked(err);
  return {
    failure: locked ? 'locked' : isNotFound(err) ? 'not_found' : 'network',
    lock: locked ? lockConflictData(err) : undefined,
  };
}

export function claimFailedEvent(
  itemId: number,
  backing: LeaseBacking,
  err: unknown,
): { event: Extract<LeaseEvent, { type: 'claimFailed' }>; shouldNotify: boolean } {
  const { failure, lock } = classifyClaimFailure(err);
  return {
    event: { type: 'claimFailed', itemId, backing, failure, lock },
    shouldNotify: failure !== 'locked',
  };
}

export interface LeaseRunnerOptions {
  clientSessionId: string;
  isDirty: boolean;
  activeItemId: number | null;
  activeItem: DatasetItem | undefined;
  isRetainedActive: boolean;
  activeStatus: string;
  activeStatusBlocked: boolean;
}

/**
 * Lease state machine + async ownership bookkeeping. Owns every hidden ref mirrored from the
 * machine state so async claim replies can synchronously judge whether they are still current.
 */
export function useLeaseRunner({
  clientSessionId,
  isDirty,
  activeItemId,
  activeItem,
  isRetainedActive,
  activeStatus,
  activeStatusBlocked,
}: LeaseRunnerOptions) {
  const machineRef = useRef<LeaseMachineState>(createLeaseMachineState());
  const [machine, setMachine] = useState<LeaseMachineState>(machineRef.current);
  const hasLeaseRef = useRef(false);
  const claimedItemIdRef = useRef<number | null>(null);
  const intentionallyReleasedRef = useRef<Set<number>>(new Set());
  const reclaimInFlightRef = useRef(false);
  // Claim request ownership: monotonically increasing token plus a lease-state epoch. Async claim
  // replies from an older request/activation must never overwrite a newer lease decision.
  const claimAttemptSeqRef = useRef(0);
  const leaseEpochRef = useRef(0);
  const pollAttemptRef = useRef(0);
  const revalidationAttemptRef = useRef(0);

  // --- Refs mirrored from render props for async stale closures ---
  const mountedRef = useRef(true);
  const currentItemIdRef = useRef<number | null>(activeItemId);
  const clientSessionIdRef = useRef(clientSessionId);
  const isDirtyRef = useRef(isDirty);
  const activeItemRef = useRef<DatasetItem | undefined>(activeItem);
  const currentLeaseViewRef = useRef<LeaseView>({
    activeItemId,
    isRetained: isRetainedActive,
    status: activeStatus,
    blocked: activeStatusBlocked,
  });

  // Mirror render props into refs after commit (never during render) so async callbacks still
  // read the latest values without breaking render purity.
  useLayoutEffect(() => {
    currentItemIdRef.current = activeItemId;
    clientSessionIdRef.current = clientSessionId;
    isDirtyRef.current = isDirty;
    activeItemRef.current = activeItem;
    currentLeaseViewRef.current = {
      activeItemId,
      isRetained: isRetainedActive,
      status: activeStatus,
      blocked: activeStatusBlocked,
    };
  }, [activeItemId, clientSessionId, isDirty, activeItem, isRetainedActive, activeStatus, activeStatusBlocked]);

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
      prev.lockState !== next.lockState;
    if (ownershipChanged) leaseEpochRef.current += 1;
    machineRef.current = next;
    hasLeaseRef.current = next.hasLease;
    claimedItemIdRef.current = next.claimedItemId;
    intentionallyReleasedRef.current = next.intentionallyReleased;
    reclaimInFlightRef.current = next.reclaimInFlight;
    setMachine(next);
  }, []);

  const beginClaimAttempt = useCallback((): ClaimAttempt => {
    claimAttemptSeqRef.current += 1;
    return { id: claimAttemptSeqRef.current, epoch: leaseEpochRef.current };
  }, []);

  const applyEvent = useCallback(
    (event: LeaseEvent) => {
      const result = reduceLease(machineRef.current, event);
      if (result.state !== machineRef.current) commitMachine(result.state);
      return result;
    },
    [commitMachine],
  );

  /**
   * Unified claim request executor: allocates the attempt token synchronously and resolves to a
   * structured grant/failure outcome instead of throwing, so every caller can apply the same
   * stale-attempt and failure classification rules.
   */
  const startClaim = useCallback(
    (itemId: number, sid: string): { attempt: ClaimAttempt; result: Promise<ClaimOutcome> } => {
      const attempt = beginClaimAttempt();
      const result = (async (): Promise<ClaimOutcome> => {
        try {
          const res = await api.claimItem({ itemId, clientSessionId: sid });
          return { outcome: 'granted', item: res.item, attempt };
        } catch (err) {
          return { outcome: 'failed', err, attempt };
        }
      })();
      return { attempt, result };
    },
    [beginClaimAttempt],
  );

  /** True while the mounted hook still points at `itemId` under the same client session. */
  const isSameScope = useCallback(
    (itemId: number, sid: string) =>
      mountedRef.current &&
      currentItemIdRef.current === itemId &&
      clientSessionIdRef.current === sid,
    [],
  );

  const isAlreadyLeased = useCallback(
    (itemId: number) => hasLeaseRef.current && claimedItemIdRef.current === itemId,
    [],
  );

  /** True when a newer claim request or lease ownership transition superseded `attempt`. */
  const isAttemptSuperseded = useCallback(
    (attempt: ClaimAttempt) =>
      attempt.id !== claimAttemptSeqRef.current || attempt.epoch !== leaseEpochRef.current,
    [],
  );

  /** Fire-and-forget server release for a gift that is no longer wanted locally. */
  const releaseRemote = useCallback((itemId: number, sid: string) => {
    void api.releaseItem({ itemId, clientSessionId: sid }).catch(() => {});
  }, []);

  const releaseKeepaliveRemote = useCallback((itemId: number, sid: string) => {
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
  }, []);

  return {
    machine,
    machineRef,
    hasLeaseRef,
    claimedItemIdRef,
    intentionallyReleasedRef,
    reclaimInFlightRef,
    claimAttemptSeqRef,
    leaseEpochRef,
    pollAttemptRef,
    revalidationAttemptRef,
    mountedRef,
    currentItemIdRef,
    clientSessionIdRef,
    isDirtyRef,
    activeItemRef,
    currentLeaseViewRef,
    applyEvent,
    beginClaimAttempt,
    startClaim,
    isSameScope,
    isAlreadyLeased,
    isAttemptSuperseded,
    releaseRemote,
    releaseKeepaliveRemote,
  };
}

export type LeaseRunner = ReturnType<typeof useLeaseRunner>;
