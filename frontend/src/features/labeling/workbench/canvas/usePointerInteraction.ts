import { useRef } from 'react';
import type React from 'react';
import type { DraftAccess } from '../draft';
import type { WorkbenchState } from '../session';
import type { DragStateOrNull } from '../types';
import type { BrushPainting } from './useBrushPainting';
import type { ShapeEditing } from './useShapeEditing';
import { applyDragTransform, updateCreateBoxDrag } from './interaction/drawHandlers';
import { resolveHover } from './interaction/editHandlers';
import { computePanMove } from './interaction/panHandlers';
import { createPointerDownHandler } from './interaction/pointerDownHandler';
import { resolvePickerHit, type PointerHitContext } from './interaction/pointerTargets';
import { usePointerLifecycle } from './usePointerLifecycle';

/** Canvas DOM + pointer-drag refs owned by the canvas module. */
export function useCanvasRefs() {
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragRef = useRef<DragStateOrNull>(null);
  return { canvasWrapRef, canvasRef, dragRef };
}

export type CanvasRefs = ReturnType<typeof useCanvasRefs>;

/** Canvas pointer interactions shared symmetrically by YOLO (box) and Seg (polygon/brush) modes. */
export function usePointerInteraction({
  state,
  dragRef,
  draftAccess,
  isSeg,
  lockedByOther,
  canvasReady,
  editing,
  brush,
  drawCanvas,
  activeItemId,
}: {
  state: WorkbenchState;
  dragRef: CanvasRefs['dragRef'];
  draftAccess: DraftAccess;
  isSeg: boolean;
  lockedByOther: boolean;
  canvasReady: boolean;
  editing: ShapeEditing;
  brush: BrushPainting;
  drawCanvas: () => void;
  activeItemId: number | null;
}) {
  const {
    draft,
    setDraft,
    hiddenKeys,
    lockedKeys,
    selectedTarget,
    setSelectedTarget,
    setHoverTarget,
    setHoverHandle,
    setHoverVertex,
    setHoverEdge,
    setCursorLocal,
    setCursorNorm,
    setCanvasCursor,
    tool,
    twoClickAnchor,
    setTwoClickAnchor,
    drawingPoly,
    setDrawingPoly,
    labelPicker,
    pan,
    setPan,
  } = state;
  const { commitDraft, getLocalAndTransform, openPickerForShape, finalizeNewBox, finishPolygon } =
    editing;

  const hitCtx: PointerHitContext = {
    draft,
    hiddenKeys,
    lockedKeys,
    selectedTarget,
    activeItemId,
  };

  const lifecycle = usePointerLifecycle({
    state,
    dragRef,
    draftAccess,
    brush,
    drawCanvas,
    activeItemId,
    lockedByOther,
  });
  const {
    cursorForTool,
    dragInvalidated,
    invalidateActiveDrag,
    cancelActiveDrag,
    releaseCapture,
  } = lifecycle;

  const handlePointerDown = createPointerDownHandler({
    state,
    dragRef,
    editing,
    brush,
    hitCtx,
    lifecycle,
    activeItemId,
    isSeg,
    lockedByOther,
    canvasReady,
  });

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const info = getLocalAndTransform(e.clientX, e.clientY);
    if (info) {
      setCursorLocal({ x: info.lx, y: info.ly });
      setCursorNorm(info.norm);
    }

    const d = dragRef.current;
    if (d) {
      const invalidated = dragInvalidated(d);
      if (invalidated) {
        invalidateActiveDrag(d, invalidated);
        return;
      }
      if (d.kind === 'pan') {
        setPan(computePanMove(d, e.clientX, e.clientY));
        return;
      }
      if (!info) return;
      if (d.kind === 'brush-stroke') {
        brush.continueStroke(info.norm);
        return;
      }
      if (d.kind === 'create-box') {
        updateCreateBoxDrag(d, info.norm, e.clientX, e.clientY);
        drawCanvas();
        return;
      }
      d.moved = true;
      const prev = draftAccess.read();
      const next = applyDragTransform(d, info.norm, prev);
      draftAccess.write(next);
      setDraft(next);
      return;
    }

    // Hover feedback when not dragging
    if (!info) return;
    const hover = resolveHover({ ctx: hitCtx, info, isSeg, tool, lockedByOther });
    setHoverTarget(hover.target);
    setHoverHandle(hover.handle);
    setHoverVertex(hover.vertex);
    setHoverEdge(hover.edge);
    setCanvasCursor(hover.cursor);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    releaseCapture(e);
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;

    // A stale pointerup after lock loss or an item switch must not finalize/commit the gesture.
    const invalidated = dragInvalidated(d);
    if (invalidated) {
      invalidateActiveDrag(d, invalidated);
      return;
    }

    if (d.kind === 'pan') {
      setCanvasCursor(cursorForTool());
      return;
    }
    if (d.kind === 'brush-stroke') {
      brush.endStroke();
      setCanvasCursor(cursorForTool());
      return;
    }
    if (d.kind === 'create-box') {
      if (d.moved) {
        finalizeNewBox(d.start, d.cur);
      } else {
        // LabelImg 2-click box mode: lock first corner
        setTwoClickAnchor(d.start);
        drawCanvas();
      }
      return;
    }
    if (d.kind === 'move-vertex') {
      setCanvasCursor('move');
    }
    if (d.moved) {
      commitDraft(draftAccess.read(), d.origDraft);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    releaseCapture(e);
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    cancelActiveDrag(d);
  };

  /** Shared selection + label-picker opening for context-menu and double-click on a shape. */
  const pickShapeAt = (norm: [number, number], clientX: number, clientY: number) => {
    const hit = resolvePickerHit(hitCtx, isSeg, norm);
    if (!hit) return;
    setSelectedTarget(hit.target);
    if (hit.locked) return;
    openPickerForShape(hit.target, clientX, clientY, false, true);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (lockedByOther || !canvasReady) return;
    if (twoClickAnchor) {
      setTwoClickAnchor(null);
      return;
    }
    if (drawingPoly.length > 0) {
      setDrawingPoly([]);
      return;
    }
    const info = getLocalAndTransform(e.clientX, e.clientY);
    if (!info) return;
    pickShapeAt(info.norm, e.clientX, e.clientY);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isSeg && drawingPoly.length >= 3) {
      if (lockedByOther || !canvasReady) {
        // Drop the pending outline instead of finishing it while read-only/unloaded.
        setDrawingPoly([]);
        return;
      }
      finishPolygon();
      return;
    }
    if (tool === 'edit' && !lockedByOther && canvasReady) {
      const info = getLocalAndTransform(e.clientX, e.clientY);
      if (!info) return;
      pickShapeAt(info.norm, e.clientX, e.clientY);
    }
  };

  return {
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    handleContextMenu,
    handleDoubleClick,
  };
}

export type PointerInteraction = ReturnType<typeof usePointerInteraction>;
