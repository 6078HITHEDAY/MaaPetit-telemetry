import { useCallback, useEffect, useState } from 'react';
import type {
  ConflictModalState,
  HoverEdge,
  HoverHandle,
  HoverVertex,
  ImgLoadState,
  LabelPickerState,
  LabelState,
  ListScope,
  RecentLabeledEntry,
  ToolMode,
} from '../types';

const RECENT_DONE_LIMIT = 50;

function recentStorageKey(datasetId: string, meLogin: string): string {
  return `mp:recent-labeled:${datasetId}:${meLogin.toLowerCase()}`;
}

function loadRecentDone(datasetId: string, meLogin: string): RecentLabeledEntry[] {
  if (!datasetId || !meLogin) return [];
  try {
    const raw = window.sessionStorage.getItem(recentStorageKey(datasetId, meLogin));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is RecentLabeledEntry => Boolean(x && typeof x.id === 'number' && typeof x.name === 'string'))
      .slice(-RECENT_DONE_LIMIT);
  } catch {
    return [];
  }
}

export function useWorkbenchState(initialItemId: number | null, datasetId = '', meLogin = '') {
  // Filters & active item
  const [statusFilter, setStatusFilter] = useState('');
  const [listScope, setListScope] = useState<ListScope>('all');
  const [pageOffset, setPageOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<number | null>(initialItemId);
  const [pendingLocateId, setPendingLocateId] = useState<number | null>(initialItemId);
  const [pendingSwitchId, setPendingSwitchId] = useState<number | null>(null);
  const [pendingDiscardAction, setPendingDiscardAction] = useState<(() => void | Promise<void>) | null>(null);
  const [recentDone, setRecentDone] = useState<RecentLabeledEntry[]>(() => loadRecentDone(datasetId, meLogin));

  useEffect(() => {
    setRecentDone(loadRecentDone(datasetId, meLogin));
  }, [datasetId, meLogin]);

  const pushRecentDone = useCallback(
    (entry: RecentLabeledEntry) => {
      setRecentDone((prev) => {
        const next = [...prev.filter((x) => x.id !== entry.id), entry].slice(-RECENT_DONE_LIMIT);
        if (datasetId && meLogin) {
          try {
            window.sessionStorage.setItem(recentStorageKey(datasetId, meLogin), JSON.stringify(next));
          } catch {
            // ignore quota errors
          }
        }
        return next;
      });
    },
    [datasetId, meLogin],
  );

  // LabelImg mode & preferences (preserving local brightLevel 0|1|2 dark-scene preview)
  const [tool, setTool] = useState<ToolMode>('draw');
  const [useDefaultLabel, setUseDefaultLabel] = useState(true);
  const [defaultClass, setDefaultClass] = useState<number>(0);
  const [autoSave, setAutoSave] = useState(true);
  const [showMaskOverlay, setShowMaskOverlay] = useState(true);
  const [brightLevel, setBrightLevel] = useState<0 | 1 | 2>(0);

  // Viewport & image decode
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [imgRes, setImgRes] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [imgLoadState, setImgLoadState] = useState<ImgLoadState>('idle');
  const [imgReloadKey, setImgReloadKey] = useState(0);
  const [canvasTick, setCanvasTick] = useState(0);

  // Annotation state + undo/redo + visibility
  const [draft, setDraft] = useState<LabelState>({ boxes: [], polygons: [] });
  const [undoStack, setUndoStack] = useState<LabelState[]>([]);
  const [redoStack, setRedoStack] = useState<LabelState[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverHandle, setHoverHandle] = useState<HoverHandle | null>(null);
  const [hoverVertex, setHoverVertex] = useState<HoverVertex | null>(null);
  const [hoverEdge, setHoverEdge] = useState<HoverEdge | null>(null);
  const [hiddenSet, setHiddenSet] = useState<Set<number>>(new Set());

  // In-progress drawing state
  const [twoClickAnchor, setTwoClickAnchor] = useState<[number, number] | null>(null);
  const [drawingPoly, setDrawingPoly] = useState<Array<[number, number]>>([]);
  const [cursorNorm, setCursorNorm] = useState<[number, number] | null>(null);
  const [cursorLocal, setCursorLocal] = useState<{ x: number; y: number } | null>(null);
  const [canvasCursor, setCanvasCursor] = useState<string>('crosshair');
  const [labelPicker, setLabelPicker] = useState<LabelPickerState | null>(null);
  const [pickerInput, setPickerInput] = useState('');

  // Drawers & modals
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [classesModalOpen, setClassesModalOpen] = useState(false);
  const [newClassInput, setNewClassInput] = useState('');
  const [classEdits, setClassEdits] = useState<Record<number, string>>({});
  const [classError, setClassError] = useState('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [conflictModal, setConflictModal] = useState<ConflictModalState | null>(null);

  useEffect(() => {
    if (!toastMsg) return;
    const t = window.setTimeout(() => setToastMsg(null), 2200);
    return () => window.clearTimeout(t);
  }, [toastMsg]);

  return {
    statusFilter,
    setStatusFilter,
    listScope,
    setListScope,
    pageOffset,
    setPageOffset,
    selectedId,
    setSelectedId,
    pendingLocateId,
    setPendingLocateId,
    pendingSwitchId,
    setPendingSwitchId,
    pendingDiscardAction,
    setPendingDiscardAction,
    recentDone,
    pushRecentDone,
    tool,
    setTool,
    useDefaultLabel,
    setUseDefaultLabel,
    defaultClass,
    setDefaultClass,
    autoSave,
    setAutoSave,
    showMaskOverlay,
    setShowMaskOverlay,
    brightLevel,
    setBrightLevel,
    zoom,
    setZoom,
    pan,
    setPan,
    imgRes,
    setImgRes,
    imgLoadState,
    setImgLoadState,
    imgReloadKey,
    setImgReloadKey,
    canvasTick,
    setCanvasTick,
    draft,
    setDraft,
    undoStack,
    setUndoStack,
    redoStack,
    setRedoStack,
    isDirty,
    setIsDirty,
    selectedIdx,
    setSelectedIdx,
    hoverIdx,
    setHoverIdx,
    hoverHandle,
    setHoverHandle,
    hoverVertex,
    setHoverVertex,
    hoverEdge,
    setHoverEdge,
    hiddenSet,
    setHiddenSet,
    twoClickAnchor,
    setTwoClickAnchor,
    drawingPoly,
    setDrawingPoly,
    cursorNorm,
    setCursorNorm,
    cursorLocal,
    setCursorLocal,
    canvasCursor,
    setCanvasCursor,
    labelPicker,
    setLabelPicker,
    pickerInput,
    setPickerInput,
    historyOpen,
    setHistoryOpen,
    shortcutsOpen,
    setShortcutsOpen,
    classesModalOpen,
    setClassesModalOpen,
    newClassInput,
    setNewClassInput,
    classEdits,
    setClassEdits,
    classError,
    setClassError,
    toastMsg,
    setToastMsg,
    conflictModal,
    setConflictModal,
  };
}

export type WorkbenchState = ReturnType<typeof useWorkbenchState>;
