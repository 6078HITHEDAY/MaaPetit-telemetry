import { useCallback, useLayoutEffect, useRef } from 'react';
import type { InFlightSave, LabelState, SaveSnapshot } from '../types';

export interface DraftRuntimeSyncInput {
  itemId: number | null;
  taskType: 'yolo' | 'seg' | undefined;
  draft: LabelState;
  clientSessionId: string;
  hasLease: boolean;
  isDirty: boolean;
  autoSave: boolean;
  lockedByOther: boolean;
  saveBlocked: boolean;
  needsRevalidation: boolean;
  datasetId: string;
  status: string;
  approvedEditable: boolean;
}

/**
 * Owns mutable draft runtime refs (synced exclusively in `useLayoutEffect`, never during render)
 * plus activation epoch tracking so stale async responses from `A -> B -> A` are ignored safely.
 */
export function useDraftRuntime(clientSessionId: string) {
  const draftRef = useRef<LabelState>({ boxes: [], polygons: [] });
  const loadedItemRef = useRef<{ id: number; ver: number } | null>(null);
  const loadedVersionRef = useRef<number>(0);
  const editSeqRef = useRef(0);
  const savedSeqRef = useRef(0);
  const ackedSeqRef = useRef(0);
  /** True when the bottom of undoStack already carries unsaved changes (e.g. after mergeToCanvas). */
  const baseDirtyRef = useRef(false);
  const inFlightSaveRef = useRef<InFlightSave | null>(null);
  const pendingNoticeRef = useRef<string | null>(null);
  const unloadKeepaliveSentRef = useRef(false);
  const activationEpochRef = useRef(0);
  const lastActivationKeyRef = useRef<string>('');
  const latestSaveRef = useRef<SaveSnapshot>({
    itemId: null,
    taskType: undefined,
    boxes: [],
    polygons: [],
    baseVersion: 0,
    clientSessionId,
    hasLease: false,
    isDirty: false,
    autoSave: true,
    lockedByOther: false,
    saveBlocked: false,
    needsRevalidation: false,
    datasetId: '',
    status: '',
    approvedEditable: false,
  });

  const syncServerVersion = useCallback(
    (itemId: number, version: number, mode: 'max' | 'set') => {
      if (loadedItemRef.current?.id !== itemId) return;
      const nextVer = mode === 'set' ? version : Math.max(loadedVersionRef.current, version);
      loadedVersionRef.current = nextVer;
      loadedItemRef.current = { id: itemId, ver: nextVer };
    },
    [],
  );

  return {
    draftRef,
    loadedItemRef,
    loadedVersionRef,
    editSeqRef,
    savedSeqRef,
    ackedSeqRef,
    baseDirtyRef,
    inFlightSaveRef,
    pendingNoticeRef,
    unloadKeepaliveSentRef,
    activationEpochRef,
    lastActivationKeyRef,
    latestSaveRef,
    syncServerVersion,
  };
}

export type DraftRuntime = ReturnType<typeof useDraftRuntime>;

/** Syncs latest render state into `DraftRuntime` refs after commit (zero render-time ref writes). */
export function useDraftRuntimeSync(runtime: DraftRuntime, input: DraftRuntimeSyncInput) {
  const {
    itemId,
    taskType,
    draft,
    clientSessionId,
    hasLease,
    isDirty,
    autoSave,
    lockedByOther,
    saveBlocked,
    needsRevalidation,
    datasetId,
    status,
    approvedEditable,
  } = input;

  useLayoutEffect(() => {
    const activationKey = `${datasetId}\u0000${itemId ?? ''}`;
    if (runtime.lastActivationKeyRef.current !== activationKey) {
      runtime.lastActivationKeyRef.current = activationKey;
      runtime.activationEpochRef.current += 1;
      runtime.inFlightSaveRef.current = null;
      runtime.pendingNoticeRef.current = null;
    }
    runtime.draftRef.current = draft;
    runtime.latestSaveRef.current = {
      itemId,
      taskType,
      boxes: draft.boxes,
      polygons: draft.polygons,
      baseVersion: runtime.loadedVersionRef.current,
      clientSessionId,
      hasLease,
      isDirty,
      autoSave,
      lockedByOther,
      saveBlocked,
      needsRevalidation,
      datasetId,
      status,
      approvedEditable,
    };
  }, [
    runtime,
    itemId,
    taskType,
    draft,
    clientSessionId,
    hasLease,
    isDirty,
    autoSave,
    lockedByOther,
    saveBlocked,
    needsRevalidation,
    datasetId,
    status,
    approvedEditable,
  ]);
}

export function isDraftItemActive(
  runtime: Pick<DraftRuntime, 'latestSaveRef' | 'loadedItemRef' | 'activationEpochRef'>,
  session: { isActiveItem: (id: number) => boolean; isCurrentItem: (id: number) => boolean },
  itemId: number,
  ctx?: { datasetId?: string; clientSessionId?: string; epoch?: number },
): boolean {
  if (ctx?.epoch !== undefined && runtime.activationEpochRef.current !== ctx.epoch) return false;
  const s = runtime.latestSaveRef.current;
  if (ctx?.datasetId !== undefined && s.datasetId !== ctx.datasetId) return false;
  if (ctx?.clientSessionId !== undefined && s.clientSessionId !== ctx.clientSessionId) return false;
  if (s.itemId !== itemId) return false;
  if (!session.isActiveItem(itemId) && !session.isCurrentItem(itemId)) return false;
  return true;
}
