import type { DatasetItem } from '../../../../api/types';
import type { LeasePhase } from '../types';
import { isStatusBlocked } from './leaseMachine';
export { getItemLeaseState, getTabSessionId } from '../../labelHelpers';

/** Whether the current user is permitted to unlock and re-edit an already-approved item. */
export function canEditApprovedItem(
  item: DatasetItem | undefined,
  meLogin: string,
  canReview: boolean,
): boolean {
  if (!item || item.status !== 'approved') return false;
  if (canReview) return true;
  const author = (item.annotation_author || '').trim().toLowerCase();
  const login = (meLogin || '').trim().toLowerCase();
  return Boolean(author && login && author === login);
}

/**
 * Whether draft writes must be blocked for the active item. Includes `leaseInvalid` (404 deleted
 * item) and `needsRevalidation` so dirty drafts never deadlock navigation in a failing save loop.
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

export function getAnnotationReadOnlyInfo({
  status,
  lockedByOther,
  retainedReadOnly,
  leaseState,
  approvedEditable = false,
}: {
  status: string | undefined;
  lockedByOther: boolean;
  retainedReadOnly: boolean;
  leaseState: LeasePhase;
  approvedEditable?: boolean;
}): AnnotationReadOnlyInfo {
  const statusBlocked = isStatusBlocked(status) && !(status === 'approved' && approvedEditable);
  const reasons: AnnotationReadOnlyReason[] = [];
  if (lockedByOther) reasons.push('lockedByOther');
  if (status === 'approved' && !approvedEditable) reasons.push('status');
  if (retainedReadOnly) reasons.push('retained');
  if (leaseState === 'claiming' || leaseState === 'verifying') reasons.push('claiming');
  if (leaseState === 'idle') reasons.push('idle');
  if (leaseState === 'released') reasons.push('released');
  return { readOnly: reasons.length > 0, statusBlocked, reasons };
}

export interface ReviewReadinessInfo {
  canReviewItem: boolean;
  blocked: boolean;
}

/**
 * Single source of truth for whether an `in_review` item can be approved/rejected right now.
 * Respects `hasReviewPermission` (`me.permissions.annotation_review`).
 */
export function getReviewReadiness({
  hasReviewPermission,
  status,
  canvasReady,
  lockedByOther,
  retainedReadOnly,
  leaseState,
  needsRevalidation,
  leaseInvalid = false,
}: {
  hasReviewPermission: boolean;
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
    !hasReviewPermission ||
    lockedByOther ||
    retainedReadOnly ||
    leaseState === 'claiming' ||
    leaseState === 'verifying' ||
    !leaseReady ||
    needsRevalidation ||
    leaseInvalid;
  return { canReviewItem: isInReview && canvasReady && !blocked, blocked };
}
