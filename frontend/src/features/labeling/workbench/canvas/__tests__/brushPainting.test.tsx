// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrushMask } from '../../../../../api/types';
import { encodeMaskBitsToRle } from '../../draft';
import type { DraftAccess } from '../../draft';
import type { LabelState } from '../../types';
import {
  brushBitmapCacheSize,
  clearBrushBitmapCache,
  createEmptyBrushBitmapEntry,
  getBrushBitmapEntry,
  getBrushBitmapEntryById,
} from '../brushBitmapCache';
import { useBrushPainting } from '../useBrushPainting';

function makeDraftAccess(initial: LabelState) {
  let current = initial;
  let seq = 0;
  const access: DraftAccess = {
    read: () => current,
    write: (next) => {
      current = next;
    },
    bumpEditSeq: vi.fn(() => {
      seq += 1;
      return seq;
    }),
    getEditSeq: () => seq,
  };
  return { access, getCurrent: () => current };
}

function makeBrushMask(id: string, bits: Uint8Array, width = 4, height = 1): BrushMask {
  return {
    id,
    cls: 0,
    mask: { format: 'rle', width, height, data: encodeMaskBitsToRle(bits, width, height) },
  };
}

function makeState(draft: LabelState, overrides: Record<string, unknown> = {}) {
  const liveBrushRef = {
    current: null as null | { id: string; cls: number; width: number; height: number },
  };
  const state = {
    draft,
    setDraft: vi.fn(),
    hiddenKeys: new Set<string>(),
    lockedKeys: new Set<string>(),
    selectedTarget: null,
    setSelectedTarget: vi.fn(),
    setHiddenKeys: vi.fn(),
    setLockedKeys: vi.fn(),
    liveBrushRef,
    brushSize: 1,
    defaultClass: 0,
    useDefaultLabel: true,
    ...overrides,
  } as unknown as Parameters<typeof useBrushPainting>[0]['state'];
  return { state, liveBrushRef };
}

function renderPainting(options: {
  draft: LabelState;
  stateOverrides?: Record<string, unknown>;
  activeItemId?: number;
  width?: number;
  height?: number;
}) {
  const draftAccess = makeDraftAccess(options.draft);
  const { state, liveBrushRef } = makeState(options.draft, options.stateOverrides);
  const commitDraft = vi.fn();
  const openPickerNearNorm = vi.fn();
  const drawCanvas = vi.fn();
  const notify = vi.fn();
  const strokeActiveRef = { current: false };
  const width = options.width ?? 4;
  const height = options.height ?? 1;
  const hook = renderHook(
    ({ state: currentState, itemId }: { state: Parameters<typeof useBrushPainting>[0]['state']; itemId: number | null }) =>
      useBrushPainting({
        state: currentState,
        draftAccess: draftAccess.access,
        strokeActiveRef,
        activeItemId: itemId,
        itemWidth: width,
        itemHeight: height,
        imgRef: { current: { naturalWidth: width, naturalHeight: height } as HTMLImageElement },
        lockedByOther: false,
        canvasReady: true,
        editing: { commitDraft, openPickerNearNorm } as unknown as Parameters<
          typeof useBrushPainting
        >[0]['editing'],
        drawCanvas,
        notify,
      }),
    { initialProps: { state, itemId: options.activeItemId ?? 1 } },
  );
  return {
    ...hook,
    state,
    liveBrushRef,
    draftAccess,
    commitDraft,
    openPickerNearNorm,
    drawCanvas,
    notify,
    strokeActiveRef,
  };
}

