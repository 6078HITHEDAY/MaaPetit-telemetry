import { useCallback, useRef } from 'react';
import { cloneLabelState } from '../draft';
import type { DraftAccess } from '../draft';
import type { WorkbenchState } from '../session';
import type { LabelState } from '../types';
import { clearBrushBitmapCache, removeBrushBitmapEntryByBrushId } from './brushBitmapCache';
import {
  computeBoxIndexTransition,
  draftHasTarget,
  remapBoxViewKeys,
  type BoxIndexTransition,
} from './shapeGeometry';

/**
 * Undo/redo snapshot history and draft commits. Structural box-slot transitions live alongside
 * (not inside) snapshot history: snapshot objects are WeakMap keys, so external undo/redo resets
 * simply drop unreachable entries.
 */
export function useShapeHistory({
  state,
  draftAccess,
  lockedByOther,
  canvasReady,
}: {
  state: WorkbenchState;
  draftAccess: DraftAccess;
  lockedByOther: boolean;
  canvasReady: boolean;
}) {
  const {
    setDraft,
    undoStack,
    setUndoStack,
    redoStack,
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
    labelPicker,
  } = state;

  const undoBoxTransitions = useRef(new WeakMap<LabelState, BoxIndexTransition>()).current;
  const redoBoxTransitions = useRef(new WeakMap<LabelState, BoxIndexTransition>()).current;

  const commitDraft = useCallback(
    (next: LabelState, prevOverride?: LabelState, deletedBoxIdx?: number) => {
      // Read-only/lease loss or an unloaded image can race an async handler (button click,
      // keyboard shortcut, pointerup); never commit a new edit in that state.
      if (lockedByOther || !canvasReady) return;
      // Read the latest draft from a ref (not the render closure) so a fast pointerup never
      // commits a stale draft and snaps the last drag movement back.
      const base = prevOverride ?? draftAccess.read();
      const snapshot = cloneLabelState(base);
      undoBoxTransitions.set(
        snapshot,
        computeBoxIndexTransition(base.boxes, next.boxes, deletedBoxIdx),
      );
      setUndoStack((u) => [...u.slice(-29), snapshot]);
      setRedoStack([]);
      draftAccess.write(next);
      setDraft(next);
      draftAccess.bumpEditSeq();
      setIsDirty(true);
    },
    [
      canvasReady,
      draftAccess,
      lockedByOther,
      setDraft,
      setRedoStack,
      setIsDirty,
      setUndoStack,
      undoBoxTransitions,
    ],
  );

  /**
   * Undo/redo intentionally clears only selection/hover/picker. Hidden/locked keys are view state
   * keyed by stable region ids and are deliberately not part of snapshot history; only the
   * index-keyed box slots are remapped structurally so view state stays attached to the same box.
   */
  const resetTransientSelection = useCallback(() => {
    setSelectedTarget(null);
    setHoverTarget(null);
    setHoverHandle(null);
    setHoverVertex(null);
    setHoverEdge(null);
    setLabelPicker(null);
  }, [
    setHoverEdge,
    setHoverHandle,
    setHoverTarget,
    setHoverVertex,
    setLabelPicker,
    setSelectedTarget,
  ]);

  const undo = useCallback(() => {
    if (lockedByOther || !canvasReady) return;
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    const current = draftAccess.read();
    const transition =
      undoBoxTransitions.get(prev) ?? computeBoxIndexTransition(prev.boxes, current.boxes);
    const currentSnapshot = cloneLabelState(current);
    redoBoxTransitions.set(currentSnapshot, transition);
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, currentSnapshot]);
    const map = transition.nextToPrev;
    setHiddenKeys((keys) => remapBoxViewKeys(keys, map));
    setLockedKeys((keys) => remapBoxViewKeys(keys, map));
    clearBrushBitmapCache();
    draftAccess.write(prev);
    setDraft(prev);
    resetTransientSelection();
    draftAccess.bumpEditSeq();
    setIsDirty(true);
  }, [
    canvasReady,
    draftAccess,
    lockedByOther,
    redoBoxTransitions,
    resetTransientSelection,
    setDraft,
    setHiddenKeys,
    setLockedKeys,
    setRedoStack,
    setIsDirty,
    setUndoStack,
    undoBoxTransitions,
    undoStack,
  ]);

  const redo = useCallback(() => {
    if (lockedByOther || !canvasReady) return;
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    const current = draftAccess.read();
    const transition =
      redoBoxTransitions.get(next) ?? computeBoxIndexTransition(current.boxes, next.boxes);
    const prevSnapshot = cloneLabelState(current);
    undoBoxTransitions.set(prevSnapshot, transition);
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, prevSnapshot]);
    const map = transition.prevToNext;
    setHiddenKeys((keys) => remapBoxViewKeys(keys, map));
    setLockedKeys((keys) => remapBoxViewKeys(keys, map));
    clearBrushBitmapCache();
    draftAccess.write(next);
    setDraft(next);
    resetTransientSelection();
    draftAccess.bumpEditSeq();
    setIsDirty(true);
  }, [
    canvasReady,
    draftAccess,
    lockedByOther,
    redoBoxTransitions,
    redoStack,
    resetTransientSelection,
    setDraft,
    setHiddenKeys,
    setLockedKeys,
    setRedoStack,
    setIsDirty,
    setUndoStack,
    undoBoxTransitions,
  ]);

  const cancelNewPicker = useCallback(() => {
    if (!labelPicker) return;
    const target = labelPicker.target;
    if (labelPicker.isNew) {
      const current = draftAccess.read();
      if (draftHasTarget(current, target)) {
        if (undoStack.length > 0) {
          const prev = undoStack[undoStack.length - 1];
          if (!draftHasTarget(prev, target)) {
            // Genuine newly drawn shape: revert it cleanly without leaving a ghost undo entry.
            const transition =
              undoBoxTransitions.get(prev) ??
              computeBoxIndexTransition(prev.boxes, current.boxes);
            setHiddenKeys((keys) => remapBoxViewKeys(keys, transition.nextToPrev));
            setLockedKeys((keys) => remapBoxViewKeys(keys, transition.nextToPrev));
            setUndoStack((u) => u.slice(0, -1));
            clearBrushBitmapCache();
            draftAccess.write(prev);
            draftAccess.bumpEditSeq();
            setDraft(prev);
            // If any earlier undo entry remains, that earlier edit may still be unsaved; keep the
            // draft dirty. The single-entry case restores the state from before the new shape.
            setIsDirty(undoStack.length > 1);
            if (target.kind === 'brush') removeBrushBitmapEntryByBrushId(target.id);
            setSelectedTarget(null);
          }
          // Target already existed in the last snapshot: an existing shape was flagged
          // isNew by mistake. Only close the picker without touching draft/undo history.
        }
        // Without an undo snapshot there is no proof the target was newly drawn; closing the
        // picker is the only safe action (deleting here would destroy an existing shape).
      }
    }
    setLabelPicker(null);
  }, [
    draftAccess,
    labelPicker,
    setDraft,
    setHiddenKeys,
    setIsDirty,
    setLabelPicker,
    setLockedKeys,
    setSelectedTarget,
    setUndoStack,
    undoBoxTransitions,
    undoStack,
  ]);

  return { commitDraft, undo, redo, resetTransientSelection, cancelNewPicker };
}
