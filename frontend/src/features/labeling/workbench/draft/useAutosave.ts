import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { MeResponse } from '../../../../api/types';
import type { WorkbenchState } from '../session';
import type { WorkbenchLease } from '../session';
import { useDetachedSave } from './detachedSave';
import { useSubmitErrorHandler } from './errorRouting';
import { useDetachedFlush } from './flushSaves';
import { useResyncActiveItem } from './resync';
import type { DraftRuntime } from './runtime';
import { isDraftItemActive } from './runtime';
import {
  brushMaskSaveError,
  buildDraftBody as buildDraftBodyFor,
  KEEPALIVE_BODY_LIMIT,
} from './saveDraft';

/** Background auto-save + tab lifecycle: detached saves, flush on hide/unload, tab-return resync. */
export function useAutosave({
  state,
  runtime,
  session,
  me,
  qc,
  notify,
}: {
  state: Pick<WorkbenchState, 'setConflictModal' | 'setIsDirty'>;
  runtime: DraftRuntime;
  session: WorkbenchLease;
  me: MeResponse;
  qc: QueryClient;
  notify: (msg: string) => void;
}) {
  const { setConflictModal, setIsDirty } = state;
  const {
    loadedItemRef,
    latestSaveRef,
    inFlightSaveRef,
    pendingNoticeRef,
    activationEpochRef,
    unloadKeepaliveSentRef,
  } = runtime;
  const {
    clearRetainedSnapshot,
    releaseKeepalive,
    patchItem,
    clearLease,
    markLeaseInvalid,
    markLeaseHeld,
    markLockedByOther,
    leaseInvalid,
    isMounted,
    isActiveItem,
    isCurrentItem,
    isLeaseHeldFor,
    isIntentionallyReleased,
    adoptLease,
  } = session;
  const epochRef = activationEpochRef;

  // A new item activation gets a fresh epoch so an in-flight response from the same item id
  // (switch away and back) cannot be mistaken for the current activation. Also drop per-item
  // in-flight markers/notices when the active item changes (in an effect, not during render).
  const liveSnapshot = latestSaveRef.current;
  const liveItemId = liveSnapshot.itemId;
  const liveDatasetId = liveSnapshot.datasetId;
  const liveClientSessionId = liveSnapshot.clientSessionId;
  const itemKey = `${liveDatasetId}\u0000${liveItemId ?? ''}`;
  const lastItemKeyRef = useRef(itemKey);
  useEffect(() => {
    if (lastItemKeyRef.current === itemKey) return;
    lastItemKeyRef.current = itemKey;
    inFlightSaveRef.current = null;
    pendingNoticeRef.current = null;
  }, [inFlightSaveRef, itemKey, pendingNoticeRef]);

  const isCurrentDraftItem = useCallback(
    (
      itemId: number,
      ctx?: { datasetId?: string; clientSessionId?: string; epoch?: number },
    ): boolean => {
      if (ctx?.epoch !== undefined && ctx.epoch !== epochRef.current) return false;
      return isDraftItemActive(
        { latestSaveRef, loadedItemRef, activationEpochRef },
        { isActiveItem, isCurrentItem },
        itemId,
        ctx,
      );
    },
    [latestSaveRef, loadedItemRef, activationEpochRef, isActiveItem, isCurrentItem],
  );

  const handleSubmitError = useSubmitErrorHandler({
    runtime,
    session: { clearLease, markLockedByOther, patchItem },
    qc,
    notify,
    setConflictModal,
    isCurrentDraftItem,
  });

  const buildDraftBody = useCallback(
    (keepLock: boolean) => buildDraftBodyFor(latestSaveRef.current, keepLock),
    [latestSaveRef],
  );

  const { saveDraftDetached } = useDetachedSave({
    runtime,
    session: { patchItem, clearRetainedSnapshot, markLeaseHeld, clearLease, isMounted },
    qc,
    notify,
    setIsDirty,
    handleSubmitError,
    isCurrentDraftItem,
  });

  const { flushOnHide, flushKeepalive, flushOnLeaveFor, flushOnLeave } = useDetachedFlush({
    runtime,
    session: { releaseKeepalive, isLeaseHeldFor },
    saveDraftDetached,
  });

  const resyncActiveItem = useResyncActiveItem({
    runtime,
    session: {
      adoptLease,
      clearLease,
      isIntentionallyReleased,
      isLeaseHeldFor,
      isMounted,
      leaseInvalid,
      markLeaseInvalid,
      markLockedByOther,
    },
    meLogin: me.login,
    qc,
    notify,
    isCurrentDraftItem,
  });

  // Track each item's latest committed lock state so unmount/switch cleanup never reads a stale
  // closure value captured when the item was first activated (and item switches cannot overwrite
  // the captured item's entry).
  const lockedByItemRef = useRef<Map<number, boolean>>(new Map());
  useEffect(() => {
    const s = latestSaveRef.current;
    if (s.itemId !== null) lockedByItemRef.current.set(s.itemId, s.lockedByOther);
  });

  // Keep async cleanup stable without re-running (and re-flushing) whenever a callback identity
  // changes; the effect is scoped strictly to the captured item key below.
  const leaveScopeActionsRef = useRef({
    flushOnLeaveFor,
    isLeaseHeldFor,
    releaseKeepalive,
    latestSaveRef,
    epochRef,
  });
  useLayoutEffect(() => {
    leaveScopeActionsRef.current = {
      flushOnLeaveFor,
      isLeaseHeldFor,
      releaseKeepalive,
      latestSaveRef,
      epochRef,
    };
  });

  // Route leave / component unmount: the page is still alive, so use a normal fetch. Capture the
  // item active at setup time; a cleanup triggered by an item switch may only touch that captured
  // item (never the newly activated item's draft or lease).
  useEffect(() => {
    const capturedItemId = liveItemId;
    const capturedDatasetId = liveDatasetId;
    const capturedSid = liveClientSessionId;
    const capturedEpoch = epochRef.current;
    if (capturedItemId === null) return;
    return () => {
      const actions = leaveScopeActionsRef.current;
      const live = actions.latestSaveRef.current;
      const sameItem =
        live.itemId === capturedItemId &&
        live.datasetId === capturedDatasetId &&
        actions.epochRef.current === capturedEpoch;
      if (sameItem) {
        actions.flushOnLeaveFor(capturedItemId, capturedDatasetId);
      } else if (
        !(lockedByItemRef.current.get(capturedItemId) ?? false) &&
        actions.isLeaseHeldFor(capturedItemId)
      ) {
        actions.releaseKeepalive(capturedItemId, capturedSid);
      }
    };
  }, [itemKey]);

  // Flush dirty draft when hiding tab, navigating away, or closing/reloading page
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        flushOnHide();
        return;
      }
      unloadKeepaliveSentRef.current = false;
      if (pendingNoticeRef.current) {
        notify(pendingNoticeRef.current);
        pendingNoticeRef.current = null;
      }
      void resyncActiveItem();
    };
    const onPageShow = () => {
      unloadKeepaliveSentRef.current = false;
    };
    const onPageHide = () => flushKeepalive({ onlyIfUnacked: true });
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const s = latestSaveRef.current;
      if (s.lockedByOther) return;
      // A keepalive body above the browser cap, a brush/region preflight failure, or a read-only
      // status that blocks draft writes would be dropped silently — warn instead.
      const saveBlocked = s.saveBlocked ?? s.lockedByOther;
      const brushError =
        s.taskType === 'seg' ? brushMaskSaveError(s.brush_masks, { polygons: s.polygons }) : null;
      const unsaveable =
        s.autoSave &&
        s.isDirty &&
        (saveBlocked || Boolean(brushError) || buildDraftBodyFor(s, false).length > KEEPALIVE_BODY_LIMIT);
      if (s.isDirty && (!s.autoSave || unsaveable)) {
        e.preventDefault();
        e.returnValue = '';
        return;
      }
      flushKeepalive({ onlyIfUnacked: true });
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [
    flushKeepalive,
    flushOnHide,
    latestSaveRef,
    notify,
    pendingNoticeRef,
    resyncActiveItem,
    unloadKeepaliveSentRef,
  ]);

  return {
    handleSubmitError,
    releaseKeepalive,
    buildDraftBody,
    saveDraftDetached,
    flushOnHide,
    flushKeepalive,
    flushOnLeave,
    resyncActiveItem,
  };
}

export type Autosave = ReturnType<typeof useAutosave>;
