import { useEffect } from 'react';
import type { DatasetItem } from '../../../../api/types';
import type { WorkbenchState } from '../session/useWorkbenchState';
import { draftFromItem } from '../workbenchUtils';
import type { DraftRuntime } from './useDraftRuntime';

/**
 * Syncs `activeItem` into the draft layer.
 * - Handles `A -> null -> A` cleanly by resetting `loadedItemRef`, draft, history, and view state
 *   when `activeItem` becomes `undefined`, preventing stale edits from resurrecting.
 * - Preserves viewport when the same item updates cleanly; guards against stale cache payloads
 *   regressing `loadedVersionRef`.
 */
export function useDraftSync({
  state,
  runtime,
  activeItem,
  isDirty,
}: {
  state: WorkbenchState;
  runtime: DraftRuntime;
  activeItem: DatasetItem | undefined;
  isDirty: boolean;
}) {
  const {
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
    setTwoClickAnchor,
    setDrawingPoly,
    setLabelPicker,
    setZoom,
    setPan,
  } = state;
  const {
    draftRef,
    loadedItemRef,
    loadedVersionRef,
    editSeqRef,
    savedSeqRef,
    ackedSeqRef,
    baseDirtyRef,
  } = runtime;

  useEffect(() => {
    if (!activeItem) {
      const cur = draftRef.current;
      const alreadyCleared =
        loadedItemRef.current === null &&
        editSeqRef.current === 0 &&
        savedSeqRef.current === 0 &&
        ackedSeqRef.current === 0 &&
        cur.boxes.length === 0 &&
        cur.polygons.length === 0 &&
        !isDirty;
      if (alreadyCleared) return;
      loadedItemRef.current = null;
      loadedVersionRef.current = 0;
      editSeqRef.current = 0;
      savedSeqRef.current = 0;
      ackedSeqRef.current = 0;
      baseDirtyRef.current = false;
      const empty = { boxes: [], polygons: [] };
      draftRef.current = empty;
      setDraft(empty);
      setUndoStack([]);
      setRedoStack([]);
      setIsDirty(false);
      setSelectedIdx(null);
      setHoverIdx(null);
      setHoverHandle(null);
      setHoverVertex(null);
      setHoverEdge(null);
      setHiddenSet(new Set());
      setTwoClickAnchor(null);
      setDrawingPoly([]);
      setLabelPicker(null);
      return;
    }

    const prev = loadedItemRef.current;
    const activeVersion = activeItem.annotation_version || 0;
    const isNewItem = !prev || prev.id !== activeItem.id;
    const versionChanged = Boolean(prev && prev.id === activeItem.id && prev.ver !== activeVersion);

    if (!isNewItem && prev && prev.ver > activeVersion) {
      return;
    }

    if (isNewItem) {
      loadedItemRef.current = { id: activeItem.id, ver: activeVersion };
      loadedVersionRef.current = activeVersion;
      const nextDraft = draftFromItem(activeItem);
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      setUndoStack([]);
      setRedoStack([]);
      editSeqRef.current = 0;
      savedSeqRef.current = 0;
      ackedSeqRef.current = 0;
      baseDirtyRef.current = false;
      setIsDirty(false);
      setSelectedIdx(null);
      setHoverIdx(null);
      setHoverHandle(null);
      setHoverVertex(null);
      setHoverEdge(null);
      setHiddenSet(new Set());
      setTwoClickAnchor(null);
      setDrawingPoly([]);
      setLabelPicker(null);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } else if (versionChanged && !isDirty) {
      loadedItemRef.current = { id: activeItem.id, ver: activeVersion };
      loadedVersionRef.current = activeVersion;
      const nextDraft = draftFromItem(activeItem);
      draftRef.current = nextDraft;
      setDraft(nextDraft);
      setUndoStack([]);
      setRedoStack([]);
      baseDirtyRef.current = false;
    } else if (versionChanged) {
      loadedItemRef.current = { id: activeItem.id, ver: activeVersion };
    }
  }, [
    activeItem,
    isDirty,
    ackedSeqRef,
    baseDirtyRef,
    draftRef,
    editSeqRef,
    loadedItemRef,
    loadedVersionRef,
    savedSeqRef,
    setDraft,
    setDrawingPoly,
    setHiddenSet,
    setHoverEdge,
    setHoverHandle,
    setHoverIdx,
    setHoverVertex,
    setIsDirty,
    setLabelPicker,
    setPan,
    setRedoStack,
    setSelectedIdx,
    setTwoClickAnchor,
    setUndoStack,
    setZoom,
  ]);
}