describe('brush painting stroke lifecycle', () => {
  beforeEach(() => {
    clearBrushBitmapCache();
  });

  it('does not encode, commit or dirty the draft for an eraser click that changes no pixels', () => {
    const bits = new Uint8Array(4);
    const mask = makeBrushMask('b1', bits);
    const draft: LabelState = { boxes: [], polygons: [], brush_masks: [mask] };
    const { result, state, draftAccess, commitDraft, drawCanvas, strokeActiveRef } = renderPainting({
      draft,
      stateOverrides: { selectedTarget: { kind: 'brush', id: 'b1' } },
    });

    let targetId: string | null = null;
    act(() => {
      targetId = result.current.beginStroke([0.5, 0.5], true);
    });
    expect(targetId).toBe('b1');
    expect(strokeActiveRef.current).toBe(true);
    const entry = getBrushBitmapEntryById(1, 'b1');
    expect(entry?.sourceData).toBe(mask.mask.data);
    drawCanvas.mockClear();

    act(() => {
      result.current.endStroke();
    });

    expect(commitDraft).not.toHaveBeenCalled();
    expect(state.setDraft).not.toHaveBeenCalled();
    expect(draftAccess.access.bumpEditSeq).not.toHaveBeenCalled();
    expect(strokeActiveRef.current).toBe(false);
    expect(getBrushBitmapEntryById(1, 'b1')?.sourceData).toBe(mask.mask.data);
    expect(drawCanvas).toHaveBeenCalled();
    expect(draftAccess.getCurrent()).toBe(draft);
  });

  it('removes the region when an eraser stroke empties the mask', () => {
    const bits = new Uint8Array(4);
    bits[1] = 1;
    const mask = makeBrushMask('b1', bits);
    const draft: LabelState = { boxes: [], polygons: [], brush_masks: [mask] };
    const { result, state, commitDraft, drawCanvas, strokeActiveRef } = renderPainting({
      draft,
      stateOverrides: { selectedTarget: { kind: 'brush', id: 'b1' } },
    });

    act(() => {
      result.current.beginStroke([0.375, 0.5], true);
    });
    act(() => {
      result.current.endStroke();
    });

    expect(commitDraft).toHaveBeenCalledTimes(1);
    const [next, prev] = commitDraft.mock.calls[0];
    expect(next.brush_masks).toEqual([]);
    expect(prev.brush_masks).toHaveLength(1);
    expect(getBrushBitmapEntryById(1, 'b1')).toBeUndefined();
    expect(state.setSelectedTarget).toHaveBeenCalledWith(null);
    expect(strokeActiveRef.current).toBe(false);
    expect(drawCanvas).toHaveBeenCalled();
  });

  it('commits and encodes a normal new brush stroke', () => {
    const draft: LabelState = { boxes: [], polygons: [], brush_masks: [] };
    const { result, state, commitDraft, liveBrushRef, strokeActiveRef } = renderPainting({ draft });

    let targetId: string | null = null;
    act(() => {
      targetId = result.current.beginStroke([0.5, 0.5], false);
    });
    expect(targetId).toBeTruthy();
    expect(strokeActiveRef.current).toBe(true);
    expect(liveBrushRef.current?.id).toBe(targetId);

    act(() => {
      result.current.endStroke();
    });

    expect(commitDraft).toHaveBeenCalledTimes(1);
    const [next] = commitDraft.mock.calls[0];
    expect(next.brush_masks).toHaveLength(1);
    expect(next.brush_masks[0].id).toBe(targetId);
    expect(next.brush_masks[0].mask.data.length).toBeGreaterThan(0);
    expect(state.setSelectedTarget).toHaveBeenCalledWith({ kind: 'brush', id: targetId });
    expect(liveBrushRef.current).toBeNull();
    expect(strokeActiveRef.current).toBe(false);
  });

  it('abortStroke resets strokeActiveRef and cleans the live bitmap even without a stroke', () => {
    const draft: LabelState = { boxes: [], polygons: [], brush_masks: [] };
    const { result, liveBrushRef, strokeActiveRef, commitDraft } = renderPainting({ draft });

    let targetId: string | null = null;
    act(() => {
      targetId = result.current.beginStroke([0.5, 0.5], false);
    });
    expect(getBrushBitmapEntryById(1, targetId!)).toBeTruthy();
    act(() => {
      result.current.abortStroke();
    });
    expect(strokeActiveRef.current).toBe(false);
    expect(liveBrushRef.current).toBeNull();
    expect(getBrushBitmapEntryById(1, targetId!)).toBeUndefined();
    act(() => {
      result.current.endStroke();
    });
    expect(commitDraft).not.toHaveBeenCalled();

    // Defensive: a stale autosave pause flag is released even when no stroke is tracked.
    strokeActiveRef.current = true;
    liveBrushRef.current = { id: 'stale', cls: 0, width: 4, height: 1 };
    act(() => {
      result.current.abortStroke();
    });
    expect(strokeActiveRef.current).toBe(false);
    expect(liveBrushRef.current).toBeNull();
  });
});

