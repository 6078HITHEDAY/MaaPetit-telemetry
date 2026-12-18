import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { MutableRefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { DatasetItem } from '../../../../api/types';
import { PAGE_SIZE } from '../dataset';
import type { AnnotationMutations, DraftAccess } from '../draft';
import type { WorkbenchLease, WorkbenchState } from '../session';
import { locateItemPage } from './backendAdapter';
import { useClaimActivation } from './claimActivation';
import { useClaimFlights, useNextClaimRunner } from './claimPipeline';
import { guardDirtyDraft } from './dirtyGuard';
import { useNavigationCommands } from './navigationCommands';
import { useQueueContinuation } from './queueContinuation';
import { useVerifyAndNext } from './verifyFlow';

interface PendingLocateSelectionOptions {
  pendingLocateId: number | null;
  hasItemsPage: boolean;
  itemsLength: number;
  pageIdsRef: MutableRefObject<Set<number>>;
  pageOffset: number;
  statusFilter: string;
  datasetId: string;
  clientSessionId: string;
  setSelectedId: WorkbenchState['setSelectedId'];
  setPendingLocateId: WorkbenchState['setPendingLocateId'];
  setPageOffset: WorkbenchState['setPageOffset'];
  setStatusFilter: WorkbenchState['setStatusFilter'];
  notify: (msg: string) => void;
}

/**
 * Target item that must be shown but is not on the current page (a `?item=<id>` deep link past
 * page 1, or an item handed over by "claim next"). The backend `locate_item_id` contract returns
 * the target page offset in one request and the adapter relies on that metadata directly.
 *
 * While a locate is in flight, the auto-selection in the session layer holds off — otherwise it
 * would bookmark the first row of whatever page happened to be loaded.
 */
function usePendingLocateSelection({
  pendingLocateId,
  hasItemsPage,
  itemsLength,
  pageIdsRef,
  pageOffset,
  statusFilter,
  datasetId,
  clientSessionId,
  setSelectedId,
  setPendingLocateId,
  setPageOffset,
  setStatusFilter,
  notify,
}: PendingLocateSelectionOptions) {
  useEffect(() => {
    if (pendingLocateId === null || !hasItemsPage) return;
    if (pageIdsRef.current.has(pendingLocateId)) {
      setSelectedId(pendingLocateId);
      setPendingLocateId(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      let located: { found: boolean; offset: number | null };
      try {
        located = await locateItemPage({
          datasetId,
          status: statusFilter,
          clientSessionId,
          targetId: pendingLocateId,
        });
      } catch {
        located = { found: false, offset: null };
      }
      if (cancelled) return;
      if (!located.found) {
        // Not in the *filtered* list at all. `claim-next` hands over a rejected / ai_draft / pending
        // / annotating sample, so a view filtered to e.g. `approved` or `in_review` can never show
        // it: dropping the target here would leave the server lease held by an invisible item and
        // the page stuck on someone else's row. Clear the filter and let the locate run again.
        if (statusFilter) {
          setStatusFilter('');
          return;
        }
        setPendingLocateId(null);
        // A stale deep link / claim target must not stay selected — clearing it lets the initial
        // selection effect fall back to the first available item on the page.
        setSelectedId((prev) => (prev === pendingLocateId ? null : prev));
        notify('已锁定的样本不在当前列表中，请刷新后重试');
        return;
      }
      const targetOffset = located.offset;
      if (targetOffset !== null && targetOffset !== pageOffset) {
        setPageOffset(targetOffset);
        return;
      }
      // The live position is on this page even if the cached page is stale. Select the claimed
      // target now; the active query will supply its payload when the refetch completes.
      setSelectedId(pendingLocateId);
      setPendingLocateId(null);
    })();
    return () => {
      cancelled = true;
    };
    // `itemsLength` intentionally re-runs locate when a page payload arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    clientSessionId,
    datasetId,
    hasItemsPage,
    itemsLength,
    notify,
    pageOffset,
    pendingLocateId,
    pageIdsRef,
    setPageOffset,
    setPendingLocateId,
    setSelectedId,
    setStatusFilter,
    statusFilter,
  ]);
}

/** Save / image navigation / submit-review handlers, symmetric across YOLO and Seg. */
export function useWorkbenchNavigation({
  state,
  session,
  draftAccess,
  activeItem,
  items,
  currentIdx,
  totalMatched,
  hasItemsPage,
  datasetId,
  clientSessionId,
  isDirty,
  autoSave,
  lockedByOther,
  draftLockedByOther = lockedByOther,
  canvasReady,
  submitMut,
  reviewMut,
  handleSubmitError,
  saveDraftNow,
  notify,
  qc,
}: {
  state: WorkbenchState;
  session: WorkbenchLease;
  draftAccess: DraftAccess;
  activeItem: DatasetItem | undefined;
  items: DatasetItem[];
  currentIdx: number;
  totalMatched: number;
  hasItemsPage: boolean;
  datasetId: string;
  clientSessionId: string;
  isDirty: boolean;
  autoSave: boolean;
  lockedByOther: boolean;
  /** Actual other-lock; only this bypasses the dirty-draft switch guards. */
  draftLockedByOther?: boolean;
  canvasReady: boolean;
  submitMut: AnnotationMutations['submitMut'];
  reviewMut: AnnotationMutations['reviewMut'];
  handleSubmitError: (err: unknown, intent: 'draft' | 'review' | 'approve') => boolean;
  saveDraftNow: (keepLock?: boolean, preserveRetained?: boolean) => Promise<boolean>;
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
    pendingSwitchId,
    setPendingSwitchId,
    pendingDiscardAction,
    setPendingDiscardAction,
    pendingLocateId,
    setPendingLocateId,
    setIsDirty,
  } = state;
  const {
    adoptLease,
    releaseLeaseForSwitch,
    clearRetainedSnapshot,
    clearLease,
    isLeaseHeldFor,
    isMounted,
  } = session;
  const navSeqRef = useRef(0);
  const pageIdsRef = useRef<Set<number>>(new Set());
  useLayoutEffect(() => {
    pageIdsRef.current = new Set(items.map((i) => i.id));
  }, [items]);

  usePendingLocateSelection({
    pendingLocateId,
    hasItemsPage,
    itemsLength: items.length,
    pageIdsRef,
    pageOffset,
    statusFilter,
    datasetId,
    clientSessionId,
    setSelectedId,
    setPendingLocateId,
    setPageOffset,
    setStatusFilter,
    notify,
  });

  const { acquireClaim, acquireNextClaim } = useClaimFlights({ datasetId, clientSessionId });
  const runNextClaim = useNextClaimRunner({
    acquireNextClaim,
    isMounted,
    isLeaseHeldFor,
    clientSessionId,
    navSeqRef,
  });
  const { activateClaimed, claimAndActivate } = useClaimActivation({
    datasetId,
    clientSessionId,
    activeItem,
    navSeqRef,
    acquireClaim,
    isLeaseHeldFor,
    isMounted,
    adoptLease,
    releaseLeaseForSwitch,
    clearLease,
    setStatusFilter,
    setPageOffset,
    setPendingLocateId,
    setSelectedId,
    notify,
    qc,
  });

  const switchToItem = useCallback(
    async (targetId: number) => {
      if (targetId === selectedId) return;
      const seq = ++navSeqRef.current;
      const guard = await guardDirtyDraft({
        isDirty,
        activeItem,
        draftLockedByOther,
        autoSave,
        saveDraftNow,
        notify,
        unsavedMessage: '',
        requestSwitch: { targetId, setPendingSwitchId },
        isSeqCurrent: () => seq === navSeqRef.current,
      });
      if (guard !== 'proceed') return;
      const targetItem = items.find((item) => item.id === targetId);
      await claimAndActivate(targetId, seq, undefined, undefined, targetItem);
    },
    [
      activeItem,
      autoSave,
      claimAndActivate,
      draftLockedByOther,
      isDirty,
      items,
      navSeqRef,
      notify,
      saveDraftNow,
      selectedId,
      setPendingSwitchId,
    ],
  );

  const requestDiscardConfirm = useCallback(
    (action: () => void | Promise<void>) => {
      setPendingSwitchId(null);
      setPendingDiscardAction(() => action);
    },
    [setPendingDiscardAction, setPendingSwitchId],
  );

  const discardPendingSwitch = useCallback(() => {
    if (pendingSwitchId !== null) {
      setPendingSwitchId(null);
      const seq = ++navSeqRef.current;
      void claimAndActivate(pendingSwitchId, seq).then((outcome) => {
        if (outcome === 'ok') setIsDirty(false);
      });
      return;
    }
    if (pendingDiscardAction === null) return;
    setPendingDiscardAction(null);
    setIsDirty(false);
    void Promise.resolve(pendingDiscardAction()).catch(() => {});
  }, [
    claimAndActivate,
    pendingDiscardAction,
    pendingSwitchId,
    navSeqRef,
    setIsDirty,
    setPendingDiscardAction,
    setPendingSwitchId,
  ]);

  const saveAndSwitch = useCallback(async () => {
    if (pendingSwitchId === null) return;
    const targetId = pendingSwitchId;
    setPendingSwitchId(null);
    const seq = ++navSeqRef.current;
    const ok = await saveDraftNow(true, true);
    if (!ok || seq !== navSeqRef.current) return;
    await claimAndActivate(targetId, seq);
  }, [claimAndActivate, navSeqRef, pendingSwitchId, saveDraftNow, setPendingSwitchId]);

  const hasPrevPage = pageOffset > 0;
  const hasNextPage = pageOffset + items.length < totalMatched;

  const { fetchDestinationItem, fallbackToCurrentList, advanceToNextAvailable } =
    useQueueContinuation({
      datasetId,
      clientSessionId,
      statusFilter,
      items,
      pageOffset,
      hasNextPage,
      navSeqRef,
      isMounted,
      clearRetainedSnapshot,
      releaseLeaseForSwitch,
      setSelectedId,
      setPendingLocateId,
      notify,
      qc,
      claimAndActivate,
      activateClaimed,
      runNextClaim,
    });

  const { handleStatusFilterChange, changePage, claimNextAndSelect } = useNavigationCommands({
    datasetId,
    clientSessionId,
    statusFilter,
    items,
    pageOffset,
    activeItem,
    isDirty,
    autoSave,
    draftLockedByOther,
    notify,
    qc,
    navSeqRef,
    isMounted,
    releaseLeaseForSwitch,
    clearRetainedSnapshot,
    setSelectedId,
    setPendingLocateId,
    setPageOffset,
    setStatusFilter,
    requestDiscardConfirm,
    fetchDestinationItem,
    saveDraftNow,
    claimAndActivate,
    activateClaimed,
    runNextClaim,
  });

  const goPrev = useCallback(() => {
    if (currentIdx > 0) {
      void switchToItem(items[currentIdx - 1].id);
      return;
    }
    if (hasPrevPage) void changePage(Math.max(0, pageOffset - PAGE_SIZE), 'last');
  }, [changePage, currentIdx, hasPrevPage, items, pageOffset, switchToItem]);

  const goNext = useCallback(() => {
    if (currentIdx >= 0 && currentIdx < items.length - 1) {
      void switchToItem(items[currentIdx + 1].id);
      return;
    }
    if (currentIdx < 0 && items.length > 0) {
      void switchToItem(items[0].id);
      return;
    }
    if (hasNextPage) void changePage(pageOffset + PAGE_SIZE, 'first');
  }, [changePage, currentIdx, hasNextPage, items, pageOffset, switchToItem]);

  const verifyAndNext = useVerifyAndNext({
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
  });

  return {
    switchToItem,
    discardPendingSwitch,
    saveAndSwitch,
    handleStatusFilterChange,
    changePage,
    claimNextAndSelect,
    goPrev,
    goNext,
    verifyAndNext,
    advanceToNextAvailable,
    hasPrevPage,
    hasNextPage,
  };
}

export type WorkbenchNavigation = ReturnType<typeof useWorkbenchNavigation>;
