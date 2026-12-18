import { useEffect, useLayoutEffect, useRef } from 'react';
import type React from 'react';
import type { DraftAccess } from '../draft';
import type { WorkbenchState } from '../session';
import type { DragState } from '../types';
import type { CanvasRefs } from './usePointerInteraction';
import type { BrushPainting } from './useBrushPainting';

export interface GestureInvalidation {
  itemStale: boolean;
  blocked: boolean;
}

/**
 * Shared pointer-gesture lifecycle: cancels stale/read-only drags, installs the window-blur
 * interruption handler, and rolls back in-progress live edits without committing an undo entry.
 */
export function usePointerLifecycle({
  state,
  dragRef,
  draftAccess,
  brush,
  drawCanvas,
  activeItemId,
  lockedByOther,
}: {
  state: WorkbenchState;
  dragRef: CanvasRefs['dragRef'];
  draftAccess: DraftAccess;
  brush: BrushPainting;
  drawCanvas: () => void;
  activeItemId: number | null;
  lockedByOther: boolean;
}) {
  const {
    setDraft,
    tool,
    setPan,
    setCanvasCursor,
    setTwoClickAnchor,
    setDrawingPoly,
    setHoverTarget,
    setHoverHandle,
    setHoverVertex,
    setHoverEdge,
  } = state;

  const cursorForTool = () => {
    if (tool === 'draw') return 'crosshair';
    if (tool === 'brush' || tool === 'eraser') return 'none';
    return 'default';
  };

  /**
   * Discard an in-progress pointer gesture without committing an undo step.
   * `restoreDraft` rolls back live move/resize/vertex writes to the pre-gesture draft; it must be
   * false when the active item changed because the draft now belongs to the new item.
   * `blocked` selects the read-only cursor instead of the tool cursor.
   */
  const finishGesture = (d: DragState, opts: { restoreDraft: boolean; blocked?: boolean }) => {
    if (d.kind === 'pan') {
      if (opts.restoreDraft) setPan({ ...d.origPan });
      setCanvasCursor(opts.blocked ? 'default' : cursorForTool());
      return;
    }
    if (d.kind === 'brush-stroke') {
      // A cancelled/read-only stroke must not commit the partial stroke. Roll the bitmap back
      // (abortStroke clears the live bitmap cache/liveBrushRef/strokeActiveRef) and repaint.
      brush.abortStroke();
      setCanvasCursor(opts.blocked ? 'default' : cursorForTool());
      drawCanvas();
      return;
    }
    if (d.kind === 'create-box') {
      drawCanvas();
      return;
    }
    // Live move/resize writes mutated the draft on every move; restore the pre-gesture draft
    // without adding an undo entry.
    if (opts.restoreDraft) {
      draftAccess.write(d.origDraft);
      setDraft(d.origDraft);
    }
    setCanvasCursor(opts.blocked ? 'default' : d.kind === 'move-vertex' ? 'move' : cursorForTool());
    drawCanvas();
  };

  // Item that owned the current drag gesture; used to reject stale moves/ups after item switches.
  const gestureItemIdRef = useRef<number | null>(activeItemId);
  const prevItemIdRef = useRef<number | null>(activeItemId);

  /** Whether the current drag was invalidated by lock loss/item switch (pointer handlers). */
  const dragInvalidated = (d: DragState): GestureInvalidation | null => {
    const itemStale = gestureItemIdRef.current !== activeItemId;
    // Pan is allowed while read-only, so it only invalidates on an item change.
    const blocked = d.kind !== 'pan' && lockedByOther;
    return itemStale || blocked ? { itemStale, blocked } : null;
  };

  const clearPendingDrawing = (d: DragState) => {
    if (d.kind !== 'pan') {
      setTwoClickAnchor(null);
      setDrawingPoly([]);
    }
  };

  const invalidateActiveDrag = (d: DragState, invalidated: GestureInvalidation) => {
    dragRef.current = null;
    finishGesture(d, { restoreDraft: !invalidated.itemStale, blocked: invalidated.blocked });
    clearPendingDrawing(d);
  };

  /** Cancel a gesture (pointercancel / window blur) with the same invalidation guards as move/up. */
  const cancelActiveDrag = (d: DragState) => {
    dragRef.current = null;
    const invalidated = dragInvalidated(d);
    if (invalidated) {
      invalidateActiveDrag(d, invalidated);
      return;
    }
    finishGesture(d, { restoreDraft: true, blocked: false });
  };
  const cancelActiveDragRef = useRef(cancelActiveDrag);
  useLayoutEffect(() => {
    cancelActiveDragRef.current = cancelActiveDrag;
  });

  // Read-only/lease loss or an item switch mid-gesture must cancel the active drag/stroke and
  // drop pending multi-click drawing state so a later pointermove/pointerup cannot mutate or
  // commit the previous gesture.
  useEffect(() => {
    const itemChanged = prevItemIdRef.current !== activeItemId;
    prevItemIdRef.current = activeItemId;
    if (!lockedByOther && !itemChanged) return;
    const d = dragRef.current;
    if (d) {
      dragRef.current = null;
      finishGesture(d, { restoreDraft: !itemChanged, blocked: lockedByOther });
    }
    setTwoClickAnchor(null);
    setDrawingPoly([]);
    setHoverTarget(null);
    setHoverHandle(null);
    setHoverVertex(null);
    setHoverEdge(null);
    if (lockedByOther) setCanvasCursor('default');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockedByOther, activeItemId]);

  // Losing window focus interrupts a held pointer (alt-tab, devtools, OS dialogs): treat it like
  // pointercancel so a drag/stroke can't stay active and block autosave forever.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBlur = () => {
      const d = dragRef.current;
      if (!d) return;
      cancelActiveDragRef.current(d);
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [dragRef]);

  const releaseCapture = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore: capture may already be gone
    }
  };

  return {
    cursorForTool,
    finishGesture,
    dragInvalidated,
    clearPendingDrawing,
    invalidateActiveDrag,
    cancelActiveDrag,
    releaseCapture,
    gestureItemIdRef,
  };
}

export type PointerLifecycle = ReturnType<typeof usePointerLifecycle>;
