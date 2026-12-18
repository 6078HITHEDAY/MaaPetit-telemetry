import { useCallback } from 'react';
import type { WorkbenchLease } from '../session/useWorkbenchLease';
import type { SaveDraftDetachedOptions } from '../types';
import type { DraftRuntime } from './useDraftRuntime';

/** Tab lifecycle flush helpers (tab hide, unload keepalive, route leave). */
export function useDetachedFlush({
  runtime,
  session,
  saveDraftDetached,
}: {
  runtime: Pick<DraftRuntime, 'latestSaveRef' | 'loadedItemRef' | 'unloadKeepaliveSentRef'>;
  session: Pick<WorkbenchLease, 'releaseKeepalive' | 'isLeaseHeldFor'>;
  saveDraftDetached: (opts: SaveDraftDetachedOptions, expectedItemId?: number) => boolean;
}) {
  const { latestSaveRef, loadedItemRef, unloadKeepaliveSentRef } = runtime;
  const { releaseKeepalive, isLeaseHeldFor } = session;

  const snapshotMatchesLoaded = useCallback(
    (s: { itemId: number | null }) => {
      if (!s.itemId) return false;
      const loaded = loadedItemRef.current;
      return !loaded || loaded.id === s.itemId;
    },
    [loadedItemRef],
  );

  const flushOnHide = useCallback(() => {
    if (saveDraftDetached({ keepalive: true, keepLock: true, fallbackOnTooLarge: true })) return;
    const s = latestSaveRef.current;
    if (
      s.itemId &&
      snapshotMatchesLoaded(s) &&
      !s.lockedByOther &&
      isLeaseHeldFor(s.itemId) &&
      !s.isDirty
    ) {
      releaseKeepalive(s.itemId, s.clientSessionId);
    }
  }, [isLeaseHeldFor, latestSaveRef, releaseKeepalive, saveDraftDetached, snapshotMatchesLoaded]);

  const flushKeepalive = useCallback(
    (opts: { onlyIfUnacked?: boolean } = {}) => {
      if (opts.onlyIfUnacked && unloadKeepaliveSentRef.current) return;
      const markSent = () => {
        if (!opts.onlyIfUnacked) return;
        unloadKeepaliveSentRef.current = true;
        window.setTimeout(() => {
          unloadKeepaliveSentRef.current = false;
        }, 1500);
      };
      if (
        saveDraftDetached({
          keepalive: true,
          keepLock: false,
          onlyIfUnacked: opts.onlyIfUnacked,
          unloading: true,
          silentOnError: true,
        })
      ) {
        markSent();
        return;
      }
      const s = latestSaveRef.current;
      if (
        s.itemId &&
        snapshotMatchesLoaded(s) &&
        !s.lockedByOther &&
        !s.isDirty &&
        isLeaseHeldFor(s.itemId)
      ) {
        markSent();
        releaseKeepalive(s.itemId, s.clientSessionId);
      }
    },
    [isLeaseHeldFor, latestSaveRef, releaseKeepalive, saveDraftDetached, snapshotMatchesLoaded, unloadKeepaliveSentRef],
  );

  const flushOnLeaveFor = useCallback(
    (expectedItemId: number, expectedDatasetId: string) => {
      const snap = latestSaveRef.current;
      if (snap.itemId !== expectedItemId || snap.datasetId !== expectedDatasetId) return;
      if (saveDraftDetached({ keepalive: false, keepLock: false }, expectedItemId)) return;
      const s = latestSaveRef.current;
      if (
        s.itemId === expectedItemId &&
        snapshotMatchesLoaded(s) &&
        !s.lockedByOther &&
        !s.isDirty &&
        isLeaseHeldFor(expectedItemId)
      ) {
        releaseKeepalive(expectedItemId, s.clientSessionId);
      }
    },
    [isLeaseHeldFor, latestSaveRef, releaseKeepalive, saveDraftDetached, snapshotMatchesLoaded],
  );

  return {
    flushOnHide,
    flushKeepalive,
    flushOnLeaveFor,
  };
}
