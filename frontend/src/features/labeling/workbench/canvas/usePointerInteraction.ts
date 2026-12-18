import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type React from 'react';
import type { RefObject } from 'react';
import type { SegPolygon, YoloBox } from '../../../../api/types';
import {
  applyBoxResize,
  HANDLE_CURSOR,
  hitTestBoxBody,
  hitTestBoxHandle,
  hitTestPolyEdge,
  hitTestPolygonBody,
  hitTestPolyVertex,
  translatePolygonPoints,
  type CanvasTransform,
  type HandleKind,
} from '../../labelHelpers';
import type { DraftRuntime } from '../draft/useDraftRuntime';
import type { WorkbenchState } from '../session/useWorkbenchState';
import type { DragState, DragStateOrNull } from '../types';
import { cloneLabelState } from '../workbenchUtils';
import type { ShapeEditing } from './useShapeEditing';

function findBoxHandleHit(
  boxes: readonly YoloBox[],
  selectedIdx: number | null,
  hiddenSet: ReadonlySet<number>,
  lx: number,
  ly: number,
  tf: CanvasTransform,
  tol = 9,
): { idx: number; kind: HandleKind } | null {
  if (selectedIdx !== null && boxes[selectedIdx] && !hiddenSet.has(selectedIdx)) {
    const h = hitTestBoxHandle(boxes[selectedIdx], lx, ly, tf, tol);
    if (h) return { idx: selectedIdx, kind: h };
  }
  for (let i = boxes.length - 1; i >= 0; i--) {
    if (hiddenSet.has(i)) continue;
    const h = hitTestBoxHandle(boxes[i], lx, ly, tf, tol);
    if (h) return { idx: i, kind: h };
  }
  return null;
}

function findPolyVertexHit(
  polygons: readonly SegPolygon[],
  selectedIdx: number | null,
  hiddenSet: ReadonlySet<number>,
  lx: number,
  ly: number,
  tf: CanvasTransform,
  tol = 11,
): { polyIdx: number; ptIdx: number } | null {
  if (selectedIdx !== null && polygons[selectedIdx] && !hiddenSet.has(selectedIdx)) {
    const v = hitTestPolyVertex(polygons[selectedIdx], lx, ly, tf, tol);
    if (v >= 0) return { polyIdx: selectedIdx, ptIdx: v };
  }
  for (let i = polygons.length - 1; i >= 0; i--) {
    if (hiddenSet.has(i)) continue;
    const v = hitTestPolyVertex(polygons[i], lx, ly, tf, tol);
    if (v >= 0) return { polyIdx: i, ptIdx: v };
  }
  return null;
}

function findPolyEdgeHit(
  polygons: readonly SegPolygon[],
  selectedIdx: number | null,
  hiddenSet: ReadonlySet<number>,
  lx: number,
  ly: number,
  tf: CanvasTransform,
  tol = 10,
): { polyIdx: number; afterIdx: number; normPt: [number, number]; sx: number; sy: number } | null {
  if (selectedIdx !== null && polygons[selectedIdx] && !hiddenSet.has(selectedIdx)) {
    const eh = hitTestPolyEdge(polygons[selectedIdx], lx, ly, tf, tol);
    if (eh) return { polyIdx: selectedIdx, ...eh };
  }
  for (let i = polygons.length - 1; i >= 0; i--) {
    if (hiddenSet.has(i)) continue;
    const eh = hitTestPolyEdge(polygons[i], lx, ly, tf, tol);
    if (eh) return { polyIdx: i, ...eh };
  }
  return null;
}

