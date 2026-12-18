import type { DatasetClassSpec, DatasetItem, SegPolygon, YoloBox } from '../../api/types';

export interface StatusMeta {
  label: string;
  dot: string;
  bg: string;
  text: string;
}

export const STATUS_META: Record<string, StatusMeta> = {
  pending: { label: '未标注', dot: 'var(--text-3)', bg: 'var(--surface-2)', text: 'var(--text-2)' },
  annotating: { label: '标注中', dot: 'var(--warning)', bg: 'var(--warn-soft)', text: 'var(--warn)' },
  ai_draft: { label: 'AI 预标注', dot: 'var(--blue-400)', bg: 'var(--accent-soft)', text: 'var(--accent-text)' },
  in_review: { label: '待审核', dot: 'var(--blue-500)', bg: 'var(--accent-soft)', text: 'var(--accent-text)' },
  approved: { label: '已通过', dot: 'var(--success)', bg: 'var(--ok-soft)', text: 'var(--ok)' },
  rejected: { label: '需修改', dot: 'var(--danger)', bg: 'var(--danger-soft)', text: 'var(--danger-text)' },
};

export function getStatusMeta(status: string | undefined): StatusMeta {
  return (status && STATUS_META[status]) || { label: '未知状态', dot: 'var(--text-3)', bg: 'var(--surface-2)', text: 'var(--text-2)' };
}

export const SOURCE_LABEL: Record<string, string> = {
  human: '人工标注',
  ai_mcp: 'AI 预标注',
  preannotation: 'AI 预标注',
  rollback: '历史回滚',
};

export function getSourceLabel(source: string | undefined): string {
  return (source && SOURCE_LABEL[source]) || source || '人工标注';
}

export interface ClassColorStyle {
  stroke: string;
  fill: string;
  fillActive: string;
  tagBg: string;
}

const PALETTE: ClassColorStyle[] = [
  { stroke: '#3B82F6', fill: 'rgba(59, 130, 246, 0.12)', fillActive: 'rgba(59, 130, 246, 0.24)', tagBg: '#3B82F6' },
  { stroke: '#15803D', fill: 'rgba(21, 128, 61, 0.10)', fillActive: 'rgba(21, 128, 61, 0.22)', tagBg: '#15803D' },
  { stroke: '#D97706', fill: 'rgba(217, 119, 6, 0.10)', fillActive: 'rgba(217, 119, 6, 0.22)', tagBg: '#D97706' },
  { stroke: '#9333EA', fill: 'rgba(147, 51, 234, 0.10)', fillActive: 'rgba(147, 51, 234, 0.22)', tagBg: '#9333EA' },
  { stroke: '#DC2626', fill: 'rgba(220, 38, 38, 0.10)', fillActive: 'rgba(220, 38, 38, 0.22)', tagBg: '#DC2626' },
  { stroke: '#0891B2', fill: 'rgba(8, 145, 178, 0.10)', fillActive: 'rgba(8, 145, 178, 0.22)', tagBg: '#0891B2' },
  { stroke: '#EA580C', fill: 'rgba(234, 88, 12, 0.10)', fillActive: 'rgba(234, 88, 12, 0.22)', tagBg: '#EA580C' },
  { stroke: '#4F46E5', fill: 'rgba(79, 70, 229, 0.10)', fillActive: 'rgba(79, 70, 229, 0.22)', tagBg: '#4F46E5' },
];

export function getClassColor(clsId: number, classes?: DatasetClassSpec[]): ClassColorStyle {
  if (classes && classes.length > 0) {
    const spec = classes.find((c) => c.id === clsId);
    if (spec && Array.isArray(spec.color) && spec.color.length >= 3) {
      const [r, g, b] = spec.color;
      const isDarkOrBg = r + g + b < 30;
      if (!isDarkOrBg) {
        return {
          stroke: `rgb(${r}, ${g}, ${b})`,
          fill: `rgba(${r}, ${g}, ${b}, 0.16)`,
          fillActive: `rgba(${r}, ${g}, ${b}, 0.30)`,
          tagBg: `rgb(${Math.round(r * 0.78)}, ${Math.round(g * 0.78)}, ${Math.round(b * 0.78)})`,
        };
      }
    }
  }
  const idx = Math.abs(Math.trunc(clsId)) % PALETTE.length;
  return PALETTE[idx];
}

