import { useCallback, useLayoutEffect, useRef } from 'react';
import type { DatasetInfo, DatasetItem } from '../../../../../api/types';
import {
  useBrushPainting,
  useCanvasDrawing,
  useCanvasRefs,
  useImageLoader,
  useShapeEditing,
} from '../../canvas';
import type { DraftAccess } from '../../draft';
import type { WorkbenchState } from '../../session';
import { useWorkbenchViewport } from './useWorkbenchViewport';

/**
 * Canvas-side hook stack owned by the page controller: refs, image loading, viewport/state sync,
 * shape editing, drawing and brush painting. Kept out of the composition root so the page only
 * wires the modules together.
 */
export function useWorkbenchCanvasStack({
  state,
  draftAccess,
  strokeActiveRef,
  activeItem,
  dataset,
  isSeg,
  readOnly,
  canvasReady,
  suppressServerMask,
  interactionBlocked,
  clsLabelOf,
  notify,
}: {
  state: WorkbenchState;
  draftAccess: DraftAccess;
  strokeActiveRef: { current: boolean };
  activeItem: DatasetItem | undefined;
  dataset: DatasetInfo | undefined;
  isSeg: boolean;
  readOnly: boolean;
  canvasReady: boolean;
  suppressServerMask: boolean;
  interactionBlocked: boolean;
  clsLabelOf: (id: number) => string;
  notify: (msg: string) => void;
}) {
  const canvasRefs = useCanvasRefs();
  const { imgRef, maskImgRef } = useImageLoader({
    state,
    refs: canvasRefs,
    activeItem,
    suppressMaskOverlay: suppressServerMask,
  });
  const { actualSize } = useWorkbenchViewport({
    state,
    canvasRef: canvasRefs.canvasRef,
    imgRef,
    activeItemId: activeItem?.id ?? null,
    interactionBlocked,
  });
  const editing = useShapeEditing({
    state,
    canvasRef: canvasRefs.canvasRef,
    draftAccess,
    imgRef,
    isSeg,
    lockedByOther: readOnly,
    canvasReady,
  });
  const drawCanvas = useCanvasDrawing({
    state,
    refs: canvasRefs,
    imgRef,
    maskImgRef,
    isSeg,
    lockedByOther: readOnly,
    clsLabelOf,
    classes: dataset?.classes,
    activeItemId: activeItem?.id ?? null,
    itemWidth: activeItem?.width,
    itemHeight: activeItem?.height,
    suppressServerMask,
  });
  const brush = useBrushPainting({
    state,
    draftAccess,
    strokeActiveRef,
    activeItemId: activeItem?.id ?? null,
    itemWidth: activeItem?.width,
    itemHeight: activeItem?.height,
    imgRef,
    lockedByOther: readOnly,
    canvasReady,
    editing,
    drawCanvas,
    notify,
  });

  // Stable abort used by shortcuts, tool switches and navigation: cancel the live stroke (drops
  // its offscreen bitmap and clears strokeActiveRef) and repaint so the old RLE is shown again.
  const brushRef = useRef(brush);
  const drawRef = useRef(drawCanvas);
  useLayoutEffect(() => {
    brushRef.current = brush;
    drawRef.current = drawCanvas;
  });
  const abortActiveStroke = useCallback(() => {
    brushRef.current.abortStroke();
    drawRef.current();
  }, []);

  const selectedBox =
    !isSeg && state.selectedTarget?.kind === 'box'
      ? state.draft.boxes[state.selectedTarget.idx]
      : undefined;

  return {
    canvasRefs,
    imgRef,
    maskImgRef,
    actualSize,
    editing,
    drawCanvas,
    brush,
    abortActiveStroke,
    selectedBox,
  };
}
