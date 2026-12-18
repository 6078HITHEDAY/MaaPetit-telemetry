import { useCallback, useEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../../../api/client';
import { isItemLocked, lockConflictData } from '../../../../api/errors';
import type { DatasetItem } from '../../../../api/types';
import { mergeBoxes, mergePolygons } from '../../labelHelpers';
import type { WorkbenchLease } from '../session/useWorkbenchLease';
import type { WorkbenchState } from '../session/useWorkbenchState';
import type { LabelState } from '../types';
import { draftFromItem } from '../workbenchUtils';
import { getConflictResolutionGuard } from './conflict';
import type { SubmitErrorHandler } from './errorRouting';
import type { AnnotationMutations } from './useAnnotationMutations';
import { isDraftItemActive, type DraftRuntime } from './useDraftRuntime';

function mergeConflictGeometry(
  isSeg: boolean,
  serverItem: DatasetItem,
  localDraft: LabelState,
): LabelState {
  if (!isSeg) {
    return {
      boxes: mergeBoxes(serverItem.boxes || [], localDraft.boxes),
      polygons: [],
    };
  }
  const serverNormalized = draftFromItem(serverItem);
  return {
    boxes: [],
    polygons: mergePolygons(serverNormalized.polygons, localDraft.polygons),
  };
}

/**
 * 409 version_conflict resolution:
 * - Blocks merge/overwrite when `serverItem.status === 'approved'` or `intent === 'reject'`.
 * - Guards re-entry while `submitMut.isPending` or a conflict action is in flight.
 * - Keeps canvas draft and `loadedVersionRef` strictly synchronized even if modal closes mid-flight.
 * - Marks `baseDirtyRef = true` in `mergeToCanvas` so `cancelNewPicker` never clears `isDirty`.
 */
export function useConflictResolution({
  state,
  runtime,
  session,
  isSeg,
  clientSessionId,
  qc,
  submitMut,
  handleSubmitError,
  notify,
  onReviewAdvance,
}: {
  state: WorkbenchState;
  runtime: DraftRuntime;
  session: WorkbenchLease;
  isSeg: boolean;
  clientSessionId: string;
  qc: QueryClient;
  submitMut: AnnotationMutations['submitMut'];
  handleSubmitError: SubmitErrorHandler;
  notify: (msg: string) => void;
  onReviewAdvance?: (itemId: number, serverStatus: string) => void | Promise<void>;
}) {
  const {
    conflictModal,
    setConflictModal,
    draft,
    setDraft,
    setUndoStack,
    setRedoStack,
    setIsDirty,
    setSelectedIdx,
    setHoverIdx,
    setHoverHandle,
    setHoverVertex,
    setHoverEdge,
    setHiddenSet,
    setLabelPicker,
  } = state;
  const {
    draftRef,
    loadedVersionRef,
    loadedItemRef,
    editSeqRef,
    savedSeqRef,
    ackedSeqRef,
    baseDirtyRef,
    latestSaveRef,
    activationEpochRef,
  } = runtime;
  const {
    adoptLease,
    clearLease,
    markLockedByOther,
    patchItem,
    isActiveItem,
    isCurrentItem,
    isLeaseHeldFor,
    isMounted,
    lockedByOther,
  } = session;

  const actionSeqRef = useRef(0);
  const inFlightRef = useRef(false);

  // Close stale conflict modal whenever item activation changes.
  const activeItemId = session.activeItem?.id ?? null;
  useEffect(() => {
    if (
      conflictModal?.activationEpoch !== undefined &&
      conflictModal.activationEpoch !== activationEpochRef.current
    ) {
      setConflictModal(null);
    }
  }, [activeItemId, activationEpochRef, conflictModal, setConflictModal]);

  const isItemStillCurrent = useCallback(
    (itemId: number, epoch?: number) =>
      isDraftItemActive(
        { latestSaveRef, loadedItemRef, activationEpochRef },
        { isActiveItem, isCurrentItem },
        itemId,
        epoch !== undefined ? { epoch } : undefined,
      ),
    [activationEpochRef, isActiveItem, isCurrentItem, latestSaveRef, loadedItemRef],
  );

  const clearViewSelection = useCallback(() => {
    setSelectedIdx(null);
    setHoverIdx(null);
    setHoverHandle(null);
    setHoverVertex(null);
    setHoverEdge(null);
    setHiddenSet(new Set());
    setLabelPicker(null);
  }, [setHiddenSet, setHoverEdge, setHoverHandle, setHoverIdx, setHoverVertex, setLabelPicker, setSelectedIdx]);

  const adoptLatest = useCallback(() => {
    if (!conflictModal) return;
    actionSeqRef.current += 1;
    const srv = conflictModal.serverItem;
    const nextDraft = draftFromItem(srv);
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    setUndoStack([]);
    setRedoStack([]);
    editSeqRef.current = 0;
    savedSeqRef.current = 0;
    ackedSeqRef.current = 0;
    baseDirtyRef.current = false;
    setIsDirty(false);
    loadedVersionRef.current = conflictModal.serverVersion;
    loadedItemRef.current = { id: srv.id, ver: srv.annotation_version ?? conflictModal.serverVersion };
    clearViewSelection();
    patchItem(srv);
    if (srv.status === 'approved' && isLeaseHeldFor(srv.id)) {
      clearLease(srv.id);
      void api.releaseItem({ itemId: srv.id, clientSessionId }).catch(() => {});
    }
    setConflictModal(null);
    qc.invalidateQueries({ queryKey: ['dataset-items', srv.dataset_id] });
    notify('已加载服务端最新版本');
  }, [
    ackedSeqRef,
    baseDirtyRef,
    clearLease,
    clearViewSelection,
    clientSessionId,
    conflictModal,
    draftRef,
    editSeqRef,
    isLeaseHeldFor,
    loadedItemRef,
    loadedVersionRef,
    notify,
    patchItem,
    qc,
    savedSeqRef,
    setConflictModal,
    setDraft,
    setIsDirty,
    setRedoStack,
    setUndoStack,
  ]);

  const mergeAndSave = useCallback(async () => {
    if (!conflictModal || submitMut.isPending || inFlightRef.current) return;
    const guard = getConflictResolutionGuard(conflictModal, lockedByOther);
    if (guard.blocked) {
      if (guard.reason === 'approved') {
        patchItem(conflictModal.serverItem);
        notify('样本已通过审核（只读），无法合并保存，请采用最新版本');
      } else if (guard.reason === 'reject') {
        notify('样本版本已更新，请先采用最新版本核对后再标记「需修改」');
      } else {
        notify('当前状态不允许直接合并保存，请采用最新版本');
      }
      return;
    }

    const epoch = activationEpochRef.current;
    const intent = conflictModal.intent;
    const srv = conflictModal.serverItem;
    const targetId = srv.id;
    if (!isItemStillCurrent(targetId, epoch)) return;

    const mergedDraft = mergeConflictGeometry(isSeg, srv, draft);
    const seq = editSeqRef.current + 1;
    editSeqRef.current = seq;
    inFlightRef.current = true;
    const actionSeq = ++actionSeqRef.current;
    try {
      const res = await submitMut.mutateAsync({
        itemId: targetId,
        boxes: isSeg ? [] : mergedDraft.boxes,
        polygons: isSeg ? mergedDraft.polygons : [],
        asDraft: intent === 'draft',
        autoApprove: intent === 'approve',
        keepLock: intent === 'draft',
        baseVersion: conflictModal.serverVersion,
        seq,
      });
      // `submitMut.onSuccess` already synchronized `draftRef`, `setDraft`, and `loadedVersionRef`
      // from `res.item` / `mergedDraft` even if the user closed the modal mid-flight!
      if (!isItemStillCurrent(targetId, epoch)) return;
      if (actionSeqRef.current === actionSeq) {
        setConflictModal(null);
      }
      notify(intent === 'review' ? '已智能合并并提交审核' : '已智能合并并保存最新版本');
      if (intent !== 'draft') {
        await onReviewAdvance?.(targetId, res.item?.status ?? srv.status);
      }
    } catch (err) {
      if (actionSeqRef.current !== actionSeq) return;
      if (!handleSubmitError(err, intent, targetId)) {
        if (isItemStillCurrent(targetId, epoch)) notify('合并保存失败');
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [
    activationEpochRef,
    conflictModal,
    draft,
    editSeqRef,
    handleSubmitError,
    isItemStillCurrent,
    isSeg,
    lockedByOther,
    notify,
    onReviewAdvance,
    patchItem,
    setConflictModal,
    submitMut,
  ]);

  const mergeToCanvas = useCallback(async () => {
    if (!conflictModal || submitMut.isPending || inFlightRef.current) return;
    const srv = conflictModal.serverItem;
    if (srv.status === 'approved') {
      patchItem(srv);
      notify('样本已通过审核（只读），无法合并到画布，请采用最新版本');
      return;
    }
    if (conflictModal.intent === 'reject' || conflictModal.serverVersion === conflictModal.baseVersion) {
      notify('请先采用最新版本核对后再继续操作');
      return;
    }

    const epoch = activationEpochRef.current;
    const targetId = srv.id;
    if (!isItemStillCurrent(targetId, epoch)) return;

    const mergedDraft = mergeConflictGeometry(isSeg, srv, draft);
    draftRef.current = mergedDraft;
    setDraft(mergedDraft);
    loadedVersionRef.current = conflictModal.serverVersion;
    loadedItemRef.current = { id: srv.id, ver: srv.annotation_version ?? conflictModal.serverVersion };
    setUndoStack([]);
    setRedoStack([]);
    editSeqRef.current = 1;
    savedSeqRef.current = 0;
    ackedSeqRef.current = 0;
    // Mark base dirty so cancelling a subsequent new-box picker never resets isDirty to false.
    baseDirtyRef.current = true;
    setIsDirty(true);
    clearViewSelection();
    patchItem(srv);
    const actionSeq = ++actionSeqRef.current;
    setConflictModal(null);
    qc.invalidateQueries({ queryKey: ['dataset-items', srv.dataset_id] });

    try {
      const claimed = await api.claimItem({ itemId: targetId, clientSessionId });
      if (actionSeqRef.current !== actionSeq || !isMounted() || !isItemStillCurrent(targetId, epoch)) {
        if (!isMounted() || !isLeaseHeldFor(targetId)) {
          void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        }
        return;
      }
      if (claimed.item?.status === 'approved') {
        patchItem(claimed.item);
        void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        notify('样本已通过审核，无法继续编辑');
        return;
      }
      adoptLease(targetId, claimed.item);
      notify('已合并到画布，请检查后提交');
    } catch (err) {
      if (actionSeqRef.current !== actionSeq || !isMounted() || !isItemStillCurrent(targetId, epoch)) return;
      clearLease(targetId);
      if (isItemLocked(err)) {
        const lock = lockConflictData(err);
        if (lock) markLockedByOther(lock, targetId);
        notify('已合并到画布，但编辑锁当前被占用，请先取得锁再提交');
      } else {
        notify('已合并到画布，请检查后提交');
      }
    }
  }, [
    ackedSeqRef,
    activationEpochRef,
    adoptLease,
    baseDirtyRef,
    clearLease,
    clearViewSelection,
    clientSessionId,
    conflictModal,
    draft,
    draftRef,
    editSeqRef,
    isItemStillCurrent,
    isLeaseHeldFor,
    isMounted,
    isSeg,
    loadedItemRef,
    loadedVersionRef,
    markLockedByOther,
    notify,
    patchItem,
    qc,
    savedSeqRef,
    setConflictModal,
    setDraft,
    setIsDirty,
    setRedoStack,
    setUndoStack,
    submitMut.isPending,
  ]);

  const overwrite = useCallback(async () => {
    if (!conflictModal || submitMut.isPending || inFlightRef.current) return;
    const guard = getConflictResolutionGuard(conflictModal, lockedByOther);
    if (guard.blocked) {
      if (guard.reason === 'approved') {
        patchItem(conflictModal.serverItem);
        notify('样本已通过审核（只读），不可覆盖，请采用最新版本');
      } else if (guard.reason === 'reject') {
        notify('样本版本已更新，请先采用最新版本核对后再标记「需修改」');
      } else {
        notify('当前状态不允许覆盖保存，请采用最新版本');
      }
      return;
    }

    const epoch = activationEpochRef.current;
    const intent = conflictModal.intent;
    const srv = conflictModal.serverItem;
    const targetId = srv.id;
    if (!isItemStillCurrent(targetId, epoch)) return;

    inFlightRef.current = true;
    const actionSeq = ++actionSeqRef.current;
    try {
      const res = await submitMut.mutateAsync({
        itemId: targetId,
        asDraft: intent === 'draft',
        autoApprove: intent === 'approve',
        keepLock: intent === 'draft',
        forceOverwrite: true,
        seq: editSeqRef.current,
      });
      if (!isItemStillCurrent(targetId, epoch)) return;
      if (actionSeqRef.current === actionSeq) setConflictModal(null);
      notify(
        intent === 'approve'
          ? '已覆盖并通过审核（对方版本仍保留在历史记录）'
          : intent === 'review'
            ? '已覆盖并提交审核（对方版本仍保留在历史记录）'
            : '已覆盖保存（对方版本仍保留在历史记录）',
      );
      if (intent !== 'draft') {
        await onReviewAdvance?.(targetId, res.item?.status ?? srv.status);
      }
    } catch (err) {
      if (actionSeqRef.current !== actionSeq) return;
      if (!handleSubmitError(err, intent, targetId)) {
        if (isItemStillCurrent(targetId, epoch)) notify('覆盖保存失败');
      }
    } finally {
      inFlightRef.current = false;
    }
  }, [
    activationEpochRef,
    conflictModal,
    editSeqRef,
    handleSubmitError,
    isItemStillCurrent,
    lockedByOther,
    notify,
    onReviewAdvance,
    patchItem,
    setConflictModal,
    submitMut,
  ]);

  return {
    adoptLatest,
    mergeAndSave,
    mergeToCanvas,
    overwrite,
  };
}

export type ConflictResolution = ReturnType<typeof useConflictResolution>;
