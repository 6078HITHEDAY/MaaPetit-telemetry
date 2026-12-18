import { useCallback } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import { isTargetLocked } from '../draft';
import type { LabelPickerState, ShapeTarget } from '../types';
import { computeTransform } from './useCanvasViewport';

export function useShapePicker({
  canvasRef,
  imgRef,
  lockedByOther,
  canvasReady,
  lockedKeys,
  zoom,
  pan,
  setLabelPicker,
  setPickerInput,
}: {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  imgRef: RefObject<HTMLImageElement | null>;
  lockedByOther: boolean;
  canvasReady: boolean;
  lockedKeys: ReadonlySet<string>;
  zoom: number;
  pan: { x: number; y: number };
  setLabelPicker: Dispatch<SetStateAction<LabelPickerState | null>>;
  setPickerInput: Dispatch<SetStateAction<string>>;
}) {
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

  const canEditTarget = useCallback(
    (target: ShapeTarget) => {
      if (lockedByOther || !canvasReady) return false;
      return !isTargetLocked(target, lockedKeys);
    },
    [canvasReady, lockedByOther, lockedKeys],
  );

  const openPickerForShape = useCallback(
    (target: ShapeTarget, clientX: number, clientY: number, isNew: boolean, canEditActions: boolean) => {
      if (!isNew && isTargetLocked(target, lockedKeys)) return;
      const clampedX = Math.min(Math.max(12, clientX + 8), Math.max(12, window.innerWidth - 260));
      const clampedY = Math.min(Math.max(12, clientY + 8), Math.max(12, window.innerHeight - 340));
      setPickerInput('');
      setLabelPicker({ target, x: clampedX, y: clampedY, isNew, canEditActions });
    },
    [setLabelPicker, setPickerInput, lockedKeys],
  );

  const openPickerNearNorm = useCallback(
    (target: ShapeTarget, normX: number, normY: number, isNew: boolean) => {
      const cvs = canvasRef.current;
      const img = imgRef.current;
      if (!cvs || !img) return;
      const rect = cvs.getBoundingClientRect();
      const tf = computeTransform(rect.width, rect.height, img.naturalWidth, img.naturalHeight, zoom, pan);
      const sx = rect.left + tf.ox + normX * tf.drawW;
      const sy = rect.top + tf.oy + normY * tf.drawH;
      openPickerForShape(target, sx, sy, isNew, false);
    },
    [canvasRef, imgRef, openPickerForShape, pan, zoom],
  );

  return { getLocalAndTransform, canEditTarget, openPickerForShape, openPickerNearNorm };
}
