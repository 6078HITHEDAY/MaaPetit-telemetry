import { useEffect } from 'react';
import type { DatasetClassSpec } from '../../../../api/types';
import type { ShapeEditing } from '../canvas/useShapeEditing';
import type { WorkbenchState } from '../session/useWorkbenchState';

/**
 * Global LabelImg keyboard shortcuts (shared by YOLO and Seg modes).
 * - Guards IME composition (`isComposing` / `keyCode === 229`).
 * - Calls `cancelActiveDrag()` before any shortcut that mutates draft, history, tool, or navigation.
 * - Excludes modifiers on `Space` and zoom `+`/`-` (never hijacks browser zoom).
 * - Does not hijack `Enter` when focus is on a `<button>` inside `LabelPickerPopover`.
 * - Preserves local `B` (dark-scene brightness boost), `H` (hide/show all), and `M` (seg mask).
 */
export function useKeyboardShortcuts({
  state,
  classes,
  isSeg,
  readOnly,
  verifyBlocked,
  canvasReady,
  editing,
  cancelActiveDrag,
  navigation,
  onToggleHideAll,
  onCycleBrightness,
}: {
  state: WorkbenchState;
  classes: DatasetClassSpec[] | undefined;
  isSeg: boolean;
  readOnly: boolean;
  verifyBlocked: boolean;
  canvasReady: boolean;
  editing: ShapeEditing;
  cancelActiveDrag: () => boolean;
  navigation: {
    saveDraftNow: () => Promise<boolean>;
    goPrev: () => void;
    goNext: () => void;
    goLastLabeled: () => Promise<void>;
    claimNextAndSelect: () => Promise<void>;
    verifyAndNext: () => Promise<void>;
  };
  onToggleHideAll: () => void;
  onCycleBrightness: () => void;
}) {
  const {
    pendingSwitchId,
    pendingDiscardAction,
    shortcutsOpen,
    historyOpen,
    classesModalOpen,
    conflictModal,
    labelPicker,
    tool,
    selectedIdx,
    drawingPoly,
    twoClickAnchor,
    defaultClass,
    setTool,
    setHoverHandle,
    setHoverVertex,
    setHoverEdge,
    setTwoClickAnchor,
    setDrawingPoly,
    setSelectedIdx,
    setDefaultClass,
    setZoom,
    setPan,
    setShowMaskOverlay,
  } = state;
  const { undo, redo, assignShapeClass, cancelNewPicker, duplicateShape, deleteShape, finishPolygon } = editing;
  const { saveDraftNow, goPrev, goNext, goLastLabeled, claimNextAndSelect, verifyAndNext } = navigation;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('[contenteditable="true"]'))
      ) {
        return;
      }
      if (
        pendingSwitchId !== null ||
        pendingDiscardAction !== null ||
        shortcutsOpen ||
        historyOpen ||
        classesModalOpen ||
        conflictModal !== null
      ) {
        return;
      }

      const lower = e.key.toLowerCase();
      const editingBlocked = readOnly || !canvasReady;

      // Label Picker shortcuts (1-9, Enter, Esc); swallow all other keys while open.
      if (labelPicker) {
        if (e.key === 'Escape') {
          e.preventDefault();
          cancelNewPicker();
          return;
        }
        if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && classes) {
          const cls = classes[Number(e.key) - 1];
          if (cls) {
            e.preventDefault();
            assignShapeClass(labelPicker.idx, cls.id, true);
            return;
          }
        }
        if (e.key === 'Enter') {
          if (!(target instanceof Element && target.closest('button'))) {
            e.preventDefault();
            assignShapeClass(labelPicker.idx, defaultClass, true);
          }
          return;
        }
        return;
      }

      // Let focused buttons/list options own Space/Enter/Delete without triggering canvas shortcuts.
      if (
        target instanceof Element &&
        target.closest('[role="option"]') &&
        (e.key === 'Enter' || e.key === ' ' || e.key === 'Delete' || e.key === 'Backspace')
      ) {
        return;
      }
      if (target instanceof Element && target.closest('button') && (e.key === ' ' || e.key === 'Enter')) {
        return;
      }

      const clearHover = () => {
        setHoverHandle(null);
        setHoverVertex(null);
        setHoverEdge(null);
      };

      if ((e.ctrlKey || e.metaKey) && lower === 'z') {
        e.preventDefault();
        if (!editingBlocked) {
          cancelActiveDrag();
          if (e.shiftKey) redo();
          else undo();
        }
      } else if ((e.ctrlKey || e.metaKey) && lower === 'y') {
        e.preventDefault();
        if (!editingBlocked) {
          cancelActiveDrag();
          redo();
        }
      } else if ((e.ctrlKey || e.metaKey) && lower === 's') {
        e.preventDefault();
        cancelActiveDrag();
        void saveDraftNow();
      } else if ((e.ctrlKey || e.metaKey) && lower === 'd') {
        e.preventDefault();
        if (!editingBlocked && selectedIdx !== null) {
          cancelActiveDrag();
          duplicateShape(selectedIdx);
        }
      } else if (!editingBlocked && !e.ctrlKey && !e.metaKey && !e.altKey && lower === 'w') {
        e.preventDefault();
        cancelActiveDrag();
        setTool('draw');
        clearHover();
      } else if (!editingBlocked && !e.ctrlKey && !e.metaKey && !e.altKey && lower === 'e') {
        e.preventDefault();
        cancelActiveDrag();
        setTool('edit');
        setTwoClickAnchor(null);
        setDrawingPoly([]);
        clearHover();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey && lower === 'a') {
        e.preventDefault();
        cancelActiveDrag();
        void goLastLabeled();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (lower === 'a' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        cancelActiveDrag();
        goPrev();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (lower === 'd' || e.key === 'ArrowRight')) {
        e.preventDefault();
        cancelActiveDrag();
        goNext();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && lower === 'n') {
        e.preventDefault();
        cancelActiveDrag();
        void claimNextAndSelect();
      } else if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (!verifyBlocked) {
          cancelActiveDrag();
          void verifyAndNext();
        }
      } else if (!editingBlocked && e.key === 'Enter' && drawingPoly.length >= 3) {
        e.preventDefault();
        cancelActiveDrag();
        finishPolygon();
      } else if (e.key === 'Escape') {
        if (cancelActiveDrag()) return;
        if (twoClickAnchor) {
          setTwoClickAnchor(null);
        } else if (drawingPoly.length > 0) {
          setDrawingPoly([]);
        } else if (tool === 'draw') {
          setTool('edit');
        } else {
          setSelectedIdx(null);
          clearHover();
        }
      } else if (!editingBlocked && (e.key === 'Backspace' || e.key === 'Delete')) {
        if (drawingPoly.length > 0 && e.key === 'Backspace') {
          e.preventDefault();
          cancelActiveDrag();
          setDrawingPoly((p) => p.slice(0, -1));
        } else if (selectedIdx !== null) {
          e.preventDefault();
          cancelActiveDrag();
          deleteShape(selectedIdx);
        }
      } else if (!editingBlocked && /^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && classes) {
        const cls = classes[Number(e.key) - 1];
        if (cls) {
          e.preventDefault();
          cancelActiveDrag();
          setDefaultClass(cls.id);
          if (selectedIdx !== null && tool === 'edit') {
            assignShapeClass(selectedIdx, cls.id, false);
          }
        }
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        setZoom((z) => Math.min(8, Number((z * 1.2).toFixed(2))));
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === '-') {
        e.preventDefault();
        setZoom((z) => Math.max(0.25, Number((z / 1.2).toFixed(2))));
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && (lower === 'f' || e.key === '0')) {
        e.preventDefault();
        setZoom(1);
        setPan({ x: 0, y: 0 });
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && lower === 'm' && isSeg) {
        e.preventDefault();
        cancelActiveDrag();
        setShowMaskOverlay((v) => !v);
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && lower === 'h') {
        e.preventDefault();
        cancelActiveDrag();
        onToggleHideAll();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && lower === 'b') {
        e.preventDefault();
        cancelActiveDrag();
        onCycleBrightness();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    assignShapeClass,
    cancelActiveDrag,
    cancelNewPicker,
    canvasReady,
    claimNextAndSelect,
    classes,
    classesModalOpen,
    conflictModal,
    defaultClass,
    deleteShape,
    drawingPoly.length,
    duplicateShape,
    finishPolygon,
    goLastLabeled,
    goNext,
    goPrev,
    historyOpen,
    isSeg,
    labelPicker,
    onCycleBrightness,
    onToggleHideAll,
    pendingDiscardAction,
    pendingSwitchId,
    readOnly,
    redo,
    saveDraftNow,
    selectedIdx,
    setDefaultClass,
    setDrawingPoly,
    setHoverEdge,
    setHoverHandle,
    setHoverVertex,
    setPan,
    setSelectedIdx,
    setShowMaskOverlay,
    setTool,
    setTwoClickAnchor,
    setZoom,
    shortcutsOpen,
    tool,
    twoClickAnchor,
    undo,
    verifyAndNext,
    verifyBlocked,
  ]);
}
