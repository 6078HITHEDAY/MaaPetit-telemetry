import { useCallback } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../../../../api/client';
import type { DatasetItem } from '../../../../api/types';
import type { WorkbenchLease } from '../session';
import type { SaveDraftDetachedOptions } from '../types';
import type { DraftRuntime } from './runtime';
import { ANNOTATION_PROTECTED_NOTICE } from './errorRouting';
import type { SubmitErrorHandler } from './errorRouting';
import {
  annotationErrorNotice,
  brushMaskSaveError,
  buildDraftBody as buildDraftBodyFor,
  KEEPALIVE_BODY_LIMIT,
} from './saveDraft';

export interface DetachedSaveDeps {
  runtime: Pick<
    DraftRuntime,
    | 'latestSaveRef'
    | 'loadedItemRef'
    | 'loadedVersionRef'
    | 'editSeqRef'
    | 'savedSeqRef'
    | 'ackedSeqRef'
    | 'inFlightSaveRef'
    | 'pendingNoticeRef'
    | 'strokeActiveRef'
    | 'activationEpochRef'
  >;
  session: Pick<
    WorkbenchLease,
    'patchItem' | 'clearRetainedSnapshot' | 'markLeaseHeld' | 'clearLease' | 'isMounted'
  >;
  qc: QueryClient;
  notify: (msg: string) => void;
  setIsDirty: (dirty: boolean) => void;
  handleSubmitError: SubmitErrorHandler;
  isCurrentDraftItem: (
    itemId: number,
    ctx?: { datasetId?: string; clientSessionId?: string; epoch?: number },
  ) => boolean;
}

function detachedConflictMessage(errorCode: string): string {
  if (errorCode === 'human_annotation_protected') return ANNOTATION_PROTECTED_NOTICE;
  if (errorCode === 'status_conflict') return '样本状态已变更，已刷新最新数据，请确认后再操作';
  if (errorCode === 'item_locked') return '编辑锁已被占用，请确认后再继续编辑';
  return '后台保存出现版本冲突，请确认后再继续编辑';
}

/**
 * Detached draft save used outside the normal mutation flow (tab hide, page unload, route leave).
 * Extracted from `useAutosave` so the hook itself only owns scheduling and lifecycle wiring.
 */
