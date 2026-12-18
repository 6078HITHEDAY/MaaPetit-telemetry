import { deletePolygonVertexAt, insertPolygonVertexAt } from '../../labelHelpers';
import { findBrushById, findPolygonById, generateRegionId } from '../draft';
import type { LabelState, ShapeTarget } from '../types';

function usedRegionIds(draft: LabelState): Set<string> {
  const usedIds = new Set<string>();
  for (const p of draft.polygons) if (p.id) usedIds.add(p.id);
  for (const b of draft.brush_masks) if (b.id) usedIds.add(b.id);
  return usedIds;
}

export function appendBoxDraft(
  current: LabelState,
  p1: [number, number],
  p2: [number, number],
  clsId: number,
): { next: LabelState; cx: number; cy: number; w: number; h: number; idx: number } | null {
  const w = Math.abs(p2[0] - p1[0]);
  const h = Math.abs(p2[1] - p1[1]);
  if (w < 0.008 || h < 0.008) return null;
  const cx = (p1[0] + p2[0]) / 2;
  const cy = (p1[1] + p2[1]) / 2;
  const idx = current.boxes.length;
  return {
    next: { ...current, boxes: [...current.boxes, { cls: clsId, cx, cy, w, h }] },
    cx,
    cy,
    w,
    h,
    idx,
  };
}

export function appendPolygonDraft(
  current: LabelState,
  points: Array<[number, number]>,
  clsId: number,
): { next: LabelState; id: string } {
  const id = generateRegionId('poly', usedRegionIds(current));
  return {
    next: { ...current, polygons: [...current.polygons, { id, cls: clsId, points }] },
    id,
  };
}

export function duplicateTargetDraft(
  current: LabelState,
  target: ShapeTarget,
): { next: LabelState; target: ShapeTarget } | null {
  if (target.kind === 'polygon') {
    const hit = findPolygonById(current.polygons, target.id);
    if (!hit) return null;
    const id = generateRegionId('poly', usedRegionIds(current));
    const cloned = {
      id,
      cls: hit.polygon.cls,
      points: hit.polygon.points.map(
        ([x, y]) => [Math.min(0.99, x + 0.015), Math.min(0.99, y + 0.015)] as [number, number],
      ),
    };
    return {
      next: { ...current, polygons: [...current.polygons, cloned] },
      target: { kind: 'polygon', id },
    };
  }
  if (target.kind === 'brush') {
    const hit = findBrushById(current.brush_masks, target.id);
    if (!hit) return null;
    const id = generateRegionId('brush', usedRegionIds(current));
    const cloned = { ...hit.brush, id, mask: { ...hit.brush.mask } };
    return {
      next: { ...current, brush_masks: [...current.brush_masks, cloned] },
      target: { kind: 'brush', id },
    };
  }
  const src = current.boxes[target.idx];
  if (!src) return null;
  const cloned = {
    cls: src.cls,
    cx: Math.min(1 - src.w / 2, src.cx + 0.015),
    cy: Math.min(1 - src.h / 2, src.cy + 0.015),
    w: src.w,
    h: src.h,
  };
  const nextIdx = current.boxes.length;
  return {
    next: { ...current, boxes: [...current.boxes, cloned] },
    target: { kind: 'box', idx: nextIdx },
  };
}

export function assignTargetClassDraft(
  current: LabelState,
  target: ShapeTarget,
  clsId: number,
): LabelState | null {
  if (target.kind === 'box') {
    if (!current.boxes[target.idx]) return null;
    return {
      ...current,
      boxes: current.boxes.map((b, i) => (i === target.idx ? { ...b, cls: clsId } : b)),
    };
  }
  if (target.kind === 'polygon') {
    if (!findPolygonById(current.polygons, target.id)) return null;
    return {
      ...current,
      polygons: current.polygons.map((p) => (p.id === target.id ? { ...p, cls: clsId } : p)),
    };
  }
  if (!findBrushById(current.brush_masks, target.id)) return null;
  return {
    ...current,
    brush_masks: current.brush_masks.map((b) => (b.id === target.id ? { ...b, cls: clsId } : b)),
  };
}

export function insertVertexInDraft(
  current: LabelState,
  polygonId: string,
  segIdx: number,
  point: [number, number],
): LabelState | null {
  const hit = findPolygonById(current.polygons, polygonId);
  if (!hit) return null;
  const updated = insertPolygonVertexAt(hit.polygon, segIdx, point);
  if (!updated) return null;
  return {
    ...current,
    polygons: current.polygons.map((p) => (p.id === polygonId ? updated : p)),
  };
}

export function deleteVertexInDraft(
  current: LabelState,
  polygonId: string,
  ptIdx: number,
): LabelState | null {
  const hit = findPolygonById(current.polygons, polygonId);
  if (!hit) return null;
  const updated = deletePolygonVertexAt(hit.polygon, ptIdx);
  if (!updated) return null;
  return {
    ...current,
    polygons: current.polygons.map((p) => (p.id === polygonId ? updated : p)),
  };
}
