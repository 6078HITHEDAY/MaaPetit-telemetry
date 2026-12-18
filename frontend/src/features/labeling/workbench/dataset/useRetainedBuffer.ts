import { useCallback, useEffect, useState } from 'react';
import type { DatasetItem } from '../../../../api/types';

export interface RetainedBufferOptions {
  datasetId: string;
  selectedId: number | null;
  pageActiveItem: DatasetItem | undefined;
}

export interface RetainedBuffer {
  /** Retained snapshot currently backing the selected item when it is not on the current page. */
  retainedItem: DatasetItem | undefined;
  /** Page item when present, otherwise the retained snapshot. */
  activeItem: DatasetItem | undefined;
  isRetainedActive: boolean;
  patchRetainedItem: (item: DatasetItem) => void;
  /**
   * Install a claimed off-page target as a verified temporary retained item until the destination
   * page syncs it into the page-backed buffer.
   */
  retainVerifiedItem: (item: DatasetItem) => void;
  clearRetainedSnapshotState: (itemId?: number) => void;
}

/**
 * Retained snapshot lifecycle for the Active Buffer.
 *
 * Mirrors the active page-backed item in state so a poll dropping it from the current page never
 * flickers `activeItem` through `undefined` (and never reads mutable refs during render).
 *
 * Calling `clearRetainedSnapshotState(itemId)` unconditionally latches that id as cleared and
 * drops its cached snapshot (whether currently on-page or off-page), preventing resurrection when
 * the item leaves the page on a subsequent refetch.
 */
export function useRetainedBuffer({
  datasetId,
  selectedId,
  pageActiveItem,
}: RetainedBufferOptions): RetainedBuffer {
  const [snapshot, setSnapshot] = useState<DatasetItem | null>(null);
  const [clearedId, setClearedId] = useState<number | null>(null);
  const [trackedDatasetId, setTrackedDatasetId] = useState(datasetId);
  const [trackedSelectedId, setTrackedSelectedId] = useState(selectedId);

  // Reset cleanly on dataset switch or selection change without render-time ref writes.
  useEffect(() => {
    if (trackedDatasetId !== datasetId) {
      setTrackedDatasetId(datasetId);
      setClearedId(null);
      setSnapshot(null);
    }
  }, [datasetId, trackedDatasetId]);

  useEffect(() => {
    if (trackedSelectedId !== selectedId) {
      setTrackedSelectedId(selectedId);
      setClearedId((prev) => (prev !== null && prev !== selectedId ? null : prev));
      setSnapshot((prev) => (prev && prev.id !== selectedId ? null : prev));
    }
  }, [selectedId, trackedSelectedId]);

  // Keep the latest page-backed snapshot cached unless explicitly cleared for this item.
  useEffect(() => {
    if (selectedId === null) {
      setClearedId(null);
      setSnapshot((prev) => (prev === null ? prev : null));
      return;
    }
    if (pageActiveItem && clearedId !== pageActiveItem.id) {
      setSnapshot((prev) => (prev === pageActiveItem ? prev : pageActiveItem));
    }
  }, [clearedId, pageActiveItem, selectedId]);

  const retainedItem =
    selectedId !== null && !pageActiveItem && clearedId !== selectedId && snapshot?.id === selectedId
      ? snapshot
      : undefined;
  const activeItem: DatasetItem | undefined = pageActiveItem ?? retainedItem;
  const isRetainedActive = Boolean(retainedItem && !pageActiveItem);

  const patchRetainedItem = useCallback((item: DatasetItem) => {
    setSnapshot((prev) => (prev?.id === item.id ? item : prev));
  }, []);

  const retainVerifiedItem = useCallback((item: DatasetItem) => {
    setClearedId((prev) => (prev === item.id ? null : prev));
    setSnapshot((prev) => (prev === item ? prev : item));
  }, []);

  const clearRetainedSnapshotState = useCallback(
    (itemId?: number) => {
      const targetId = itemId ?? selectedId;
      if (targetId !== null) {
        setClearedId(targetId);
      }
      setSnapshot((prev) => (itemId === undefined || prev?.id === itemId ? null : prev));
    },
    [selectedId],
  );

  return {
    retainedItem,
    activeItem,
    isRetainedActive,
    patchRetainedItem,
    retainVerifiedItem,
    clearRetainedSnapshotState,
  };
}
