import { useCallback } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { NavigateFunction } from 'react-router-dom';
import { api } from '../../../../api/client';
import { isItemLocked, lockConflictData } from '../../../../api/errors';
import type { DatasetItem } from '../../../../api/types';
import type { SubmitErrorHandler } from '../draft/errorRouting';
import type { AnnotationMutations } from '../draft/useAnnotationMutations';
import type { DraftRuntime } from '../draft/useDraftRuntime';
import type { WorkbenchLease } from '../session/useWorkbenchLease';
import type { WorkbenchState } from '../session/useWorkbenchState';

/**
 * Header-level actions: leave workbench, same-tab takeover, force takeover, submit review,
 * and mark needs changes.
 * - `takeoverSameTab` & `forceTakeover` verify the active item has not changed across `await`
 *   and release any stale lock if the user switched items in flight.
 * - `markNeedsChanges` routes 409 errors with `'reject'` intent (never `'review'`).
 */
export function useWorkbenchHeaderActions({
  state,
  runtime,
  session,
  activeItem,
  datasetId,
  clientSessionId,
  isDirty,
  autoSave,
  readOnly,
  saveBlocked,
  canReviewItem,
  navigate,
  qc,
  submitMut,
  reviewMut,
  releaseMut,
  handleSubmitError,
  saveDraftNow,
  advanceAfterComplete,
  cancelActiveDrag,
  notify,
}: {
  state: WorkbenchState;
  runtime: DraftRuntime;
  session: WorkbenchLease;
  activeItem: DatasetItem | undefined;
  datasetId: string;
  clientSessionId: string;
  isDirty: boolean;
  autoSave: boolean;
  readOnly: boolean;
  saveBlocked: boolean;
  canReviewItem: boolean;
  navigate: NavigateFunction;
  qc: QueryClient;
  submitMut: AnnotationMutations['submitMut'];
  reviewMut: AnnotationMutations['reviewMut'];
  releaseMut: AnnotationMutations['releaseMut'];
  handleSubmitError: SubmitErrorHandler;
  saveDraftNow: (keepLock?: boolean, preserveRetained?: boolean) => Promise<boolean>;
  advanceAfterComplete: (completedId: number) => Promise<void>;
  cancelActiveDrag: () => boolean;
  notify: (msg: string) => void;
}) {
  const {
    adoptLease,
    clearLease,
    isActiveItem,
    isLeaseHeldFor,
    isMounted,
    markLockedByOther,
    patchItem,
    releaseCurrentIfClean,
  } = session;

  const leaveTo = useCallback(
    async (path: string) => {
      cancelActiveDrag();
      if (isDirty && activeItem) {
        if (saveBlocked) {
          state.setPendingSwitchId(null);
          state.setPendingDiscardAction(() => async () => {
            await releaseCurrentIfClean(activeItem.id);
            navigate(path);
          });
          return;
        }
        if (!autoSave) {
          state.setPendingSwitchId(null);
          state.setPendingDiscardAction(() => async () => {
            await releaseCurrentIfClean(activeItem.id);
            navigate(path);
          });
          return;
        }
        const ok = await saveDraftNow(false, false);
        if (!ok) return;
        navigate(path);
        return;
      }
      if (activeItem) await releaseCurrentIfClean(activeItem.id);
      navigate(path);
    },
    [activeItem, autoSave, cancelActiveDrag, isDirty, navigate, releaseCurrentIfClean, saveBlocked, saveDraftNow, state],
  );

  const takeoverSameTab = useCallback(async () => {
    if (!activeItem || activeItem.status === 'approved') return;
    const targetId = activeItem.id;
    try {
      const res = await api.claimItem({
        itemId: targetId,
        clientSessionId,
        takeoverOwn: true,
      });
      if (!isMounted() || !isActiveItem(targetId)) {
        if (!isMounted() || !isLeaseHeldFor(targetId)) {
          void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        }
        return;
      }
      if (res.item?.status === 'approved') {
        patchItem(res.item);
        void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        notify('样本已通过审核（只读），无法接管编辑');
        return;
      }
      adoptLease(targetId, res.item, { version: !isDirty ? 'set' : null });
      qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      notify('已在当前标签页接管编辑权');
    } catch {
      if (isMounted() && isActiveItem(targetId)) notify('接管失败');
    }
  }, [
    activeItem,
    adoptLease,
    clientSessionId,
    datasetId,
    isActiveItem,
    isDirty,
    isLeaseHeldFor,
    isMounted,
    notify,
    patchItem,
    qc,
  ]);

  const forceTakeover = useCallback(async () => {
    if (!activeItem || activeItem.status === 'approved') return;
    const targetId = activeItem.id;
    try {
      await releaseMut.mutateAsync({ id: targetId, force: true });
    } catch (err) {
      if (isMounted() && isActiveItem(targetId)) {
        notify(err instanceof Error && err.message ? `强制接管失败：${err.message}` : '强制接管失败');
      }
      return;
    }
    if (!isMounted() || !isActiveItem(targetId)) return;

    let res: Awaited<ReturnType<typeof api.claimItem>> | null = null;
    try {
      res = await api.claimItem({ itemId: targetId, clientSessionId });
    } catch (err) {
      if (!isMounted() || !isActiveItem(targetId)) return;
      clearLease(targetId);
      if (isItemLocked(err)) {
        const lock = lockConflictData(err);
        if (lock) markLockedByOther(lock, targetId);
      }
      notify(err instanceof Error && err.message ? `强制接管失败：${err.message}` : '强制接管失败');
      return;
    }

    if (!isMounted() || !isActiveItem(targetId)) {
      if (!isMounted() || !isLeaseHeldFor(targetId)) {
        void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
      }
      return;
    }
    if (res.item?.status === 'approved') {
      patchItem(res.item);
      void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
      notify('样本已通过审核（只读），无法接管编辑');
      return;
    }
    adoptLease(targetId, res.item, { version: !isDirty ? 'set' : null });
    qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
    notify('已强制接管编辑权');
  }, [
    activeItem,
    adoptLease,
    clearLease,
    clientSessionId,
    datasetId,
    isActiveItem,
    isDirty,
    isLeaseHeldFor,
    isMounted,
    markLockedByOther,
    notify,
    patchItem,
    qc,
    releaseMut,
  ]);

  const submitForReview = useCallback(async () => {
    cancelActiveDrag();
    if (!activeItem || readOnly || submitMut.isPending) return;
    if (activeItem.status === 'in_review' || activeItem.status === 'approved') return;
    const filter = state.statusFilter;
    const leavingFilter = Boolean(filter && filter !== 'in_review');
    try {
      const res = await submitMut.mutateAsync({
        itemId: activeItem.id,
        asDraft: false,
        autoApprove: false,
        keepLock: false,
        preserveRetained: leavingFilter,
        seq: runtime.editSeqRef.current,
      });
      notify('已提交审核');
      const nextStatus = res.item?.status ?? 'in_review';
      if (filter && filter !== nextStatus) {
        await advanceAfterComplete(activeItem.id);
      }
    } catch (err) {
      if (!handleSubmitError(err, 'review', activeItem.id)) notify('提交审核失败');
    }
  }, [
    activeItem,
    advanceAfterComplete,
    cancelActiveDrag,
    handleSubmitError,
    notify,
    readOnly,
    runtime.editSeqRef,
    state.statusFilter,
    submitMut,
  ]);

  const markNeedsChanges = useCallback(async () => {
    cancelActiveDrag();
    if (!activeItem || activeItem.status !== 'in_review' || !canReviewItem) return;
    if (reviewMut.isPending) return;
    const filter = state.statusFilter;
    const leavingFilter = Boolean(filter && filter !== 'rejected');
    try {
      const res = await reviewMut.mutateAsync({
        itemId: activeItem.id,
        decision: 'rejected',
        expectedStatus: activeItem.status,
        preserveRetained: leavingFilter,
      });
      notify('已标记为需修改');
      const nextStatus = res.item?.status ?? 'rejected';
      if (filter && filter !== nextStatus) {
        await advanceAfterComplete(activeItem.id);
      }
    } catch (err) {
      // Preserve `'reject'` conflict intent so a 409 never submits as review approval!
      if (!handleSubmitError(err, 'reject', activeItem.id)) notify('标记需修改失败');
    }
  }, [
    activeItem,
    advanceAfterComplete,
    canReviewItem,
    cancelActiveDrag,
    handleSubmitError,
    notify,
    reviewMut,
    state.statusFilter,
  ]);

  return {
    leaveTo,
    takeoverSameTab,
    forceTakeover,
    submitForReview,
    markNeedsChanges,
  };
}
