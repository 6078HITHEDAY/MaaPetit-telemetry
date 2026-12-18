import { useCallback } from 'react';
import type { RefObject } from 'react';
import { dedupePolygonPoints, duplicatePolygonPoints } from '../../labelHelpers';
import type { DraftRuntime } from '../draft/useDraftRuntime';
import type { WorkbenchState } from '../session/useWorkbenchState';
import { computeTransform } from '../workbenchUtils';
import { useShapeHistory } from './useShapeHistory';

export function useShapeEditing({
  state,
  runtime,
  canvasRef,
  imgRef,
  isSeg,
  readOnly,
  canvasReady,
}: {
  state: WorkbenchState;
  runtime: DraftRuntime;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  imgRef: RefObject<HTMLImageElement | null>;
  isSeg: boolean;
  readOnly: boolean;
  canvasReady: boolean;
}) {
  const { draftRef, editSeqRef } = runtime;
  const {
    draft,
    setDraft,
    setIsDirty,
    setSelectedIdx,
    setLabelPicker,
    labelPicker,
    setPickerInput,
    setDefaultClass,
    useDefaultLabel,
    defaultClass,
    setDrawingPoly,
    drawingPoly,
    setHiddenSet,
    zoom,
    pan,
  } = state;

  const { commitDraft, undo, redo, revertPendingNew } = useShapeHistory({ state, runtime });

  const getLocalAndTransform = useCallback(
    (clientX: number, clientY: number) => {
      const cvs = canvasRef.current;
      const img = imgRef.current;
      if (!cvs || !img) return null;
      const rect = cvs.getBoundingClientRect();
      const tf = computeTransform(rect.width, rect.height, img.naturalWidth, img.naturalHeight, zoom, pan);
      const lx = clientX - rect.left;
      const ly = clientY - rect.top;
      const nx = Math.max(0, Math.min(1, (lx - tf.ox) / Math.max(1, tf.drawW)));
      const ny = Math.max(0, Math.min(1, (ly - tf.oy) / Math.max(1, tf.drawH)));
      return { rect, tf, lx, ly, norm: [nx, ny] as [number, number] };
    },
    [canvasRef, imgRef, pan, zoom],
  );

  const openPickerForShape = useCallback(
    (idx: number, clientX: number, clientY: number, isNew: boolean, canEditActions: boolean) => {
      const clampedX = Math.min(Math.max(12, clientX + 8), Math.max(12, window.innerWidth - 260));
      const clampedY = Math.min(Math.max(12, clientY + 8), Math.max(12, window.innerHeight - 340));
      setPickerInput('');
      setLabelPicker({ idx, x: clampedX, y: clampedY, isNew, canEditActions });
    },
    [setLabelPicker, setPickerInput],
  );

  const openPickerNearNorm = useCallback(
    (idx: number, normX: number, normY: number, isNew: boolean) => {
      const cvs = canvasRef.current;
      const img = imgRef.current;
      if (!cvs || !img) return;
      const rect = cvs.getBoundingClientRect();
      const tf = computeTransform(rect.width, rect.height, img.naturalWidth, img.naturalHeight, zoom, pan);
      const sx = rect.left + tf.ox + normX * tf.drawW;
      const sy = rect.top + tf.oy + normY * tf.drawH;
      openPickerForShape(idx, sx, sy, isNew, false);
    },
    [canvasRef, imgRef, openPickerForShape, pan, zoom],
  );

  const finalizeNewBox = useCallback(
    (p1: [number, number], p2: [number, number]) => {
      if (readOnly || !canvasReady) return;
      const w = Math.abs(p2[0] - p1[0]);
      const h = Math.abs(p2[1] - p1[1]);
      if (w < 0.008 || h < 0.008) return;
      const cx = (p1[0] + p2[0]) / 2;
      const cy = (p1[1] + p2[1]) / 2;
      const newBox = { cls: defaultClass, cx, cy, w, h };
      const current = draftRef.current;
      const nextIdx = current.boxes.length;
      commitDraft({ ...current, boxes: [...current.boxes, newBox] });
      setSelectedIdx(nextIdx);
      if (!useDefaultLabel) {
        openPickerNearNorm(nextIdx, cx + w / 2, cy - h / 2, true);
      }
    },
    [canvasReady, commitDraft, defaultClass, draftRef, openPickerNearNorm, readOnly, setSelectedIdx, useDefaultLabel],
  );

  const finishPolygon = useCallback(
    (pts?: Array<[number, number]>) => {
      if (readOnly || !canvasReady) return;
      // Deduplicate consecutive near-identical jitter/double-click vertices cleanly; if fewer
      // than 3 unique points remain, cancel only the in-progress polygon without touching draft.
      const raw = pts ?? drawingPoly;
      const polyPts = dedupePolygonPoints(raw);
      if (polyPts.length < 3) {
        setDrawingPoly([]);
        return;
      }
      const current = draftRef.current;
      const nextIdx = current.polygons.length;
      commitDraft({
        ...current,
        polygons: [...current.polygons, { cls: defaultClass, points: polyPts }],
      });
      setDrawingPoly([]);
      setSelectedIdx(nextIdx);
      if (!useDefaultLabel) {
        openPickerNearNorm(nextIdx, polyPts[0][0], polyPts[0][1], true);
      }
    },
    [canvasReady, commitDraft, defaultClass, draftRef, drawingPoly, openPickerNearNorm, readOnly, setDrawingPoly, setSelectedIdx, useDefaultLabel],
  );

  const deleteShape = useCallback(
    (idx: number) => {
      if (readOnly || !canvasReady) return;
      const cur = draftRef.current;
      if (isSeg) {
        if (idx < 0 || idx >= cur.polygons.length) return;
        commitDraft({ ...cur, polygons: cur.polygons.filter((_, i) => i !== idx) });
      } else {
        if (idx < 0 || idx >= cur.boxes.length) return;
        commitDraft({ ...cur, boxes: cur.boxes.filter((_, i) => i !== idx) });
      }
      setHiddenSet((prev) => {
        if (prev.size === 0) return prev;
        const next = new Set<number>();
        prev.forEach((i) => {
          if (i < idx) next.add(i);
          else if (i > idx) next.add(i - 1);
        });
        return next;
      });
      setSelectedIdx(null);
      setLabelPicker(null);
    },
    [canvasReady, commitDraft, draftRef, isSeg, readOnly, setHiddenSet, setLabelPicker, setSelectedIdx],
  );

  const duplicateShape = useCallback(
    (idx: number) => {
      if (readOnly || !canvasReady) return;
      const cur = draftRef.current;
      if (isSeg) {
        const src = cur.polygons[idx];
        if (!src) return;
        // Rigidly translate the whole polygon by a clamped delta so shape never distorts near edges.
        const cloned = {
          cls: src.cls,
          points: duplicatePolygonPoints(src.points, 0.015),
        };
        const nextIdx = cur.polygons.length;
        commitDraft({ ...cur, polygons: [...cur.polygons, cloned] });
        setSelectedIdx(nextIdx);
      } else {
        const src = cur.boxes[idx];
        if (!src) return;
        const cloned = {
          cls: src.cls,
          cx: Math.min(1 - src.w / 2, src.cx + 0.015),
          cy: Math.min(1 - src.h / 2, src.cy + 0.015),
          w: src.w,
          h: src.h,
        };
        const nextIdx = cur.boxes.length;
        commitDraft({ ...cur, boxes: [...cur.boxes, cloned] });
        setSelectedIdx(nextIdx);
      }
      setLabelPicker(null);
    },
    [canvasReady, commitDraft, draftRef, isSeg, readOnly, setLabelPicker, setSelectedIdx],
  );

  const insertPolyVertex = useCallback(
    (polyIdx: number, afterPtIdx: number, normPt: [number, number]): number => {
      if (readOnly || !canvasReady || !isSeg) return -1;
      const cur = draftRef.current;
      const target = cur.polygons[polyIdx];
      if (!target || target.points.length < 3) return -1;
      const insertAt = afterPtIdx + 1;
      const nextPts = [...target.points];
      nextPts.splice(insertAt, 0, normPt);
      const next = {
        ...cur,
        polygons: cur.polygons.map((p, i) => (i === polyIdx ? { ...p, points: nextPts } : p)),
      };
      commitDraft(next);
      setSelectedIdx(polyIdx);
      return insertAt;
    },
    [canvasReady, commitDraft, draftRef, isSeg, readOnly, setSelectedIdx],
  );

  const deletePolyVertex = useCallback(
    (polyIdx: number, ptIdx: number): boolean => {
      if (readOnly || !canvasReady || !isSeg) return false;
      const cur = draftRef.current;
      const target = cur.polygons[polyIdx];
      if (!target || target.points.length <= 3) return false;
      const nextPts = target.points.filter((_, idx) => idx !== ptIdx);
      const next = {
        ...cur,
        polygons: cur.polygons.map((p, i) => (i === polyIdx ? { ...p, points: nextPts } : p)),
      };
      commitDraft(next);
      setSelectedIdx(polyIdx);
      return true;
    },
    [canvasReady, commitDraft, draftRef, isSeg, readOnly, setSelectedIdx],
  );

  const assignShapeClass = useCallback(
    (idx: number, clsId: number, replacePrev = true) => {
      if (readOnly || !canvasReady) return;
      const cur = draftRef.current;
      const next = isSeg
        ? { ...cur, polygons: cur.polygons.map((p, i) => (i === idx ? { ...p, cls: clsId } : p)) }
        : { ...cur, boxes: cur.boxes.map((b, i) => (i === idx ? { ...b, cls: clsId } : b)) };
      if (replacePrev && labelPicker?.isNew) {
        draftRef.current = next;
        setDraft(next);
        editSeqRef.current += 1;
        setIsDirty(true);
      } else {
        commitDraft(next);
      }
      setDefaultClass(clsId);
      setLabelPicker(null);
    },
    [canvasReady, commitDraft, draftRef, editSeqRef, isSeg, labelPicker?.isNew, readOnly, setDefaultClass, setDraft, setIsDirty, setLabelPicker],
  );

  const cancelNewPicker = useCallback(() => {
    if (!labelPicker) return;
    if (labelPicker.isNew) {
      if (!revertPendingNew()) {
        deleteShape(labelPicker.idx);
      }
      setSelectedIdx(null);
    }
    setLabelPicker(null);
  }, [deleteShape, labelPicker, revertPendingNew, setLabelPicker, setSelectedIdx]);

  return {
    commitDraft,
    undo,
    redo,
    getLocalAndTransform,
    openPickerForShape,
    openPickerNearNorm,
    finalizeNewBox,
    finishPolygon,
    deleteShape,
    duplicateShape,
    insertPolyVertex,
    deletePolyVertex,
    assignShapeClass,
    cancelNewPicker,
    // keep draft referenced only through draftRef; no unused vars
    hasShapes: isSeg ? draft.polygons.length > 0 : draft.boxes.length > 0,
  };
}

export type ShapeEditing = ReturnType<typeof useShapeEditing>;
