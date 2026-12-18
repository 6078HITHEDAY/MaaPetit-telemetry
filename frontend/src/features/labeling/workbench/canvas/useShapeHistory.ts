import { useCallback } from 'react';
import type { DraftRuntime } from '../draft/useDraftRuntime';
import type { WorkbenchState } from '../session/useWorkbenchState';
import type { LabelState } from '../types';
import { cloneLabelState } from '../workbenchUtils';

const MAX_UNDO_DEPTH = 30;

/**
 * Undo / redo history stack for canvas edits.
 * Tracks `runtime.baseDirtyRef` so reverting a newly drawn shape via `revertPendingNew` after
 * `mergeToCanvas` (where `undoStack` was cleared while `isDirty` remained `true`) NEVER wipes
 * `isDirty` back to `false`.
 */
export function useShapeHistory({
  state,
  runtime,
}: {
  state: Pick<
    WorkbenchState,
    'draft' | 'setDraft' | 'undoStack' | 'setUndoStack' | 'redoStack' | 'setRedoStack' | 'setIsDirty' | 'setSelectedIdx' | 'setLabelPicker'
  >;
  runtime: Pick<DraftRuntime, 'draftRef' | 'editSeqRef' | 'baseDirtyRef'>;
}) {
  const {
    draft,
    setDraft,
    undoStack,
    setUndoStack,
    redoStack,
    setRedoStack,
    setIsDirty,
    setSelectedIdx,
    setLabelPicker,
  } = state;
  const { draftRef, editSeqRef, baseDirtyRef } = runtime;

  const commitDraft = useCallback(
    (next: LabelState, prevOverride?: LabelState) => {
      const base = prevOverride ?? draftRef.current;
      setUndoStack((u) => {
        if (u.length >= MAX_UNDO_DEPTH) {
          // Dropping the oldest clean base snapshot means popping to the bottom is still dirty.
          baseDirtyRef.current = true;
        }
        return [...u.slice(-(MAX_UNDO_DEPTH - 1)), cloneLabelState(base)];
      });
      setRedoStack([]);
      draftRef.current = next;
      setDraft(next);
      editSeqRef.current += 1;
      setIsDirty(true);
    },
    [baseDirtyRef, draftRef, editSeqRef, setDraft, setIsDirty, setRedoStack, setUndoStack],
  );

  const undo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((u) => u.slice(0, -1));
    setRedoStack((r) => [...r, cloneLabelState(draft)]);
    draftRef.current = prev;
    setDraft(prev);
    setSelectedIdx(null);
    setLabelPicker(null);
    editSeqRef.current += 1;
    setIsDirty(true);
  }, [draft, draftRef, editSeqRef, setDraft, setIsDirty, setLabelPicker, setRedoStack, setSelectedIdx, setUndoStack, undoStack]);

  const redo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, cloneLabelState(draft)]);
    draftRef.current = next;
    setDraft(next);
    setSelectedIdx(null);
    setLabelPicker(null);
    editSeqRef.current += 1;
    setIsDirty(true);
  }, [draft, draftRef, editSeqRef, redoStack, setDraft, setIsDirty, setLabelPicker, setRedoStack, setSelectedIdx, setUndoStack]);

  /**
   * Reverts a newly drawn shape whose label picker was cancelled, without leaving a ghost entry
   * in `undoStack` and without falsely clearing `isDirty` when `baseDirtyRef` is true.
   */
  const revertPendingNew = useCallback((): boolean => {
    if (undoStack.length === 0) return false;
    const prev = undoStack[undoStack.length - 1];
    const remainingDepth = undoStack.length - 1;
    setUndoStack((u) => u.slice(0, -1));
    draftRef.current = prev;
    setDraft(prev);
    setIsDirty(baseDirtyRef.current || remainingDepth > 0);
    return true;
  }, [baseDirtyRef, draftRef, setDraft, setIsDirty, setUndoStack, undoStack]);

  return {
    commitDraft,
    undo,
    redo,
    revertPendingNew,
  };
}
