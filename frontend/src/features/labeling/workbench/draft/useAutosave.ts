import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../../../api/client';
import { isItemLocked, isNotFound, lockConflictData } from '../../../../api/errors';
import type { DatasetItem, MeResponse } from '../../../../api/types';
import type { WorkbenchLease } from '../session/useWorkbenchLease';
import { useDetachedSave } from './detachedSave';
import type { SubmitErrorHandler } from './errorRouting';
import { useDetachedFlush } from './flushSaves';
import { buildDraftBody, KEEPALIVE_BODY_LIMIT } from './saveDraft';
import { isDraftItemActive, type DraftRuntime } from './useDraftRuntime';

/**
 * Background auto-save + browser tab lifecycle:
 * - Flushes dirty drafts on tab hide (keepLock=true), page unload (keepalive), and route unmount.
 * - On tab return (`visibilitychange -> visible`), re-syncs and re-acquires leases — INCLUDING
 *   clean `in_review` items whose lease was released while hidden (only `approved` is excluded!).
 */
export function useAutosave({
  runtime,
  session,
  me,
  qc,
  notify,
  setIsDirty,
  handleSubmitError,
}: {
  runtime: DraftRuntime;
  session: WorkbenchLease;
  me: MeResponse;
  qc: QueryClient;
  notify: (msg: string) => void;
  setIsDirty: (dirty: boolean) => void;
  handleSubmitError: SubmitErrorHandler;
}) {
  const {
    loadedItemRef,
    latestSaveRef,
    pendingNoticeRef,
    activationEpochRef,
    unloadKeepaliveSentRef,
  } = runtime;
  const {
    adoptLease,
    clearLease,
    clearRetainedSnapshot,
    isActiveItem,
    isCurrentItem,
    isIntentionallyReleased,
    isLeaseHeldFor,
    isMounted,
    leaseInvalid,
    markLeaseHeld,
    markLeaseInvalid,
    markLockedByOther,
    patchItem,
    releaseKeepalive,
  } = session;

  const { saveDraftDetached } = useDetachedSave({
    runtime,
    session: {
      patchItem,
      clearRetainedSnapshot,
      markLeaseHeld,
      clearLease,
      isMounted,
      isActiveItem,
      isCurrentItem,
    },
    qc,
    notify,
    setIsDirty,
    handleSubmitError,
  });

  const { flushOnHide, flushKeepalive, flushOnLeaveFor } = useDetachedFlush({
    runtime,
    session: { releaseKeepalive, isLeaseHeldFor },
    saveDraftDetached,
  });

  const resyncActiveItem = useCallback(async () => {
    const s = latestSaveRef.current;
    const itemId = s.itemId;
    if (!itemId) return;
    const sid = s.clientSessionId;
    const ctx = { datasetId: s.datasetId, clientSessionId: sid, epoch: activationEpochRef.current };
    const stillCurrent = () =>
      isDraftItemActive({ latestSaveRef, loadedItemRef, activationEpochRef }, { isActiveItem, isCurrentItem }, itemId, ctx);

    await qc.invalidateQueries({ queryKey: ['dataset-items', s.datasetId] });
    if (!isMounted() || !stillCurrent()) return;

    let cachedItem: DatasetItem | undefined;
    for (const [, data] of qc.getQueriesData<{ items?: DatasetItem[] }>({
      queryKey: ['dataset-items', s.datasetId],
      type: 'active',
    })) {
      const found = data?.items?.find((it) => it.id === itemId);
      if (found) {
        cachedItem = found;
        break;
      }
    }

    const status = cachedItem?.status ?? latestSaveRef.current.status;
    const lockOwner = cachedItem?.lock_owner || '';
    const lockSid = cachedItem?.lock_session_id || '';
    const lockedByOtherNow =
      latestSaveRef.current.lockedByOther ||
      Boolean(lockOwner && (lockOwner !== me.login || (lockSid && lockSid !== sid)));

    // Allow re-claiming `in_review` items after tab hide/show so reviewing is never permanently
    // bricked; only `approved`, other-locked, invalid, revalidating, or intentionally-released
    // items skip claim.
    const approvedLocked = status === 'approved' && !latestSaveRef.current.approvedEditable;
    const mayClaim =
      !lockedByOtherNow &&
      !leaseInvalid &&
      !latestSaveRef.current.needsRevalidation &&
      !approvedLocked &&
      !isIntentionallyReleased(itemId);
    if (!mayClaim) return;

    const res = await api.claimItem({ itemId, clientSessionId: sid }).catch((err) => {
      if (!isMounted() || !stillCurrent()) return null;
      if (isItemLocked(err)) {
        clearLease(itemId);
        const lock = lockConflictData(err);
        if (lock) markLockedByOther(lock, itemId);
        return null;
      }
      if (isNotFound(err)) {
        markLeaseInvalid(itemId);
        notify('恢复编辑锁失败：样本不存在或已被删除');
        return null;
      }
      clearLease(itemId);
      notify(
        err instanceof ApiError && err.message
          ? `恢复编辑锁失败：${err.message}`
          : '恢复编辑锁失败，请点击重试获取锁',
      );
      return null;
    });
    if (!res) return;

    if (!isMounted() || !stillCurrent()) {
      if (!isMounted() || !isLeaseHeldFor(itemId)) {
        void api.releaseItem({ itemId, clientSessionId: sid }).catch(() => {});
      }
      return;
    }
    const approvedLockedAfter =
      !latestSaveRef.current.approvedEditable &&
      (res.item?.status === 'approved' || latestSaveRef.current.status === 'approved');
    if (isIntentionallyReleased(itemId) || approvedLockedAfter) {
      if (res.item) patchItem(res.item);
      void api.releaseItem({ itemId, clientSessionId: sid }).catch(() => {});
      return;
    }
    adoptLease(itemId, res.item, {
      version: !latestSaveRef.current.isDirty ? 'max' : null,
      allowApprovedEdit: latestSaveRef.current.approvedEditable,
    });
  }, [
    activationEpochRef,
    adoptLease,
    clearLease,
    isActiveItem,
    isCurrentItem,
    isIntentionallyReleased,
    isLeaseHeldFor,
    isMounted,
    latestSaveRef,
    leaseInvalid,
    loadedItemRef,
    markLeaseInvalid,
    markLockedByOther,
    me.login,
    notify,
    patchItem,
    qc,
  ]);

  // Route-leave / unmount cleanup scoped to the mounted active item.
  const leaveActionsRef = useRef({
    flushOnLeaveFor,
    isLeaseHeldFor,
    releaseKeepalive,
    latestSaveRef,
  });
  useLayoutEffect(() => {
    leaveActionsRef.current = {
      flushOnLeaveFor,
      isLeaseHeldFor,
      releaseKeepalive,
      latestSaveRef,
    };
  });

  useEffect(() => {
    return () => {
      const actions = leaveActionsRef.current;
      const live = actions.latestSaveRef.current;
      if (live.itemId !== null && live.datasetId) {
        actions.flushOnLeaveFor(live.itemId, live.datasetId);
      }
    };
  }, []);

  // Browser tab hide/return & unload listeners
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
      const body = buildDraftBody(s, false);
      const unsaveable =
        s.autoSave &&
        s.isDirty &&
        (s.saveBlocked || body === null || body.length > KEEPALIVE_BODY_LIMIT);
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
    flushOnHide,
    flushKeepalive,
    resyncActiveItem,
  };
}
