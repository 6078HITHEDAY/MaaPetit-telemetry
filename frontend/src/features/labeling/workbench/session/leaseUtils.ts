import type { DatasetItem } from '../../../../api/types';
import type { ItemLeaseState } from '../types';
import { isStatusBlocked } from './leaseMachine';
import type { LeasePhase } from './leaseMachine';

/** Shared lock-lease classification for item rows, badges and the active item. */
export function getItemLeaseState(
  item: Pick<DatasetItem, 'lock_owner' | 'lock_session_id' | 'lock_expires_at'>,
  meLogin: string,
  clientSessionId: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): ItemLeaseState {
  const owner = item.lock_owner || '';
  const sid = item.lock_session_id || '';
  const active = Boolean(owner && item.lock_expires_at && item.lock_expires_at > nowSeconds);
  return {
    active,
    owner,
    otherUser: Boolean(active && owner !== meLogin),
    otherTab: Boolean(active && owner === meLogin && sid && sid !== clientSessionId),
  };
}

/**
 * Whether draft writes must be blocked for the active item. Besides a real other-lock and the
 * view-only approved status, a terminal invalid lease (deleted item) and a lease awaiting guarded
 * revalidation cannot be saved either. Callers use this as the "unsavable draft" flag so dirty
 * data can still be explicitly discarded instead of trapping the user in a failing save loop.
 */
export function isDraftSaveBlocked({
  lockedByOther,
  statusViewOnly,
  leaseInvalid,
  needsRevalidation,
}: {
  lockedByOther: boolean;
  statusViewOnly: boolean;
  leaseInvalid: boolean;
  needsRevalidation: boolean;
}): boolean {
  return lockedByOther || statusViewOnly || leaseInvalid || needsRevalidation;
}

/** Why annotation editing is disabled. Review-only/presentation logic reads these reasons too. */
export type AnnotationReadOnlyReason =
  | 'lockedByOther'
  | 'status'
  | 'retained'
  | 'claiming'
  | 'idle'
  | 'released';

export interface AnnotationReadOnlyInfo {
  readOnly: boolean;
  statusBlocked: boolean;
  reasons: AnnotationReadOnlyReason[];
}

/**
 * Single source of truth for annotation editability. A locked/other-tab item, a retained snapshot
 * whose lease is unverified, a released lease (including heartbeat invalidation) and an approved
 * status force the annotation surface read-only. An in_review item is editable by the reviewer who
 * holds the review lease; `statusBlocked` still reports the protected status for display/telemetry
 * and the approved-only `status` reason. Review actions are intentionally not derived from this
 * helper.
 */
export interface ReviewReadinessInfo {
  canReview: boolean;
  blocked: boolean;
}

/**
 * Single source of truth for review-action availability. An in_review item is reviewable only
 * with a ready canvas, no other-lock, a trusted lease (held or safely released handoff), no
 * unverified retained snapshot and no pending revalidation. Annotation editability is separate.
 */
export function getReviewReadiness({
  status,
  canvasReady,
  lockedByOther,
  retainedReadOnly,
  leaseState,
  needsRevalidation,
  leaseInvalid = false,
}: {
  status: string | undefined;
  canvasReady: boolean;
  lockedByOther: boolean;
  retainedReadOnly: boolean;
  leaseState: LeasePhase;
  needsRevalidation: boolean;
  leaseInvalid?: boolean;
}): ReviewReadinessInfo {
  const isInReview = status === 'in_review';
  const leaseReady = leaseState === 'leased' || leaseState === 'released';
  const blocked =
    lockedByOther ||
    retainedReadOnly ||
    leaseState === 'claiming' ||
    leaseState === 'verifying' ||
    !leaseReady ||
    needsRevalidation ||
    leaseInvalid;
  return { canReview: isInReview && canvasReady && !blocked, blocked };
}

export function getAnnotationReadOnlyInfo({
  status,
  lockedByOther,
  retainedReadOnly,
  leaseState,
}: {
  status: string | undefined;
  lockedByOther: boolean;
  retainedReadOnly: boolean;
  leaseState: LeasePhase;
}): AnnotationReadOnlyInfo {
  const statusBlocked = isStatusBlocked(status);
  const reasons: AnnotationReadOnlyReason[] = [];
  if (lockedByOther) reasons.push('lockedByOther');
  // Human reviewers may tweak an in_review item while holding the review lease; only approved is
  // annotation view-only.
  if (status === 'approved') reasons.push('status');
  if (retainedReadOnly) reasons.push('retained');
  // Editing requires a positively held lease. `claiming` (initial claim in flight) and `idle`
  // (initial claim failed without a lock conflict) must stay read-only instead of falling through
  // to an editable buffer with no lease.
  if (leaseState === 'claiming') reasons.push('claiming');
  if (leaseState === 'idle') reasons.push('idle');
  if (leaseState === 'released') reasons.push('released');
  return { readOnly: reasons.length > 0, statusBlocked, reasons };
}

/** Stable per-tab client session id used to distinguish our own sibling tabs in lease protocols. */
export function getTabSessionId(): string {
  const key = 'mp_label_tab_id';
  try {
    let id = window.sessionStorage.getItem(key);
    if (!id) {
      id =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}
