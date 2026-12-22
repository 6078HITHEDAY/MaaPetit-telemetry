import { useCallback } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../../../../api/client';
import type { DatasetItem } from '../../../../api/types';
import type { WorkbenchLease } from '../session/useWorkbenchLease';
import type { SaveDraftDetachedOptions } from '../types';
import { ANNOTATION_PROTECTED_NOTICE, type SubmitErrorHandler } from './errorRouting';
import { annotationErrorNotice, buildDraftBody, KEEPALIVE_BODY_LIMIT } from './saveDraft';
import { isDraftItemActive, type DraftRuntime } from './useDraftRuntime';

function detachedConflictMessage(errorCode: string): string {
  if (errorCode === 'human_annotation_protected') return ANNOTATION_PROTECTED_NOTICE;
  if (errorCode === 'status_conflict') return '样本状态已变更，已刷新最新数据，请确认后再操作';
  if (errorCode === 'item_locked') return '编辑锁已被占用，请确认后再继续编辑';
  return '后台保存出现版本冲突，请确认后再继续编辑';
}

/**
 * Detached draft save used on tab hide, page unload, and route leave.
 * - Requires `isDirty === true` (prevents ghost keepalive POSTs after cancelling a new box).
 * - Requires valid `taskType` (`'yolo' | 'seg'`), never sending empty boxes/polygons.
 * - Preserves retained snapshot when `keepLock === true` (`flushOnHide`).
 */
