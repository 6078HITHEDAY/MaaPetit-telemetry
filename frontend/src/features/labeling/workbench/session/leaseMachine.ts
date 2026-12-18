import type { DatasetItem } from '../../../../api/types';
import type { LeasePhase, LockState } from '../types';

export type { LeasePhase };

export type LeaseBacking = 'page' | 'retained';
export type LeaseFailureKind = 'locked' | 'not_found' | 'network' | 'other';
export type LeaseEffect = 'claim' | 'verifyRetained';

export interface ActiveBuffer {
  activeItem: DatasetItem | undefined;
  backing: LeaseBacking;
  leaseState: LeasePhase;
}

export interface LeaseMachineState {
  buffer: ActiveBuffer;
  hasLease: boolean;
  claimedItemId: number | null;
  intentionallyReleased: Set<number>;
  retainedVerifiedId: number | null;
  lockState: LockState | null;
  reclaimInFlight: boolean;
  reclaimItemId: number | null;
  /** True after a transient initial claim or heartbeat failure; triggers retryable revalidation. */
  needsRevalidation: boolean;
  /** Terminal missing/invalid lease (e.g. 404 deleted item): stays read-only, not reviewable. */
  leaseInvalid: boolean;
  /** Last active item id whose activation was evaluated; distinguishes reselect from status change. */
  lastClaimItemId: number | null;
}

export type LeaseEvent =
  | { type: 'reset' }
  | { type: 'activate'; item: DatasetItem | undefined; backing: LeaseBacking }
  | { type: 'retryClaim'; itemId: number }
  | { type: 'claimSucceeded'; itemId: number; retained: boolean }
  | {
      type: 'claimFailed';
      itemId: number;
      backing: LeaseBacking;
      failure: LeaseFailureKind;
      lock?: LockState | null;
    }
  | {
      type: 'heartbeatFailed';
      itemId: number;
      failure: LeaseFailureKind;
      lock?: LockState | null;
    }
  | { type: 'heartbeatSucceeded'; itemId: number }
  | { type: 'reclaimStarted'; itemId?: number }
  | { type: 'reclaimFinished'; itemId?: number }
  | { type: 'adoptLease'; itemId: number; retained?: boolean }
  | { type: 'markIntentionalRelease'; itemId: number }
  | { type: 'clearLease'; itemId?: number }
  | { type: 'markLeaseInvalid'; itemId: number }
  | { type: 'setLeaseHeld'; itemId: number }
  | { type: 'itemLocked'; lock: LockState; itemId?: number }
  | { type: 'externalLock'; itemId: number; lock: LockState }
  | { type: 'clearLock'; itemId?: number }
  | { type: 'retainedSnapshotCleared'; itemId?: number };

export interface LeaseTransition {
  state: LeaseMachineState;
  effects: LeaseEffect[];
}

export function createLeaseMachineState(): LeaseMachineState {
  return {
    buffer: { activeItem: undefined, backing: 'page', leaseState: 'idle' },
    hasLease: false,
    claimedItemId: null,
    intentionallyReleased: new Set(),
    retainedVerifiedId: null,
    lockState: null,
    reclaimInFlight: false,
    reclaimItemId: null,
    needsRevalidation: false,
    leaseInvalid: false,
    lastClaimItemId: null,
  };
}

export function isStatusBlocked(status: string | undefined): boolean {
  return status === 'in_review' || status === 'approved';
}

function withReleaseMarker(set: Set<number>, itemId: number): Set<number> {
  if (set.has(itemId)) return set;
  const next = new Set(set);
  next.add(itemId);
  return next;
}

function withoutReleaseMarker(set: Set<number>, itemId: number): Set<number> {
  if (!set.has(itemId)) return set;
  const next = new Set(set);
  next.delete(itemId);
  return next;
}

function sameLock(a: LockState | null, b: LockState): boolean {
  return Boolean(a && a.owner === b.owner && a.sameUserOtherTab === b.sameUserOtherTab && a.expiresAt === b.expiresAt);
}

function releaseState(base: LeaseMachineState, state: LeaseMachineState, itemId: number): LeaseTransition {
  const claimedMatches = state.claimedItemId === itemId;
  return {
    state: {
      ...base,
      buffer: { ...base.buffer, leaseState: 'released' },
      hasLease: claimedMatches ? false : state.hasLease,
      claimedItemId: claimedMatches ? null : state.claimedItemId,
      retainedVerifiedId: null,
    },
    effects: [],
  };
}

