import type { Dispatch, RefObject, SetStateAction } from 'react';
import type React from 'react';
import type { DatasetClassSpec, DatasetInfo, DatasetItem, MeResponse, YoloBox } from '../../../../api/types';
import type { StatusMeta } from '../../labelHelpers';
import type {
  ConflictModalState,
  ImgLoadState,
  LabelPickerState,
  LabelState,
  LeasePhase,
  ListScope,
  ToolMode,
} from '../types';
import { AnnotationPanel } from './AnnotationPanel';
import { ImageListDock } from './ImageListDock';
import { WorkbenchCanvas } from './WorkbenchCanvas';
import { WorkbenchHeader } from './WorkbenchHeader';
import { WorkbenchModals } from './WorkbenchModals';
import { WorkbenchToolbar } from './WorkbenchToolbar';

export interface WorkbenchPageViewProps {
  me: MeResponse;
  dataset: DatasetInfo | undefined;
  datasetName: string;
  isSeg: boolean;
  canReview: boolean;
  canReviewItem: boolean;
  canEditApproved: boolean;
  approvedEditUnlocked: boolean;
  hasRecentDone: boolean;
  canManageClasses: boolean;
  items: DatasetItem[];
  activeItem: DatasetItem | undefined;
  selectedId: number | null;
  pageOffset: number;
  currentIdx: number;
  totalMatched: number;
  statusFilter: string;
  listScope: ListScope;
  clientSessionId: string;
  hasPrevPage: boolean;
  hasNextPage: boolean;
  statusMeta: StatusMeta;
  isDirty: boolean;
  submitPending: boolean;
  reviewPending: boolean;
  updateClassesPending: boolean;
  lockedByOther: boolean;
  isSameUserOtherTab: boolean;
  lockOwnerDisplay: string;
  leaseState: LeasePhase;
  needsRevalidation: boolean;
  leaseInvalid: boolean;
  readOnly: boolean;
  editBlocked: boolean;
  verifyBlocked: boolean;
  canvasReady: boolean;
  canvasCursor: string;
  imgLoadState: ImgLoadState;
  imgRes: { w: number; h: number };
  zoom: number;
  cursorNorm: [number, number] | null;
  selectedBox: YoloBox | undefined;
  drawingPoly: Array<[number, number]>;
  modeHint: string;
  tool: ToolMode;
  useDefaultLabel: boolean;
  defaultClass: number;
  autoSave: boolean;
  showMaskOverlay: boolean;
  brightLevel: 0 | 1 | 2;
  draft: LabelState;
  shapesCount: number;
  allHidden: boolean;
  hiddenSet: Set<number>;
  selectedIdx: number | null;
  canUndo: boolean;
  canRedo: boolean;
  toastMsg: string | null;
  labelPicker: LabelPickerState | null;
  pickerInput: string;
  historyOpen: boolean;
  history: Array<Record<string, any>>;
  shortcutsOpen: boolean;
  classesModalOpen: boolean;
  classError: string;
  newClassInput: string;
  classEdits: Record<number, string>;
  conflictModal: ConflictModalState | null;
  unsavedModalOpen: boolean;
  canSaveUnsaved: boolean;
  canvasWrapRef: RefObject<HTMLDivElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  pickerInputRef: RefObject<HTMLInputElement | null>;
  fileBtnRefs: { current: Record<number, HTMLButtonElement | null> };
  clsLabelOf: (id: number) => string;
  onNavigateBack: () => void;
  onNavigateOrganize: () => void;
  onStartEditApproved: () => void;
  onGoLastLabeled: () => void;
  onTakeoverSameTab: () => void;
  onClaimNext: () => void;
  onForceTakeover: () => void;
  onRetryClaim: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onSubmitReview: () => void;
  onMarkNeedsChanges: () => void;
  onOpenHistory: () => void;
  onCloseHistory: () => void;
  onOpenShortcuts: () => void;
  onCloseShortcuts: () => void;
  onOpenClassesModal: () => void;
  onCloseClassesModal: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSelectDrawTool: () => void;
  onSelectEditTool: () => void;
  onSave: () => void;
  onVerify: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
  onToggleMask: () => void;
  onToggleHideAll: () => void;
  onCycleBrightness: () => void;
  onPointerDown: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerCancel: (e: React.PointerEvent<HTMLCanvasElement>) => void;
  onPointerLeave: () => void;
  onDoubleClick: (e: React.MouseEvent<HTMLCanvasElement>) => void;
  onContextMenu: (e: React.MouseEvent<HTMLCanvasElement>) => void;
  onRetryImage: () => void;
  onFinishPolygon: () => void;
  onCancelPolygon: () => void;
  onUseDefaultLabelChange: (checked: boolean) => void;
  onDefaultClassChange: (clsId: number) => void;
  onAutoSaveChange: (checked: boolean) => void;
  onToggleHidden: (idx: number) => void;
  onSelectRow: (idx: number) => void;
  onOpenShapePicker: (idx: number, clientX: number, clientY: number, canEditActions: boolean) => void;
  onDuplicateShape: (idx: number) => void;
  onDeleteShape: (idx: number) => void;
  onStatusFilterChange: (next: string) => void;
  onListScopeChange: (next: ListScope) => void;
  onSelectItem: (itemId: number) => void;
  onChangePage: (offset: number, select: 'first' | 'last') => void;
  onPickerInputChange: (value: string) => void;
  onNewClassInputChange: (value: string) => void;
  setClassEdits: Dispatch<SetStateAction<Record<number, string>>>;
  createOrFindClass: (rawLabel: string) => Promise<number | null>;
  updateClasses: (opts: { classes: DatasetClassSpec[]; baseClassesVersion?: number }) => Promise<unknown>;
  onRollback: (ver: number) => void;
  onAssignShapeClass: (idx: number, clsId: number, replacePrev?: boolean) => void;
  onCancelNewPicker: () => void;
  onCloseConflictModal: () => void;
  onAdoptLatest: () => void;
  onMergeAndSave: () => void;
  onMergeToCanvas: () => void;
  onOverwrite: () => void;
  onCloseUnsavedModal: () => void;
  onDiscardPending: () => void;
  onSaveAndSwitch: () => void;
  notify: (msg: string) => void;
}

