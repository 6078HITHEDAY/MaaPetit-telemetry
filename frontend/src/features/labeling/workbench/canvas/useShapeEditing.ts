import { useCallback } from 'react';
import type { RefObject } from 'react';
import {
  polygonKey,
  remapViewKeysAfterBoxDelete,
  removeTargetFromDraft,
  shapeTargetKey,
} from '../draft';
import type { DraftAccess } from '../draft';
import type { WorkbenchState } from '../session';
import type { LabelState, ShapeTarget } from '../types';
import { removeBrushBitmapEntryByBrushId } from './brushBitmapCache';
import { draftHasTarget } from './shapeGeometry';
import {
  appendBoxDraft,
  appendPolygonDraft,
  assignTargetClassDraft,
  deleteVertexInDraft,
  duplicateTargetDraft,
  insertVertexInDraft,
} from './shapeDraftOps';
import { useShapeHistory } from './useShapeHistory';
import { useShapePicker } from './shapePicker';

export function useShapeEditing({
  state,
  canvasRef,
  draftAccess,
  imgRef,
  isSeg,
  lockedByOther,
  canvasReady,
}: {
  state: WorkbenchState;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  draftAccess: DraftAccess;
  imgRef: RefObject<HTMLImageElement | null>;
  isSeg: boolean;
  lockedByOther: boolean;
  canvasReady: boolean;
}) {
  const {
    setDraft,
    undoStack,
    setIsDirty,
    setSelectedTarget,
    setHoverEdge,
    setHiddenKeys,
    setLockedKeys,
    setLabelPicker,
    labelPicker,
    lockedKeys,
    setPickerInput,
    setDefaultClass,
    useDefaultLabel,
    defaultClass,
    setDrawingPoly,
    drawingPoly,
    zoom,
    pan,
  } = state;

  const { commitDraft, undo, redo, resetTransientSelection, cancelNewPicker } = useShapeHistory({
    state,
    draftAccess,
    lockedByOther,
    canvasReady,
  });

  const { getLocalAndTransform, canEditTarget, openPickerForShape, openPickerNearNorm } =
    useShapePicker({
      canvasRef,
      imgRef,
      lockedByOther,
      canvasReady,
      lockedKeys,
      zoom,
      pan,
      setLabelPicker,
      setPickerInput,
    });

  const finalizeNewBox = useCallback(
    (p1: [number, number], p2: [number, number]) => {
      if (lockedByOther || !canvasReady) return;
      const current = draftAccess.read();
      const res = appendBoxDraft(current, p1, p2, defaultClass);
      if (!res) return;
      const target: ShapeTarget = { kind: 'box', idx: res.idx };
      commitDraft(res.next);
      setSelectedTarget(target);
      if (!useDefaultLabel) {
        openPickerNearNorm(target, res.cx + res.w / 2, res.cy - res.h / 2, true);
      }
    },
    [
      canvasReady,
      commitDraft,
      defaultClass,
      draftAccess,
      lockedByOther,
      openPickerNearNorm,
      setSelectedTarget,
      useDefaultLabel,
    ],
  );

  const finishPolygon = useCallback(
    (pts?: Array<[number, number]>) => {
      // A button click / shortcut / double-click can race lease loss or image readiness after the
      // last vertex was placed. Drop the pending outline without committing, selecting or opening
      // a picker so read-only mode never leaves a ghost polygon or dangling picker.
      if (lockedByOther || !canvasReady) {
        setDrawingPoly([]);
        return;
      }
      // A double-click to close adds the click position twice; drop the duplicate vertex so the
      // polygon does not carry a zero-length edge (which breaks mask rasterization and IoU).
      const raw = pts ?? drawingPoly;
      const polyPts = raw.filter((pt, i) => {
        if (i === 0) return true;
        const prev = raw[i - 1];
        return Math.abs(pt[0] - prev[0]) > 1e-6 || Math.abs(pt[1] - prev[1]) > 1e-6;
      });
      if (polyPts.length < 3) {
        setDrawingPoly([]);
        return;
      }
      const current = draftAccess.read();
      const appended = appendPolygonDraft(current, polyPts, defaultClass);
      const target: ShapeTarget = { kind: 'polygon', id: appended.id };
      commitDraft(appended.next);
      setDrawingPoly([]);
      setSelectedTarget(target);
      if (!useDefaultLabel) {
        openPickerNearNorm(target, polyPts[0][0], polyPts[0][1], true);
      }
    },
    [
      canvasReady,
      commitDraft,
      defaultClass,
      draftAccess,
      drawingPoly,
      lockedByOther,
      openPickerNearNorm,
      setDrawingPoly,
      setSelectedTarget,
      useDefaultLabel,
    ],
  );

  const deleteShape = useCallback(
    (target: ShapeTarget) => {
      if (!canEditTarget(target)) return;
      const current = draftAccess.read();
      const next = removeTargetFromDraft(current, target);
      if (!next) return;
      commitDraft(next, undefined, target.kind === 'box' ? target.idx : undefined);
      const key = shapeTargetKey(target);
      if (target.kind === 'box') {
        // Boxes stay index-keyed, so visibility/lock keys after the deleted index must shift.
        setHiddenKeys((prev) => remapViewKeysAfterBoxDelete(prev, target.idx));
        setLockedKeys((prev) => remapViewKeysAfterBoxDelete(prev, target.idx));
      } else {
        const dropKey = (prev: Set<string>) => {
          if (!prev.has(key)) return prev;
          const copy = new Set(prev);
          copy.delete(key);
          return copy;
        };
        setHiddenKeys(dropKey);
        setLockedKeys(dropKey);
        if (target.kind === 'brush') removeBrushBitmapEntryByBrushId(target.id);
      }
      resetTransientSelection();
    },
    [
      canEditTarget,
      commitDraft,
      draftAccess,
      resetTransientSelection,
      setHiddenKeys,
      setLockedKeys,
    ],
  );

  const duplicateShape = useCallback(
    (target: ShapeTarget) => {
      if (!canEditTarget(target)) return;
      const current = draftAccess.read();
      const duplicated = duplicateTargetDraft(current, target);
      if (!duplicated) return;
      commitDraft(duplicated.next);
      setSelectedTarget(duplicated.target);
      setLabelPicker(null);
    },
    [canEditTarget, commitDraft, draftAccess, setLabelPicker, setSelectedTarget],
  );

  const assignShapeClass = useCallback(
    (target: ShapeTarget, clsId: number, replacePrev = true) => {
      if (!canEditTarget(target)) return;
      const current = draftAccess.read();
      const next: LabelState | null = assignTargetClassDraft(current, target, clsId);
      if (!next) return;
      const lastUndo = undoStack.length > 0 ? undoStack[undoStack.length - 1] : null;
      const isFreshlyCreatedTarget =
        lastUndo !== null &&
        !draftHasTarget(lastUndo, target) &&
        draftHasTarget(current, target);
      if (replacePrev && labelPicker?.isNew && isFreshlyCreatedTarget) {
        // Newly drawn shape already pushed one undo entry when committed; class assignment at
        // picker-confirm time must not add a second undo step for the same shape. Existing shapes
        // must still go through commitDraft so reclassifying them forms a real undo step.
        draftAccess.write(next);
        setDraft(next);
        draftAccess.bumpEditSeq();
        setIsDirty(true);
      } else {
        commitDraft(next);
      }
      setDefaultClass(clsId);
      setLabelPicker(null);
    },
    [
      canEditTarget,
      commitDraft,
      draftAccess,
      labelPicker?.isNew,
      setDefaultClass,
      setDraft,
      setIsDirty,
      setLabelPicker,
      undoStack,
    ],
  );

  const insertPolygonVertex = useCallback(
    (polygonId: string, segIdx: number, point: [number, number]): boolean => {
      if (lockedByOther || !canvasReady) return false;
      if (lockedKeys.has(polygonKey(polygonId))) return false;
      const current = draftAccess.read();
      const next = insertVertexInDraft(current, polygonId, segIdx, point);
      if (!next) return false;
      commitDraft(next);
      setSelectedTarget({ kind: 'polygon', id: polygonId });
      setHoverEdge(null);
      return true;
    },
    [canvasReady, commitDraft, draftAccess, lockedByOther, lockedKeys, setHoverEdge, setSelectedTarget],
  );

  const deletePolygonVertex = useCallback(
    (polygonId: string, ptIdx: number): boolean => {
      if (lockedByOther || !canvasReady) return false;
      if (lockedKeys.has(polygonKey(polygonId))) return false;
      const current = draftAccess.read();
      const next = deleteVertexInDraft(current, polygonId, ptIdx);
      if (!next) return false;
      commitDraft(next);
      setSelectedTarget({ kind: 'polygon', id: polygonId });
      setHoverEdge(null);
      return true;
    },
    [canvasReady, commitDraft, draftAccess, lockedByOther, lockedKeys, setHoverEdge, setSelectedTarget],
  );

  void isSeg;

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
    assignShapeClass,
    insertPolygonVertex,
    deletePolygonVertex,
    cancelNewPicker,
    canEditTarget,
    resetTransientSelection,
  };
}

export type ShapeEditing = ReturnType<typeof useShapeEditing>;
