import { useCallback } from 'react';
import type { WorkbenchLease } from '../session';
import type { SaveDraftDetachedOptions } from '../types';
import type { DraftRuntime } from './runtime';

export interface DetachedFlushDeps {
  runtime: Pick<
    DraftRuntime,
    'latestSaveRef' | 'loadedItemRef' | 'strokeActiveRef' | 'unloadKeepaliveSentRef'
  >;
  session: Pick<WorkbenchLease, 'releaseKeepalive' | 'isLeaseHeldFor'>;
  saveDraftDetached: (opts: SaveDraftDetachedOptions, expectedItemId?: number) => boolean;
}

/** Tab lifecycle flush helpers (hide / unload keepalive / route leave) extracted from `useAutosave`. */
export function useDetachedFlush({ runtime, session, saveDraftDetached }: DetachedFlushDeps) {
  const { latestSaveRef, loadedItemRef, strokeActiveRef, unloadKeepaliveSentRef } = runtime;
  const { releaseKeepalive, isLeaseHeldFor } = session;

  // Tab hidden: background-save and keep the lease + version in sync. Prefer keepalive so a later
  // unload cannot kill the request; failures still surface (queued until the tab is visible again).
  const snapshotMatchesLoaded = useCallback(
    (s: { itemId: number | null }) => {
      if (!s.itemId) return false;
      const loaded = loadedItemRef.current;
      return !loaded || loaded.id === s.itemId;
    },
    [loadedItemRef],
  );

  const flushOnHide = useCallback(() => {
    if (strokeActiveRef.current) return;
    // Prefer a keepalive request so a subsequent unload cannot kill it mid-flight; saveDraftDetached
    // falls back to a regular fetch when the body exceeds the 64KiB keepalive limit.
    if (saveDraftDetached({ keepalive: true, keepLock: true, fallbackOnTooLarge: true })) return;
    const s = latestSaveRef.current;
    // Nothing dirty to push — release the lease so other tabs can pick the item up. A dirty draft
    // that could not be flushed (auto-save off, or the detached save is still in flight) keeps the
    // lease: releasing it here would hand the item to another tab while our edits are unsaved.
    if (
      s.itemId &&
      snapshotMatchesLoaded(s) &&
      !s.lockedByOther &&
      isLeaseHeldFor(s.itemId) &&
      !s.isDirty
    ) {
      releaseKeepalive(s.itemId, s.clientSessionId);
    }
  }, [
    releaseKeepalive,
    saveDraftDetached,
    latestSaveRef,
    snapshotMatchesLoaded,
    isLeaseHeldFor,
    strokeActiveRef,
  ]);

  // Page unload / component teardown: fire-and-forget, must survive the document.
  const flushKeepalive = useCallback(
    (opts: { onlyIfUnacked?: boolean } = {}) => {
      if (strokeActiveRef.current) return;
      if (opts.onlyIfUnacked && unloadKeepaliveSentRef.current) return;
      const markSent = () => {
        if (!opts.onlyIfUnacked) return;
        // pagehide and beforeunload both fire for one unload; remember we already flushed so the
        // second event does not send a duplicate keepalive with the same base_version.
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
      // Never release the lease while a dirty draft could not be flushed; another tab could take
      // the item and overwrite those unsaved edits.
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
    [
      latestSaveRef,
      releaseKeepalive,
      saveDraftDetached,
      snapshotMatchesLoaded,
      unloadKeepaliveSentRef,
      isLeaseHeldFor,
      strokeActiveRef,
    ],
  );

  // Route leave / unmount: flush only the captured item. A regular fetch is both unlimited and
  // reliable — the draft must not be silently dropped just because a polygon set is bigger than
  // 64KiB. The captured item/dataset/epoch guard guarantees a stale cleanup never saves or releases
  // a newly activated item.
  const flushOnLeaveFor = useCallback(
    (expectedItemId: number, expectedDatasetId: string) => {
      if (strokeActiveRef.current) return;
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
    [
      latestSaveRef,
      releaseKeepalive,
      saveDraftDetached,
      snapshotMatchesLoaded,
      isLeaseHeldFor,
      strokeActiveRef,
    ],
  );

  const flushOnLeave = useCallback(() => {
    const s = latestSaveRef.current;
    if (!s.itemId) return;
    flushOnLeaveFor(s.itemId, s.datasetId);
  }, [flushOnLeaveFor, latestSaveRef]);

  return {
    snapshotMatchesLoaded,
    flushOnHide,
    flushKeepalive,
    flushOnLeaveFor,
    flushOnLeave,
  };
}