/** Pure presentational shell composing the workbench header, rail, canvas, docks, and modals. */
export function WorkbenchPageView(p: WorkbenchPageViewProps) {
  return (
    <div className="mp-workbench h-[calc(100vh-var(--topbar-h))] flex flex-col bg-[var(--bg-deep)] select-none">
      <WorkbenchHeader
        me={p.me}
        datasetName={p.datasetName}
        activeItem={p.activeItem}
        pageOffset={p.pageOffset}
        currentIdx={p.currentIdx}
        totalMatched={p.totalMatched}
        itemsLength={p.items.length}
        statusMeta={p.statusMeta}
        isDirty={p.isDirty}
        submitPending={p.submitPending}
        reviewPending={p.reviewPending}
        lockedByOther={p.lockedByOther}
        isSameUserOtherTab={p.isSameUserOtherTab}
        lockOwnerDisplay={p.lockOwnerDisplay}
        leaseState={p.leaseState}
        needsRevalidation={p.needsRevalidation}
        leaseInvalid={p.leaseInvalid}
        toastMsg={p.toastMsg}
        canUndo={p.canUndo}
        canRedo={p.canRedo}
        editBlocked={p.editBlocked}
        canReviewItem={p.canReviewItem}
        canEditApproved={p.canEditApproved}
        approvedEditUnlocked={p.approvedEditUnlocked}
        hasRecentDone={p.hasRecentDone}
        onNavigateBack={p.onNavigateBack}
        onNavigateOrganize={p.onNavigateOrganize}
        onStartEditApproved={p.onStartEditApproved}
        onGoLastLabeled={p.onGoLastLabeled}
        onTakeoverSameTab={p.onTakeoverSameTab}
        onClaimNext={p.onClaimNext}
        onForceTakeover={p.onForceTakeover}
        onRetryClaim={p.onRetryClaim}
        onUndo={p.onUndo}
        onRedo={p.onRedo}
        onSubmitReview={p.onSubmitReview}
        onMarkNeedsChanges={p.onMarkNeedsChanges}
        onOpenHistory={p.onOpenHistory}
        onOpenShortcuts={p.onOpenShortcuts}
      />

      <div className="flex-1 min-h-0 flex">
        <WorkbenchToolbar
          isSeg={p.isSeg}
          canReview={p.canReview}
          approvedEditUnlocked={p.approvedEditUnlocked}
          hasPrevPage={p.hasPrevPage}
          hasNextPage={p.hasNextPage}
          currentIdx={p.currentIdx}
          itemsLength={p.items.length}
          editBlocked={p.editBlocked}
          verifyBlocked={p.verifyBlocked}
          tool={p.tool}
          isDirty={p.isDirty}
          hasActiveItem={Boolean(p.activeItem)}
          selectedIdx={p.selectedIdx}
          submitPending={p.submitPending}
          reviewPending={p.reviewPending}
          showMaskOverlay={p.showMaskOverlay}
          allHidden={p.allHidden}
          brightLevel={p.brightLevel}
          onPrev={p.onPrev}
          onNext={p.onNext}
          onClaimNext={p.onClaimNext}
          onSelectDrawTool={p.onSelectDrawTool}
          onSelectEditTool={p.onSelectEditTool}
          onSave={p.onSave}
          onVerify={p.onVerify}
          onDuplicate={p.onDuplicateSelected}
          onDelete={p.onDeleteSelected}
          onZoomIn={p.onZoomIn}
          onZoomOut={p.onZoomOut}
          onFit={p.onFit}
          onToggleMask={p.onToggleMask}
          onToggleHideAll={p.onToggleHideAll}
          onCycleBrightness={p.onCycleBrightness}
        />

        <WorkbenchCanvas
          activeItem={p.activeItem}
          canvasWrapRef={p.canvasWrapRef}
          canvasRef={p.canvasRef}
          canvasReady={p.canvasReady}
          canvasCursor={p.canvasCursor}
          imgLoadState={p.imgLoadState}
          imgRes={p.imgRes}
          zoom={p.zoom}
          cursorNorm={p.cursorNorm}
          selectedBox={p.selectedBox}
          isSeg={p.isSeg}
          drawingPoly={p.drawingPoly}
          modeHint={p.modeHint}
          onPointerDown={p.onPointerDown}
          onPointerMove={p.onPointerMove}
          onPointerUp={p.onPointerUp}
          onPointerCancel={p.onPointerCancel}
          onPointerLeave={p.onPointerLeave}
          onDoubleClick={p.onDoubleClick}
          onContextMenu={p.onContextMenu}
          onRetryImage={p.onRetryImage}
          onFinishPolygon={p.onFinishPolygon}
          onCancelPolygon={p.onCancelPolygon}
          onResetZoom={p.onFit}
        />

        <aside className="w-72 shrink-0 border-l border-[var(--border)] bg-[var(--bg-deep)] flex flex-col min-h-0">
          <AnnotationPanel
            dataset={p.dataset}
            canManageClasses={p.canManageClasses}
            useDefaultLabel={p.useDefaultLabel}
            onUseDefaultLabelChange={p.onUseDefaultLabelChange}
            defaultClass={p.defaultClass}
            onDefaultClassChange={p.onDefaultClassChange}
            autoSave={p.autoSave}
            onAutoSaveChange={p.onAutoSaveChange}
            onOpenClassesModal={p.onOpenClassesModal}
            isSeg={p.isSeg}
            shapesCount={p.shapesCount}
            allHidden={p.allHidden}
            draft={p.draft}
            hiddenSet={p.hiddenSet}
            selectedIdx={p.selectedIdx}
            readOnly={p.readOnly}
            clsLabelOf={p.clsLabelOf}
            onToggleHideAll={p.onToggleHideAll}
            onToggleHidden={p.onToggleHidden}
            onSelectRow={p.onSelectRow}
            onOpenShapePicker={p.onOpenShapePicker}
            onDuplicate={p.onDuplicateShape}
            onDelete={p.onDeleteShape}
          />
          <ImageListDock
            items={p.items}
            selectedId={p.selectedId}
            pageOffset={p.pageOffset}
            currentIdx={p.currentIdx}
            totalMatched={p.totalMatched}
            statusFilter={p.statusFilter}
            listScope={p.listScope}
            meLogin={p.me.login}
            clientSessionId={p.clientSessionId}
            hasPrevPage={p.hasPrevPage}
            hasNextPage={p.hasNextPage}
            fileBtnRefs={p.fileBtnRefs}
            onStatusFilterChange={p.onStatusFilterChange}
            onListScopeChange={p.onListScopeChange}
            onSelectItem={p.onSelectItem}
            onChangePage={p.onChangePage}
          />
        </aside>
      </div>

      <WorkbenchModals
        dataset={p.dataset}
        isSeg={p.isSeg}
        activeItem={p.activeItem}
        draft={p.draft}
        defaultClass={p.defaultClass}
        onDefaultClassChange={p.onDefaultClassChange}
        labelPicker={p.labelPicker}
        pickerInput={p.pickerInput}
        onPickerInputChange={p.onPickerInputChange}
        pickerInputRef={p.pickerInputRef}
        historyOpen={p.historyOpen}
        onCloseHistory={p.onCloseHistory}
        history={p.history}
        shortcutsOpen={p.shortcutsOpen}
        onCloseShortcuts={p.onCloseShortcuts}
        classesModalOpen={p.classesModalOpen}
        onCloseClassesModal={p.onCloseClassesModal}
        classError={p.classError}
        newClassInput={p.newClassInput}
        onNewClassInputChange={p.onNewClassInputChange}
        classEdits={p.classEdits}
        setClassEdits={p.setClassEdits}
        conflictModal={p.conflictModal}
        onCloseConflictModal={p.onCloseConflictModal}
        unsavedModalOpen={p.unsavedModalOpen}
        canSaveUnsaved={p.canSaveUnsaved}
        onCloseUnsavedModal={p.onCloseUnsavedModal}
        readOnly={p.readOnly}
        lockedByOther={p.lockedByOther}
        submitPending={p.submitPending}
        updateClassesPending={p.updateClassesPending}
        createOrFindClass={p.createOrFindClass}
        updateClasses={p.updateClasses}
        onRollback={p.onRollback}
        onAssignShapeClass={p.onAssignShapeClass}
        onCancelNewPicker={p.onCancelNewPicker}
        onDuplicateShape={p.onDuplicateShape}
        onDeleteShape={p.onDeleteShape}
        onAdoptLatest={p.onAdoptLatest}
        onMergeAndSave={p.onMergeAndSave}
        onMergeToCanvas={p.onMergeToCanvas}
        onOverwrite={p.onOverwrite}
        onDiscardPending={p.onDiscardPending}
        onSaveAndSwitch={p.onSaveAndSwitch}
        notify={p.notify}
      />
    </div>
  );
}