function reduceActivate(
  state: LeaseMachineState,
  item: DatasetItem | undefined,
  backing: LeaseBacking,
): LeaseTransition {
  if (!item) {
    return {
      state: {
        ...state,
        buffer: { activeItem: undefined, backing: 'page', leaseState: 'idle' },
        hasLease: false,
        claimedItemId: null,
        retainedVerifiedId: null,
        lockState: null,
        reclaimInFlight: false,
        reclaimItemId: null,
        needsRevalidation: false,
        leaseInvalid: false,
        lastClaimItemId: null,
      },
      effects: [],
    };
  }

  const itemId = item.id;
  const selectionChanged = state.lastClaimItemId !== itemId;
  const base: LeaseMachineState = {
    ...state,
    buffer: { ...state.buffer, activeItem: item, backing },
    reclaimInFlight: selectionChanged ? false : state.reclaimInFlight,
    reclaimItemId: selectionChanged ? null : state.reclaimItemId,
    needsRevalidation: false,
    leaseInvalid: false,
    lastClaimItemId: itemId,
  };

  const blocked = isStatusBlocked(item.status);
  const approved = item.status === 'approved';
  const wasReleased = state.intentionallyReleased.has(itemId);

  if (backing === 'page' && state.hasLease && state.claimedItemId === itemId && !approved) {
    return {
      state: {
        ...base,
        buffer: { ...base.buffer, leaseState: 'leased' },
        lockState: null,
        retainedVerifiedId: null,
      },
      effects: [],
    };
  }

  if (
    backing === 'retained' &&
    !wasReleased &&
    !approved &&
    state.hasLease &&
    state.claimedItemId === itemId &&
    state.retainedVerifiedId === itemId
  ) {
    return {
      state: {
        ...base,
        buffer: { ...base.buffer, leaseState: 'leased' },
        lockState: null,
      },
      effects: [],
    };
  }

  if (backing === 'retained') {
    if (wasReleased || blocked) return releaseState(base, state, itemId);
    return {
      state: {
        ...base,
        hasLease: false,
        claimedItemId: state.claimedItemId === itemId ? null : state.claimedItemId,
        buffer: { ...base.buffer, leaseState: 'verifying' },
        intentionallyReleased: withoutReleaseMarker(state.intentionallyReleased, itemId),
        retainedVerifiedId: null,
      },
      effects: ['verifyRetained'],
    };
  }

  if (approved) return releaseState(base, state, itemId);
  if (wasReleased && blocked && !selectionChanged) return releaseState(base, state, itemId);

  return {
    state: {
      ...base,
      buffer: { ...base.buffer, leaseState: 'claiming' },
      intentionallyReleased: withoutReleaseMarker(state.intentionallyReleased, itemId),
      retainedVerifiedId: null,
    },
    effects: ['claim'],
  };
}

/**
 * Pure lease state machine reducer for the active workbench buffer.
 * Every transition validates `event.itemId` against the currently active buffer so delayed async
 * replies from previous items can never corrupt the newly selected item's lease or lock state.
 */
