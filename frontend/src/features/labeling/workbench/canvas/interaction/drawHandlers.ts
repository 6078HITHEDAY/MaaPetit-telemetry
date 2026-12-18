import { applyBoxResize } from '../../../labelHelpers';
import type { DragState, LabelState } from '../../types';
import {
  moveBoxInDraft,
  movePolygonVertexInDraft,
  resizeBoxInDraft,
  translatePolygonInDraft,
} from '../shapeGeometry';

export type CreateBoxDrag = Extract<DragState, { kind: 'create-box' }>;

export function createBoxCreateDrag(
  start: [number, number],
  clientX: number,
  clientY: number,
): CreateBoxDrag {
  return {
    kind: 'create-box',
    start,
    cur: start,
    startClient: { x: clientX, y: clientY },
    moved: false,
  };
}

/** Update the live preview rectangle; returns whether movement passed the drag threshold. */
export function updateCreateBoxDrag(
  drag: Pick<CreateBoxDrag, 'startClient' | 'cur' | 'moved'>,
  norm: [number, number],
  clientX: number,
  clientY: number,
): boolean {
  drag.cur = norm;
  if (Math.hypot(clientX - drag.startClient.x, clientY - drag.startClient.y) >= 6) {
    drag.moved = true;
  }
  return drag.moved;
}

/**
 * Apply a pointermove to a draft-mutating drag and return the next draft. Box moves, box resizes,
 * vertex drags and whole-polygon translations are pure transforms over `prev`.
 */
export function applyDragTransform(
  drag: Exclude<DragState, { kind: 'create-box' } | { kind: 'brush-stroke' } | { kind: 'pan' }>,
  norm: [number, number],
  prev: LabelState,
): LabelState {
  if (drag.kind === 'move-box') {
    return moveBoxInDraft(prev, drag.idx, drag.orig, drag.start, norm);
  }
  if (drag.kind === 'resize-box') {
    return resizeBoxInDraft(prev, drag.idx, applyBoxResize(drag.orig, drag.handle, norm));
  }
  if (drag.kind === 'move-vertex') {
    return movePolygonVertexInDraft(prev, drag.polygonId, drag.ptIdx, norm);
  }
  return translatePolygonInDraft(prev, drag.polygonId, drag.origPoly, drag.start, norm);
}
