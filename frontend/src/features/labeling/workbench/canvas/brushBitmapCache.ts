import type { BrushMask } from '../../../../api/types';
import { decodeMaskBits } from '../draft';
import type { BitmapRect } from './brushRaster';
import { mergeBitmapRects } from './brushRaster';

/**
 * Live decoded brush bitmaps live here, outside React state / undo snapshot history.
 * Snapshot history only keeps immutable RLE strings; a stroke mutates this cache in place and
 * encodes to RLE once on pointerup.
 */
export interface BrushBitmapEntry {
  itemId: number;
  brushId: string;
  width: number;
  height: number;
  bits: Uint8Array;
  /** RLE string currently represented by `bits` (empty for a brand-new unsaved stroke). */
  sourceData: string;
  canvas: HTMLCanvasElement | null;
  canvasColorKey: string;
  canvasRgb: [number, number, number] | null;
  /** Pixels changed since the colored canvas was last synced. */
  dirtyRect: BitmapRect | null;
}

/** Upper bound on decoded entry count; Map insertion order doubles as the LRU queue. */
export const MAX_BRUSH_BITMAP_CACHE_ENTRIES = 32;

const cache = new Map<string, BrushBitmapEntry>();

function cacheKey(itemId: number, brushId: string): string {
  return `${itemId}:${brushId}`;
}

/** Drop CPU/GPU backing storage held by an evicted entry (offscreen canvas can be large). */
function releaseEntry(entry: BrushBitmapEntry): void {
  const canvas = entry.canvas;
  entry.canvas = null;
  entry.canvasColorKey = '';
  entry.canvasRgb = null;
  entry.dirtyRect = null;
  if (canvas) {
    try {
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      // ignore: document may be torn down during unload
    }
  }
}

function touchEntry(key: string, entry: BrushBitmapEntry): void {
  if (!cache.has(key)) return;
  cache.delete(key);
  cache.set(key, entry);
}

function putEntry(key: string, entry: BrushBitmapEntry): BrushBitmapEntry {
  const previous = cache.get(key);
  if (previous && previous !== entry) {
    cache.delete(key);
    releaseEntry(previous);
  }
  cache.delete(key);
  cache.set(key, entry);
  while (cache.size > MAX_BRUSH_BITMAP_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = cache.get(oldestKey);
    cache.delete(oldestKey);
    if (oldest) releaseEntry(oldest);
  }
  return entry;
}

function deleteEntry(key: string): void {
  const entry = cache.get(key);
  if (!entry) return;
  cache.delete(key);
  releaseEntry(entry);
}

export function clearBrushBitmapCache(itemId?: number): void {
  if (itemId === undefined) {
    for (const entry of cache.values()) releaseEntry(entry);
    cache.clear();
    return;
  }
  const prefix = `${itemId}:`;
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) deleteEntry(key);
  }
}

function brushCacheId(brush: BrushMask): string {
  return brush.id || `__anon_${brush.mask.width}x${brush.mask.height}_${brush.mask.data.slice(0, 12)}`;
}

/**
 * Evict cached decoded bitmaps for an item whose committed brush mask disappeared or whose
 * dimensions/RLE no longer match the current draft. Entries for unchanged masks are preserved so
 * ordinary strokes do not force a full re-decode of every mask.
 */
export function pruneBrushBitmapCache(itemId: number, masks: BrushMask[]): void {
  const live = new Map<string, BrushMask>();
  for (const mask of masks) live.set(brushCacheId(mask), mask);
  const prefix = `${itemId}:`;
  for (const [key, entry] of Array.from(cache.entries())) {
    if (!key.startsWith(prefix)) continue;
    const mask = live.get(entry.brushId);
    if (
      !mask ||
      mask.mask.width !== entry.width ||
      mask.mask.height !== entry.height ||
      mask.mask.data !== entry.sourceData
    ) {
      deleteEntry(key);
    }
  }
}

/** Current entry count (test/debug helper; bounded by MAX_BRUSH_BITMAP_CACHE_ENTRIES). */
export function brushBitmapCacheSize(): number {
  return cache.size;
}

