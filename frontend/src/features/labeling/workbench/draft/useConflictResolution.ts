import { useCallback, useEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../../../api/client';
import { isItemLocked, lockConflictData } from '../../../../api/errors';
import { mergeBoxes, mergeBrushMasks, mergePolygons, resolveCrossShapeRegionIds } from '../../labelHelpers';
import type { DatasetItem } from '../../../../api/types';
import type { LabelState } from '../types';
import type { WorkbenchState } from '../session';
import type { WorkbenchLease } from '../session';
import type { DraftRuntime } from './runtime';
import { isDraftItemActive } from './runtime';
import { draftFromItem } from './state';
import type { AnnotationMutations } from './useAnnotationMutations';

/** Merge server/local geometry for both merge actions, resolving cross-shape region_id conflicts. */
function mergeConflictGeometry(
  isSeg: boolean,
  serverItem: DatasetItem,
  localDraft: LabelState,
): LabelState {
  if (!isSeg) {
    return {
      boxes: mergeBoxes(serverItem.boxes, localDraft.boxes),
      polygons: [],
      brush_masks: [],
    };
  }
  const serverNormalized = draftFromItem(serverItem);
  const polygons = mergePolygons(serverNormalized.polygons, localDraft.polygons);
  const brush_masks = mergeBrushMasks(serverNormalized.brush_masks, localDraft.brush_masks);
  const resolved = resolveCrossShapeRegionIds(polygons, brush_masks);
  return { boxes: [], polygons: resolved.polygons, brush_masks: resolved.brush_masks };
}

/** 409 version_conflict resolution: adopt server, smart merge (draft/review), merge-to-canvas, overwrite. */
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
  handleSubmitError: (
    err: unknown,
    intent: 'draft' | 'review' | 'approve',
    itemId?: number,
  ) => boolean;
  notify: (msg: string) => void;
  /** Invoked after a review/approve-intent merge/overwrite succeeds so navigation can advance. */
  onReviewAdvance?: (
    itemId: number,
    intent: 'review' | 'approve',
    serverStatus: string,
  ) => void | Promise<void>;
}) {
  const {
    conflictModal,
    setConflictModal,
    draft,
    setDraft,
    setUndoStack,
    setRedoStack,
    setIsDirty,
    setSelectedTarget,
    setHoverTarget,
    setHoverHandle,
    setHoverVertex,
    setHoverEdge,
    setHiddenKeys,
    setLockedKeys,
    setLabelPicker,
  } = state;
  const {
    draftRef,
    loadedVersionRef,
    loadedItemRef,
    editSeqRef,
    savedSeqRef,
    ackedSeqRef,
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
  } = session;

  const isItemStillCurrent = useCallback(
    (itemId: number, epoch?: number) => {
      if (epoch !== undefined && activationEpochRef.current !== epoch) return false;
      return isDraftItemActive(
        { latestSaveRef, loadedItemRef, activationEpochRef },
        { isActiveItem, isCurrentItem },
        itemId,
        epoch !== undefined ? { epoch } : undefined,
      );
    },
    [latestSaveRef, loadedItemRef, activationEpochRef, isActiveItem, isCurrentItem],
  );

  // Token that invalidates in-flight conflict actions when another resolution (e.g. adoptLatest)
  // or a different modal supersedes them. An effect bumps it whenever the modal changes, except
  // for mergeToCanvas closing its own modal before awaiting the lease claim.
  const conflictActionSeqRef = useRef(0);
  const conflictModalSeenRef = useRef(conflictModal);
  const ownModalCloseRef = useRef<number | null>(null);
  useEffect(() => {
    if (conflictModalSeenRef.current === conflictModal) return;
    conflictModalSeenRef.current = conflictModal;
    if (conflictModal === null && ownModalCloseRef.current !== null) {
      ownModalCloseRef.current = null;
      return;
    }
    ownModalCloseRef.current = null;
    conflictActionSeqRef.current += 1;
  }, [conflictModal]);

  // A conflict modal opened on a previous activation of the same item must not remain open after
  // any activation change (including A->B and A->B->A). Capture the current epoch during render so
  // the effect re-runs when useDraftRenderSnapshot applies the new epoch after commit.
  const renderActivationEpoch = activationEpochRef.current;
  useEffect(() => {
    if (
      conflictModal?.activationEpoch !== undefined &&
      conflictModal.activationEpoch !== renderActivationEpoch
    ) {
      setConflictModal(null);
    }
  }, [conflictModal, renderActivationEpoch, setConflictModal]);

  const clearRegionViewState = useCallback(() => {
    setSelectedTarget(null);
    setHoverTarget(null);
    setHoverHandle(null);
    setHoverVertex(null);
    setHoverEdge(null);
    setHiddenKeys(new Set());
    setLockedKeys(new Set());
    setLabelPicker(null);
  }, [
    setHiddenKeys,
    setHoverEdge,
    setHoverHandle,
    setHoverTarget,
    setHoverVertex,
    setLabelPicker,
    setLockedKeys,
    setSelectedTarget,
  ]);

  const adoptLatest = useCallback(() => {
    if (!conflictModal) return;
    if (submitMut.isPending) return;
    const modalEpoch = conflictModal.activationEpoch;
    if (modalEpoch !== undefined && modalEpoch !== activationEpochRef.current) return;
    const srv = conflictModal.serverItem;
    if (!isItemStillCurrent(srv.id, modalEpoch)) return;
    conflictActionSeqRef.current += 1;
    const nextDraft = draftFromItem(srv);
    draftRef.current = nextDraft;
    setDraft(nextDraft);
    loadedVersionRef.current = conflictModal.serverVersion;
    loadedItemRef.current = {
      id: srv.id,
      ver: srv.annotation_version ?? conflictModal.serverVersion,
    };
    patchItem(srv);
    setUndoStack([]);
    setRedoStack([]);
    editSeqRef.current = 0;
    savedSeqRef.current = 0;
    ackedSeqRef.current = 0;
    setIsDirty(false);
    clearRegionViewState();
    setConflictModal(null);
    qc.invalidateQueries({ queryKey: ['dataset-items', srv.dataset_id] });
    notify(`已切换为服务端最新版本 v${conflictModal.serverVersion}`);
  }, [
    ackedSeqRef,
    activationEpochRef,
    clearRegionViewState,
    conflictModal,
    draftRef,
    editSeqRef,
    isItemStillCurrent,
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
    submitMut,
  ]);

  const mergeAndSave = useCallback(async () => {
    if (!conflictModal) return;
    if (
      conflictModal.activationEpoch !== undefined &&
      conflictModal.activationEpoch !== activationEpochRef.current
    ) {
      return;
    }
    if (conflictModal.serverVersion === conflictModal.baseVersion) {
      notify('样本状态已变更，请采用最新版本后重新操作');
      return;
    }
    const epoch = activationEpochRef.current;
    const intent = conflictModal.intent;
    const srv = conflictModal.serverItem;
    const targetId = srv.id;
    if (!isItemStillCurrent(targetId, epoch)) return;
    const mergedDraft = mergeConflictGeometry(isSeg, srv, draft);
    const actionSeq = ++conflictActionSeqRef.current;
    try {
      await submitMut.mutateAsync({
        itemId: targetId,
        boxes: mergedDraft.boxes,
        polygons: mergedDraft.polygons,
        ...(isSeg ? { brushMasks: mergedDraft.brush_masks } : {}),
        asDraft: intent === 'draft',
        autoApprove: intent === 'approve',
        keepLock: intent === 'draft',
        baseVersion: conflictModal.serverVersion,
        seq: editSeqRef.current,
      });
      if (conflictActionSeqRef.current !== actionSeq) return;
      if (!isItemStillCurrent(targetId, epoch)) return;
      draftRef.current = mergedDraft;
      setDraft(mergedDraft);
      // The merged draft replaces local history; prior undo/redo snapshots would resurrect
      // superseded local geometry.
      setUndoStack([]);
      setRedoStack([]);
      clearRegionViewState();
      setConflictModal(null);
      notify(
        intent === 'approve'
          ? '已智能合并并通过审核'
          : intent === 'review'
            ? '已智能合并并提交审核'
            : '已智能合并并保存为新版本',
      );
      if (intent !== 'draft') {
        try {
          await onReviewAdvance?.(targetId, intent, srv.status);
        } catch {
          // Advancing the queue is best-effort; the merge itself already succeeded.
        }
      }
    } catch (err) {
      if (conflictActionSeqRef.current !== actionSeq) return;
      if (!handleSubmitError(err, intent, targetId)) {
        if (isItemStillCurrent(targetId, epoch)) notify('合并保存失败');
      }
    }
  }, [
    clearRegionViewState,
    conflictModal,
    draft,
    draftRef,
    editSeqRef,
    handleSubmitError,
    isItemStillCurrent,
    isSeg,
    notify,
    onReviewAdvance,
    setConflictModal,
    setDraft,
    setRedoStack,
    setUndoStack,
    submitMut,
  ]);

  const mergeToCanvas = useCallback(async () => {
    if (!conflictModal) return;
    if (
      conflictModal.activationEpoch !== undefined &&
      conflictModal.activationEpoch !== activationEpochRef.current
    ) {
      return;
    }
    if (conflictModal.serverVersion === conflictModal.baseVersion) {
      notify('样本状态已变更，请采用最新版本后重新操作');
      return;
    }
    const epoch = activationEpochRef.current;
    const srv = conflictModal.serverItem;
    const targetId = srv.id;
    if (!isItemStillCurrent(targetId, epoch)) return;
    // Never auto-approve a machine merge: load the union into the canvas so a human can inspect
    // it and confirm with the normal "通过" action.
    const mergedDraft = mergeConflictGeometry(isSeg, srv, draft);
    const actionSeq = ++conflictActionSeqRef.current;
    draftRef.current = mergedDraft;
    setDraft(mergedDraft);
    loadedVersionRef.current = conflictModal.serverVersion;
    loadedItemRef.current = { id: srv.id, ver: srv.annotation_version ?? conflictModal.serverVersion };
    setUndoStack([]);
    setRedoStack([]);
    editSeqRef.current = 1;
    savedSeqRef.current = 0;
    ackedSeqRef.current = 0;
    setIsDirty(true);
    clearRegionViewState();
    ownModalCloseRef.current = actionSeq;
    setConflictModal(null);
    qc.invalidateQueries({ queryKey: ['dataset-items', srv.dataset_id] });
    // Re-acquire our lease so the follow-up "通过" submit does not fail with item_locked because
    // the conflict left the item owned by another session.
    const isStale = () => conflictActionSeqRef.current !== actionSeq;
    try {
      const claimed = await api.claimItem({ itemId: targetId, clientSessionId });
      if (isStale() || !isMounted() || !isItemStillCurrent(targetId, epoch)) {
        // The user switched items (or unmounted) while claiming: release the just-granted lease
        // instead of adopting it onto the new item.
        if (!isMounted() || !isLeaseHeldFor(targetId)) {
          void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        }
        return;
      }
      if (claimed.item?.status === 'approved') {
        // Approved items are strictly view-only: never adopt a lease/grant for them.
        patchItem(claimed.item);
        void api.releaseItem({ itemId: targetId, clientSessionId }).catch(() => {});
        notify('样本已通过审核，无法继续编辑');
        return;
      }
      adoptLease(targetId, claimed.item);
      notify('已合并到画布，请检查后点击「通过」提交');
    } catch (err) {
      if (isStale() || !isMounted() || !isItemStillCurrent(targetId, epoch)) return;
      clearLease(targetId);
      if (isItemLocked(err)) {
        const lock = lockConflictData(err);
        if (lock) markLockedByOther(lock, targetId);
        notify('已合并到画布，但编辑锁当前被占用，请先取得锁再点击「通过」');
      } else {
        notify('已合并到画布，请检查后点击「通过」提交');
      }
    }
  }, [
    ackedSeqRef,
    activationEpochRef,
    adoptLease,
    clearLease,
    clearRegionViewState,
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
  ]);

  const overwrite = useCallback(async () => {
    if (!conflictModal) return;
    if (
      conflictModal.activationEpoch !== undefined &&
      conflictModal.activationEpoch !== activationEpochRef.current
    ) {
      return;
    }
    if (conflictModal.serverVersion === conflictModal.baseVersion) {
      notify('样本状态已变更，请采用最新版本后重新操作');
      return;
    }
    const epoch = activationEpochRef.current;
    const intent = conflictModal.intent;
    const targetId = conflictModal.serverItem.id;
    const serverStatus = conflictModal.serverItem.status;
    if (!isItemStillCurrent(targetId, epoch)) return;
    const actionSeq = ++conflictActionSeqRef.current;
    try {
      await submitMut.mutateAsync({
        itemId: targetId,
        asDraft: intent === 'draft',
        autoApprove: intent === 'approve',
        keepLock: intent === 'draft',
        forceOverwrite: true,
        seq: editSeqRef.current,
      });
      if (conflictActionSeqRef.current !== actionSeq) return;
      if (!isItemStillCurrent(targetId, epoch)) return;
      setConflictModal(null);
      notify(
        intent === 'approve'
          ? '已覆盖并通过审核（对方版本仍保留在历史记录）'
          : intent === 'review'
            ? '已覆盖并提交审核（对方版本仍保留在历史记录）'
            : '已覆盖保存（对方版本仍保留在历史记录）',
      );
      if (intent !== 'draft') {
        try {
          await onReviewAdvance?.(targetId, intent, serverStatus);
        } catch {
          // Advancing the queue is best-effort; the overwrite itself already succeeded.
        }
      }
    } catch (err) {
      if (conflictActionSeqRef.current !== actionSeq) return;
      if (!handleSubmitError(err, intent, targetId)) {
        if (isItemStillCurrent(targetId, epoch)) notify('覆盖保存失败');
      }
    }
  }, [
    activationEpochRef,
    conflictModal,
    editSeqRef,
    handleSubmitError,
    isItemStillCurrent,
    notify,
    onReviewAdvance,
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
