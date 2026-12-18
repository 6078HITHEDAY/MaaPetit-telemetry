import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../../../api/client';
import type { DatasetItem } from '../../../../api/types';
import type { SubmitErrorHandler } from '../draft/errorRouting';
import type { AnnotationMutations } from '../draft/useAnnotationMutations';
import type { DraftRuntime } from '../draft/useDraftRuntime';
import type { WorkbenchLease } from '../session/useWorkbenchLease';
import type { WorkbenchState } from '../session/useWorkbenchState';
import { PAGE_SIZE } from '../workbenchUtils';
import { guardDirtyDraft } from './dirtyGuard';

function useItemPageLocator({
  datasetId,
  statusFilter,
  pageOffset,
  pendingLocateId,
  hasItemsPage,
  itemsLength,
  pageIdsRef,
  totalMatchedRef,
  setPageOffset,
  setPendingLocateId,
  setSelectedId,
  setStatusFilter,
  notify,
}: {
  datasetId: string;
  statusFilter: string;
  pageOffset: number;
  pendingLocateId: number | null;
  hasItemsPage: boolean;
  itemsLength: number;
  pageIdsRef: MutableRefObject<Set<number>>;
  totalMatchedRef: MutableRefObject<number>;
  setPageOffset: (offset: number) => void;
  setPendingLocateId: (id: number | null) => void;
  setSelectedId: (id: number | null) => void;
  setStatusFilter: (status: string) => void;
  notify: (msg: string) => void;
}) {
  useEffect(() => {
    if (pendingLocateId === null || !hasItemsPage) return;
    if (pageIdsRef.current.has(pendingLocateId)) {
      setSelectedId(pendingLocateId);
      setPendingLocateId(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const locateRes = await api
        .datasetItems({ datasetId, status: statusFilter, offset: 0, limit: 1, locateItemId: pendingLocateId })
        .catch(() => null);
      if (cancelled) return;

      let targetOffset = -1;
      if (locateRes?.locate?.found && typeof locateRes.locate.offset === 'number') {
        targetOffset = Math.floor(locateRes.locate.offset / PAGE_SIZE) * PAGE_SIZE;
      } else {
        let lo = 0;
        let hi = Math.max(0, totalMatchedRef.current - 1);
        let found = -1;
        while (lo <= hi && !cancelled) {
          const mid = Math.floor((lo + hi) / 2);
          const res = await api
            .datasetItems({ datasetId, status: statusFilter, offset: mid, limit: 1 })
            .catch(() => null);
          if (cancelled) return;
          if (!res || res.items.length === 0) break;
          const probeId = res.items[0].id;
          if (probeId === pendingLocateId) {
            found = mid;
            break;
          }
          if (probeId < pendingLocateId) lo = mid + 1;
          else hi = mid - 1;
        }
        if (cancelled) return;
        targetOffset = found >= 0 ? Math.floor(found / PAGE_SIZE) * PAGE_SIZE : -1;
      }

      if (targetOffset >= 0 && targetOffset !== pageOffset) {
        setPageOffset(targetOffset);
        return;
      }
      if (targetOffset >= 0) {
        setPendingLocateId(null);
        return;
      }
      if (statusFilter) {
        setStatusFilter('');
        return;
      }
      setPendingLocateId(null);
      notify('已锁定的样本不在当前列表中，请刷新后重试');
    })();
    return () => {
      cancelled = true;
    };
  }, [
    datasetId,
    hasItemsPage,
    itemsLength,
    notify,
    pageIdsRef,
    pageOffset,
    pendingLocateId,
    setPageOffset,
    setPendingLocateId,
    setSelectedId,
    setStatusFilter,
    statusFilter,
    totalMatchedRef,
  ]);
}

