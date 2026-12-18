import type { SegPolygon, YoloBox } from '../../../../api/types';
import type { LabelState, ShapeTarget } from '../types';

/** Index correspondence between adjacent box arrays; -1 marks deleted/appended slots. */
export interface BoxIndexTransition {
  prevToNext: number[];
  nextToPrev: number[];
}

function sameBoxContent(a: YoloBox, b: YoloBox): boolean {
  return (
    a.cls === b.cls &&
    a.cx === b.cx &&
    a.cy === b.cy &&
    a.w === b.w &&
    a.h === b.h &&
    a.conf === b.conf
  );
}

/**
 * Derive how box slots were reindexed between two draft states. Boxes are index-keyed in view
 * state, so structural transitions (delete, draw/duplicate append, undo/redo) need this map to
 * keep hidden/locked keys attached to the same box without storing view state in history.
 */
export function computeBoxIndexTransition(
  prevBoxes: readonly YoloBox[],
  nextBoxes: readonly YoloBox[],
  deletedIdx?: number,
): BoxIndexTransition {
  const prevToNext = new Array<number>(prevBoxes.length).fill(-1);
  const nextToPrev = new Array<number>(nextBoxes.length).fill(-1);
  if (
    deletedIdx !== undefined &&
    Number.isInteger(deletedIdx) &&
    deletedIdx >= 0 &&
    deletedIdx < prevBoxes.length &&
    nextBoxes.length === prevBoxes.length - 1
  ) {
    for (let i = 0; i < prevBoxes.length; i++) {
      const j = i < deletedIdx ? i : i === deletedIdx ? -1 : i - 1;
      prevToNext[i] = j;
      if (j >= 0) nextToPrev[j] = i;
    }
    return { prevToNext, nextToPrev };
  }
  if (prevBoxes.length === nextBoxes.length) {
    for (let i = 0; i < prevBoxes.length; i++) {
      prevToNext[i] = i;
      nextToPrev[i] = i;
    }
    return { prevToNext, nextToPrev };
  }
  // Order-preserving content match covers appends/removals and older history snapshots that were
  // created without a recorded transition (e.g. externally seeded state in tests).
  let nextCursor = 0;
  for (let i = 0; i < prevBoxes.length; i++) {
    for (let j = nextCursor; j < nextBoxes.length; j++) {
      if (sameBoxContent(prevBoxes[i], nextBoxes[j])) {
        prevToNext[i] = j;
        nextToPrev[j] = i;
        nextCursor = j + 1;
        break;
      }
    }
  }
  return { prevToNext, nextToPrev };
}

export function remapBoxViewKeys(keys: ReadonlySet<string>, indexMap: readonly number[]): Set<string> {
  let changed = false;
  const next = new Set<string>();
  for (const key of keys) {
    if (!key.startsWith('box:')) {
      next.add(key);
      continue;
    }
    const idx = Number(key.slice(4));
    if (!Number.isInteger(idx) || idx < 0 || idx >= indexMap.length) {
      changed = true;
      continue;
    }
    const mapped = indexMap[idx];
    if (mapped < 0) {
      changed = true;
      continue;
    }
    if (mapped !== idx) changed = true;
    next.add(`box:${mapped}`);
  }
  return changed ? next : (keys as Set<string>);
}

export function draftHasTarget(draft: LabelState, target: ShapeTarget): boolean {
  if (target.kind === 'box') return target.idx >= 0 && target.idx < draft.boxes.length;
  if (target.kind === 'polygon') return draft.polygons.some((p) => p.id === target.id);
  return draft.brush_masks.some((b) => b.id === target.id);
}

function translateBoxWithinBounds(orig: YoloBox, dx: number, dy: number): YoloBox {
  return {
    ...orig,
    cx: Math.max(orig.w / 2, Math.min(1 - orig.w / 2, orig.cx + dx)),
    cy: Math.max(orig.h / 2, Math.min(1 - orig.h / 2, orig.cy + dy)),
  };
}

function polygonBounds(points: ReadonlyArray<readonly [number, number]>): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Clamp a translation delta against the polygon's overall bounding box so every vertex shifts by
 * the same amount. Clamping each vertex independently permanently deforms the polygon whenever
 * one edge reaches the image border.
 */
function clampPolygonDelta(
  points: ReadonlyArray<readonly [number, number]>,
  dx: number,
  dy: number,
): [number, number] {
  const bounds = polygonBounds(points);
  if (!bounds) return [0, 0];
  const clampAxis = (delta: number, min: number, max: number): number => {
    const lo = -min;
    const hi = 1 - max;
    if (lo > hi) return 0;
    return Math.max(lo, Math.min(hi, delta));
  };
  return [clampAxis(dx, bounds.minX, bounds.maxX), clampAxis(dy, bounds.minY, bounds.maxY)];
}

export function translatePolygonPoints(
  points: ReadonlyArray<[number, number]>,
  dx: number,
  dy: number,
): Array<[number, number]> {
  const [cdx, cdy] = clampPolygonDelta(points, dx, dy);
  return points.map(([x, y]) => [x + cdx, y + cdy] as [number, number]);
}

function replaceBox(prev: LabelState, idx: number, box: YoloBox): LabelState {
  return { ...prev, boxes: prev.boxes.map((b, i) => (i === idx ? box : b)) };
}

export function moveBoxInDraft(
  prev: LabelState,
  idx: number,
  orig: YoloBox,
  start: readonly [number, number],
  current: readonly [number, number],
): LabelState {
  const dx = current[0] - start[0];
  const dy = current[1] - start[1];
  return replaceBox(prev, idx, translateBoxWithinBounds(orig, dx, dy));
}

export function resizeBoxInDraft(prev: LabelState, idx: number, resized: YoloBox): LabelState {
  return replaceBox(prev, idx, resized);
}

export function movePolygonVertexInDraft(
  prev: LabelState,
  polygonId: string,
  ptIdx: number,
  point: readonly [number, number],
): LabelState {
  return {
    ...prev,
    polygons: prev.polygons.map((p) =>
      p.id === polygonId
        ? { ...p, points: p.points.map((pt, vi) => (vi === ptIdx ? [point[0], point[1]] : pt)) }
        : p,
    ),
  };
}

export function translatePolygonInDraft(
  prev: LabelState,
  polygonId: string,
  origPoly: SegPolygon,
  start: readonly [number, number],
  current: readonly [number, number],
): LabelState {
  const dx = current[0] - start[0];
  const dy = current[1] - start[1];
  const points = translatePolygonPoints(origPoly.points, dx, dy);
  return {
    ...prev,
    polygons: prev.polygons.map((p) => (p.id === polygonId ? { ...p, points } : p)),
  };
}
