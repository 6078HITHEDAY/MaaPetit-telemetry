import { useCallback, useEffect, useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../../../api/client';
import type { DatasetItemsResponse } from '../../../../api/client';
import type { DatasetClassSpec, DatasetItem } from '../../../../api/types';
import type { ListScope } from '../types';
import { PAGE_SIZE } from '../workbenchUtils';

export function workbenchItemsQueryKey(
  datasetId: string,
  statusFilter: string,
  listScope: ListScope,
  pageOffset: number,
) {
  return ['dataset-items', datasetId, statusFilter, listScope, pageOffset] as const;
}

/**
 * Workbench dataset list query, pagination/filter, page-backed item lookup, cache patching and
 * class label lookup. Keeps `placeholderData: keepPreviousData` so page/filter transitions never
 * flash `dataset.task_type === undefined` and risk submitting empty annotations.
 */
export function useWorkbenchDataset({
  datasetId,
  statusFilter,
  listScope,
  clientSessionId,
  pageOffset,
  setPageOffset,
  selectedId,
  qc,
}: {
  datasetId: string;
  statusFilter: string;
  listScope: ListScope;
  clientSessionId: string;
  pageOffset: number;
  setPageOffset: (offset: number) => void;
  selectedId: number | null;
  qc: QueryClient;
}) {
  const queryKey = useMemo(
    () => workbenchItemsQueryKey(datasetId, statusFilter, listScope, pageOffset),
    [datasetId, statusFilter, listScope, pageOffset],
  );

  const itemsQ = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      api.datasetItems({
        datasetId,
        status: statusFilter,
        availableOnly: listScope === 'available',
        mine: listScope === 'mine',
        sort: listScope === 'mine' ? 'recent' : 'id',
        clientSessionId: listScope === 'available' ? clientSessionId : '',
        offset: pageOffset,
        limit: PAGE_SIZE,
        signal,
      }),
    enabled: Boolean(datasetId),
    placeholderData: keepPreviousData,
    refetchInterval: 6000,
    refetchIntervalInBackground: false,
  });

  const dataset = itemsQ.data?.dataset;
  const items = itemsQ.data?.items || [];
  const isSeg = dataset?.task_type === 'seg';
  const totalMatched = itemsQ.data?.total_matched ?? 0;
  const hasItemsPage = Boolean(itemsQ.data);
  const isPlaceholderData = itemsQ.isPlaceholderData;

  const currentIdx = useMemo(() => items.findIndex((i) => i.id === selectedId), [items, selectedId]);
  const pageActiveItem: DatasetItem | undefined = currentIdx >= 0 ? items[currentIdx] : undefined;

  // A page can shrink (items deleted / triaged elsewhere) while it is open.
  useEffect(() => {
    if (!hasItemsPage || isPlaceholderData || pageOffset === 0) return;
    if (items.length === 0 && totalMatched > 0) {
      setPageOffset(Math.max(0, Math.floor((totalMatched - 1) / PAGE_SIZE) * PAGE_SIZE));
    }
  }, [hasItemsPage, isPlaceholderData, items.length, pageOffset, setPageOffset, totalMatched]);

  const patchItemInCache = useCallback(
    (item: DatasetItem) => {
      qc.setQueryData<DatasetItemsResponse>(queryKey, (old) =>
        old
          ? {
              ...old,
              items: (old.items || []).map((it) => (it.id === item.id ? item : it)),
            }
          : old,
      );
    },
    [qc, queryKey],
  );

  const patchClassesInCache = useCallback(
    (classes: DatasetClassSpec[], classesVersion?: number) => {
      qc.setQueryData<DatasetItemsResponse>(queryKey, (old) =>
        old
          ? {
              ...old,
              dataset: {
                ...old.dataset,
                classes,
                ...(classesVersion !== undefined ? { classes_version: classesVersion } : {}),
              },
            }
          : old,
      );
    },
    [qc, queryKey],
  );

  const clsLabelOf = useCallback(
    (id: number) => {
      const c = dataset?.classes.find((x) => x.id === id);
      return c?.label || c?.name || `类别 ${id}`;
    },
    [dataset],
  );

  return {
    dataset,
    items,
    isSeg,
    totalMatched,
    hasItemsPage,
    isPlaceholderData,
    currentIdx,
    pageActiveItem,
    patchItemInCache,
    patchClassesInCache,
    clsLabelOf,
  };
}

export type WorkbenchDataset = ReturnType<typeof useWorkbenchDataset>;