export function useDetachedSave({
  runtime,
  session,
  qc,
  notify,
  setIsDirty,
  handleSubmitError,
}: {
  runtime: DraftRuntime;
  session: Pick<
    WorkbenchLease,
    'patchItem' | 'clearRetainedSnapshot' | 'markLeaseHeld' | 'clearLease' | 'isMounted' | 'isActiveItem' | 'isCurrentItem'
  >;
  qc: QueryClient;
  notify: (msg: string) => void;
  setIsDirty: (dirty: boolean) => void;
  handleSubmitError: SubmitErrorHandler;
}) {
  const {
    latestSaveRef,
    loadedItemRef,
    loadedVersionRef,
    editSeqRef,
    savedSeqRef,
    ackedSeqRef,
    baseDirtyRef,
    inFlightSaveRef,
    pendingNoticeRef,
    activationEpochRef,
  } = runtime;
  const { patchItem, clearRetainedSnapshot, markLeaseHeld, clearLease, isMounted, isActiveItem, isCurrentItem } =
    session;

  const saveDraftDetached = useCallback(
    (opts: SaveDraftDetachedOptions, expectedItemId?: number): boolean => {
      const s = latestSaveRef.current;
      if (!s.itemId || s.saveBlocked || !s.autoSave || !s.isDirty) return false;
      if (expectedItemId !== undefined && s.itemId !== expectedItemId) return false;
      const loaded = loadedItemRef.current;
      if (loaded && loaded.id !== s.itemId) return false;

      const seq = editSeqRef.current;
      const existingFlight = inFlightSaveRef.current;
      const sameFlight =
        existingFlight !== null && existingFlight.itemId === s.itemId && seq <= existingFlight.seq;
      if (sameFlight && (!opts.onlyIfUnacked || existingFlight.unloadSafe)) {
        return false;
      }

      const alreadySent = opts.onlyIfUnacked ? seq <= ackedSeqRef.current : seq <= savedSeqRef.current;
      if (alreadySent) return false;

      const effectiveKeepLock = opts.keepLock && (s.status !== 'approved' || s.approvedEditable);
      const body = buildDraftBody(s, effectiveKeepLock);
      if (body === null) return false;

      let useKeepalive = opts.keepalive;
      if (useKeepalive && body.length > KEEPALIVE_BODY_LIMIT) {
        if (!opts.fallbackOnTooLarge) return false;
        useKeepalive = false;
      }

      const itemId = s.itemId;
      const datasetId = s.datasetId;
      const ctx = {
        datasetId,
        clientSessionId: s.clientSessionId,
        epoch: activationEpochRef.current,
      };
      const isStillCurrent = () =>
        isDraftItemActive({ latestSaveRef, loadedItemRef, activationEpochRef }, { isActiveItem, isCurrentItem }, itemId, ctx);

      const flight = { itemId, seq, unloadSafe: useKeepalive };
      inFlightSaveRef.current = flight;
      savedSeqRef.current = Math.max(savedSeqRef.current, seq);
      if (!effectiveKeepLock) clearLease(itemId);

      fetch(`/api/datasets/items/${itemId}/annotations`, {
        method: 'POST',
        credentials: 'include',
        keepalive: useKeepalive,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-Requested-With': 'fetch',
        },
        body,
      })
        .then(async (res) => {
          if (!res.ok) {
            if (isStillCurrent() && savedSeqRef.current === seq) savedSeqRef.current = seq - 1;
            const silentOnError = Boolean(opts.silentOnError || opts.unloading);
            if (silentOnError || !isMounted() || !isStillCurrent()) return;
            let statusData: { error?: string; detail?: string } | null = null;
            if (res.status === 409 || res.status === 400 || res.status === 422 || res.status === 404) {
              statusData = await res.json().catch(() => null);
              if (!isStillCurrent() || !isMounted()) return;
            }
            const errorCode = String(statusData?.error || '');
            const msg =
              res.status === 409
                ? detachedConflictMessage(errorCode)
                : (statusData ? annotationErrorNotice({ status: res.status, data: statusData }) : null) ??
                  '后台自动保存失败，请手动保存 (Ctrl/Cmd+S)';
            let handled = false;
            if ((res.status === 409 || res.status === 404) && statusData) {
              handled = handleSubmitError(
                new ApiError(String(statusData.error || statusData.detail || `HTTP ${res.status}`), res.status, statusData),
                'draft',
                itemId,
              );
            }
            if (handled) {
              if (document.visibilityState !== 'visible') pendingNoticeRef.current = msg;
              return;
            }
            if (document.visibilityState === 'visible') notify(msg);
            else pendingNoticeRef.current = msg;
            return;
          }

          const data = await res.json().catch(() => null);
          if (!isStillCurrent()) return;
          ackedSeqRef.current = Math.max(ackedSeqRef.current, seq);
          const serverVersion = Number(data?.version ?? data?.item?.annotation_version ?? 0);
          if (serverVersion > 0 && loadedItemRef.current?.id === itemId) {
            loadedVersionRef.current = Math.max(loadedVersionRef.current, serverVersion);
            loadedItemRef.current = { id: itemId, ver: serverVersion };
          }
          if (editSeqRef.current <= savedSeqRef.current) {
            baseDirtyRef.current = false;
            setIsDirty(false);
          }
          const savedItem = data?.item as DatasetItem | undefined;
          if (effectiveKeepLock) {
            markLeaseHeld(itemId);
            if (savedItem) patchItem(savedItem);
          } else {
            clearRetainedSnapshot(itemId);
          }
          if (!useKeepalive) {
            qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
          }
        })
        .catch(() => {
          const stillCurrent = isStillCurrent();
          if (stillCurrent && savedSeqRef.current === seq) savedSeqRef.current = seq - 1;
          if (!stillCurrent || opts.silentOnError || opts.unloading || !isMounted()) return;
          const msg = '后台自动保存失败，请手动保存 (Ctrl/Cmd+S)';
          if (document.visibilityState === 'visible') notify(msg);
          else pendingNoticeRef.current = msg;
        })
        .finally(() => {
          if (inFlightSaveRef.current === flight) inFlightSaveRef.current = null;
        });

      return true;
    },
    [
      ackedSeqRef,
      activationEpochRef,
      baseDirtyRef,
      clearLease,
      clearRetainedSnapshot,
      editSeqRef,
      handleSubmitError,
      inFlightSaveRef,
      isActiveItem,
      isCurrentItem,
      isMounted,
      latestSaveRef,
      loadedItemRef,
      loadedVersionRef,
      markLeaseHeld,
      notify,
      patchItem,
      pendingNoticeRef,
      qc,
      savedSeqRef,
      setIsDirty,
    ],
  );

  return { saveDraftDetached };
}
