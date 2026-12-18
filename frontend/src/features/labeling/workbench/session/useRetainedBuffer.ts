import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { DatasetItem } from '../../../../api/types';

export interface RetainedBufferOptions {
  datasetId: string;
  selectedId: number | null;
  pageActiveItem: DatasetItem | undefined;
  items: DatasetItem[];
}

export interface RetainedBuffer {
  /** Retained snapshot currently backing the selected item, if it is not on the page. */
  retainedItem: DatasetItem | undefined;
  /** Page item when present, otherwise the retained snapshot. */
  activeItem: DatasetItem | undefined;
  isRetainedActive: boolean;
  /** Item id whose off-page retained buffer is currently active (for adoptLease targeting). */
  retainedActiveIdRef: { current: number | null };
  patchRetainedItem: (item: DatasetItem) => void;
  /**
   * Install a claimed off-page target as a verified temporary retained item until the destination
   * page syncs it into the page-backed buffer.
   */
  retainVerifiedItem: (item: DatasetItem) => void;
  clearRetainedSnapshotState: (itemId?: number) => void;
}

/**
 * Retained snapshot lifecycle for the Active Buffer. All retained snapshot state, the "cleared
 * while still on page" latch, and the last known page-backed snapshot live here; lease verification
 * and machine state stay in the session controller.
 */
export function useRetainedBuffer({
  datasetId,
  selectedId,
  pageActiveItem,
  items,
}: RetainedBufferOptions): RetainedBuffer {
  const [retainedSnapshot, setRetainedSnapshot] = useState<DatasetItem | null>(null);
  const clearedRetainedIdRef = useRef<number | null>(null);
  const lastKnownSelectedItemRef = useRef<DatasetItem | null>(null);
  const prevDatasetIdRef = useRef(datasetId);
  const pageIdsRef = useRef<Set<number>>(new Set());
  const retainedActiveIdRef = useRef<number | null>(null);

  // When polling drops the selected item from the current page, retain its last page-backed
  // snapshot immediately (not one render later), so activation never flickers through undefined
  // and bumps the draft activation epoch for the same item.
  const retainedItem =
    selectedId !== null && !pageActiveItem && clearedRetainedIdRef.current !== selectedId
      ? retainedSnapshot?.id === selectedId
        ? retainedSnapshot
        : lastKnownSelectedItemRef.current?.id === selectedId
          ? lastKnownSelectedItemRef.current
          : undefined
      : undefined;
  const activeItem: DatasetItem | undefined = pageActiveItem ?? retainedItem;
  const isRetainedActive = Boolean(retainedItem && !pageActiveItem);
  useLayoutEffect(() => {
    pageIdsRef.current = new Set(items.map((item) => item.id));
    retainedActiveIdRef.current = isRetainedActive ? (retainedItem?.id ?? null) : null;
  }, [items, isRetainedActive, retainedItem]);

  // Defensive reset when the route switches dataset without unmounting this hook instance.
  useEffect(() => {
    if (prevDatasetIdRef.current === datasetId) return;
    prevDatasetIdRef.current = datasetId;
    clearedRetainedIdRef.current = null;
    lastKnownSelectedItemRef.current = null;
    setRetainedSnapshot(null);
  }, [datasetId]);

  /**
   * Once the destination page arrives with the selected item, swap the temporary retained buffer
   * for the page-backed item and drop the retained snapshot.
   */
  const syncPageItem = useCallback(
    (pageItem: DatasetItem) => {
      if (clearedRetainedIdRef.current === selectedId) clearedRetainedIdRef.current = null;
      lastKnownSelectedItemRef.current = pageItem;
      setRetainedSnapshot((prev) => (prev === null ? prev : null));
    },
    [selectedId],
  );

  // Keep the selected item's last page-backed snapshot while polling removes it from the page.
  useEffect(() => {
    if (selectedId === null) {
      lastKnownSelectedItemRef.current = null;
      clearedRetainedIdRef.current = null;
      setRetainedSnapshot((prev) => (prev === null ? prev : null));
      return;
    }
    if (clearedRetainedIdRef.current !== null && clearedRetainedIdRef.current !== selectedId) {
      clearedRetainedIdRef.current = null;
    }
    if (pageActiveItem) {
      syncPageItem(pageActiveItem);
      return;
    }
    if (clearedRetainedIdRef.current === selectedId) {
      setRetainedSnapshot((prev) => (prev === null ? prev : null));
      return;
    }
    if (retainedSnapshot?.id === selectedId) return;
    const lastKnown = lastKnownSelectedItemRef.current;
    if (lastKnown?.id === selectedId) {
      setRetainedSnapshot((prev) => (prev?.id === selectedId ? prev : lastKnown));
    } else {
      setRetainedSnapshot((prev) => (prev && prev.id !== selectedId ? null : prev));
    }
  }, [pageActiveItem, retainedSnapshot, selectedId, syncPageItem]);

  const patchRetainedItem = useCallback((item: DatasetItem) => {
    setRetainedSnapshot((prev) => (prev?.id === item.id ? item : prev));
  }, []);

  const retainVerifiedItem = useCallback((item: DatasetItem) => {
    if (clearedRetainedIdRef.current === item.id) clearedRetainedIdRef.current = null;
    setRetainedSnapshot((prev) => (prev?.id === item.id && prev === item ? prev : item));
  }, []);

  const clearRetainedSnapshotState = useCallback(
    (itemId?: number) => {
      const targetId = itemId ?? selectedId;
      if (targetId !== null) {
        if (!pageIdsRef.current.has(targetId)) {
          clearedRetainedIdRef.current = targetId;
        } else if (clearedRetainedIdRef.current === targetId) {
          clearedRetainedIdRef.current = null;
        }
      }
      setRetainedSnapshot((prev) =>
        itemId === undefined || prev?.id === itemId ? null : prev,
      );
    },
    [selectedId],
  );

  return {
    retainedItem,
    activeItem,
    isRetainedActive,
    retainedActiveIdRef,
    patchRetainedItem,
    retainVerifiedItem,
    clearRetainedSnapshotState,
  };
}