export function useDetachedSave({
  runtime,
  session,
  qc,
  notify,
  setIsDirty,
  handleSubmitError,
  isCurrentDraftItem,
}: DetachedSaveDeps): {
  saveDraftDetached: (opts: SaveDraftDetachedOptions, expectedItemId?: number) => boolean;
} {
  const {
    latestSaveRef,
    loadedItemRef,
    loadedVersionRef,
    editSeqRef,
    savedSeqRef,
    ackedSeqRef,
    inFlightSaveRef,
    pendingNoticeRef,
    strokeActiveRef,
    activationEpochRef,
  } = runtime;
  const { patchItem, clearRetainedSnapshot, markLeaseHeld, clearLease, isMounted } = session;

  /**
   * Detached save used outside the normal mutation flow.
   *  - `keepalive: false` (route leave): a regular fetch — no body limit, and the response is
   *    still usable, so the loaded version advances and the lease stays in place.
   *  - `keepalive: true` (tab hidden / pagehide / beforeunload): the request must outlive the
   *    document, but browsers cap keepalive bodies at 64KiB and drop oversized ones silently, so
   *    anything over the limit is refused or falls back to a regular fetch.
   *  - `onlyIfUnacked`: ignore the optimistic saved-seq and save whenever the server has not yet
   *    confirmed the current edit sequence — used on unload to cover a plain fetch that the browser
   *    may kill half-way. An already in-flight keepalive request (`unloadSafe`) covers it, while a
   *    plain in-flight request is re-sent as keepalive.
   *  - `unloading` / `silentOnError`: only genuine unloads suppress failure notices; a tab-hide
   *    background save still queues/shows failures and routes 409s through the conflict flow.
   *  - `keepLock: true` success keeps the retained off-page snapshot alive and patches it with the
   *    latest server item; only releasing saves (`keepLock: false`) clear the retained snapshot.
   */
  const saveDraftDetached = useCallback(
    (opts: SaveDraftDetachedOptions, expectedItemId?: number): boolean => {
      // A live brush stroke lives only in the offscreen bitmap cache; the draft snapshot still
      // holds the pre-stroke RLE. Pause/coalesce background saves until pointerup commits it.
      if (strokeActiveRef.current) return false;
      const s = latestSaveRef.current;
      const saveBlocked = s.saveBlocked ?? s.lockedByOther;
      if (!s.itemId || saveBlocked || !s.autoSave) return false;
      if (expectedItemId !== undefined && s.itemId !== expectedItemId) return false;
      // The render snapshot can briefly carry the new item id before useDraftSync has loaded its
      // draft/version; never POST the previous item's draft+base_version to the new item.
      const loaded = loadedItemRef.current;
      if (loaded && loaded.id !== s.itemId) return false;
      const seq = editSeqRef.current;
      const existingFlight = inFlightSaveRef.current;
      const sameFlight =
        existingFlight !== null &&
        existingFlight.itemId === s.itemId &&
        seq <= existingFlight.seq;
      // A request for this exact save is already in flight with keepalive semantics (e.g.
      // flushOnHide fired a keepalive save just before unload). Do not send a second request with
      // the same base_version; report handled so the caller does not release the lease underneath.
      if (sameFlight && existingFlight && existingFlight.unloadSafe && opts.onlyIfUnacked) {
        return true;
      }
      let needsSave = opts.onlyIfUnacked
        ? seq > ackedSeqRef.current
        : s.isDirty && seq > savedSeqRef.current;
      // A plain (non-keepalive) request may be killed when the page closes: resend the same edit
      // sequence as keepalive so the unload cannot drop it.
      if (
        !needsSave &&
        sameFlight &&
        existingFlight &&
        !existingFlight.unloadSafe &&
        opts.keepalive &&
        seq > ackedSeqRef.current
      ) {
        needsSave = true;
      }
      if (!needsSave) return false;

      // Preflight backend brush-mask aggregate limits before building/sending the request. An
      // over-limit draft must not be POSTed; surface the readable reason instead of a generic
      // background-save failure.
      if (s.taskType === 'seg') {
        const validationError = brushMaskSaveError(s.brush_masks, { polygons: s.polygons });
        if (validationError) {
          if (!opts.silentOnError && !opts.unloading && isMounted()) {
            if (document.visibilityState === 'visible') {
              notify(validationError);
            } else {
              pendingNoticeRef.current = validationError;
            }
          }
          return false;
        }
      }

      const itemId = s.itemId;
      const datasetId = s.datasetId;
      const clientSessionId = s.clientSessionId;
      const ctx = { datasetId, clientSessionId, epoch: activationEpochRef.current };
      // While awaiting revalidation the server must not silently (re)grant the lock behind the
      // lease controller's back; a plain keep_lock=false draft write preserves the read-only state.
      const effectiveKeepLock = opts.keepLock && !s.needsRevalidation;
      const body = buildDraftBodyFor(s, effectiveKeepLock);
      let useKeepalive = opts.keepalive;
      if (useKeepalive && body.length > KEEPALIVE_BODY_LIMIT) {
        if (!opts.fallbackOnTooLarge) {
          // Leave isDirty / savedSeq untouched so the draft stays marked as unsaved.
          return false;
        }
        useKeepalive = false;
      }

      const flight = { itemId, seq, unloadSafe: useKeepalive };
      inFlightSaveRef.current = flight;
      savedSeqRef.current = Math.max(savedSeqRef.current, seq);
      if (!s.needsRevalidation) {
        if (effectiveKeepLock && s.leaseHeld !== false) {
          markLeaseHeld(itemId);
        } else if (!effectiveKeepLock) {
          clearLease(itemId);
        }
      }

      void fetch(`/api/datasets/items/${itemId}/annotations`, {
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
            const stillCurrent = isCurrentDraftItem(itemId, ctx);
            if (stillCurrent && savedSeqRef.current === seq) savedSeqRef.current = seq - 1;
            // Late error from a previous item/activation: never surface it on the new item.
            if (!stillCurrent) return;
            // Only a genuine unload is silent: the document is going away, so no notice can ever
            // reach the user. A tab-hide background save (visibilitychange) must still surface
            // failures — queued in pendingNoticeRef while hidden, or shown immediately on return.
            const silentOnError = Boolean(opts.silentOnError || opts.unloading);
            if (silentOnError) return;
            if (!isMounted()) return;
            let statusData: { error?: string; detail?: string } | null = null;
            if (res.status === 409 || res.status === 400 || res.status === 422) {
              statusData = await res.json().catch(() => null);
              // The user may have switched items while the error body was being parsed.
              if (!isCurrentDraftItem(itemId, ctx) || !isMounted()) return;
            }
            const errorCode = String(statusData?.error || '');
            const msg =
              res.status === 409
                ? detachedConflictMessage(errorCode)
                : (statusData
                    ? annotationErrorNotice({ status: res.status, data: statusData })
                    : null) ?? '后台自动保存失败，请手动保存 (Ctrl/Cmd+S)';
            let handled = false;
            if (res.status === 409 && statusData) {
              handled = handleSubmitError(
                new ApiError(
                  String(statusData.error || statusData.detail || 'HTTP 409'),
                  409,
                  statusData,
                ),
                'draft',
                itemId,
              );
            }
            if (handled) {
              // 409 item_locked already flipped lockState; when hidden, keep a visible notice queued
              // for when the user returns (a toast fired now would expire unseen).
              if (document.visibilityState !== 'visible') pendingNoticeRef.current = msg;
              return;
            }
            // The notice is normally drained when the tab becomes visible again. This response can
            // also land *after* that event (the user came back before the fetch settled), and then
            // no further visibilitychange would ever flush it — surface it right away instead of
            // leaving it parked until the next tab switch.
            if (document.visibilityState === 'visible') {
              notify(msg);
            } else {
              pendingNoticeRef.current = msg;
            }
            return;
          }
          const data = await res.json().catch(() => null);
          if (!isCurrentDraftItem(itemId, ctx)) return;
          ackedSeqRef.current = Math.max(ackedSeqRef.current, seq);
          const serverVersion = Number(data?.version ?? data?.item?.annotation_version ?? 0);
          if (serverVersion > 0 && loadedItemRef.current?.id === itemId) {
            loadedVersionRef.current = Math.max(loadedVersionRef.current, serverVersion);
            loadedItemRef.current = { id: itemId, ver: serverVersion };
          }
          if (editSeqRef.current <= savedSeqRef.current) setIsDirty(false);
          const savedItem = data?.item as DatasetItem | undefined;
          if (effectiveKeepLock) {
            // KeepLock saves (Ctrl+S / flushOnHide) keep the retained off-page snapshot alive and
            // refresh it with the latest save result instead of clearing it.
            if (savedItem) patchItem(savedItem);
          } else {
            // Releasing saves (submit/review/rollback/leave/unload) clear the retained snapshot.
            clearRetainedSnapshot(itemId);
          }
          // Even a keepalive save can complete normally if the user cancelled the unload; advance
          // the known version above so the next save does not hit a phantom 409.
          if (useKeepalive) return;
          qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
        })
        .catch(() => {
          const stillCurrent = isCurrentDraftItem(itemId, ctx);
          if (stillCurrent && savedSeqRef.current === seq) savedSeqRef.current = seq - 1;
          if (!stillCurrent) return;
          if (opts.silentOnError || opts.unloading) return;
          if (!isMounted()) return;
          const msg = '后台自动保存失败，请手动保存 (Ctrl/Cmd+S)';
          if (document.visibilityState === 'visible') {
            notify(msg);
          } else {
            pendingNoticeRef.current = msg;
          }
        })
        .finally(() => {
          if (inFlightSaveRef.current === flight) inFlightSaveRef.current = null;
        });
      return true;
    },
    [
      ackedSeqRef,
      activationEpochRef,
      clearLease,
      clearRetainedSnapshot,
      editSeqRef,
      handleSubmitError,
      inFlightSaveRef,
      isCurrentDraftItem,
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
      strokeActiveRef,
    ],
  );

  return { saveDraftDetached };
}