export interface CanvasTransform {
  ox: number;
  oy: number;
  drawW: number;
  drawH: number;
}

export type HandleKind = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

export const HANDLE_CURSOR: Record<HandleKind, string> = {
  nw: 'nwse-resize',
  se: 'nwse-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
};

export function getBoxHandles(
  box: YoloBox,
  tf: CanvasTransform,
): Array<{ kind: HandleKind; sx: number; sy: number }> {
  const x1 = tf.ox + (box.cx - box.w / 2) * tf.drawW;
  const y1 = tf.oy + (box.cy - box.h / 2) * tf.drawH;
  const x2 = tf.ox + (box.cx + box.w / 2) * tf.drawW;
  const y2 = tf.oy + (box.cy + box.h / 2) * tf.drawH;
  const xm = (x1 + x2) / 2;
  const ym = (y1 + y2) / 2;
  return [
    { kind: 'nw', sx: x1, sy: y1 },
    { kind: 'n', sx: xm, sy: y1 },
    { kind: 'ne', sx: x2, sy: y1 },
    { kind: 'e', sx: x2, sy: ym },
    { kind: 'se', sx: x2, sy: y2 },
    { kind: 's', sx: xm, sy: y2 },
    { kind: 'sw', sx: x1, sy: y2 },
    { kind: 'w', sx: x1, sy: ym },
  ];
}

export function hitTestBoxHandle(
  box: YoloBox,
  localX: number,
  localY: number,
  tf: CanvasTransform,
  tolerancePx = 8,
): HandleKind | null {
  for (const h of getBoxHandles(box, tf)) {
    if (Math.abs(localX - h.sx) <= tolerancePx && Math.abs(localY - h.sy) <= tolerancePx) {
      return h.kind;
    }
  }
  return null;
}

export function hitTestBoxBody(boxes: YoloBox[], hiddenSet: Set<number>, normPt: [number, number]): number {
  let bestIdx = -1;
  let bestArea = Infinity;
  for (let i = 0; i < boxes.length; i++) {
    if (hiddenSet.has(i)) continue;
    const b = boxes[i];
    const x1 = b.cx - b.w / 2;
    const x2 = b.cx + b.w / 2;
    const y1 = b.cy - b.h / 2;
    const y2 = b.cy + b.h / 2;
    if (normPt[0] >= x1 && normPt[0] <= x2 && normPt[1] >= y1 && normPt[1] <= y2) {
      const area = b.w * b.h;
      if (area <= bestArea) {
        bestArea = area;
        bestIdx = i;
      }
    }
  }
  return bestIdx;
}

export function applyBoxResize(orig: YoloBox, handle: HandleKind, normPt: [number, number]): YoloBox {
  const minSize = 0.005;
  let x1 = orig.cx - orig.w / 2;
  let x2 = orig.cx + orig.w / 2;
  let y1 = orig.cy - orig.h / 2;
  let y2 = orig.cy + orig.h / 2;

  const px = Math.max(0, Math.min(1, normPt[0]));
  const py = Math.max(0, Math.min(1, normPt[1]));

  if (handle.includes('w')) x1 = Math.min(px, x2 - minSize);
  if (handle.includes('e')) x2 = Math.max(px, x1 + minSize);
  if (handle.includes('n')) y1 = Math.min(py, y2 - minSize);
  if (handle.includes('s')) y2 = Math.max(py, y1 + minSize);

  const w = Math.max(minSize, Math.min(1, x2 - x1));
  const h = Math.max(minSize, Math.min(1, y2 - y1));
  return {
    ...orig,
    cx: (x1 + x2) / 2,
    cy: (y1 + y2) / 2,
    w,
    h,
  };
}

