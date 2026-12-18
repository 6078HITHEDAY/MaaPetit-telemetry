import type { DragState } from '../../types';

export type PanDrag = Extract<DragState, { kind: 'pan' }>;

/** Middle click, Shift+drag or Alt+drag pans the canvas in any tool/mode. */
export function isPanPointerDown(button: number, altKey: boolean, shiftKey: boolean): boolean {
  return button === 1 || (button === 0 && (altKey || shiftKey));
}

export function createPanDrag(
  clientX: number,
  clientY: number,
  pan: { x: number; y: number },
): PanDrag {
  return { kind: 'pan', startX: clientX, startY: clientY, origPan: { ...pan } };
}

export function computePanMove(
  drag: Pick<PanDrag, 'startX' | 'startY' | 'origPan'>,
  clientX: number,
  clientY: number,
): { x: number; y: number } {
  return {
    x: drag.origPan.x + (clientX - drag.startX),
    y: drag.origPan.y + (clientY - drag.startY),
  };
}
