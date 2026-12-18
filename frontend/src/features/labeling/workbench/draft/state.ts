import type { DatasetItem, SegPolygon, YoloBox } from '../../../../api/types';
import type { LabelState } from '../types';
import { ensurePolygonIds } from './regions';

/** Clone draft state for undo/redo snapshots. */
export function cloneLabelState(d: LabelState): LabelState {
  return {
    boxes: d.boxes.map((b) => ({ ...b })),
    polygons: d.polygons.map((p) => ({
      ...p,
      points: p.points.map(([x, y]) => [x, y] as [number, number]),
    })),
  };
}

export const cloneDraft = cloneLabelState;

export function draftFromItem(item: DatasetItem): LabelState {
  const usedIds = new Set<string>();
  const polygons = ensurePolygonIds(
    (item.polygons || []).map((p: SegPolygon) => ({
      ...p,
      points: p.points.map(([x, y]) => [x, y] as [number, number]),
    })),
    usedIds,
  );
  return {
    boxes: (item.boxes || []).map((b: YoloBox) => ({ ...b })),
    polygons,
  };
}