function applyDraftDragMove(
  prev: WorkbenchState['draft'],
  d: Exclude<DragState, { kind: 'pan' } | { kind: 'create-box' }>,
  norm: [number, number],
): WorkbenchState['draft'] {
  if (d.kind === 'move-box') {
    const dx = norm[0] - d.start[0];
    const dy = norm[1] - d.start[1];
    return {
      ...prev,
      boxes: prev.boxes.map((b, i) =>
        i === d.idx
          ? {
              ...b,
              cx: Math.max(b.w / 2, Math.min(1 - b.w / 2, d.orig.cx + dx)),
              cy: Math.max(b.h / 2, Math.min(1 - b.h / 2, d.orig.cy + dy)),
            }
          : b,
      ),
    };
  }
  if (d.kind === 'resize-box') {
    const resized = applyBoxResize(d.orig, d.handle, norm);
    return { ...prev, boxes: prev.boxes.map((b, i) => (i === d.idx ? resized : b)) };
  }
  if (d.kind === 'move-vertex') {
    return {
      ...prev,
      polygons: prev.polygons.map((p, i) =>
        i === d.polyIdx ? { ...p, points: p.points.map((pt, vi) => (vi === d.ptIdx ? norm : pt)) } : p,
      ),
    };
  }
  const dx = norm[0] - d.start[0];
  const dy = norm[1] - d.start[1];
  const translated = translatePolygonPoints(d.origPoly.points, dx, dy);
  return {
    ...prev,
    polygons: prev.polygons.map((p, i) => (i === d.polyIdx ? { ...p, points: translated } : p)),
  };
}

function resolveEditHover({
  draft,
  isSeg,
  selectedIdx,
  hiddenSet,
  info,
  shiftKey,
}: {
  draft: WorkbenchState['draft'];
  isSeg: boolean;
  selectedIdx: number | null;
  hiddenSet: Set<number>;
  info: { lx: number; ly: number; tf: CanvasTransform; norm: [number, number] };
  shiftKey: boolean;
}): {
  hoverIdx: number | null;
  hoverHandle: { idx: number; kind: HandleKind } | null;
  hoverVertex: { polyIdx: number; ptIdx: number } | null;
  hoverEdge: { polyIdx: number; afterIdx: number; sx: number; sy: number } | null;
  cursor: string;
} {
  if (!isSeg) {
    const handleHit = findBoxHandleHit(draft.boxes, selectedIdx, hiddenSet, info.lx, info.ly, info.tf);
    if (handleHit) {
      return { hoverIdx: handleHit.idx, hoverHandle: handleHit, hoverVertex: null, hoverEdge: null, cursor: HANDLE_CURSOR[handleHit.kind] };
    }
    const hit = hitTestBoxBody(draft.boxes, hiddenSet, info.norm);
    return { hoverIdx: hit >= 0 ? hit : null, hoverHandle: null, hoverVertex: null, hoverEdge: null, cursor: hit >= 0 ? 'move' : 'default' };
  }
  const vertexHit = findPolyVertexHit(draft.polygons, selectedIdx, hiddenSet, info.lx, info.ly, info.tf);
  if (vertexHit) {
    return { hoverIdx: vertexHit.polyIdx, hoverHandle: null, hoverVertex: vertexHit, hoverEdge: null, cursor: 'move' };
  }
  if (shiftKey) {
    const edgeHit = findPolyEdgeHit(draft.polygons, selectedIdx, hiddenSet, info.lx, info.ly, info.tf);
    if (edgeHit) {
      return {
        hoverIdx: edgeHit.polyIdx,
        hoverHandle: null,
        hoverVertex: null,
        hoverEdge: { polyIdx: edgeHit.polyIdx, afterIdx: edgeHit.afterIdx, sx: edgeHit.sx, sy: edgeHit.sy },
        cursor: 'copy',
      };
    }
  }
  const hit = hitTestPolygonBody(draft.polygons, hiddenSet, info.norm);
  return { hoverIdx: hit >= 0 ? hit : null, hoverHandle: null, hoverVertex: null, hoverEdge: null, cursor: hit >= 0 ? 'move' : 'default' };
}

/**
 * Canvas pointer interactions for YOLO (box) and Seg (polygon) modes.
 * - Exposes `cancelActiveDrag()` for shortcuts, tool switches, `pointercancel`, and `window.blur`.
 * - Checks `dragInvalidated` on move/up/cancel so item switch or lock loss never corrupts drafts.
 * - Clamps whole-polygon drag via bounding box (`translatePolygonPoints`) with zero distortion.
 * - Preserves local Seg `Shift+click` edge vertex insertion and right-click vertex deletion.
 * - Restores read-only cursor cleanly after `Alt+drag` pan release.
 */
