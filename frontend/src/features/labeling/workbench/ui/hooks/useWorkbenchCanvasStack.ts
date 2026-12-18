import type { DatasetInfo, DatasetItem } from '../../../../../api/types';
import {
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
 * shape editing and drawing. Kept out of the composition root so the page only
 * wires the modules together.
 */
export function useWorkbenchCanvasStack({
  state,
  draftAccess,
  activeItem,
  dataset,
  isSeg,
  readOnly,
  canvasReady,
  suppressServerMask,
  interactionBlocked,
  clsLabelOf,
}: {
  state: WorkbenchState;
  draftAccess: DraftAccess;
  activeItem: DatasetItem | undefined;
  dataset: DatasetInfo | undefined;
  isSeg: boolean;
  readOnly: boolean;
  canvasReady: boolean;
  suppressServerMask: boolean;
  interactionBlocked: boolean;
  clsLabelOf: (id: number) => string;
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
    suppressServerMask,
  });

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
    selectedBox,
  };
}
