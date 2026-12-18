import { useCallback } from 'react';
import type { MutableRefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { DatasetItem } from '../../../../api/types';
import type { AnnotationMutations, DraftAccess } from '../draft';
import type { WorkbenchLease, WorkbenchState } from '../session';
import type { ActivateClaimed } from './claimActivation';
import type { AdvanceToNextAvailable, FallbackToCurrentList, RunNextClaim } from './queueContinuation';

export interface VerifyAndNextOptions {
  activeItem: DatasetItem | undefined;
  lockedByOther: boolean;
  canvasReady: boolean;
  isDirty: boolean;
  statusFilter: string;
  datasetId: string;
  navSeqRef: MutableRefObject<number>;
  isMounted: WorkbenchLease['isMounted'];
  clearRetainedSnapshot: WorkbenchLease['clearRetainedSnapshot'];
  setSelectedId: WorkbenchState['setSelectedId'];
  setPendingLocateId: WorkbenchState['setPendingLocateId'];
  draftAccess: DraftAccess;
  submitMut: AnnotationMutations['submitMut'];
  reviewMut: AnnotationMutations['reviewMut'];
  handleSubmitError: (err: unknown, intent: 'draft' | 'review' | 'approve') => boolean;
  notify: (msg: string) => void;
  qc: QueryClient;
  activateClaimed: ActivateClaimed;
  runNextClaim: RunNextClaim;
  fallbackToCurrentList: FallbackToCurrentList;
  advanceToNextAvailable: AdvanceToNextAvailable;
}

/** Review/approve-and-advance pipeline shared by the approve button and keyboard shortcut. */
export function useVerifyAndNext({
  activeItem,
  lockedByOther,
  canvasReady,
  isDirty,
  statusFilter,
  datasetId,
  navSeqRef,
  isMounted,
  clearRetainedSnapshot,
  setSelectedId,
  setPendingLocateId,
  draftAccess,
  submitMut,
  reviewMut,
  handleSubmitError,
  notify,
  qc,
  activateClaimed,
  runNextClaim,
  fallbackToCurrentList,
  advanceToNextAvailable,
}: VerifyAndNextOptions) {
  return useCallback(async () => {
    if (!activeItem || lockedByOther || !canvasReady || submitMut.isPending || reviewMut.isPending) return;
    const seq = ++navSeqRef.current;
    const wasInReview = activeItem.status === 'in_review';
    const reviewing = wasInReview && !isDirty;
    try {
      if (reviewing) {
        await reviewMut.mutateAsync({
          itemId: activeItem.id,
          decision: 'approved',
          preserveRetained: true,
        });
      } else {
        await submitMut.mutateAsync({
          itemId: activeItem.id,
          asDraft: false,
          autoApprove: true,
          keepLock: false,
          preserveRetained: true,
          seq: draftAccess.getEditSeq(),
        });
      }
    } catch (err) {
      if (seq === navSeqRef.current && !handleSubmitError(err, 'approve')) notify('提交失败');
      return;
    }
    if (!isMounted() || seq !== navSeqRef.current) return;
    notify('已通过审核');

    if (!wasInReview) {
      const clearRetainedActive = () => {
        clearRetainedSnapshot(activeItem.id);
        setSelectedId((prev) => (prev === activeItem.id ? null : prev));
        setPendingLocateId((prev) => (prev === activeItem.id ? null : prev));
      };
      const outcome = await runNextClaim({ excludeItemId: activeItem.id }, seq);
      if (outcome.kind === 'stale') {
        clearRetainedActive();
        return;
      }
      if (outcome.kind === 'error') {
        clearRetainedActive();
        notify(
          outcome.error instanceof Error && outcome.error.message
            ? `领取下一张失败：${outcome.error.message}`
            : '领取下一张失败',
        );
        return;
      }
      if (outcome.kind === 'empty') {
        // Claim-next is prioritized, but an empty queue must not dead-end while the visible
        // list (or next page) still has rows to review.
        const fallback = await fallbackToCurrentList(activeItem.id, seq, '加载图片列表失败');
        if (fallback === 'empty') notify('暂无空闲待标图片');
        return;
      }
      const nextItem = outcome.item;
      activateClaimed(nextItem.id, nextItem);
      await qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      return;
    }

    // Approving an in_review item always advances inside the in_review queue, regardless of
    // which status filter the (possibly retained) active item was opened under.
    await advanceToNextAvailable(
      activeItem.id,
      'in_review',
      statusFilter === 'in_review' ? undefined : 'in_review',
      '加载审核列表失败',
      { fallbackOnEmpty: true },
    );
  }, [
    activeItem,
    activateClaimed,
    advanceToNextAvailable,
    canvasReady,
    clearRetainedSnapshot,
    datasetId,
    draftAccess,
    fallbackToCurrentList,
    handleSubmitError,
    isDirty,
    isMounted,
    lockedByOther,
    navSeqRef,
    notify,
    qc,
    reviewMut,
    runNextClaim,
    setPendingLocateId,
    setSelectedId,
    statusFilter,
    submitMut,
  ]);
}
