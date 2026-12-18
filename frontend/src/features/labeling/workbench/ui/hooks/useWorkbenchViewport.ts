import { useCallback } from 'react';
import type { RefObject } from 'react';
import { useCanvasStateSync, useCanvasViewport } from '../../canvas';
import type { WorkbenchState } from '../../session';

/**
 * Canvas viewport wiring: wheel/drag viewport, canvas state sync and the 1:1 "actual size"
 * command shared by the toolbar, shortcut and canvas reset actions.
 */
export function useWorkbenchViewport({
  state,
  canvasRef,
  imgRef,
  activeItemId,
  interactionBlocked,
}: {
  state: WorkbenchState;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  imgRef: RefObject<HTMLImageElement | null>;
  activeItemId: number | null;
  interactionBlocked: boolean;
}) {
  const { imgRes, setZoom, setPan } = state;
  const actualSize = useCallback(() => {
    const cvs = canvasRef.current;
    if (!cvs || imgRes.w <= 0 || imgRes.h <= 0) return;
    const rect = cvs.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const baseScale = Math.min(
      (rect.width - 48) / Math.max(1, imgRes.w),
      (rect.height - 48) / Math.max(1, imgRes.h),
    );
    if (!Number.isFinite(baseScale) || baseScale <= 0) return;
    const z = Math.max(0.25, Math.min(32, 1 / baseScale));
    setZoom(Number(z.toFixed(4)));
    setPan({ x: 0, y: 0 });
  }, [canvasRef, imgRes.h, imgRes.w, setPan, setZoom]);

  useCanvasViewport({ state, canvasRef, imgRef, activeItemId });
  useCanvasStateSync({ state, activeItemId, interactionBlocked });

  return { actualSize };
}
