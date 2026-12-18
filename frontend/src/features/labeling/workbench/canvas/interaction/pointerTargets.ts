import {
  hitTestBoxBody,
  hitTestBoxHandle,
  hitTestPolygonBody,
  hitTestPolyVertex,
  type CanvasTransform,
  type HandleKind,
} from '../../../labelHelpers';
import type { SegPolygon } from '../../../../../api/types';
import { boxKey, brushKey, findPolygonById, polygonKey } from '../../draft';
import type { LabelState, ShapeTarget } from '../../types';
import { getBrushBitmapEntry } from '../brushBitmapCache';

export interface PointerHitContext {
  draft: LabelState;
  hiddenKeys: ReadonlySet<string>;
  lockedKeys: ReadonlySet<string>;
  selectedTarget: ShapeTarget | null;
  activeItemId: number | null;
}

export interface PointerInfo {
  lx: number;
  ly: number;
  tf: CanvasTransform;
  norm: [number, number];
}

export type PickerHit =
  | { target: { kind: 'box'; idx: number }; locked: boolean }
  | { target: { kind: 'polygon'; id: string }; locked: boolean }
  | { target: { kind: 'brush'; id: string }; locked: boolean };

function hiddenBoxSet(ctx: PointerHitContext): Set<number> {
  const set = new Set<number>();
  ctx.draft.boxes.forEach((_, i) => {
    if (ctx.hiddenKeys.has(boxKey(i))) set.add(i);
  });
  return set;
}

export function polygonHidden(ctx: PointerHitContext, poly: SegPolygon, idx: number): boolean {
  const key = poly.id ? polygonKey(poly.id) : `polygon:${idx}`;
  return ctx.hiddenKeys.has(key);
}

export function polygonLocked(ctx: PointerHitContext, poly: SegPolygon, idx: number): boolean {
  const key = poly.id ? polygonKey(poly.id) : `polygon:${idx}`;
  return ctx.lockedKeys.has(key);
}

export function findVertexHit(
  ctx: PointerHitContext,
  info: { lx: number; ly: number; tf: CanvasTransform },
  includeLocked: boolean,
): { polygonId: string; ptIdx: number; locked: boolean } | null {
  const tryPoly = (
    poly: SegPolygon,
    idx: number,
  ): { polygonId: string; ptIdx: number; locked: boolean } | null => {
    if (!poly.id || polygonHidden(ctx, poly, idx) || poly.points.length === 0) return null;
    const locked = polygonLocked(ctx, poly, idx);
    if (locked && !includeLocked) return null;
    const ptIdx = hitTestPolyVertex(poly, info.lx, info.ly, info.tf, 11);
    return ptIdx >= 0 ? { polygonId: poly.id, ptIdx, locked } : null;
  };
  if (ctx.selectedTarget?.kind === 'polygon') {
    const hit = findPolygonById(ctx.draft.polygons, ctx.selectedTarget.id);
    if (hit) {
      const res = tryPoly(hit.polygon, hit.index);
      if (res) return res;
    }
  }
  for (let i = ctx.draft.polygons.length - 1; i >= 0; i--) {
    if (ctx.selectedTarget?.kind === 'polygon' && ctx.draft.polygons[i].id === ctx.selectedTarget.id) {
      continue;
    }
    const res = tryPoly(ctx.draft.polygons[i], i);
    if (res) return res;
  }
  return null;
}

export function findBoxHandleHit(
  ctx: PointerHitContext,
  info: { lx: number; ly: number; tf: CanvasTransform },
  includeLocked: boolean,
): { idx: number; kind: HandleKind; locked: boolean } | null {
  const tryBox = (idx: number): { idx: number; kind: HandleKind; locked: boolean } | null => {
    const box = ctx.draft.boxes[idx];
    if (!box || ctx.hiddenKeys.has(boxKey(idx))) return null;
    const locked = ctx.lockedKeys.has(boxKey(idx));
    if (locked && !includeLocked) return null;
    const kind = hitTestBoxHandle(box, info.lx, info.ly, info.tf, 9);
    return kind ? { idx, kind, locked } : null;
  };
  if (ctx.selectedTarget?.kind === 'box') {
    const res = tryBox(ctx.selectedTarget.idx);
    if (res) return res;
  }
  for (let i = ctx.draft.boxes.length - 1; i >= 0; i--) {
    if (ctx.selectedTarget?.kind === 'box' && ctx.selectedTarget.idx === i) continue;
    const res = tryBox(i);
    if (res) return res;
  }
  return null;
}

export function hitBrushAt(
  ctx: PointerHitContext,
  norm: [number, number],
): { id: string; locked: boolean } | null {
  if (ctx.activeItemId === null) return null;
  for (let i = ctx.draft.brush_masks.length - 1; i >= 0; i--) {
    const b = ctx.draft.brush_masks[i];
    if (!b.id || ctx.hiddenKeys.has(brushKey(b.id))) continue;
    let entry;
    try {
      entry = getBrushBitmapEntry(ctx.activeItemId, b);
    } catch {
      continue;
    }
    const px = Math.max(0, Math.min(entry.width - 1, Math.floor(norm[0] * entry.width)));
    const py = Math.max(0, Math.min(entry.height - 1, Math.floor(norm[1] * entry.height)));
    if (entry.bits[py * entry.width + px]) {
      return { id: b.id, locked: ctx.lockedKeys.has(brushKey(b.id)) };
    }
  }
  return null;
}

export function hitPolygonAt(
  ctx: PointerHitContext,
  norm: [number, number],
): { id: string; locked: boolean } | null {
  const hiddenSet = new Set<number>();
  ctx.draft.polygons.forEach((p, i) => {
    if (polygonHidden(ctx, p, i)) hiddenSet.add(i);
  });
  const idx = hitTestPolygonBody(ctx.draft.polygons, hiddenSet, norm);
  if (idx < 0) return null;
  const poly = ctx.draft.polygons[idx];
  if (!poly.id) return null;
  return { id: poly.id, locked: polygonLocked(ctx, poly, idx) };
}

export function hitSegTargetAt(
  ctx: PointerHitContext,
  norm: [number, number],
): { kind: 'brush'; id: string } | { kind: 'polygon'; id: string } | null {
  // Brush bitmaps composite after polygons, so they are visually on top for canvas picking.
  const brushHit = hitBrushAt(ctx, norm);
  if (brushHit) return { kind: 'brush', id: brushHit.id };
  const polyHit = hitPolygonAt(ctx, norm);
  if (polyHit) return { kind: 'polygon', id: polyHit.id };
  return null;
}

/** Resolve the shape under the pointer for context-menu / double-click class pickers. */
export function resolvePickerHit(
  ctx: PointerHitContext,
  isSeg: boolean,
  norm: [number, number],
): PickerHit | null {
  if (isSeg) {
    const target = hitSegTargetAt(ctx, norm);
    if (!target) return null;
    const locked =
      target.kind === 'brush'
        ? ctx.lockedKeys.has(brushKey(target.id))
        : ctx.lockedKeys.has(polygonKey(target.id));
    return { target, locked } as PickerHit;
  }
  const hit = hitTestBoxBody(ctx.draft.boxes, hiddenBoxSet(ctx), norm);
  if (hit < 0) return null;
  return { target: { kind: 'box', idx: hit }, locked: ctx.lockedKeys.has(boxKey(hit)) };
}

export function hitBoxBodyAt(ctx: PointerHitContext, norm: [number, number]): number {
  return hitTestBoxBody(ctx.draft.boxes, hiddenBoxSet(ctx), norm);
}
