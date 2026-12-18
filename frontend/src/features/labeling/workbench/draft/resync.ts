import { useCallback } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError, api } from '../../../../api/client';
import type { DatasetItem } from '../../../../api/types';
import { isItemLocked, isNotFound, lockConflictData } from '../../../../api/errors';
import type { WorkbenchLease } from '../session';
import type { DraftRuntime } from './runtime';

export interface ResyncActiveItemDeps {
  runtime: Pick<DraftRuntime, 'latestSaveRef' | 'activationEpochRef'>;
  session: Pick<
    WorkbenchLease,
    | 'adoptLease'
    | 'clearLease'
    | 'isIntentionallyReleased'
    | 'isLeaseHeldFor'
    | 'isMounted'
    | 'leaseInvalid'
    | 'markLeaseInvalid'
    | 'markLockedByOther'
  >;
  meLogin: string;
  qc: QueryClient;
  notify: (msg: string) => void;
  isCurrentDraftItem: (
    itemId: number,
    ctx?: { datasetId?: string; clientSessionId?: string; epoch?: number },
  ) => boolean;
}

/**
 * Coming back to a visible tab: re-read the item so the version + lease state match the server
 * after whatever happened while it was in the background. Extracted from `useAutosave` so it can
 * be relocated alongside session lease flows once that module exposes a shared entry point.
 */
export function useResyncActiveItem({
  runtime,
  session,
  meLogin,
  qc,
  notify,
  isCurrentDraftItem,
}: ResyncActiveItemDeps): () => Promise<void> {
  const { latestSaveRef, activationEpochRef } = runtime;
  const {
    adoptLease,
    clearLease,
    isIntentionallyReleased,
    isLeaseHeldFor,
    isMounted,
    leaseInvalid,
    markLeaseInvalid,
    markLockedByOther,
  } = session;

  return useCallback(async () => {
    const s = latestSaveRef.current;
    const itemId = s.itemId;
    if (!itemId) return;
    const sid = s.clientSessionId;
    const ctx = { datasetId: s.datasetId, clientSessionId: sid, epoch: activationEpochRef.current };
    await qc.invalidateQueries({ queryKey: ['dataset-items', s.datasetId] });
    if (!isMounted() || !isCurrentDraftItem(itemId, ctx)) return;

    // Re-read the freshest cached item: after invalidateQueries the refetched payload is already
    // in the cache, even if `latestSaveRef` has not re-rendered yet.
    let cachedItem: DatasetItem | undefined;
    for (const [, data] of qc.getQueriesData<{
      items?: DatasetItem[];
    }>({ queryKey: ['dataset-items', s.datasetId], type: 'active' })) {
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
      Boolean(lockOwner && (lockOwner !== meLogin || (lockSid && lockSid !== sid)));

    // Never re-lock an item that is awaiting review, already approved, deliberately released
    // (submit/reject/rollback), currently owned by someone else, or already being revalidated by
    // the lease controller (two concurrent claimItem POSTs would race each other).
    const mayClaim =
      !lockedByOtherNow &&
      !leaseInvalid &&
      !latestSaveRef.current.needsRevalidation &&
      status !== 'in_review' &&
      status !== 'approved' &&
      !isIntentionallyReleased(itemId);
    if (!mayClaim) return;

    const res = await api.claimItem({ itemId, clientSessionId: sid }).catch((err) => {
      if (!isMounted() || !isCurrentDraftItem(itemId, ctx)) return null;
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
      // 500/network (or unexpected 409): clear stale lease state instead of silently
      // swallowing the failure, and tell the user so they can retry.
      clearLease(itemId);
      notify(
        err instanceof ApiError && err.message
          ? `恢复编辑锁失败：${err.message}`
          : '恢复编辑锁失败，请检查网络后重试',
      );
      return null;
    });
    if (!res) return;
    // The component can unmount or the user can switch images while the claim is in flight.
    // Drop the stale result; release the just-granted lease instead of stranding it for 180s.
    if (!isMounted() || !isCurrentDraftItem(itemId, ctx)) {
      // If we switched away and back to the same item, a newer claim may already own the lease;
      // do not release that lease out from under the current activation.
      if (!isMounted() || !isLeaseHeldFor(itemId)) {
        void api.releaseItem({ itemId, clientSessionId: sid }).catch(() => {});
      }
      return;
    }
    if (
      isIntentionallyReleased(itemId) ||
      res.item?.status === 'in_review' ||
      res.item?.status === 'approved' ||
      latestSaveRef.current.status === 'in_review' ||
      latestSaveRef.current.status === 'approved'
    ) {
      void api.releaseItem({ itemId, clientSessionId: sid }).catch(() => {});
      return;
    }
    adoptLease(itemId, res.item);
  }, [
    activationEpochRef,
    adoptLease,
    clearLease,
    isCurrentDraftItem,
    isIntentionallyReleased,
    isLeaseHeldFor,
    isMounted,
    latestSaveRef,
    leaseInvalid,
    markLeaseInvalid,
    markLockedByOther,
    meLogin,
    notify,
    qc,
  ]);
}