export function usePointerInteraction({
  state,
  runtime,
  dragRef,
  activeItemId,
  isSeg,
  readOnly,
  canvasReady,
  editing,
  drawCanvas,
}: {
  state: WorkbenchState;
  runtime: Pick<DraftRuntime, 'draftRef'>;
  dragRef: RefObject<DragStateOrNull>;
  activeItemId: number | null;
  isSeg: boolean;
  readOnly: boolean;
  canvasReady: boolean;
  editing: ShapeEditing;
  drawCanvas: () => void;
}) {
  const { draftRef } = runtime;
  const {
    draft,
    setDraft,
    hiddenSet,
    selectedIdx,
    setSelectedIdx,
    setHoverIdx,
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
    setLabelPicker,
    pan,
    setPan,
  } = state;
  const {
    commitDraft,
    getLocalAndTransform,
    openPickerForShape,
    finalizeNewBox,
    finishPolygon,
    insertPolyVertex,
    deletePolyVertex,
    cancelNewPicker,
  } = editing;

  const gestureItemIdRef = useRef<number | null>(activeItemId);
  const prevItemIdRef = useRef<number | null>(activeItemId);

  const restCursor = useCallback(
    (blocked: boolean) => (blocked ? 'default' : tool === 'draw' ? 'crosshair' : 'default'),
    [tool],
  );

  const dragInvalidated = useCallback(
    (d: DragState): { itemStale: boolean; blocked: boolean } | null => {
      const itemStale = gestureItemIdRef.current !== activeItemId;
      const blocked = d.kind !== 'pan' && readOnly;
      return itemStale || blocked ? { itemStale, blocked } : null;
    },
    [activeItemId, readOnly],
  );

  const rollbackGesture = useCallback(
    (d: DragState, opts: { restoreDraft: boolean; blocked: boolean }) => {
      if (d.kind === 'pan') {
        if (opts.restoreDraft) setPan({ ...d.origPan });
        setCanvasCursor(restCursor(opts.blocked));
        return;
      }
      if (d.kind === 'create-box') {
        setCanvasCursor(restCursor(opts.blocked));
        drawCanvas();
        return;
      }
      if (opts.restoreDraft) {
        draftRef.current = d.origDraft;
        setDraft(d.origDraft);
      }
      setCanvasCursor(opts.blocked ? 'default' : d.kind === 'move-vertex' ? 'move' : restCursor(false));
      drawCanvas();
    },
    [draftRef, drawCanvas, restCursor, setCanvasCursor, setDraft, setPan],
  );

  /** Cancels any active drag cleanly; returns true if a drag was active and cancelled. */
  const cancelActiveDrag = useCallback((): boolean => {
    const d = dragRef.current;
    if (!d) return false;
    dragRef.current = null;
    const inv = dragInvalidated(d);
    if (inv) {
      rollbackGesture(d, { restoreDraft: !inv.itemStale, blocked: inv.blocked || readOnly });
      if (d.kind !== 'pan') {
        setTwoClickAnchor(null);
        setDrawingPoly([]);
      }
      return true;
    }
    rollbackGesture(d, { restoreDraft: true, blocked: readOnly });
    return true;
  }, [dragInvalidated, dragRef, readOnly, rollbackGesture, setDrawingPoly, setTwoClickAnchor]);

  const cancelActiveDragRef = useRef(cancelActiveDrag);
  useLayoutEffect(() => {
    cancelActiveDragRef.current = cancelActiveDrag;
  });

  // Cancel active drag and clear transient draw/hover state on item switch or read-only change.
  useEffect(() => {
    const itemChanged = prevItemIdRef.current !== activeItemId;
    prevItemIdRef.current = activeItemId;
    if (!readOnly && !itemChanged) return;
    const d = dragRef.current;
    if (d) {
      dragRef.current = null;
      rollbackGesture(d, { restoreDraft: !itemChanged, blocked: readOnly });
    }
    setTwoClickAnchor(null);
    setDrawingPoly([]);
    setHoverHandle(null);
    setHoverVertex(null);
    setHoverEdge(null);
    if (readOnly) {
      setLabelPicker(null);
      setCanvasCursor('default');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, activeItemId]);

  useEffect(() => {
    const onBlur = () => {
      cancelActiveDragRef.current();
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, []);

  const releaseCapture = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (labelPicker) {
      cancelNewPicker();
      return;
    }
    if (!canvasReady) return;

    const capturePointer = () => {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // best-effort
      }
    };

    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      capturePointer();
      gestureItemIdRef.current = activeItemId;
      dragRef.current = { kind: 'pan', startX: e.clientX, startY: e.clientY, origPan: { ...pan } };
      setCanvasCursor('grabbing');
      return;
    }
    if (e.button !== 0 || readOnly) return;

    const info = getLocalAndTransform(e.clientX, e.clientY);
    if (!info) return;

    if (tool === 'draw') {
      if (isSeg) {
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

      if (twoClickAnchor) {
        const anchor = twoClickAnchor;
        setTwoClickAnchor(null);
        finalizeNewBox(anchor, info.norm);
        return;
      }
      setSelectedIdx(null);
      capturePointer();
      gestureItemIdRef.current = activeItemId;
      dragRef.current = {
        kind: 'create-box',
        start: info.norm,
        cur: info.norm,
        startClient: { x: e.clientX, y: e.clientY },
        moved: false,
      };
      return;
    }

    if (!isSeg) {
      const handleHit = findBoxHandleHit(draft.boxes, selectedIdx, hiddenSet, info.lx, info.ly, info.tf);
      if (handleHit) {
        setSelectedIdx(handleHit.idx);
        capturePointer();
        gestureItemIdRef.current = activeItemId;
        dragRef.current = {
          kind: 'resize-box',
          idx: handleHit.idx,
          handle: handleHit.kind,
          orig: { ...draft.boxes[handleHit.idx] },
          origDraft: cloneLabelState(draft),
          moved: false,
        };
        return;
      }
      const hitIdx = hitTestBoxBody(draft.boxes, hiddenSet, info.norm);
      if (hitIdx >= 0) {
        setSelectedIdx(hitIdx);
        capturePointer();
        gestureItemIdRef.current = activeItemId;
        dragRef.current = {
          kind: 'move-box',
          idx: hitIdx,
          start: info.norm,
          orig: { ...draft.boxes[hitIdx] },
          origDraft: cloneLabelState(draft),
          moved: false,
        };
        return;
      }
      setSelectedIdx(null);
      return;
    }

    const vertexHit = findPolyVertexHit(draft.polygons, selectedIdx, hiddenSet, info.lx, info.ly, info.tf);
    if (vertexHit) {
      setSelectedIdx(vertexHit.polyIdx);
      setHoverEdge(null);
      setCanvasCursor('crosshair');
      capturePointer();
      gestureItemIdRef.current = activeItemId;
      dragRef.current = {
        kind: 'move-vertex',
        polyIdx: vertexHit.polyIdx,
        ptIdx: vertexHit.ptIdx,
        origDraft: cloneLabelState(draft),
        moved: false,
      };
      return;
    }

    if (e.shiftKey) {
      const edgeHit = findPolyEdgeHit(draft.polygons, selectedIdx, hiddenSet, info.lx, info.ly, info.tf);
      if (edgeHit) {
        insertPolyVertex(edgeHit.polyIdx, edgeHit.afterIdx, edgeHit.normPt);
        setHoverEdge(null);
        return;
      }
    }

    const polyHit = hitTestPolygonBody(draft.polygons, hiddenSet, info.norm);
    if (polyHit >= 0) {
      setSelectedIdx(polyHit);
      capturePointer();
      gestureItemIdRef.current = activeItemId;
      dragRef.current = {
        kind: 'move-poly',
        polyIdx: polyHit,
        start: info.norm,
        origPoly: { ...draft.polygons[polyHit], points: draft.polygons[polyHit].points.map(([x, y]) => [x, y]) },
        origDraft: cloneLabelState(draft),
        moved: false,
      };
      return;
    }
    setSelectedIdx(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const info = getLocalAndTransform(e.clientX, e.clientY);
    if (info) {
      setCursorLocal({ x: info.lx, y: info.ly });
      setCursorNorm(info.norm);
    }

    const d = dragRef.current;
    if (d) {
      const inv = dragInvalidated(d);
      if (inv) {
        dragRef.current = null;
        rollbackGesture(d, { restoreDraft: !inv.itemStale, blocked: inv.blocked || readOnly });
        if (d.kind !== 'pan') {
          setTwoClickAnchor(null);
          setDrawingPoly([]);
        }
        return;
      }
      if (d.kind === 'pan') {
        setPan({ x: d.origPan.x + (e.clientX - d.startX), y: d.origPan.y + (e.clientY - d.startY) });
        return;
      }
      if (!info) return;
      if (d.kind === 'create-box') {
        d.cur = info.norm;
        if (Math.hypot(e.clientX - d.startClient.x, e.clientY - d.startClient.y) >= 6) d.moved = true;
        drawCanvas();
      } else {
        d.moved = true;
        const next = applyDraftDragMove(draftRef.current, d, info.norm);
        draftRef.current = next;
        setDraft(next);
      }
      return;
    }

    if (!info) return;
    if (readOnly) {
      setHoverHandle(null);
      setHoverVertex(null);
      setHoverEdge(null);
      const hit = isSeg
        ? hitTestPolygonBody(draft.polygons, hiddenSet, info.norm)
        : hitTestBoxBody(draft.boxes, hiddenSet, info.norm);
      setHoverIdx(hit >= 0 ? hit : null);
      setCanvasCursor('default');
      return;
    }
    if (tool === 'draw') {
      setHoverIdx(null);
      setHoverHandle(null);
      setHoverVertex(null);
      setHoverEdge(null);
      setCanvasCursor('crosshair');
      return;
    }

    const hover = resolveEditHover({ draft, isSeg, selectedIdx, hiddenSet, info, shiftKey: e.shiftKey });
    setHoverIdx(hover.hoverIdx);
    setHoverHandle(hover.hoverHandle);
    setHoverVertex(hover.hoverVertex);
    setHoverEdge(hover.hoverEdge);
    setCanvasCursor(hover.cursor);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    releaseCapture(e);
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;

    const inv = dragInvalidated(d);
    if (inv) {
      rollbackGesture(d, { restoreDraft: !inv.itemStale, blocked: inv.blocked || readOnly });
      if (d.kind !== 'pan') {
        setTwoClickAnchor(null);
        setDrawingPoly([]);
      }
      return;
    }

    if (d.kind === 'pan') {
      setCanvasCursor(restCursor(readOnly));
      return;
    }
    if (d.kind === 'create-box') {
      if (d.moved) {
        finalizeNewBox(d.start, d.cur);
      } else {
        setTwoClickAnchor(d.start);
        drawCanvas();
      }
      return;
    }
    if (d.kind === 'move-vertex') {
      setCanvasCursor('move');
    }
    if (d.moved) {
      commitDraft(draftRef.current, d.origDraft);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    releaseCapture(e);
    cancelActiveDrag();
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    if (readOnly || !canvasReady) return;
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

    if (isSeg && tool === 'edit') {
      const vHit = findPolyVertexHit(draft.polygons, selectedIdx, hiddenSet, info.lx, info.ly, info.tf);
      if (vHit && draft.polygons[vHit.polyIdx].points.length > 3) {
        deletePolyVertex(vHit.polyIdx, vHit.ptIdx);
        setHoverVertex(null);
        return;
      }
    }

    const hit = isSeg
      ? hitTestPolygonBody(draft.polygons, hiddenSet, info.norm)
      : hitTestBoxBody(draft.boxes, hiddenSet, info.norm);
    if (hit >= 0) {
      setSelectedIdx(hit);
      openPickerForShape(hit, e.clientX, e.clientY, false, true);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (isSeg && tool === 'draw' && !readOnly && canvasReady) {
      if (drawingPoly.length >= 3) {
        finishPolygon();
      }
      return;
    }
    if (tool === 'edit' && !readOnly && canvasReady) {
      const info = getLocalAndTransform(e.clientX, e.clientY);
      if (!info) return;
      const hit = isSeg
        ? hitTestPolygonBody(draft.polygons, hiddenSet, info.norm)
        : hitTestBoxBody(draft.boxes, hiddenSet, info.norm);
      if (hit >= 0) {
        setSelectedIdx(hit);
        openPickerForShape(hit, e.clientX, e.clientY, false, true);
      }
    }
  };

  return {
    cancelActiveDrag,
    handlePointerDown,
    handlePointerMove,
    handlePointerUp,
    handlePointerCancel,
    handleContextMenu,
    handleDoubleClick,
  };
}
