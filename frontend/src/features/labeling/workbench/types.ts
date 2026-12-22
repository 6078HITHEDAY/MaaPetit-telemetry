import type { DatasetItem, SegPolygon, YoloBox } from '../../../api/types';
import type { HandleKind } from '../labelHelpers';

export interface LabelState {
  boxes: YoloBox[];
  polygons: SegPolygon[];
}

export type ToolMode = 'draw' | 'edit';

export type ImgLoadState = 'idle' | 'loading' | 'ready' | 'error';

export type ListScope = 'all' | 'available' | 'mine';

export interface RecentLabeledEntry {
  id: number;
  name: string;
}

export type LeasePhase = 'idle' | 'claiming' | 'leased' | 'verifying' | 'lockedByOther' | 'released';

export interface LabelPickerState {
  idx: number;
  x: number;
  y: number;
  isNew: boolean;
  canEditActions: boolean;
}

export interface LockState {
  owner: string;
  sameUserOtherTab: boolean;
  expiresAt: number;
}

export type ConflictIntent = 'draft' | 'review' | 'approve' | 'reject';

export interface ConflictModalState {
  baseVersion: number;
  serverVersion: number;
  serverItem: DatasetItem;
  intent: ConflictIntent;
  activationEpoch?: number;
}

export interface SaveSnapshot {
  itemId: number | null;
  taskType: 'yolo' | 'seg' | undefined;
  boxes: YoloBox[];
  polygons: SegPolygon[];
  baseVersion: number;
  clientSessionId: string;
  hasLease: boolean;
  isDirty: boolean;
  autoSave: boolean;
  lockedByOther: boolean;
  saveBlocked: boolean;
  needsRevalidation: boolean;
  datasetId: string;
  status: string;
  approvedEditable: boolean;
}

export interface InFlightSave {
  itemId: number;
  seq: number;
  unloadSafe: boolean;
}

export interface HoverHandle {
  idx: number;
  kind: HandleKind;
}

export interface HoverVertex {
  polyIdx: number;
  ptIdx: number;
}

export interface HoverEdge {
  polyIdx: number;
  afterIdx: number;
  sx: number;
  sy: number;
}

export type DragState =
  | {
      kind: 'create-box';
      start: [number, number];
      cur: [number, number];
      startClient: { x: number; y: number };
      moved: boolean;
    }
  | { kind: 'move-box'; idx: number; start: [number, number]; orig: YoloBox; origDraft: LabelState; moved: boolean }
  | {
      kind: 'resize-box';
      idx: number;
      handle: HandleKind;
      orig: YoloBox;
      origDraft: LabelState;
      moved: boolean;
    }
  | { kind: 'move-vertex'; polyIdx: number; ptIdx: number; origDraft: LabelState; moved: boolean }
  | {
      kind: 'move-poly';
      polyIdx: number;
      start: [number, number];
      origPoly: SegPolygon;
      origDraft: LabelState;
      moved: boolean;
    }
  | { kind: 'pan'; startX: number; startY: number; origPan: { x: number; y: number } };

export type DragStateOrNull = DragState | null;

export interface SaveDraftDetachedOptions {
  keepalive: boolean;
  keepLock: boolean;
  onlyIfUnacked?: boolean;
  fallbackOnTooLarge?: boolean;
  /** True only for a genuine document unload (pagehide / beforeunload), where no UI can react. */
  unloading?: boolean;
  /** Explicitly suppress failure surfacing (used together with `unloading`). */
  silentOnError?: boolean;
}
