import {
  HANDLE_CURSOR,
  hitTestPolygonEdge,
  type CanvasTransform,
  type HandleKind,
} from '../../../labelHelpers';
import { boxKey, cloneLabelState, findPolygonById } from '../../draft';
import type {
  DragState,
  HoverEdge,
  HoverHandle,
  HoverVertex,
  LabelState,
  ShapeTarget,
} from '../../types';
import {
  findBoxHandleHit,
  findVertexHit,
  hitBoxBodyAt,
  hitBrushAt,
  hitPolygonAt,
  hitSegTargetAt,
  polygonHidden,
  polygonLocked,
  type PointerHitContext,
  type PointerInfo,
} from './pointerTargets';

export function createResizeBoxDrag(
  idx: number,
  handle: HandleKind,
  orig: LabelState['boxes'][number],
  draft: LabelState,
): Extract<DragState, { kind: 'resize-box' }> {
  return {
    kind: 'resize-box',
    idx,
    handle,
    orig: { ...orig },
    origDraft: cloneLabelState(draft),
    moved: false,
  };
}

export function createMoveBoxDrag(
  idx: number,
  start: [number, number],
  orig: LabelState['boxes'][number],
  draft: LabelState,
): Extract<DragState, { kind: 'move-box' }> {
  return {
    kind: 'move-box',
    idx,
    start,
    orig: { ...orig },
    origDraft: cloneLabelState(draft),
    moved: false,
  };
}

export function createMoveVertexDrag(
  polygonId: string,
  ptIdx: number,
  draft: LabelState,
): Extract<DragState, { kind: 'move-vertex' }> {
  return {
    kind: 'move-vertex',
    polygonId,
    ptIdx,
    origDraft: cloneLabelState(draft),
    moved: false,
  };
}

export function createMovePolyDrag(
  polygonId: string,
  start: [number, number],
  origPoly: LabelState['polygons'][number],
  draft: LabelState,
): Extract<DragState, { kind: 'move-poly' }> {
  return {
    kind: 'move-poly',
    polygonId,
    start,
    origPoly: { ...origPoly, points: origPoly.points.map(([x, y]) => [x, y]) },
    origDraft: cloneLabelState(draft),
    moved: false,
  };
}

export interface HoverResult {
  target: ShapeTarget | null;
  handle: HoverHandle | null;
  vertex: HoverVertex | null;
  edge: HoverEdge | null;
  cursor: string;
}

const NO_HOVER = {
  target: null,
  handle: null,
  vertex: null,
  edge: null,
} as const;

/** Resolve hover highlight/edge/vertex/cursor from the pointer position and active tool. */
export function resolveHover(args: {
  ctx: PointerHitContext;
  info: PointerInfo;
  isSeg: boolean;
  tool: string;
  lockedByOther: boolean;
}): HoverResult {
  const { ctx, info, isSeg, tool, lockedByOther } = args;

  if (lockedByOther) {
    const target = isSeg
      ? hitSegTargetAt(ctx, info.norm)
      : (() => {
          const hit = hitBoxBodyAt(ctx, info.norm);
          return hit >= 0 ? ({ kind: 'box', idx: hit } as ShapeTarget) : null;
        })();
    return { target, handle: null, vertex: null, edge: null, cursor: 'default' };
  }

  if (tool === 'draw') {
    return { ...NO_HOVER, cursor: 'crosshair' };
  }
  if (tool === 'brush' || tool === 'eraser') {
    return { ...NO_HOVER, cursor: 'none' };
  }

  if (!isSeg) {
    const handleHit = findBoxHandleHit(ctx, info, false);
    if (handleHit) {
      return {
        target: { kind: 'box', idx: handleHit.idx },
        handle: { idx: handleHit.idx, kind: handleHit.kind },
        vertex: null,
        edge: null,
        cursor: HANDLE_CURSOR[handleHit.kind],
      };
    }
    const hit = hitBoxBodyAt(ctx, info.norm);
    return {
      target: hit >= 0 ? { kind: 'box', idx: hit } : null,
      handle: null,
      vertex: null,
      edge: null,
      cursor: hit >= 0 && !ctx.lockedKeys.has(boxKey(hit)) ? 'move' : 'default',
    };
  }

  const vertexHit = findVertexHit(ctx, info, false);
  if (vertexHit) {
    return {
      target: { kind: 'polygon', id: vertexHit.polygonId },
      handle: null,
      vertex: { polygonId: vertexHit.polygonId, ptIdx: vertexHit.ptIdx },
      edge: null,
      cursor: 'move',
    };
  }

  // Edge-hover anchor on the selected unlocked visible polygon
  if (ctx.selectedTarget?.kind === 'polygon') {
    const hit = findPolygonById(ctx.draft.polygons, ctx.selectedTarget.id);
    if (hit && !polygonHidden(ctx, hit.polygon, hit.index) && !polygonLocked(ctx, hit.polygon, hit.index)) {
      const edge = hitTestPolygonEdge(hit.polygon, info.lx, info.ly, info.tf, 8);
      if (edge) {
        return {
          target: { kind: 'polygon', id: ctx.selectedTarget.id },
          handle: null,
          vertex: null,
          edge: { polygonId: ctx.selectedTarget.id, segIdx: edge.segIdx, point: edge.point },
          cursor: 'crosshair',
        };
      }
    }
  }

  const brushHit = hitBrushAt(ctx, info.norm);
  if (brushHit) {
    return {
      target: { kind: 'brush', id: brushHit.id },
      handle: null,
      vertex: null,
      edge: null,
      cursor: brushHit.locked ? 'default' : 'pointer',
    };
  }
  const polyHit = hitPolygonAt(ctx, info.norm);
  if (polyHit) {
    return {
      target: { kind: 'polygon', id: polyHit.id },
      handle: null,
      vertex: null,
      edge: null,
      cursor: polyHit.locked ? 'default' : 'move',
    };
  }
  return { ...NO_HOVER, cursor: 'default' };
}

/** Polyline info for the selected polygon's hovered edge (insert-vertex affordance). */
export function selectedEdgeHit(
  ctx: PointerHitContext,
  info: { lx: number; ly: number; tf: CanvasTransform },
): { polygonId: string; edge: { segIdx: number; point: [number, number] } } | null {
  if (ctx.selectedTarget?.kind !== 'polygon') return null;
  const hit = findPolygonById(ctx.draft.polygons, ctx.selectedTarget.id);
  if (!hit || polygonHidden(ctx, hit.polygon, hit.index) || polygonLocked(ctx, hit.polygon, hit.index)) {
    return null;
  }
  const edge = hitTestPolygonEdge(hit.polygon, info.lx, info.ly, info.tf, 8);
  if (!edge) return null;
  return { polygonId: ctx.selectedTarget.id, edge };
}
