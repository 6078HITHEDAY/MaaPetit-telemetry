import { useCallback } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { DatasetItem } from '../../../../api/types';
import type { WorkbenchLease } from '../session';
import type { ConflictIntent, ConflictModalState } from '../types';
import { classifySubmitError, getErrorScope } from './conflict';
import type { DraftRuntime } from './runtime';
import { annotationErrorNotice } from './saveDraft';

export const ANNOTATION_PROTECTED_NOTICE =
  '该样本已进入审核或已通过，当前写入被拒绝，已刷新最新状态';

export type SubmitErrorHandler = (
  err: unknown,
  intent: ConflictIntent,
  expectedItemId?: number,
) => boolean;

export interface SubmitErrorHandlerDeps {
  runtime: Pick<DraftRuntime, 'latestSaveRef' | 'loadedVersionRef' | 'activationEpochRef'>;
  session: Pick<WorkbenchLease, 'clearLease' | 'markLockedByOther' | 'patchItem'>;
  qc: QueryClient;
  notify: (msg: string) => void;
  setConflictModal: (value: ConflictModalState | null) => void;
  isCurrentDraftItem: (
    itemId: number,
    ctx?: { datasetId?: string; clientSessionId?: string; epoch?: number },
  ) => boolean;
}

/**
 * Classify annotation submit-side failures (conflict / lock / protection / validation) and route
 * them to the matching modal, lease update, refresh and notice. Returns true when handled.
 */
export function useSubmitErrorHandler({
  runtime,
  session,
  qc,
  notify,
  setConflictModal,
  isCurrentDraftItem,
}: SubmitErrorHandlerDeps): SubmitErrorHandler {
  const { latestSaveRef, loadedVersionRef, activationEpochRef } = runtime;
  const { clearLease, markLockedByOther, patchItem } = session;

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
        if (!isCurrentDraftItem(requiredItemId, ctx)) {
          // Stale error from a previous item: ignore without touching the new item's modal/lease.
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
      if (classified.kind === 'annotation_protected') {
        // Server rejected the write because the item is protected by review state: refresh the
        // item so read-only/status banners update, and show a dedicated notice (never a conflict).
        refreshItemState(classified.item, ANNOTATION_PROTECTED_NOTICE);
        return true;
      }
      if (classified.kind === 'status_conflict') {
        // Another session reviewed the item: never open the merge/overwrite modal here, since
        // overwriting would silently revert an already-approved item by writing a new version.
        refreshItemState(classified.item, '样本状态已变更，已刷新最新数据，请确认后再操作');
        return true;
      }
      if (classified.kind === 'version_conflict') {
        if (classified.serverVersion === loadedVersionRef.current) {
          // Same version reported as conflicting (stale/legacy backend): a merge modal would be
          // self-contradictory, so refresh and ask the user to confirm instead.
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
      isCurrentDraftItem,
      latestSaveRef,
      loadedVersionRef,
      markLockedByOther,
      notify,
      patchItem,
      qc,
      setConflictModal,
    ],
  );
}