export function reduceLease(state: LeaseMachineState, event: LeaseEvent): LeaseTransition {
  switch (event.type) {
    case 'reset':
      return { state: createLeaseMachineState(), effects: [] };

    case 'activate':
      return reduceActivate(state, event.item, event.backing);

    case 'retryClaim': {
      const active = state.buffer.activeItem;
      if (!active || active.id !== event.itemId) return { state, effects: [] };
      if (active.status === 'approved' || state.leaseInvalid) return { state, effects: [] };
      const retained = state.buffer.backing === 'retained';
      return {
        state: {
          ...state,
          hasLease: false,
          lockState: null,
          needsRevalidation: false,
          intentionallyReleased: withoutReleaseMarker(state.intentionallyReleased, event.itemId),
          buffer: { ...state.buffer, leaseState: retained ? 'verifying' : 'claiming' },
        },
        effects: [retained ? 'verifyRetained' : 'claim'],
      };
    }

    case 'claimSucceeded': {
      if (state.buffer.activeItem?.id !== event.itemId) return { state, effects: [] };
      const retainedVerifiedId = event.retained ? event.itemId : state.retainedVerifiedId;
      return {
        state: {
          ...state,
          hasLease: true,
          claimedItemId: event.itemId,
          lockState: null,
          retainedVerifiedId,
          needsRevalidation: false,
          leaseInvalid: false,
          buffer: { ...state.buffer, leaseState: 'leased' },
        },
        effects: [],
      };
    }

    case 'claimFailed': {
      if (state.buffer.activeItem?.id !== event.itemId) return { state, effects: [] };
      const claimedMatches = state.claimedItemId === event.itemId;
      const retainedVerifiedId =
        state.retainedVerifiedId === event.itemId ? null : state.retainedVerifiedId;
      if (event.failure === 'locked') {
        const lockState = event.lock ?? { owner: '', sameUserOtherTab: false, expiresAt: 0 };
        return {
          state: {
            ...state,
            hasLease: false,
            claimedItemId: claimedMatches ? null : state.claimedItemId,
            retainedVerifiedId,
            lockState,
            needsRevalidation: false,
            leaseInvalid: false,
            buffer: { ...state.buffer, leaseState: 'lockedByOther' },
          },
          effects: [],
        };
      }
      if (event.failure === 'not_found') {
        return {
          state: {
            ...state,
            hasLease: false,
            claimedItemId: claimedMatches ? null : state.claimedItemId,
            retainedVerifiedId,
            lockState: null,
            needsRevalidation: false,
            leaseInvalid: true,
            buffer: { ...state.buffer, leaseState: 'released' },
          },
          effects: [],
        };
      }
      return {
        state: {
          ...state,
          hasLease: false,
          claimedItemId: claimedMatches ? null : state.claimedItemId,
          retainedVerifiedId,
          lockState: event.backing === 'retained' ? null : state.lockState,
          needsRevalidation: true,
          leaseInvalid: false,
          buffer: { ...state.buffer, leaseState: 'idle' },
        },
        effects: [],
      };
    }

    case 'heartbeatFailed': {
      if (state.buffer.activeItem?.id !== event.itemId || state.claimedItemId !== event.itemId) {
        return { state, effects: [] };
      }
      const retainedVerifiedId =
        state.retainedVerifiedId === event.itemId ? null : state.retainedVerifiedId;
      if (event.failure === 'locked') {
        const lockState = event.lock ?? { owner: '', sameUserOtherTab: false, expiresAt: 0 };
        return {
          state: {
            ...state,
            hasLease: false,
            claimedItemId: null,
            retainedVerifiedId,
            lockState,
            needsRevalidation: false,
            leaseInvalid: false,
            buffer: { ...state.buffer, leaseState: 'lockedByOther' },
          },
          effects: [],
        };
      }
      const transient = event.failure !== 'not_found';
      return {
        state: {
          ...state,
          hasLease: false,
          claimedItemId: null,
          retainedVerifiedId,
          needsRevalidation: transient,
          leaseInvalid: !transient,
          buffer: { ...state.buffer, leaseState: 'released' },
        },
        effects: [],
      };
    }

    case 'heartbeatSucceeded': {
      if (state.buffer.activeItem?.id !== event.itemId || state.claimedItemId !== event.itemId) {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          hasLease: true,
          needsRevalidation: false,
          leaseInvalid: false,
          buffer: { ...state.buffer, leaseState: 'leased' },
        },
        effects: [],
      };
    }

    case 'reclaimStarted':
      if (state.reclaimInFlight && state.reclaimItemId === (event.itemId ?? null)) {
        return { state, effects: [] };
      }
      return {
        state: { ...state, reclaimInFlight: true, reclaimItemId: event.itemId ?? null },
        effects: [],
      };

    case 'reclaimFinished':
      if (!state.reclaimInFlight) return { state, effects: [] };
      if (event.itemId !== undefined && state.reclaimItemId !== event.itemId) {
        return { state, effects: [] };
      }
      return { state: { ...state, reclaimInFlight: false, reclaimItemId: null }, effects: [] };

    case 'adoptLease': {
      const retainedVerifiedId = event.retained
        ? event.itemId
        : state.buffer.activeItem?.id === event.itemId
          ? state.retainedVerifiedId
          : null;
      return {
        state: {
          ...state,
          hasLease: true,
          claimedItemId: event.itemId,
          intentionallyReleased: withoutReleaseMarker(state.intentionallyReleased, event.itemId),
          lockState: null,
          retainedVerifiedId,
          needsRevalidation: false,
          leaseInvalid: false,
          buffer: { ...state.buffer, leaseState: 'leased' },
        },
        effects: [],
      };
    }

    case 'markIntentionalRelease': {
      const matchesActive = state.buffer.activeItem?.id === event.itemId;
      return {
        state: {
          ...state,
          intentionallyReleased: withReleaseMarker(state.intentionallyReleased, event.itemId),
          needsRevalidation: matchesActive ? false : state.needsRevalidation,
          leaseInvalid: matchesActive ? false : state.leaseInvalid,
        },
        effects: [],
      };
    }

    case 'clearLease': {
      const matches = event.itemId === undefined || state.claimedItemId === event.itemId;
      const retainedVerifiedId =
        event.itemId === undefined
          ? null
          : state.retainedVerifiedId === event.itemId
            ? null
            : state.retainedVerifiedId;
      const phase = state.buffer.leaseState;
      const leaseState =
        matches && (phase === 'leased' || phase === 'claiming' || phase === 'verifying')
          ? 'idle'
          : phase;
      return {
        state: {
          ...state,
          hasLease: matches ? false : state.hasLease,
          claimedItemId: matches ? null : state.claimedItemId,
          retainedVerifiedId,
          needsRevalidation: matches ? false : state.needsRevalidation,
          leaseInvalid: matches ? false : state.leaseInvalid,
          buffer: { ...state.buffer, leaseState },
        },
        effects: [],
      };
    }

    case 'markLeaseInvalid': {
      if (state.buffer.activeItem?.id !== event.itemId) return { state, effects: [] };
      return {
        state: {
          ...state,
          hasLease: false,
          claimedItemId: state.claimedItemId === event.itemId ? null : state.claimedItemId,
          retainedVerifiedId:
            state.retainedVerifiedId === event.itemId ? null : state.retainedVerifiedId,
          lockState: null,
          needsRevalidation: false,
          leaseInvalid: true,
          buffer: { ...state.buffer, leaseState: 'released' },
        },
        effects: [],
      };
    }

    case 'setLeaseHeld': {
      if (state.buffer.activeItem?.id !== event.itemId) return { state, effects: [] };
      if (state.needsRevalidation || state.leaseInvalid) return { state, effects: [] };
      const retainedVerifiedId =
        state.buffer.backing === 'retained' ? event.itemId : state.retainedVerifiedId;
      return {
        state: {
          ...state,
          hasLease: true,
          claimedItemId: event.itemId,
          retainedVerifiedId,
          needsRevalidation: false,
          leaseInvalid: false,
          buffer: { ...state.buffer, leaseState: 'leased' },
        },
        effects: [],
      };
    }

    case 'itemLocked': {
      if (event.itemId !== undefined && state.buffer.activeItem?.id !== event.itemId) {
        return { state, effects: [] };
      }
      const matches = event.itemId === undefined || state.claimedItemId === event.itemId;
      return {
        state: {
          ...state,
          hasLease: false,
          claimedItemId: matches ? null : state.claimedItemId,
          lockState: event.lock,
          needsRevalidation: false,
          leaseInvalid: false,
          buffer: { ...state.buffer, leaseState: 'lockedByOther' },
        },
        effects: [],
      };
    }

    case 'externalLock': {
      if (state.buffer.activeItem?.id !== event.itemId) return { state, effects: [] };
      return {
        state: {
          ...state,
          hasLease: false,
          claimedItemId: state.claimedItemId === event.itemId ? null : state.claimedItemId,
          lockState: sameLock(state.lockState, event.lock) ? state.lockState : event.lock,
          needsRevalidation: false,
          leaseInvalid: false,
          buffer: { ...state.buffer, leaseState: 'lockedByOther' },
        },
        effects: [],
      };
    }

    case 'clearLock': {
      if (event.itemId !== undefined && state.buffer.activeItem?.id !== event.itemId) {
        return { state, effects: [] };
      }
      if (state.lockState === null && state.buffer.leaseState !== 'lockedByOther') {
        return { state, effects: [] };
      }
      return {
        state: {
          ...state,
          lockState: null,
          buffer: {
            ...state.buffer,
            leaseState: state.buffer.leaseState === 'lockedByOther' ? 'idle' : state.buffer.leaseState,
          },
        },
        effects: [],
      };
    }

    case 'retainedSnapshotCleared': {
      if (event.itemId === undefined) {
        if (state.retainedVerifiedId === null) return { state, effects: [] };
        return { state: { ...state, retainedVerifiedId: null }, effects: [] };
      }
      if (state.retainedVerifiedId !== event.itemId) return { state, effects: [] };
      return { state: { ...state, retainedVerifiedId: null }, effects: [] };
    }

    default:
      return { state, effects: [] };
  }
}
