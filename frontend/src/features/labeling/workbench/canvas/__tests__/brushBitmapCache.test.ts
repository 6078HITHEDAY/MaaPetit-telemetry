import { beforeEach, describe, expect, it } from 'vitest';
import type { BrushMask } from '../../../../../api/types';
import { encodeMaskBitsToRle } from '../../draft';
import {
  MAX_BRUSH_BITMAP_CACHE_ENTRIES,
  brushBitmapCacheSize,
  clearBrushBitmapCache,
  createEmptyBrushBitmapEntry,
  getBrushBitmapEntry,
  getBrushBitmapEntryById,
  pruneBrushBitmapCache,
  removeBrushBitmapEntryByBrushId,
} from '../brushBitmapCache';

function makeMask(id: string, painted: boolean): BrushMask {
  const bits = new Uint8Array(4);
  if (painted) bits[0] = 1;
  return {
    id,
    cls: 0,
    mask: { format: 'rle', width: 2, height: 2, data: encodeMaskBitsToRle(bits, 2, 2) },
  };
}

describe('brush bitmap cache LRU and lifecycle', () => {
  beforeEach(() => {
    clearBrushBitmapCache();
  });

  it('caps the cache at the LRU capacity and evicts the least-recently-used entry', () => {
    expect(MAX_BRUSH_BITMAP_CACHE_ENTRIES).toBe(32);
    for (let i = 0; i < MAX_BRUSH_BITMAP_CACHE_ENTRIES; i++) {
      createEmptyBrushBitmapEntry(1, `b${i}`, 2, 2);
    }
    expect(brushBitmapCacheSize()).toBe(32);

    // Touch b0 so b1 becomes the oldest entry.
    expect(getBrushBitmapEntryById(1, 'b0')).toBeTruthy();
    createEmptyBrushBitmapEntry(1, 'b32', 2, 2);

    expect(brushBitmapCacheSize()).toBe(32);
    expect(getBrushBitmapEntryById(1, 'b0')).toBeTruthy();
    expect(getBrushBitmapEntryById(1, 'b1')).toBeUndefined();
    expect(getBrushBitmapEntryById(1, 'b32')).toBeTruthy();
  });

  it('reuses an entry for unchanged RLE and replaces/releases it when RLE or size changes', () => {
    const mask = makeMask('b1', false);
    const first = getBrushBitmapEntry(1, mask);
    expect(getBrushBitmapEntry(1, mask)).toBe(first);

    const fakeCanvas = { width: 2, height: 2 } as HTMLCanvasElement;
    first.canvas = fakeCanvas;

    const updated = getBrushBitmapEntry(1, makeMask('b1', true));
    expect(updated).not.toBe(first);
    expect(updated.sourceData).not.toBe(first.sourceData);
    expect(first.canvas).toBeNull();
    expect(fakeCanvas.width).toBe(0);
    expect(fakeCanvas.height).toBe(0);
  });

  it('releases offscreen canvases on clear and on per-brush removal', () => {
    const entry = getBrushBitmapEntry(1, makeMask('b1', true));
    const fakeCanvas = { width: 2, height: 2 } as HTMLCanvasElement;
    entry.canvas = fakeCanvas;
    clearBrushBitmapCache();
    expect(entry.canvas).toBeNull();
    expect(fakeCanvas.width).toBe(0);

    const a = getBrushBitmapEntry(1, makeMask('shared', true));
    const b = getBrushBitmapEntry(2, makeMask('shared', true));
    const canvasA = { width: 2, height: 2 } as HTMLCanvasElement;
    a.canvas = canvasA;
    removeBrushBitmapEntryByBrushId('shared');
    expect(getBrushBitmapEntryById(1, 'shared')).toBeUndefined();
    expect(getBrushBitmapEntryById(2, 'shared')).toBeUndefined();
    expect(b.canvas).toBeNull();
    expect(canvasA.width).toBe(0);
  });

  it('clears only one item when given an itemId', () => {
    createEmptyBrushBitmapEntry(1, 'b1', 2, 2);
    createEmptyBrushBitmapEntry(2, 'b1', 2, 2);
    clearBrushBitmapCache(1);
    expect(getBrushBitmapEntryById(1, 'b1')).toBeUndefined();
    expect(getBrushBitmapEntryById(2, 'b1')).toBeTruthy();
  });

  it('prunes only removed or changed masks for an item and releases evicted canvases', () => {
    const keepMask = makeMask('keep', false);
    const changedMask = makeMask('changed', false);
    const removedMask = makeMask('removed', false);
    const resizedMask: BrushMask = {
      id: 'sized',
      cls: 0,
      mask: { format: 'rle', width: 4, height: 1, data: encodeMaskBitsToRle(new Uint8Array(4), 4, 1) },
    };
    const keep = getBrushBitmapEntry(1, keepMask);
    const changed = getBrushBitmapEntry(1, changedMask);
    const removed = getBrushBitmapEntry(1, removedMask);
    const resized = getBrushBitmapEntry(1, resizedMask);
    const otherItem = getBrushBitmapEntry(2, removedMask);
    const changedCanvas = { width: 2, height: 2 } as HTMLCanvasElement;
    const removedCanvas = { width: 2, height: 2 } as HTMLCanvasElement;
    changed.canvas = changedCanvas;
    removed.canvas = removedCanvas;

    pruneBrushBitmapCache(1, [
      keepMask,
      makeMask('changed', true),
      { ...resizedMask, mask: { ...resizedMask.mask, width: 2, height: 2 } },
    ]);

    expect(getBrushBitmapEntryById(1, 'keep')).toBe(keep);
    expect(getBrushBitmapEntryById(1, 'changed')).toBeUndefined();
    expect(getBrushBitmapEntryById(1, 'removed')).toBeUndefined();
    expect(getBrushBitmapEntryById(1, 'sized')).toBeUndefined();
    expect(getBrushBitmapEntryById(2, 'removed')).toBe(otherItem);
    expect(changed.canvas).toBeNull();
    expect(removed.canvas).toBeNull();
    expect(changedCanvas.width).toBe(0);
    expect(removedCanvas.width).toBe(0);
    expect(keep.canvas).toBeNull();
    expect(resized.canvas).toBeNull();
  });
});