export function hitTestPolyVertex(
  poly: SegPolygon,
  localX: number,
  localY: number,
  tf: CanvasTransform,
  tolerancePx = 9,
): number {
  for (let i = 0; i < poly.points.length; i++) {
    const [px, py] = poly.points[i];
    const sx = tf.ox + px * tf.drawW;
    const sy = tf.oy + py * tf.drawH;
    if (Math.hypot(localX - sx, localY - sy) <= tolerancePx) {
      return i;
    }
  }
  return -1;
}

export function hitTestPolyEdge(
  poly: SegPolygon,
  localX: number,
  localY: number,
  tf: CanvasTransform,
  tolerancePx = 8,
): { afterIdx: number; normPt: [number, number]; sx: number; sy: number } | null {
  const n = poly.points.length;
  if (n < 3) return null;
  let best: { afterIdx: number; dist: number; normPt: [number, number]; sx: number; sy: number } | null = null;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = poly.points[i];
    const [bx, by] = poly.points[(i + 1) % n];
    const sax = tf.ox + ax * tf.drawW;
    const say = tf.oy + ay * tf.drawH;
    const sbx = tf.ox + bx * tf.drawW;
    const sby = tf.oy + by * tf.drawH;
    const dx = sbx - sax;
    const dy = sby - say;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1) continue;
    const t = Math.max(0.08, Math.min(0.92, ((localX - sax) * dx + (localY - say) * dy) / lenSq));
    const px = sax + t * dx;
    const py = say + t * dy;
    const dist = Math.hypot(localX - px, localY - py);
    if (dist <= tolerancePx && (!best || dist < best.dist)) {
      const nx = Math.max(0, Math.min(1, (px - tf.ox) / Math.max(1, tf.drawW)));
      const ny = Math.max(0, Math.min(1, (py - tf.oy) / Math.max(1, tf.drawH)));
      best = { afterIdx: i, dist, normPt: [nx, ny], sx: px, sy: py };
    }
  }
  return best ? { afterIdx: best.afterIdx, normPt: best.normPt, sx: best.sx, sy: best.sy } : null;
}

export function pointInPolygon(pt: [number, number], points: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i][0];
    const yi = points[i][1];
    const xj = points[j][0];
    const yj = points[j][1];
    const intersect = yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function hitTestPolygonBody(polygons: SegPolygon[], hiddenSet: Set<number>, normPt: [number, number]): number {
  for (let i = polygons.length - 1; i >= 0; i--) {
    if (hiddenSet.has(i)) continue;
    if (polygons[i].points.length >= 3 && pointInPolygon(normPt, polygons[i].points)) {
      return i;
    }
  }
  return -1;
}

