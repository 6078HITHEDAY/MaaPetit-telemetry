import { useCallback } from 'react';
import type { MutableRefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { DatasetItem } from '../../../../api/types';
import type { WorkbenchLease, WorkbenchState } from '../session';
import type { ActivateClaimed, ClaimAndActivate } from './claimActivation';
import type { RunNextClaim } from './queueContinuation';
import type { FetchDestinationItem } from './queueContinuation';
import { guardDirtyDraft } from './dirtyGuard';

export interface NavigationCommandsOptions {
  datasetId: string;
  clientSessionId: string;
  statusFilter: string;
  items: DatasetItem[];
  pageOffset: number;
  activeItem: DatasetItem | undefined;
  isDirty: boolean;
  autoSave: boolean;
  draftLockedByOther: boolean;
  notify: (msg: string) => void;
  qc: QueryClient;
  navSeqRef: MutableRefObject<number>;
  isMounted: WorkbenchLease['isMounted'];
  releaseLeaseForSwitch: WorkbenchLease['releaseLeaseForSwitch'];
  clearRetainedSnapshot: WorkbenchLease['clearRetainedSnapshot'];
  setSelectedId: WorkbenchState['setSelectedId'];
  setPendingLocateId: WorkbenchState['setPendingLocateId'];
  setPageOffset: WorkbenchState['setPageOffset'];
  setStatusFilter: WorkbenchState['setStatusFilter'];
  fetchDestinationItem: FetchDestinationItem;
  saveDraftNow: (keepLock?: boolean, preserveRetained?: boolean) => Promise<boolean>;
  claimAndActivate: ClaimAndActivate;
  activateClaimed: ActivateClaimed;
  runNextClaim: RunNextClaim;
}

/**
 * Filter, page, and claim-next commands. All three share the same dirty guard and
 * claim-target/claim-next pipelines, and keep the stale-selection cleanup consistent.
 */
export function useNavigationCommands({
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
  fetchDestinationItem,
  saveDraftNow,
  claimAndActivate,
  activateClaimed,
  runNextClaim,
}: NavigationCommandsOptions) {
  const handleStatusFilterChange = useCallback(
    async (nextFilter: string) => {
      if (nextFilter === statusFilter) return;
      const seq = ++navSeqRef.current;
      const guard = await guardDirtyDraft({
        isDirty,
        activeItem,
        draftLockedByOther,
        autoSave,
        saveDraftNow,
        notify,
        unsavedMessage: '当前有未保存修改，请先保存或放弃后再切换筛选',
        isSeqCurrent: () => seq === navSeqRef.current,
      });
      if (guard !== 'proceed') return;
      let targetItem: DatasetItem | null;
      try {
        targetItem = await fetchDestinationItem(0, 'first', nextFilter);
      } catch (err) {
        if (!isMounted() || seq !== navSeqRef.current) return;
        notify(err instanceof Error && err.message ? err.message : '加载图片列表失败');
        return;
      }
      if (!isMounted() || seq !== navSeqRef.current) return;
      if (targetItem !== null) {
        await claimAndActivate(targetItem.id, seq, 0, nextFilter, targetItem);
        return;
      }
      releaseLeaseForSwitch(null, activeItem?.id ?? null);
      clearRetainedSnapshot();
      setPendingLocateId(null);
      setSelectedId(null);
      setPageOffset(0);
      setStatusFilter(nextFilter);
    },
    [
      activeItem,
      autoSave,
      claimAndActivate,
      clearRetainedSnapshot,
      draftLockedByOther,
      fetchDestinationItem,
      isDirty,
      isMounted,
      navSeqRef,
      notify,
      releaseLeaseForSwitch,
      saveDraftNow,
      setPageOffset,
      setPendingLocateId,
      setSelectedId,
      setStatusFilter,
      statusFilter,
    ],
  );

  /** Move between pages by claiming the destination boundary item before changing pages. */
  const changePage = useCallback(
    async (nextOffset: number, select: 'first' | 'last') => {
      if (nextOffset === pageOffset || nextOffset < 0) return;
      const seq = ++navSeqRef.current;
      const guard = await guardDirtyDraft({
        isDirty,
        activeItem,
        draftLockedByOther,
        autoSave,
        saveDraftNow,
        notify,
        unsavedMessage: '当前有未保存修改，请先保存或放弃后再翻页',
        isSeqCurrent: () => seq === navSeqRef.current,
      });
      if (guard !== 'proceed') return;
      let targetItem: DatasetItem | null;
      try {
        targetItem = await fetchDestinationItem(nextOffset, select);
      } catch (err) {
        if (!isMounted() || seq !== navSeqRef.current) return;
        notify(err instanceof Error && err.message ? err.message : '加载图片列表失败');
        return;
      }
      if (!isMounted() || seq !== navSeqRef.current) return;
      if (targetItem === null) {
        notify('目标页暂无可切换的图片');
        qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
        return;
      }
      await claimAndActivate(targetItem.id, seq, nextOffset, undefined, targetItem);
    },
    [
      activeItem,
      autoSave,
      claimAndActivate,
      datasetId,
      draftLockedByOther,
      fetchDestinationItem,
      isDirty,
      isMounted,
      navSeqRef,
      notify,
      pageOffset,
      qc,
      saveDraftNow,
    ],
  );

  const claimNextAndSelect = useCallback(async () => {
    if (!datasetId) return;
    const seq = ++navSeqRef.current;
    const guard = await guardDirtyDraft({
      isDirty,
      activeItem,
      draftLockedByOther,
      autoSave,
      saveDraftNow,
      notify,
      unsavedMessage: '当前有未保存修改，请先保存或放弃后再领取下一张',
      isSeqCurrent: () => seq === navSeqRef.current,
    });
    if (guard !== 'proceed') return;
    const outcome = await runNextClaim({ excludeItemId: activeItem?.id }, seq);
    if (outcome.kind === 'stale') return;
    if (outcome.kind === 'error') {
      notify(
        outcome.error instanceof Error && outcome.error.message
          ? `领取空闲样本失败：${outcome.error.message}`
          : '领取空闲样本失败',
      );
      return;
    }
    if (outcome.kind === 'empty') {
      notify('暂无空闲待标图片');
      return;
    }
    const claimed = outcome.item;
    activateClaimed(claimed.id, claimed);
    notify(`已锁定空闲样本：${claimed.name}`);
    await qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
  }, [
    activateClaimed,
    activeItem,
    autoSave,
    datasetId,
    draftLockedByOther,
    isDirty,
    navSeqRef,
    notify,
    qc,
    runNextClaim,
    saveDraftNow,
  ]);

  return { handleStatusFilterChange, changePage, claimNextAndSelect };
}