describe('brush bitmap cache lifecycle from useBrushPainting', () => {
  beforeEach(() => {
    clearBrushBitmapCache();
  });

  it('clears the cache on unmount', () => {
    const draft: LabelState = { boxes: [], polygons: [], brush_masks: [] };
    const { unmount } = renderPainting({ draft });
    createEmptyBrushBitmapEntry(1, 'cached', 2, 2);
    expect(brushBitmapCacheSize()).toBe(1);
    unmount();
    expect(getBrushBitmapEntryById(1, 'cached')).toBeUndefined();
    expect(brushBitmapCacheSize()).toBe(0);
  });

  it('clears the cache on item/dataset switch', () => {
    const draft: LabelState = { boxes: [], polygons: [], brush_masks: [] };
    const { rerender, state } = renderPainting({ draft, activeItemId: 1 });
    createEmptyBrushBitmapEntry(1, 'cached', 2, 2);
    expect(getBrushBitmapEntryById(1, 'cached')).toBeTruthy();
    rerender({ state, itemId: 2 });
    expect(getBrushBitmapEntryById(1, 'cached')).toBeUndefined();
    expect(brushBitmapCacheSize()).toBe(0);
  });

  it('preserves decoded bitmaps for unchanged masks when committed masks refresh', () => {
    const mask = makeBrushMask('b1', new Uint8Array(4));
    const draft: LabelState = { boxes: [], polygons: [], brush_masks: [mask] };
    const { rerender, state } = renderPainting({ draft });
    const entry = getBrushBitmapEntry(1, mask);
    expect(entry.sourceData).toBe(mask.mask.data);

    // Same id and RLE in a new array/object, as produced by a normal draft commit.
    const refreshedMask = { ...mask, mask: { ...mask.mask } };
    const refreshedState = {
      ...state,
      draft: { ...draft, brush_masks: [refreshedMask] },
    } as unknown as Parameters<typeof useBrushPainting>[0]['state'];
    rerender({ state: refreshedState, itemId: 1 });

    expect(getBrushBitmapEntryById(1, 'b1')).toBe(entry);
    expect(brushBitmapCacheSize()).toBe(1);
  });

  it('evicts cached bitmaps when committed masks are removed or changed (conflict refresh / rollback)', () => {
    const mask = makeBrushMask('b1', new Uint8Array(4));
    const draft: LabelState = { boxes: [], polygons: [], brush_masks: [mask] };
    const { rerender, state } = renderPainting({ draft });
    const initialEntry = getBrushBitmapEntry(1, mask);
    const fakeCanvas = { width: 4, height: 1 } as HTMLCanvasElement;
    initialEntry.canvas = fakeCanvas;
    createEmptyBrushBitmapEntry(1, 'stale', 2, 2);
    expect(getBrushBitmapEntryById(1, 'stale')).toBeTruthy();

    const changedBits = new Uint8Array(4);
    changedBits[0] = 1;
    const refreshedMask = makeBrushMask('b1', changedBits);
    const refreshedState = {
      ...state,
      draft: { ...draft, brush_masks: [refreshedMask] },
    } as unknown as Parameters<typeof useBrushPainting>[0]['state'];
    rerender({ state: refreshedState, itemId: 1 });

    expect(getBrushBitmapEntryById(1, 'stale')).toBeUndefined();
    expect(getBrushBitmapEntryById(1, 'b1')).toBeUndefined();
    expect(initialEntry.canvas).toBeNull();
    expect(fakeCanvas.width).toBe(0);
    expect(brushBitmapCacheSize()).toBe(0);
  });
});
