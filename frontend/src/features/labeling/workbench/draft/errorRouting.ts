import { useCallback } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { DatasetItem } from '../../../../api/types';
import type { WorkbenchLease } from '../session/useWorkbenchLease';
import type { ConflictIntent, ConflictModalState } from '../types';
import { classifySubmitError, getErrorScope } from './conflict';
import { annotationErrorNotice } from './saveDraft';
import { isDraftItemActive, type DraftRuntime } from './useDraftRuntime';

export const ANNOTATION_PROTECTED_NOTICE =
  '该样本已进入审核或已通过，当前写入被拒绝，已刷新最新状态';

export type SubmitErrorHandler = (
  err: unknown,
  intent: ConflictIntent,
  expectedItemId?: number,
) => boolean;

/**
 * Classifies annotation submit/review/rollback errors (409 conflicts, locks, 404 deleted item,
 * 400/422 validation) and routes them to the conflict modal, lease state, cache refresh, or toast.
 */
export function useSubmitErrorHandler({
  runtime,
  session,
  qc,
  notify,
  setConflictModal,
}: {
  runtime: Pick<DraftRuntime, 'latestSaveRef' | 'loadedItemRef' | 'loadedVersionRef' | 'activationEpochRef'>;
  session: Pick<
    WorkbenchLease,
    'clearLease' | 'markLeaseInvalid' | 'markLockedByOther' | 'patchItem' | 'isActiveItem' | 'isCurrentItem'
  >;
  qc: QueryClient;
  notify: (msg: string) => void;
  setConflictModal: (value: ConflictModalState | null) => void;
}): SubmitErrorHandler {
  const { latestSaveRef, loadedItemRef, loadedVersionRef, activationEpochRef } = runtime;
  const { clearLease, markLeaseInvalid, markLockedByOther, patchItem, isActiveItem, isCurrentItem } = session;

  return useCallback(
    (err: unknown, intent: ConflictIntent, expectedItemId?: number): boolean => {
      const classified = classifySubmitError(err);
      const scope = getErrorScope(err);
      const conflictItemId =
        classified.kind === 'status_conflict' ||
        classified.kind === 'version_conflict' ||
        classified.kind === 'annotation_protected'
          ? classified.item?.id
          : undefined;
      const dataItemId =
        err && typeof err === 'object' && 'data' in err
          ? Number((err as { data?: { item?: { id?: unknown } } }).data?.item?.id)
          : NaN;
      const requiredItemId =
        expectedItemId ??
        scope?.itemId ??
        conflictItemId ??
        (Number.isFinite(dataItemId) && dataItemId > 0 ? dataItemId : undefined);

      if (requiredItemId !== undefined) {
        const ctx = scope && scope.itemId === requiredItemId ? scope : undefined;
        if (!isDraftItemActive({ latestSaveRef, loadedItemRef, activationEpochRef }, { isActiveItem, isCurrentItem }, requiredItemId, ctx)) {
          return true;
        }
      }

      const readable = annotationErrorNotice(err);
      if (readable) {
        notify(readable);
        return true;
      }

      const refreshItemState = (item: DatasetItem | undefined, message: string) => {
        setConflictModal(null);
        if (item) patchItem(item);
        qc.invalidateQueries({
          queryKey: ['dataset-items', item?.dataset_id || latestSaveRef.current.datasetId],
        });
        notify(message);
      };

      if (classified.kind === 'not_found') {
        if (requiredItemId !== undefined) markLeaseInvalid(requiredItemId);
        setConflictModal(null);
        qc.invalidateQueries({ queryKey: ['dataset-items', latestSaveRef.current.datasetId] });
        notify('样本不存在或已被删除');
        return true;
      }

      if (classified.kind === 'annotation_protected') {
        refreshItemState(classified.item, ANNOTATION_PROTECTED_NOTICE);
        return true;
      }

      if (classified.kind === 'status_conflict') {
        refreshItemState(classified.item, '样本状态已变更，已刷新最新数据，请确认后再操作');
        return true;
      }

      if (classified.kind === 'version_conflict') {
        if (classified.serverVersion === loadedVersionRef.current) {
          refreshItemState(classified.item, '样本状态已变更，已刷新最新数据，请确认后再操作');
          return true;
        }
        setConflictModal({
          baseVersion: loadedVersionRef.current,
          serverVersion: classified.serverVersion,
          serverItem: classified.item,
          intent,
          activationEpoch: activationEpochRef.current,
        });
        return true;
      }

      if (classified.kind === 'item_locked') {
        if (requiredItemId !== undefined) clearLease(requiredItemId);
        else clearLease();
        markLockedByOther(classified.lock, requiredItemId);
        notify(
          classified.lock.sameUserOtherTab
            ? '你已在另一标签页编辑此图'
            : `正由 @${classified.lock.owner} 编辑中`,
        );
        return true;
      }

      return false;
    },
    [
      activationEpochRef,
      clearLease,
      isActiveItem,
      isCurrentItem,
      latestSaveRef,
      loadedItemRef,
      loadedVersionRef,
      markLeaseInvalid,
      markLockedByOther,
      notify,
      patchItem,
      qc,
      setConflictModal,
    ],
  );
}
