import { useCallback } from 'react';
import type { MutableRefObject } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../../../api/client';
import type { DatasetItem } from '../../../../api/types';
import { PAGE_SIZE } from '../dataset';
import type { WorkbenchLease, WorkbenchState } from '../session';
import type { ActivateClaimed, ClaimAndActivate } from './claimActivation';
import type { NextClaimOutcome, NextClaimRequest } from './claimPipeline';

export type FallbackOutcome = 'row' | 'page' | 'empty' | 'error' | 'stale';

export type RunNextClaim = (
  request: NextClaimRequest,
  seq: number,
) => Promise<NextClaimOutcome>;

export type FetchDestinationItem = (
  nextOffset: number,
  select: 'first' | 'last',
  filterOverride?: string,
) => Promise<DatasetItem | null>;

export type FallbackToCurrentList = (
  afterId: number,
  seq: number,
  errorMessage: string,
) => Promise<FallbackOutcome>;

export type AdvanceToNextAvailable = (
  afterId: number,
  filter: string,
  switchFilter?: string,
  errorMessage?: string,
  options?: { fallbackOnEmpty?: boolean },
) => Promise<void>;

export interface QueueContinuationOptions {
  datasetId: string;
  clientSessionId: string;
  statusFilter: string;
  items: DatasetItem[];
  pageOffset: number;
  hasNextPage: boolean;
  navSeqRef: MutableRefObject<number>;
  isMounted: WorkbenchLease['isMounted'];
  clearRetainedSnapshot: WorkbenchLease['clearRetainedSnapshot'];
  releaseLeaseForSwitch: WorkbenchLease['releaseLeaseForSwitch'];
  setSelectedId: WorkbenchState['setSelectedId'];
  setPendingLocateId: WorkbenchState['setPendingLocateId'];
  notify: (msg: string) => void;
  qc: QueryClient;
  claimAndActivate: ClaimAndActivate;
  activateClaimed: ActivateClaimed;
  runNextClaim: RunNextClaim;
}

/**
 * Destination fetching plus the shared queue-continuation pipeline: visible-row/next-page
 * fallback and backend `claim-next(status, after_id)` advancement.
 */
export function useQueueContinuation({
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
}: QueueContinuationOptions) {
  const fetchDestinationItem = useCallback<FetchDestinationItem>(
    async (nextOffset, select, filterOverride = statusFilter) => {
      const res = await api.datasetItems({
        datasetId,
        status: filterOverride,
        offset: nextOffset,
        limit: PAGE_SIZE,
        availableOnly: true,
        clientSessionId,
      });
      if (res.items.length === 0) return null;
      return select === 'last' ? res.items[res.items.length - 1] : res.items[0];
    },
    [clientSessionId, datasetId, statusFilter],
  );

  /**
   * Safe continuation after an approved/reviewed item leaves the queue and claim-next returns
   * nothing: select the next row of the visible list, or claim the first item of the next page
   * (like the legacy flow). Only a genuinely exhausted list clears the stale selection/snapshot.
   * The active status filter is kept because no claimed item justifies switching queues.
   */
  const fallbackToCurrentList = useCallback<FallbackToCurrentList>(
    async (afterId, seq, errorMessage) => {
      if (!isMounted() || seq !== navSeqRef.current) return 'stale';
      clearRetainedSnapshot(afterId);
      const idx = items.findIndex((i) => i.id === afterId);
      if (idx >= 0 && idx < items.length - 1) {
        const nextId = items[idx + 1].id;
        releaseLeaseForSwitch(nextId, afterId);
        setPendingLocateId((prev) => (prev === afterId ? null : prev));
        setSelectedId(nextId);
        qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
        return 'row';
      }
      if (hasNextPage) {
        const nextOffset = pageOffset + PAGE_SIZE;
        let targetItem: DatasetItem | null;
        try {
          targetItem = await fetchDestinationItem(nextOffset, 'first');
        } catch (err) {
          if (!isMounted() || seq !== navSeqRef.current) return 'stale';
          releaseLeaseForSwitch(null, afterId);
          notify(err instanceof Error && err.message ? err.message : errorMessage);
          setSelectedId((prev) => (prev === afterId ? null : prev));
          setPendingLocateId((prev) => (prev === afterId ? null : prev));
          qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
          return 'error';
        }
        if (!isMounted() || seq !== navSeqRef.current) return 'stale';
        if (targetItem !== null) {
          const outcome = await claimAndActivate(targetItem.id, seq, nextOffset, undefined, targetItem);
          if (outcome === 'ok') {
            qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
            return 'page';
          }
          if (outcome === 'stale') return 'stale';
          releaseLeaseForSwitch(null, afterId);
          setSelectedId((prev) => (prev === afterId ? null : prev));
          setPendingLocateId((prev) => (prev === afterId ? null : prev));
          qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
          return 'error';
        }
      }
      releaseLeaseForSwitch(null, afterId);
      setSelectedId((prev) => (prev === afterId ? null : prev));
      setPendingLocateId((prev) => (prev === afterId ? null : prev));
      qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      return 'empty';
    },
    [
      claimAndActivate,
      clearRetainedSnapshot,
      datasetId,
      fetchDestinationItem,
      hasNextPage,
      isMounted,
      items,
      navSeqRef,
      notify,
      pageOffset,
      qc,
      releaseLeaseForSwitch,
      setPendingLocateId,
      setSelectedId,
    ],
  );

  /**
   * Advance to the next available item after `afterId` left a queue. The backend atomically picks
   * and locks the next item with `claim-next(status, after_id)` (wrapping around); clearing the
   * selection only happens when the queue is genuinely empty. When `switchFilter` is provided the
   * destination list adopts that status filter. With `fallbackOnEmpty`, verify-and-next also
   * continues with the next visible row/page instead of dead-ending on an empty claim-next.
   */
  const advanceToNextAvailable = useCallback<AdvanceToNextAvailable>(
    async (
      afterId,
      filter,
      switchFilter,
      errorMessage = '加载图片列表失败',
      options,
    ) => {
      const seq = ++navSeqRef.current;
      const outcome = await runNextClaim(
        { excludeItemId: afterId, status: filter, afterId },
        seq,
      );
      if (outcome.kind === 'stale') return;
      if (outcome.kind === 'error') {
        notify(
          outcome.error instanceof Error && outcome.error.message
            ? outcome.error.message
            : errorMessage,
        );
        return;
      }
      if (outcome.kind === 'empty') {
        if (options?.fallbackOnEmpty) {
          const fallback = await fallbackToCurrentList(afterId, seq, errorMessage);
          if (fallback === 'empty') notify('暂无空闲待标图片');
          return;
        }
        // The queue really is empty: clear the stale selection/snapshot. Keep the current
        // filter here; switchFilter is only applied when a destination item is claimed.
        clearRetainedSnapshot(afterId);
        setSelectedId((prev) => (prev === afterId ? null : prev));
        setPendingLocateId((prev) => (prev === afterId ? null : prev));
        qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
        return;
      }
      const claimed = outcome.item;
      activateClaimed(claimed.id, claimed, {
        nextStatusFilter: typeof switchFilter === 'string' ? switchFilter : undefined,
        locate: 'target',
      });
    },
    [
      activateClaimed,
      clearRetainedSnapshot,
      datasetId,
      fallbackToCurrentList,
      navSeqRef,
      notify,
      qc,
      runNextClaim,
      setPendingLocateId,
      setSelectedId,
    ],
  );

  return { fetchDestinationItem, fallbackToCurrentList, advanceToNextAvailable };
}
