import { useCallback } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { api } from '../../../../api/client';
import { apiErrorCode, isClassesVersionConflict } from '../../../../api/errors';
import type {
  DatasetClassSpec,
  DatasetInfo,
  DatasetItem,
  SegPolygon,
  YoloBox,
} from '../../../../api/types';
import type { WorkbenchLease } from '../session/useWorkbenchLease';
import type { WorkbenchState } from '../session/useWorkbenchState';
import { draftFromItem } from '../workbenchUtils';
import { getErrorScope, tagErrorScope } from './conflict';
import type { SubmitErrorHandler } from './errorRouting';
import { isDraftItemActive, type DraftRuntime } from './useDraftRuntime';

export function useAnnotationMutations({
  state,
  runtime,
  session,
  datasetId,
  activeItem,
  dataset,
  clientSessionId,
  qc,
  notify,
  historyOpen,
  patchClassesInCache,
  handleSubmitError,
}: {
  state: WorkbenchState;
  runtime: DraftRuntime;
  session: WorkbenchLease;
  datasetId: string;
  activeItem: DatasetItem | undefined;
  dataset: DatasetInfo | undefined;
  clientSessionId: string;
  qc: QueryClient;
  notify: (msg: string) => void;
  historyOpen: boolean;
  patchClassesInCache: (classes: DatasetClassSpec[], classesVersion?: number) => void;
  handleSubmitError: SubmitErrorHandler;
}) {
  const {
    setHistoryOpen,
    setDraft,
    setUndoStack,
    setRedoStack,
    setSelectedIdx,
    setHoverIdx,
    setHoverHandle,
    setHoverVertex,
    setHoverEdge,
    setHiddenSet,
    setLabelPicker,
    setIsDirty,
    setClassError,
  } = state;
  const {
    draftRef,
    loadedVersionRef,
    loadedItemRef,
    savedSeqRef,
    ackedSeqRef,
    editSeqRef,
    baseDirtyRef,
    latestSaveRef,
    activationEpochRef,
  } = runtime;
  const {
    clearRetainedSnapshot,
    patchItem,
    markIntentionalRelease,
    clearLease,
    markLeaseHeld,
    isActiveItem,
    isCurrentItem,
  } = session;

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

  const isSameItemReactivation = useCallback(
    (itemId: number | undefined, epoch: number | undefined) =>
      itemId !== undefined &&
      epoch !== undefined &&
      activationEpochRef.current !== epoch &&
      latestSaveRef.current.itemId === itemId &&
      isActiveItem(itemId),
    [activationEpochRef, isActiveItem, latestSaveRef],
  );

  const historyQ = useQuery({
    queryKey: ['item-history', activeItem?.id],
    queryFn: () => api.annotationHistory(activeItem!.id),
    enabled: historyOpen && Boolean(activeItem),
  });

  const releaseMut = useMutation({
    mutationFn: (opts: { id: number; force?: boolean }) =>
      api.releaseItem({ itemId: opts.id, clientSessionId, force: Boolean(opts.force) }),
    onMutate: (vars) => ({
      itemId: vars.id,
      datasetId,
      clientSessionId,
      epoch: activationEpochRef.current,
    }),
    onSuccess: (_res, vars, context) => {
      if (isSameItemReactivation(vars.id, context?.epoch)) return;
      clearLease(vars.id);
      clearRetainedSnapshot(vars.id);
      qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      if (isItemStillCurrent(vars.id, context?.epoch)) notify('已解锁样本');
    },
    onError: (err, vars, context) => {
      tagErrorScope(err, {
        itemId: vars.id,
        datasetId,
        clientSessionId,
        epoch: context?.epoch,
      });
    },
  });

  const submitMut = useMutation({
    mutationFn: (opts: {
      itemId?: number;
      boxes?: YoloBox[];
      polygons?: SegPolygon[];
      asDraft?: boolean;
      autoApprove?: boolean;
      keepLock?: boolean;
      baseVersion?: number | null;
      forceOverwrite?: boolean;
      preserveRetained?: boolean;
      seq?: number;
    }) => {
      const targetId = opts.itemId ?? activeItem?.id;
      if (!targetId) {
        return Promise.reject(new Error('当前未选中可保存样本'));
      }
      const taskType = dataset?.task_type ?? latestSaveRef.current.taskType;
      if (taskType !== 'yolo' && taskType !== 'seg') {
        return Promise.reject(new Error('数据集类型尚未就绪，已中止提交以避免清空标注'));
      }
      const currentDraft = draftRef.current;
      const boxes = opts.boxes ?? (taskType === 'yolo' ? currentDraft.boxes : []);
      const polygons = opts.polygons ?? (taskType === 'seg' ? currentDraft.polygons : []);
      return api.submitAnnotation(targetId, {
        boxes,
        polygons,
        as_draft: opts.asDraft ?? false,
        auto_approve: opts.autoApprove ?? false,
        keep_lock: opts.keepLock ?? false,
        base_version:
          opts.baseVersion === null
            ? undefined
            : (opts.baseVersion ?? loadedVersionRef.current),
        client_session_id: clientSessionId,
        force_overwrite: opts.forceOverwrite ?? false,
      });
    },
    onMutate: (vars) => ({
      itemId: vars.itemId ?? activeItem?.id,
      datasetId,
      clientSessionId,
      epoch: activationEpochRef.current,
    }),
    onSuccess: (res, vars, context) => {
      const itemId = vars.itemId ?? res.item?.id ?? context?.itemId;
      if (isSameItemReactivation(itemId, context?.epoch)) return;
      const current = itemId !== undefined && isItemStillCurrent(itemId, context?.epoch);
      const keepLock = Boolean(vars.keepLock);

      if (current && itemId !== undefined) {
        const nextVer = Number(res.version ?? res.item?.annotation_version ?? loadedVersionRef.current);
        loadedVersionRef.current = Math.max(loadedVersionRef.current, nextVer);
        loadedItemRef.current = { id: itemId, ver: loadedVersionRef.current };
        if (vars.seq !== undefined) {
          savedSeqRef.current = Math.max(savedSeqRef.current, vars.seq);
          ackedSeqRef.current = Math.max(ackedSeqRef.current, vars.seq);
        } else {
          savedSeqRef.current = editSeqRef.current;
          ackedSeqRef.current = editSeqRef.current;
        }
        // When an explicit payload was submitted (e.g. ConflictModal mergeAndSave), sync canvas
        // draft directly with the saved version even if the modal closed while in-flight so
        // canvas state and loadedVersionRef never desync.
        if (vars.boxes !== undefined || vars.polygons !== undefined) {
          const syncedDraft = res.item
            ? draftFromItem(res.item)
            : { boxes: vars.boxes ?? [], polygons: vars.polygons ?? [] };
          draftRef.current = syncedDraft;
          setDraft(syncedDraft);
          setUndoStack([]);
          setRedoStack([]);
          setSelectedIdx(null);
          setHoverIdx(null);
          setHoverHandle(null);
          setHoverVertex(null);
          setHoverEdge(null);
          setLabelPicker(null);
          baseDirtyRef.current = false;
          setIsDirty(false);
        } else if (editSeqRef.current <= savedSeqRef.current) {
          baseDirtyRef.current = false;
          setIsDirty(false);
        }
      }

      if (res.item) patchItem(res.item);

      if (itemId !== undefined) {
        if (keepLock && res.item?.status !== 'approved') {
          markLeaseHeld(itemId);
        } else {
          markIntentionalRelease(itemId);
          clearLease(itemId);
          if (!vars.preserveRetained) clearRetainedSnapshot(itemId);
        }
      }

      qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      if (itemId !== undefined) {
        qc.invalidateQueries({ queryKey: ['item-history', itemId] });
      }
    },
    onError: (err, vars, context) => {
      const itemId = vars.itemId ?? context?.itemId;
      if (itemId !== undefined) {
        tagErrorScope(err, {
          itemId,
          datasetId,
          clientSessionId,
          seq: vars.seq,
          epoch: context?.epoch,
        });
      }
    },
  });

  const reviewMut = useMutation({
    mutationFn: (opts: {
      itemId?: number;
      decision: 'approved' | 'rejected';
      note?: string;
      expectedStatus?: string;
      preserveRetained?: boolean;
    }) => {
      const targetId = opts.itemId ?? activeItem?.id;
      if (!targetId) return Promise.reject(new Error('当前未选中可审核样本'));
      return api.reviewItem({
        itemId: targetId,
        decision: opts.decision,
        note: opts.note ?? '',
        clientSessionId,
        baseVersion: loadedVersionRef.current,
        expectedStatus: opts.expectedStatus,
      });
    },
    onMutate: (vars) => ({
      itemId: vars.itemId ?? activeItem?.id,
      datasetId,
      clientSessionId,
      epoch: activationEpochRef.current,
    }),
    onSuccess: (res, vars, context) => {
      const releasedId = vars.itemId ?? res.item?.id ?? context?.itemId;
      if (isSameItemReactivation(releasedId, context?.epoch)) return;
      if (releasedId !== undefined) {
        markIntentionalRelease(releasedId);
        clearLease(releasedId);
        if (!vars.preserveRetained) clearRetainedSnapshot(releasedId);
      }
      if (res.item) patchItem(res.item);
      qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      if (releasedId !== undefined) {
        qc.invalidateQueries({ queryKey: ['item-history', releasedId] });
      }
    },
    onError: (err, vars, context) => {
      const itemId = vars.itemId ?? context?.itemId;
      if (itemId !== undefined) {
        tagErrorScope(err, {
          itemId,
          datasetId,
          clientSessionId,
          epoch: context?.epoch,
        });
      }
    },
  });

  const rollbackMut = useMutation({
    mutationFn: (version: number) => {
      const targetId = activeItem?.id;
      if (!targetId) return Promise.reject(new Error('当前未选中样本'));
      return api.rollbackAnnotation({ itemId: targetId, version, clientSessionId });
    },
    onMutate: () => ({
      itemId: activeItem?.id,
      datasetId,
      clientSessionId,
      epoch: activationEpochRef.current,
    }),
    onSuccess: (res, _ver, context) => {
      const rolledId = res.item?.id ?? context?.itemId;
      if (isSameItemReactivation(rolledId, context?.epoch)) return;
      const current = rolledId !== undefined && isItemStillCurrent(rolledId, context?.epoch);
      if (current) {
        setHistoryOpen(false);
        editSeqRef.current = 0;
        savedSeqRef.current = 0;
        ackedSeqRef.current = 0;
        baseDirtyRef.current = false;
        setIsDirty(false);
      }
      if (rolledId !== undefined) {
        markIntentionalRelease(rolledId);
        clearLease(rolledId);
      }
      if (res.item && current) {
        const nextDraft = draftFromItem(res.item);
        draftRef.current = nextDraft;
        setDraft(nextDraft);
        setUndoStack([]);
        setRedoStack([]);
        setSelectedIdx(null);
        setHoverIdx(null);
        setHoverHandle(null);
        setHoverVertex(null);
        setHoverEdge(null);
        setHiddenSet(new Set());
        setLabelPicker(null);
        loadedVersionRef.current = res.item.annotation_version;
        loadedItemRef.current = { id: res.item.id, ver: res.item.annotation_version };
        patchItem(res.item);
      }
      clearRetainedSnapshot(rolledId);
      qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      if (rolledId !== undefined) {
        qc.invalidateQueries({ queryKey: ['item-history', rolledId] });
      }
      if (current) notify('已回滚至所选版本');
    },
    onError: (err: unknown, _ver, context) => {
      const tagged = getErrorScope(err);
      const itemId = context?.itemId ?? tagged?.itemId;
      const epoch = context?.epoch ?? tagged?.epoch;
      if (itemId !== undefined && !isItemStillCurrent(itemId, epoch)) return;
      if (handleSubmitError(err, 'draft', itemId)) return;
      const msg = err instanceof Error && err.message ? err.message : '';
      notify(msg ? `回滚失败：${msg}` : '回滚失败');
    },
  });

  const updateClassesMut = useMutation({
    mutationFn: (opts: { classes: DatasetClassSpec[]; baseClassesVersion?: number }) =>
      api.updateDatasetClasses(datasetId, opts.classes, opts.baseClassesVersion),
    onSuccess: (res) => {
      setClassError('');
      patchClassesInCache(res.dataset.classes, res.dataset.classes_version);
      qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      qc.invalidateQueries({ queryKey: ['datasets'] });
    },
    onError: (err: unknown) => {
      const code = apiErrorCode(err);
      const msg = err instanceof Error ? err.message : '';
      if (code === 'class_in_use' || msg.includes('class_in_use')) {
        setClassError('该标签已被标注使用，请先修改或删除对应标注');
      } else if (isClassesVersionConflict(err) || msg.includes('classes_version_conflict')) {
        setClassError('标签列表刚被他人更新，已自动刷新，请重新操作');
        qc.invalidateQueries({ queryKey: ['dataset-items', datasetId] });
      } else {
        setClassError(msg || '更新标签失败');
      }
    },
  });

  const createOrFindClass = useCallback(
    async (rawLabel: string): Promise<number | null> => {
      const trimmed = rawLabel.trim();
      if (!trimmed || !dataset) return null;
      const isSegDataset = dataset.task_type === 'seg';
      const tryList = async (clsList: DatasetClassSpec[], baseVer?: number): Promise<number> => {
        const existing = clsList.find(
          (c) =>
            (c.label || '').trim().toLowerCase() === trimmed.toLowerCase() ||
            (c.name || '').trim().toLowerCase() === trimmed.toLowerCase(),
        );
        if (existing) return existing.id;
        const ids = clsList.map((c) => c.id);
        const nextId = isSegDataset ? Math.max(0, ...ids) + 1 : Math.max(-1, ...ids) + 1;
        const newCls: DatasetClassSpec = {
          id: nextId,
          name: trimmed,
          label: trimmed,
          color: [0, 113, 227, 160],
        };
        await updateClassesMut.mutateAsync({ classes: [...clsList, newCls], baseClassesVersion: baseVer });
        notify(`已新建标签「${trimmed}」`);
        return nextId;
      };

      try {
        return await tryList(dataset.classes, dataset.classes_version);
      } catch (err) {
        if (isClassesVersionConflict(err) && err.data?.dataset) {
          return await tryList(err.data.dataset.classes, err.data.classes_version);
        }
        throw err;
      }
    },
    [dataset, notify, updateClassesMut],
  );

  return {
    historyQ,
    releaseMut,
    submitMut,
    reviewMut,
    rollbackMut,
    updateClassesMut,
    createOrFindClass,
  };
}

export type AnnotationMutations = ReturnType<typeof useAnnotationMutations>;