export function getBrushBitmapEntry(itemId: number, brush: BrushMask): BrushBitmapEntry {
  const brushId = brushCacheId(brush);
  const key = cacheKey(itemId, brushId);
  const cached = cache.get(key);
  if (
    cached &&
    cached.width === brush.mask.width &&
    cached.height === brush.mask.height &&
    cached.sourceData === brush.mask.data
  ) {
    touchEntry(key, cached);
    return cached;
  }
  if (cached) {
    // The RLE changed outside a live stroke (conflict refresh / history rollback / remote update):
    // drop the stale decoded bitmap and its canvas before re-decoding.
    cache.delete(key);
    releaseEntry(cached);
  }
  const bits = decodeMaskBits(brush.mask.data, brush.mask.width, brush.mask.height);
  const entry: BrushBitmapEntry = {
    itemId,
    brushId,
    width: brush.mask.width,
    height: brush.mask.height,
    bits,
    sourceData: brush.mask.data,
    canvas: null,
    canvasColorKey: '',
    canvasRgb: null,
    dirtyRect: null,
  };
  return putEntry(key, entry);
}

export function getBrushBitmapEntryById(itemId: number, brushId: string): BrushBitmapEntry | undefined {
  const key = cacheKey(itemId, brushId);
  const entry = cache.get(key);
  if (entry) touchEntry(key, entry);
  return entry;
}

export function createEmptyBrushBitmapEntry(
  itemId: number,
  brushId: string,
  width: number,
  height: number,
): BrushBitmapEntry {
  const entry: BrushBitmapEntry = {
    itemId,
    brushId,
    width,
    height,
    bits: new Uint8Array(width * height),
    sourceData: '',
    canvas: null,
    canvasColorKey: '',
    canvasRgb: null,
    dirtyRect: null,
  };
  return putEntry(cacheKey(itemId, brushId), entry);
}

export function removeBrushBitmapEntry(itemId: number, brushId: string): void {
  deleteEntry(cacheKey(itemId, brushId));
}

/** Remove any cached bitmap for a brush id across items (used when deleting/cancelling a region). */
export function removeBrushBitmapEntryByBrushId(brushId: string): void {
  for (const [key, entry] of Array.from(cache.entries())) {
    if (entry.brushId === brushId) deleteEntry(key);
  }
}

export function markBrushBitmapDirty(entry: BrushBitmapEntry, rect: BitmapRect | null): void {
  if (!rect) return;
  entry.dirtyRect = mergeBitmapRects(entry.dirtyRect, rect);
}

export function markBrushBitmapDataSynced(entry: BrushBitmapEntry, data: string): void {
  entry.sourceData = data;
}

function createCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return { canvas, ctx };
  } catch {
    return null;
  }
}

function paintRectIntoCanvas(
  entry: BrushBitmapEntry,
  ctx: CanvasRenderingContext2D,
  rgb: [number, number, number],
  rect: BitmapRect,
): void {
  const x0 = Math.max(0, rect.x0);
  const y0 = Math.max(0, rect.y0);
  const x1 = Math.min(entry.width, rect.x1);
  const y1 = Math.min(entry.height, rect.y1);
  const rw = x1 - x0;
  const rh = y1 - y0;
  if (rw <= 0 || rh <= 0) return;
  const image = ctx.createImageData(rw, rh);
  const data = image.data;
  for (let y = 0; y < rh; y++) {
    const srcRow = (y0 + y) * entry.width + x0;
    for (let x = 0; x < rw; x++) {
      const bit = entry.bits[srcRow + x];
      const off = (y * rw + x) * 4;
      data[off] = rgb[0];
      data[off + 1] = rgb[1];
      data[off + 2] = rgb[2];
      data[off + 3] = bit ? 255 : 0;
    }
  }
  ctx.putImageData(image, x0, y0);
}

/**
 * Return an offscreen canvas where foreground bits are opaque `rgb` and background pixels are
 * transparent. Updated incrementally from `dirtyRect`; rebuilt if the class color changes.
 */
export function getBrushColoredCanvas(
  entry: BrushBitmapEntry,
  rgb: [number, number, number],
): HTMLCanvasElement | null {
  const colorKey = `${rgb[0]},${rgb[1]},${rgb[2]}`;
  if (!entry.canvas || entry.canvasColorKey !== colorKey) {
    const built = createCanvas(entry.width, entry.height);
    if (!built) return null;
    entry.canvas = built.canvas;
    entry.canvasColorKey = colorKey;
    entry.canvasRgb = rgb;
    built.ctx.clearRect(0, 0, entry.width, entry.height);
    paintRectIntoCanvas(entry, built.ctx, rgb, {
      x0: 0,
      y0: 0,
      x1: entry.width,
      y1: entry.height,
    });
    entry.dirtyRect = null;
    return entry.canvas;
  }
  if (entry.dirtyRect && entry.canvasRgb) {
    const ctx = entry.canvas.getContext('2d');
    if (ctx) paintRectIntoCanvas(entry, ctx, entry.canvasRgb, entry.dirtyRect);
    entry.dirtyRect = null;
  }
  return entry.canvas;
}