export function useWorkbenchNavigation({
  state,
  runtime,
  session,
  activeItem,
  items,
  hasItemsPage,
  currentIdx,
  totalMatched,
  datasetId,
  clientSessionId,
  canReview,
  canReviewItem,
  isDirty,
  autoSave,
  saveBlocked,
  readOnly,
  canvasReady,
  submitMut,
  reviewMut,
  handleSubmitError,
  cancelActiveDrag,
  notify,
  qc,
}: {
  state: WorkbenchState;
  runtime: DraftRuntime;
  session: WorkbenchLease;
  activeItem: DatasetItem | undefined;
  items: DatasetItem[];
  hasItemsPage: boolean;
  currentIdx: number;
  totalMatched: number;
  datasetId: string;
  clientSessionId: string;
  canReview: boolean;
  canReviewItem: boolean;
  isDirty: boolean;
  autoSave: boolean;
  saveBlocked: boolean;
  readOnly: boolean;
  canvasReady: boolean;
  submitMut: AnnotationMutations['submitMut'];
  reviewMut: AnnotationMutations['reviewMut'];
  handleSubmitError: SubmitErrorHandler;
  cancelActiveDrag: () => boolean;
  notify: (msg: string) => void;
  qc: QueryClient;
}) {
  const {
    statusFilter,
    setStatusFilter,
    pageOffset,
    setPageOffset,
    selectedId,
    setSelectedId,
    pendingLocateId,
    setPendingLocateId,
    setPendingSwitchId,
    setPendingDiscardAction,
  } = state;
  const { editSeqRef } = runtime;
  const { adoptLease, clearRetainedSnapshot, releaseCurrentIfClean, releaseLeaseForSwitch } = session;

  const navSeqRef = useRef(0);
  const pendingPageSelectRef = useRef<'first' | 'last' | null>(null);
  const pageIdsRef = useRef<Set<number>>(new Set());
  const totalMatchedRef = useRef(0);

  useLayoutEffect(() => {
    pageIdsRef.current = new Set(items.map((i) => i.id));
    totalMatchedRef.current = totalMatched;
  }, [items, totalMatched]);

  useItemPageLocator({
    datasetId,
    statusFilter,
    pageOffset,
    pendingLocateId,
    hasItemsPage,
    itemsLength: items.length,
    pageIdsRef,
    totalMatchedRef,
    setPageOffset,
    setPendingLocateId,
    setSelectedId,
    setStatusFilter,
    notify,
  });

  // Apply pending page-edge selection ('first' | 'last') once the new page items arrive.
  useEffect(() => {
    if (pendingLocateId !== null) return;
    if (items.length > 0 && (selectedId === null || !items.some((i) => i.id === selectedId))) {
      const want = pendingPageSelectRef.current;
      if (want) {
        pendingPageSelectRef.current = null;
        setSelectedId(want === 'last' ? items[items.length - 1].id : items[0].id);
      }
    }
  }, [items, pendingLocateId, selectedId, setSelectedId]);

  const saveDraftNow = useCallback(
    async (keepLock = true, preserveRetained = true): Promise<boolean> => {
      cancelActiveDrag();
      if (!activeItem || saveBlocked || !canvasReady) return false;
      try {
        await submitMut.mutateAsync({
          itemId: activeItem.id,
          asDraft: true,
          autoApprove: false,
          keepLock,
          preserveRetained,
          seq: editSeqRef.current,
        });
        notify('草稿已保存');
        return true;
      } catch (err) {
        if (!handleSubmitError(err, 'draft', activeItem.id)) notify('保存草稿失败');
        return false;
      }
    },
    [activeItem, cancelActiveDrag, canvasReady, editSeqRef, handleSubmitError, notify, saveBlocked, submitMut],
  );

  const activateClaimedTarget = useCallback(
    (claimed: DatasetItem, previousId: number | null) => {
      releaseLeaseForSwitch(claimed.id, previousId);
      adoptLease(claimed.id, claimed, { version: 'set' });
      setSelectedId(claimed.id);
      if (pageIdsRef.current.has(claimed.id)) {
        setPendingLocateId(null);
      } else {
        setPendingLocateId(claimed.id);
      }
      qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
    },
    [adoptLease, datasetId, qc, releaseLeaseForSwitch, setPendingLocateId, setSelectedId],
  );

  const switchToItem = useCallback(
    async (targetId: number) => {
      cancelActiveDrag();
      if (targetId === selectedId) return;
      const mySeq = ++navSeqRef.current;
      const outcome = await guardDirtyDraft({
        isDirty,
        activeItem,
        saveBlocked,
        autoSave,
        saveDraftNow,
        notify,
        unsavedMessage: '当前有未保存修改，请先保存或放弃后再切换',
        requestSwitch: { targetId, setPendingSwitchId },
        isSeqCurrent: () => navSeqRef.current === mySeq,
      });
      if (outcome !== 'proceed') return;
      clearRetainedSnapshot(activeItem?.id);
      if (activeItem) releaseLeaseForSwitch(targetId, activeItem.id);
      setPendingLocateId(null);
      setSelectedId(targetId);
    },
    [
      activeItem,
      autoSave,
      cancelActiveDrag,
      clearRetainedSnapshot,
      isDirty,
      notify,
      releaseLeaseForSwitch,
      saveBlocked,
      saveDraftNow,
      selectedId,
      setPendingLocateId,
      setPendingSwitchId,
      setSelectedId,
    ],
  );

  const handleStatusFilterChange = useCallback(
    async (next: string) => {
      cancelActiveDrag();
      if (next === statusFilter) return;
      const mySeq = ++navSeqRef.current;
      const applyFilter = async () => {
        clearRetainedSnapshot(activeItem?.id);
        if (activeItem) await releaseCurrentIfClean(activeItem.id);
        pendingPageSelectRef.current = 'first';
        setPendingLocateId(null);
        setSelectedId(null);
        setStatusFilter(next);
        setPageOffset(0);
      };
      const outcome = await guardDirtyDraft({
        isDirty,
        activeItem,
        saveBlocked,
        autoSave,
        saveDraftNow,
        notify,
        unsavedMessage: '当前有未保存修改，请先保存后再切换筛选',
        requestDiscardConfirm: () => {
          setPendingSwitchId(null);
          setPendingDiscardAction(() => applyFilter);
        },
        isSeqCurrent: () => navSeqRef.current === mySeq,
      });
      if (outcome !== 'proceed') return;
      await applyFilter();
    },
    [
      activeItem,
      autoSave,
      cancelActiveDrag,
      clearRetainedSnapshot,
      isDirty,
      notify,
      releaseCurrentIfClean,
      saveBlocked,
      saveDraftNow,
      setPageOffset,
      setPendingDiscardAction,
      setPendingLocateId,
      setPendingSwitchId,
      setSelectedId,
      setStatusFilter,
      statusFilter,
    ],
  );

  const changePage = useCallback(
    async (nextOffset: number, select: 'first' | 'last' = 'first') => {
      cancelActiveDrag();
      if (nextOffset === pageOffset) return;
      const mySeq = ++navSeqRef.current;
      const applyPage = async () => {
        clearRetainedSnapshot(activeItem?.id);
        if (activeItem) await releaseCurrentIfClean(activeItem.id);
        pendingPageSelectRef.current = select;
        setPendingLocateId(null);
        setSelectedId(null);
        setPageOffset(nextOffset);
      };
      const outcome = await guardDirtyDraft({
        isDirty,
        activeItem,
        saveBlocked,
        autoSave,
        saveDraftNow,
        notify,
        unsavedMessage: '当前有未保存修改，请先保存后再翻页',
        requestDiscardConfirm: () => {
          setPendingSwitchId(null);
          setPendingDiscardAction(() => applyPage);
        },
        isSeqCurrent: () => navSeqRef.current === mySeq,
      });
      if (outcome !== 'proceed') return;
      await applyPage();
    },
    [
      activeItem,
      autoSave,
      cancelActiveDrag,
      clearRetainedSnapshot,
      isDirty,
      notify,
      pageOffset,
      releaseCurrentIfClean,
      saveBlocked,
      saveDraftNow,
      setPageOffset,
      setPendingDiscardAction,
      setPendingLocateId,
      setPendingSwitchId,
      setSelectedId,
    ],
  );

  const runClaimNext = useCallback(
    async (previousId: number | undefined, preferredStatus?: string) => {
      const res = await api.claimNextItem({
        datasetId,
        clientSessionId,
        excludeItemId: previousId,
        afterId: previousId,
        status: preferredStatus || undefined,
      });
      if (res.empty || !res.item) {
        notify('当前没有可领取的空闲样本');
        return false;
      }
      activateClaimedTarget(res.item, previousId ?? null);
      notify(`已领取空闲样本 ${res.item.name}`);
      return true;
    },
    [activateClaimedTarget, clientSessionId, datasetId, notify],
  );

  const claimNextAndSelect = useCallback(async () => {
    cancelActiveDrag();
    const mySeq = ++navSeqRef.current;
    const executeClaim = async () => {
      const prevId = activeItem?.id;
      try {
        await runClaimNext(prevId, statusFilter || undefined);
      } catch {
        notify('领取空闲样本失败');
      }
    };
    const outcome = await guardDirtyDraft({
      isDirty,
      activeItem,
      saveBlocked,
      autoSave,
      saveDraftNow,
      notify,
      unsavedMessage: '当前有未保存修改，请先保存后再领取下一张',
      requestDiscardConfirm: () => {
        setPendingSwitchId(null);
        setPendingDiscardAction(() => executeClaim);
      },
      isSeqCurrent: () => navSeqRef.current === mySeq,
    });
    if (outcome !== 'proceed') return;
    await executeClaim();
  }, [
    activeItem,
    autoSave,
    cancelActiveDrag,
    isDirty,
    notify,
    runClaimNext,
    saveBlocked,
    saveDraftNow,
    setPendingDiscardAction,
    setPendingSwitchId,
    statusFilter,
  ]);

  const hasPrevPage = pageOffset > 0;
  const hasNextPage = pageOffset + PAGE_SIZE < totalMatched;

  const goPrev = useCallback(() => {
    if (currentIdx > 0) {
      void switchToItem(items[currentIdx - 1].id);
    } else if (hasPrevPage) {
      void changePage(Math.max(0, pageOffset - PAGE_SIZE), 'last');
    }
  }, [changePage, currentIdx, hasPrevPage, items, pageOffset, switchToItem]);

  const goNext = useCallback(() => {
    if (currentIdx >= 0 && currentIdx < items.length - 1) {
      void switchToItem(items[currentIdx + 1].id);
    } else if (hasNextPage) {
      void changePage(pageOffset + PAGE_SIZE, 'first');
    }
  }, [changePage, currentIdx, hasNextPage, items, pageOffset, switchToItem]);

  const advanceAfterComplete = useCallback(
    async (completedId: number) => {
      const nextRes = await api
        .claimNextItem({
          datasetId,
          clientSessionId,
          excludeItemId: completedId,
          afterId: completedId,
          status: statusFilter || undefined,
        })
        .catch(() => null);
      if (nextRes && !nextRes.empty && nextRes.item) {
        activateClaimedTarget(nextRes.item, completedId);
        return;
      }
      clearRetainedSnapshot(completedId);
      if (currentIdx >= 0 && currentIdx < items.length - 1) {
        setPendingLocateId(null);
        setSelectedId(items[currentIdx + 1].id);
      } else if (hasNextPage) {
        pendingPageSelectRef.current = 'first';
        setPendingLocateId(null);
        setSelectedId(null);
        setPageOffset(pageOffset + PAGE_SIZE);
      }
    },
    [
      activateClaimedTarget,
      clearRetainedSnapshot,
      clientSessionId,
      currentIdx,
      datasetId,
      hasNextPage,
      items,
      pageOffset,
      setPageOffset,
      setPendingLocateId,
      setSelectedId,
      statusFilter,
    ],
  );

  const verifyAndNext = useCallback(async () => {
    cancelActiveDrag();
    if (!activeItem || !canvasReady || submitMut.isPending || reviewMut.isPending) return;
    if (activeItem.status === 'approved') return;

    const isCleanInReview = activeItem.status === 'in_review' && !isDirty;
    if (isCleanInReview && canReview) {
      if (!canReviewItem) return;
    } else if (readOnly) {
      return;
    }

    try {
      if (canReview) {
        if (isCleanInReview) {
          await reviewMut.mutateAsync({
            itemId: activeItem.id,
            decision: 'approved',
            expectedStatus: activeItem.status,
            preserveRetained: true,
          });
        } else {
          await submitMut.mutateAsync({
            itemId: activeItem.id,
            asDraft: false,
            autoApprove: true,
            keepLock: false,
            preserveRetained: true,
            seq: editSeqRef.current,
          });
        }
        notify('已通过审核');
      } else {
        await submitMut.mutateAsync({
          itemId: activeItem.id,
          asDraft: false,
          autoApprove: false,
          keepLock: false,
          preserveRetained: true,
          seq: editSeqRef.current,
        });
        notify('已提交复核');
      }
      await advanceAfterComplete(activeItem.id);
    } catch (err) {
      if (!handleSubmitError(err, canReview ? 'approve' : 'review', activeItem.id)) {
        notify('提交失败');
      }
    }
  }, [
    activeItem,
    advanceAfterComplete,
    canReview,
    canReviewItem,
    cancelActiveDrag,
    canvasReady,
    editSeqRef,
    handleSubmitError,
    isDirty,
    notify,
    readOnly,
    reviewMut,
    submitMut,
  ]);

  return {
    saveDraftNow,
    releaseCurrentIfClean,
    switchToItem,
    handleStatusFilterChange,
    changePage,
    claimNextAndSelect,
    goPrev,
    goNext,
    verifyAndNext,
    advanceAfterComplete,
    hasPrevPage,
    hasNextPage,
  };
}
