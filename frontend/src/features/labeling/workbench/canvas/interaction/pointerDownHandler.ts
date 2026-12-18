import type React from 'react';
import { boxKey, findPolygonById } from '../../draft';
import type { WorkbenchState } from '../../session';
import { createBoxCreateDrag } from './drawHandlers';
import {
  createMoveBoxDrag,
  createMovePolyDrag,
  createMoveVertexDrag,
  createResizeBoxDrag,
  selectedEdgeHit,
} from './editHandlers';
import { createPanDrag, isPanPointerDown } from './panHandlers';
import {
  findBoxHandleHit,
  findVertexHit,
  hitBoxBodyAt,
  hitBrushAt,
  hitPolygonAt,
  type PointerHitContext,
} from './pointerTargets';
import type { CanvasRefs } from '../usePointerInteraction';
import type { BrushPainting } from '../useBrushPainting';
import type { PointerLifecycle } from '../usePointerLifecycle';
import type { ShapeEditing } from '../useShapeEditing';

export function createPointerDownHandler({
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
}: {
  state: WorkbenchState;
  dragRef: CanvasRefs['dragRef'];
  editing: ShapeEditing;
  brush: BrushPainting;
  hitCtx: PointerHitContext;
  lifecycle: PointerLifecycle;
  activeItemId: number | null;
  isSeg: boolean;
  lockedByOther: boolean;
  canvasReady: boolean;
}): (e: React.PointerEvent<HTMLCanvasElement>) => void {
  const {
    draft,
    lockedKeys,
    selectedTarget,
    setSelectedTarget,
    setCanvasCursor,
    tool,
    twoClickAnchor,
    setTwoClickAnchor,
    drawingPoly,
    setDrawingPoly,
    labelPicker,
    pan,
  } = state;
  const {
    getLocalAndTransform,
    finalizeNewBox,
    finishPolygon,
    insertPolygonVertex,
    deletePolygonVertex,
    cancelNewPicker,
  } = editing;
  const { gestureItemIdRef } = lifecycle;

  return (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (labelPicker) {
      cancelNewPicker();
      return;
    }
    if (!canvasReady) return;

    // Capture the pointer for every drag so the matching pointerup is still delivered to the
    // canvas when the button is released outside of it.
    const capturePointer = () => {
      gestureItemIdRef.current = activeItemId;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore: capture is best-effort (e.g. pointer already released)
      }
    };

    const info = getLocalAndTransform(e.clientX, e.clientY);

    // Alt+click on an unlocked polygon vertex deletes it (min-3 guard). Read-only or locked
    // vertices fall through to Alt+drag pan so the viewport remains manipulable.
    if (e.button === 0 && e.altKey && isSeg && tool === 'edit' && info && !lockedByOther) {
      const vertexHit = findVertexHit(hitCtx, info, true);
      if (vertexHit && !vertexHit.locked) {
        e.preventDefault();
        deletePolygonVertex(vertexHit.polygonId, vertexHit.ptIdx);
        return;
      }
    }

    // Middle-click, Shift+drag or Alt+drag pans in any mode
    if (isPanPointerDown(e.button, e.altKey, e.shiftKey)) {
      e.preventDefault();
      capturePointer();
      dragRef.current = createPanDrag(e.clientX, e.clientY, pan);
      setCanvasCursor('grabbing');
      return;
    }
    if (e.button !== 0 || lockedByOther) return;
    if (!info) return;

    if (isSeg && (tool === 'brush' || tool === 'eraser')) {
      const targetId = brush.beginStroke(info.norm, tool === 'eraser');
      if (targetId) {
        capturePointer();
        dragRef.current = { kind: 'brush-stroke', targetId };
      }
      return;
    }
    if (tool === 'brush' || tool === 'eraser') return;

    if (tool === 'draw') {
      if (isSeg) {
        // Magnetic close on vertex 0
        if (drawingPoly.length >= 3) {
          const sx0 = info.tf.ox + drawingPoly[0][0] * info.tf.drawW;
          const sy0 = info.tf.oy + drawingPoly[0][1] * info.tf.drawH;
          if (Math.hypot(info.lx - sx0, info.ly - sy0) <= 12) {
            finishPolygon();
            return;
          }
        }
        setDrawingPoly((prev) => [...prev, info.norm]);
        return;
      }

      // YOLO Draw: check if completing a 2-click box
      if (twoClickAnchor) {
        const anchor = twoClickAnchor;
        setTwoClickAnchor(null);
        finalizeNewBox(anchor, info.norm);
        return;
      }
      setSelectedTarget(null);
      capturePointer();
      dragRef.current = createBoxCreateDrag(info.norm, e.clientX, e.clientY);
      return;
    }

    // Edit Mode: check handles / vertices first (selected first, then any visible shape), then bodies
    if (!isSeg) {
      const handleHit = findBoxHandleHit(hitCtx, info, false);
      if (handleHit) {
        setSelectedTarget({ kind: 'box', idx: handleHit.idx });
        capturePointer();
        dragRef.current = createResizeBoxDrag(
          handleHit.idx,
          handleHit.kind,
          draft.boxes[handleHit.idx],
          draft,
        );
        return;
      }
      const hitIdx = hitBoxBodyAt(hitCtx, info.norm);
      if (hitIdx >= 0) {
        setSelectedTarget({ kind: 'box', idx: hitIdx });
        // Locked regions may be selected for inspection but never moved or resized.
        if (lockedKeys.has(boxKey(hitIdx))) return;
        capturePointer();
        dragRef.current = createMoveBoxDrag(hitIdx, info.norm, draft.boxes[hitIdx], draft);
        return;
      }
      setSelectedTarget(null);
      return;
    }

    // Seg Edit Mode — vertex drag
    const vertexHit = findVertexHit(hitCtx, info, false);
    if (vertexHit) {
      setSelectedTarget({ kind: 'polygon', id: vertexHit.polygonId });
      setCanvasCursor('move');
      capturePointer();
      dragRef.current = createMoveVertexDrag(vertexHit.polygonId, vertexHit.ptIdx, draft);
      return;
    }

    // Selected polygon edge click inserts a vertex at the projected segment point.
    const edgeHit = selectedEdgeHit(hitCtx, info);
    if (edgeHit && selectedTarget?.kind === 'polygon') {
      insertPolygonVertex(selectedTarget.id, edgeHit.edge.segIdx, edgeHit.edge.point);
      return;
    }

    // Body: brush regions are on top of polygons and are selected by edit-click (then painted via
    // brush/eraser tool). Locked bodies may be selected but not moved.
    const brushHit = hitBrushAt(hitCtx, info.norm);
    if (brushHit) {
      setSelectedTarget({ kind: 'brush', id: brushHit.id });
      return;
    }
    const polyHit = hitPolygonAt(hitCtx, info.norm);
    if (polyHit) {
      setSelectedTarget({ kind: 'polygon', id: polyHit.id });
      if (polyHit.locked) return;
      const hit = findPolygonById(draft.polygons, polyHit.id);
      if (!hit) return;
      capturePointer();
      dragRef.current = createMovePolyDrag(polyHit.id, info.norm, hit.polygon, draft);
      return;
    }
    setSelectedTarget(null);
  };
}