export function getTabSessionId(): string {
  const key = 'mp_label_tab_id';
  try {
    let id = window.sessionStorage.getItem(key);
    if (!id) {
      id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      window.sessionStorage.setItem(key, id);
    }
    return id;
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function boxIoU(a: YoloBox, b: YoloBox): number {
  const ax1 = a.cx - a.w / 2;
  const ay1 = a.cy - a.h / 2;
  const ax2 = a.cx + a.w / 2;
  const ay2 = a.cy + a.h / 2;
  const bx1 = b.cx - b.w / 2;
  const by1 = b.cy - b.h / 2;
  const bx2 = b.cx + b.w / 2;
  const by2 = b.cy + b.h / 2;
  const iw = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const ih = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

export function mergeBoxes(serverBoxes: YoloBox[], localBoxes: YoloBox[]): YoloBox[] {
  const merged = serverBoxes.map((b) => ({ ...b }));
  for (const lb of localBoxes) {
    const dup = merged.some((sb) => sb.cls === lb.cls && boxIoU(sb, lb) >= 0.92);
    if (!dup) merged.push({ ...lb });
  }
  return merged;
}

function samePolygon(a: SegPolygon, b: SegPolygon): boolean {
  if (a.cls !== b.cls || a.points.length !== b.points.length) return false;
  return a.points.every(([ax, ay], i) => Math.hypot(ax - b.points[i][0], ay - b.points[i][1]) < 0.015);
}

export function mergePolygons(serverPolys: SegPolygon[], localPolys: SegPolygon[]): SegPolygon[] {
  const merged = serverPolys.map((p) => ({ ...p, points: p.points.map(([x, y]) => [x, y] as [number, number]) }));
  for (const lp of localPolys) {
    const dup = merged.some((sp) => samePolygon(sp, lp));
    if (!dup) merged.push({ ...lp, points: lp.points.map(([x, y]) => [x, y] as [number, number]) });
  }
  return merged;
}

/**
 * Clamp a translation delta against a polygon's overall bounding box so every vertex moves by the
 * same rigid offset and dragging near canvas edges never distorts the polygon shape.
 */
export function translatePolygonPoints(
  points: ReadonlyArray<readonly [number, number]>,
  dx: number,
  dy: number,
): Array<[number, number]> {
  if (points.length === 0) return [];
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
  const clampAxis = (delta: number, min: number, max: number): number => {
    const lo = -min;
    const hi = 1 - max;
    if (lo > hi) return 0;
    return Math.max(lo, Math.min(hi, delta));
  };
  const cdx = clampAxis(dx, minX, maxX);
  const cdy = clampAxis(dy, minY, maxY);
  return points.map(([x, y]) => [x + cdx, y + cdy] as [number, number]);
}

/**
 * Translate a polygon rigidly for duplication. Prefers (+offset, +offset), falling back to
 * -offset on any axis already flush against the right/bottom border so the clone stays intact.
 */
export function duplicatePolygonPoints(
  points: ReadonlyArray<readonly [number, number]>,
  offset = 0.015,
): Array<[number, number]> {
  if (points.length === 0) return [];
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
  const dx = 1 - maxX < 0.002 && minX >= offset ? -offset : offset;
  const dy = 1 - maxY < 0.002 && minY >= offset ? -offset : offset;
  return translatePolygonPoints(points, dx, dy);
}

/**
 * Remove consecutive near-identical vertices (e.g. double-click jitter) as well as a trailing
 * vertex that collapses onto the first vertex.
 */
export function dedupePolygonPoints(
  points: ReadonlyArray<readonly [number, number]>,
  minDist = 1e-4,
): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const pt of points) {
    const prev = out[out.length - 1];
    if (!prev || Math.hypot(pt[0] - prev[0], pt[1] - prev[1]) > minDist) {
      out.push([pt[0], pt[1]]);
    }
  }
  while (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(last[0] - first[0], last[1] - first[1]) <= minDist) {
      out.pop();
    } else {
      break;
    }
  }
  return out;
}

export interface ItemLeaseClassification {
  active: boolean;
  owner: string;
  otherUser: boolean;
  otherTab: boolean;
}

/** Shared lock-lease classification for item rows, badges and active-item checks. */
export function getItemLeaseState(
  item: Pick<DatasetItem, 'lock_owner' | 'lock_session_id' | 'lock_expires_at'>,
  meLogin: string,
  clientSessionId: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): ItemLeaseClassification {
  const owner = item.lock_owner || '';
  const sid = item.lock_session_id || '';
  const active = Boolean(owner && item.lock_expires_at && item.lock_expires_at > nowSeconds);
  return {
    active,
    owner,
    otherUser: Boolean(active && owner !== meLogin),
    otherTab: Boolean(active && owner === meLogin && sid && sid !== clientSessionId),
  };
}
