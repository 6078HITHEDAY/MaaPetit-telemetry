export interface ReviewAdvanceInput {
  statusFilter: string;
  intent: 'review' | 'approve';
  serverStatus: string;
  activeStatus?: string;
}

export interface ReviewAdvanceAction {
  filter: string;
  switchFilter?: string;
  errorMessage?: string;
  options?: { fallbackOnEmpty?: boolean };
}

/**
 * Pure queue-continuation decision shared by verify-and-next and conflict resolution.
 *
 * - Approving an in_review item (or approving when the server item became in_review) continues
 *   inside the in_review queue, mirroring the verify flow.
 * - Approving any other item claims the next available item with the empty/default queue so both
 *   default and filtered views continue.
 * - Review-intent conflicts keep the legacy behavior: advance only inside a non-in_review filter.
 */
export function computeReviewAdvance({
  statusFilter,
  intent,
  serverStatus,
  activeStatus,
}: ReviewAdvanceInput): ReviewAdvanceAction | null {
  if (intent === 'approve') {
    if (serverStatus === 'in_review' || activeStatus === 'in_review') {
      return {
        filter: 'in_review',
        switchFilter: statusFilter === 'in_review' ? undefined : 'in_review',
        errorMessage: '加载审核列表失败',
        options: { fallbackOnEmpty: true },
      };
    }
    return {
      filter: '',
      errorMessage: '加载图片列表失败',
      options: { fallbackOnEmpty: true },
    };
  }
  if (statusFilter && statusFilter !== 'in_review') {
    return { filter: statusFilter };
  }
  return null;
}
