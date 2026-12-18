// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrushMask } from '../../../../../api/types';
import { encodeMaskBitsToRle } from '../../draft';
import type { DragState } from '../../types';
import { shouldShowBrushCursor, useCanvasDrawing } from '../useCanvasDrawing';

function createFakeCtx() {
  const stack: boolean[] = [];
  const arcRadii: number[] = [];
  const drawImageCalls: Array<{ smoothing: boolean; src: unknown }> = [];
  const ctx: Record<string, unknown> = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    save: vi.fn(() => stack.push(ctx.imageSmoothingEnabled as boolean)),
    restore: vi.fn(() => {
      if (stack.length) ctx.imageSmoothingEnabled = stack.pop()!;
    }),
    scale: vi.fn(),
    clearRect: vi.fn(),
    drawImage: vi.fn((src: unknown) => {
      drawImageCalls.push({ smoothing: ctx.imageSmoothingEnabled as boolean, src });
    }),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 10 })),
    setLineDash: vi.fn(),
    arc: vi.fn((_x: number, _y: number, radius: number) => {
      arcRadii.push(radius);
    }),
    createImageData: vi.fn((w: number, h: number) => ({
      data: new Uint8ClampedArray(w * h * 4),
    })),
    putImageData: vi.fn(),
  };
  return { ctx, arcRadii, drawImageCalls };
}

describe('brush cursor visibility', () => {
  const base = {
    isSeg: true,
    tool: 'brush',
    hasCursor: true,
    labelPicker: false,
    lockedByOther: false,
    draggingPan: false,
  };

  it('shows the ring for brush/eraser only and hides it while read-only, panning or picking', () => {
    expect(shouldShowBrushCursor(base)).toBe(true);
    expect(shouldShowBrushCursor({ ...base, tool: 'eraser' })).toBe(true);
    expect(shouldShowBrushCursor({ ...base, tool: 'draw' })).toBe(false);
    expect(shouldShowBrushCursor({ ...base, isSeg: false })).toBe(false);
    expect(shouldShowBrushCursor({ ...base, hasCursor: false })).toBe(false);
    expect(shouldShowBrushCursor({ ...base, labelPicker: true })).toBe(false);
    expect(shouldShowBrushCursor({ ...base, lockedByOther: true })).toBe(false);
    expect(shouldShowBrushCursor({ ...base, draggingPan: true })).toBe(false);
  });
});

describe('canvas drawing flags', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('disables image smoothing for brush mask draws and hides the cursor when read-only or panning', () => {
    const main = createFakeCtx();
    const offscreen = createFakeCtx();
    const mainCanvas = document.createElement('canvas');
    vi.spyOn(mainCanvas, 'getBoundingClientRect').mockReturnValue({
      width: 200,
      height: 200,
      left: 0,
      top: 0,
      right: 200,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const target = this === mainCanvas ? main : offscreen;
      return target.ctx as unknown as CanvasRenderingContext2D;
    });

    const bits = new Uint8Array(4);
    bits[0] = 1;
    const mask: BrushMask = {
      id: 'b1',
      cls: 0,
      mask: { format: 'rle', width: 2, height: 2, data: encodeMaskBitsToRle(bits, 2, 2) },
    };
    const draft = { boxes: [], polygons: [], brush_masks: [mask] };
    const dragRef: { current: DragState | null } = { current: null };
    const makeState = () => ({
      zoom: 1,
      pan: { x: 0, y: 0 },
      draft,
      hiddenKeys: new Set<string>(),
      lockedKeys: new Set<string>(),
      selectedTarget: null,
      hoverTarget: null,
      hoverHandle: null,
      hoverVertex: null,
      hoverEdge: null,
      showMaskOverlay: false,
      tool: 'brush',
      twoClickAnchor: null,
      drawingPoly: [],
      cursorNorm: null,
      cursorLocal: { x: 50, y: 50 },
      defaultClass: 0,
      labelPicker: null,
      canvasTick: 0,
      brushSize: 4,
      liveBrushRef: { current: null },
    });
    const img = { naturalWidth: 2, naturalHeight: 2 } as HTMLImageElement;

    const { result, rerender } = renderHook(
      ({ locked }: { locked: boolean }) =>
        useCanvasDrawing({
          state: makeState() as unknown as Parameters<typeof useCanvasDrawing>[0]['state'],
          refs: {
            canvasRef: { current: mainCanvas },
            dragRef,
          } as unknown as Parameters<typeof useCanvasDrawing>[0]['refs'],
          imgRef: { current: img },
          maskImgRef: { current: null },
          isSeg: true,
          lockedByOther: locked,
          clsLabelOf: () => 'cls',
          classes: undefined,
          activeItemId: 1,
          itemWidth: 2,
          itemHeight: 2,
          suppressServerMask: true,
        }),
      { initialProps: { locked: false } },
    );

    const brushDraw = main.drawImageCalls.find((c) => c.src !== img);
    expect(brushDraw).toBeTruthy();
    expect(brushDraw?.smoothing).toBe(false);
    expect(main.arcRadii.length).toBeGreaterThan(0);

    // Read-only hides the brush ring.
    main.arcRadii.length = 0;
    rerender({ locked: true });
    expect(main.arcRadii).toEqual([]);

    // Panning hides the brush ring too.
    main.arcRadii.length = 0;
    rerender({ locked: false });
    main.arcRadii.length = 0;
    dragRef.current = {
      kind: 'pan',
      startX: 0,
      startY: 0,
      origPan: { x: 0, y: 0 },
    };
    result.current();
    expect(main.arcRadii).toEqual([]);

    dragRef.current = null;
    result.current();
    expect(main.arcRadii.length).toBeGreaterThan(0);
  });
});
