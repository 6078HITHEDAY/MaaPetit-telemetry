import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, RefObject } from 'react';
import type { DatasetInfo, DatasetItem, MeResponse, YoloBox } from '../../../../api/types';
import type { StatusMeta } from '../../labelHelpers';
import type { CanvasRefs, ShapeEditing } from '../canvas';
import type { AnnotationMutations, ConflictResolution } from '../draft';
import type { WorkbenchState } from '../session';
import type { ItemLeaseState } from '../types';
import { AnnotationPanel, ImageListDock } from './panels';
import { WorkbenchCanvas } from './WorkbenchCanvas';
import { WorkbenchHeader } from './WorkbenchHeader';
import { WorkbenchModals } from './WorkbenchModals';
import { WorkbenchToolbar } from './WorkbenchToolbar';
import type { WorkbenchImageListHeight, ToolSwitchBindings, WorkbenchPageCommands } from './hooks';

export interface PointerBindings {
  handlePointerDown: (e: ReactPointerEvent<HTMLCanvasElement>) => void;
  handlePointerMove: (e: ReactPointerEvent<HTMLCanvasElement>) => void;
  handlePointerUp: (e: ReactPointerEvent<HTMLCanvasElement>) => void;
  handlePointerCancel: (e: ReactPointerEvent<HTMLCanvasElement>) => void;
  handleDoubleClick: (e: ReactMouseEvent<HTMLCanvasElement>) => void;
  handleContextMenu: (e: ReactMouseEvent<HTMLCanvasElement>) => void;
}

export interface HeaderActionBindings {
  takeoverSameTab: () => Promise<void>;
  forceTakeover: () => Promise<void>;
  submitForReview: () => Promise<void>;
  markNeedsChanges: () => Promise<void>;
}

export interface WorkbenchPageViewProps {
  me: MeResponse;
  datasetId: string;
  dataset: DatasetInfo | undefined;
  items: DatasetItem[];
  activeItem: DatasetItem | undefined;
  retainedItem: DatasetItem | undefined;
  state: WorkbenchState;
  currentIdx: number;
  totalMatched: number;
  statusMeta: StatusMeta;
  isSeg: boolean;
  readOnly: boolean;
  statusViewOnly: boolean;
  retainedReadOnly: boolean;
  releasedReadOnly: boolean;
  needsRevalidation: boolean;
  canReview: boolean;
  isSameUserOtherTab: boolean;
  lockOwnerDisplay: string;
  lockedByOther: boolean;
  rollbackLockedByOther: boolean;
  resolutionBlockedReason: 'lock' | 'status' | null;
  editBlocked: boolean;
  verifyBlocked: boolean;
  canvasReady: boolean;
  saveBlocked: boolean;
  shapesCount: number;
  allHidden: boolean;
  selectedEditable: boolean;
  modeHint: string;
  selectedBox: YoloBox | undefined;
  itemLeases: Record<number, ItemLeaseState>;
  clsLabelOf: (id: number) => string;
  editing: ShapeEditing;
  conflict: ConflictResolution;
  canvasRefs: CanvasRefs;
  imageListHeight: WorkbenchImageListHeight;
  pointer: PointerBindings;
  toolSwitch: ToolSwitchBindings;
  commands: WorkbenchPageCommands;
  headerActions: HeaderActionBindings;
  mutations: AnnotationMutations;
  hasPrevPage: boolean;
  hasNextPage: boolean;
  pickerInputRef: RefObject<HTMLInputElement | null>;
}

/** Presentation wiring for the workbench composition root. */
export function WorkbenchPageView(props: WorkbenchPageViewProps) {
  const {
    me,
    datasetId,
    dataset,
    items,
    activeItem,
    retainedItem,
    state,
    currentIdx,
    totalMatched,
    statusMeta,
    isSeg,
    readOnly,
    statusViewOnly,
    retainedReadOnly,
    releasedReadOnly,
    needsRevalidation,
    canReview,
    isSameUserOtherTab,
    lockOwnerDisplay,
    lockedByOther,
    rollbackLockedByOther,
    resolutionBlockedReason,
    editBlocked,
    verifyBlocked,
    canvasReady,
    saveBlocked,
    shapesCount,
    allHidden,
    selectedEditable,
    modeHint,
    selectedBox,
    itemLeases,
    clsLabelOf,
    editing,
    conflict,
    canvasRefs,
    imageListHeight,
    pointer,
    toolSwitch,
    commands,
    headerActions,
    mutations,
    hasPrevPage,
    hasNextPage,
    pickerInputRef,
  } = props;
  const { submitMut, reviewMut, updateClassesMut, rollbackMut, createOrFindClass, historyQ } = mutations;
  const {
    statusFilter,
    pageOffset,
    selectedId,
    tool,
    brushSize,
    useDefaultLabel,
    defaultClass,
    autoSave,
    showMaskOverlay,
    zoom,
    imgRes,
    imgLoadState,
    draft,
    undoStack,
    redoStack,
    isDirty,
    selectedTarget,
    hiddenKeys,
    lockedKeys,
    drawingPoly,
    cursorNorm,
    canvasCursor,
    toastMsg,
    historyOpen,
    shortcutsOpen,
    classesModalOpen,
    classError,
    newClassInput,
    classEdits,
    conflictModal,
    labelPicker,
    pickerInput,
  } = state;
  const onNavigateBack = () => void commands.leaveTo('/datasets');
  const onNavigateOrganize = () => void commands.leaveTo(`/datasets/${encodeURIComponent(datasetId)}/organize`);
  const onPointerLeave = () => {
    state.setCursorLocal(null);
    state.setCursorNorm(null);
    state.setHoverTarget(null);
    state.setHoverHandle(null);
    state.setHoverVertex(null);
    state.setHoverEdge(null);
  };
  const resetZoomToFit = () => {
    state.setZoom(1);
    state.setPan({ x: 0, y: 0 });
  };

  return (
    <div className="mp-workbench h-[calc(100vh-var(--topbar-h))] flex flex-col bg-[var(--bg-deep)] select-none">
      <WorkbenchHeader
        me={me}
        datasetId={datasetId}
        datasetName={dataset?.name || datasetId}
        activeItem={activeItem}
        pageOffset={pageOffset}
        currentIdx={currentIdx}
        totalMatched={totalMatched}
        itemsLength={items.length}
        statusMeta={statusMeta}
        isDirty={isDirty}
        submitPending={submitMut.isPending}
        reviewPending={reviewMut.isPending}
        lockedByOther={lockedByOther}
        statusReadOnly={statusViewOnly}
        retainedReadOnly={retainedReadOnly}
        releasedReadOnly={releasedReadOnly}
        needsRevalidation={needsRevalidation}
        canReview={canReview}
        isSameUserOtherTab={isSameUserOtherTab}
        lockOwnerDisplay={lockOwnerDisplay}
        toastMsg={toastMsg}
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        editBlocked={editBlocked}
        onNavigateBack={onNavigateBack}
        onNavigateOrganize={onNavigateOrganize}
        onTakeoverSameTab={() => void headerActions.takeoverSameTab()}
        onClaimNext={() => void commands.claimNextAndSelect()}
        onForceTakeover={() => void headerActions.forceTakeover()}
        onUndo={editing.undo}
        onRedo={editing.redo}
        onSubmitReview={() => void headerActions.submitForReview()}
        onApprove={() => void commands.verifyAndNext()}
        onMarkNeedsChanges={() => void headerActions.markNeedsChanges()}
        onOpenHistory={() => state.setHistoryOpen(true)}
        onOpenShortcuts={() => state.setShortcutsOpen(true)}
      />

      <div className="flex-1 min-h-0 flex">
        <WorkbenchToolbar
          isSeg={isSeg}
          hasPrevPage={hasPrevPage}
          hasNextPage={hasNextPage}
          currentIdx={currentIdx}
          itemsLength={items.length}
          editBlocked={editBlocked}
          verifyBlocked={verifyBlocked}
          tool={tool}
          isDirty={isDirty}
          hasActiveItem={Boolean(activeItem)}
          hasSelection={selectedEditable}
          brushSize={brushSize}
          submitPending={submitMut.isPending}
          reviewPending={reviewMut.isPending}
          showMaskOverlay={showMaskOverlay}
          onPrev={commands.goPrev}
          onNext={commands.goNext}
          onClaimNext={() => void commands.claimNextAndSelect()}
          onSelectDrawTool={toolSwitch.onSelectDrawTool}
          onSelectEditTool={toolSwitch.onSelectEditTool}
          onSelectBrushTool={toolSwitch.onSelectBrushTool}
          onSelectEraserTool={toolSwitch.onSelectEraserTool}
          onBrushSizeChange={(size) => state.setBrushSize(Math.max(1, Math.min(100, Math.round(size))))}
          onSave={() => void commands.saveDraftNow()}
          onVerify={() => void commands.verifyAndNext()}
          onDuplicate={() => {
            if (selectedTarget !== null) editing.duplicateShape(selectedTarget);
          }}
          onDelete={() => {
            if (selectedTarget !== null) editing.deleteShape(selectedTarget);
          }}
          onZoomIn={() => state.setZoom((z) => Math.min(32, Number((z * 1.2).toFixed(2))))}
          onZoomOut={() => state.setZoom((z) => Math.max(0.25, Number((z / 1.2).toFixed(2))))}
          onActualSize={commands.actualSize}
          onFit={resetZoomToFit}
          onToggleMask={() => state.setShowMaskOverlay((v) => !v)}
        />

        <WorkbenchCanvas
          activeItem={activeItem}
          canvasWrapRef={canvasRefs.canvasWrapRef}
          canvasRef={canvasRefs.canvasRef}
          canvasReady={canvasReady}
          canvasCursor={canvasCursor}
          imgLoadState={imgLoadState}
          imgRes={imgRes}
          zoom={zoom}
          cursorNorm={cursorNorm}
          selectedBox={selectedBox}
          isSeg={isSeg}
          drawingPoly={drawingPoly}
          modeHint={modeHint}
          onPointerDown={pointer.handlePointerDown}
          onPointerMove={pointer.handlePointerMove}
          onPointerUp={pointer.handlePointerUp}
          onPointerCancel={pointer.handlePointerCancel}
          onPointerLeave={onPointerLeave}
          onDoubleClick={pointer.handleDoubleClick}
          onContextMenu={pointer.handleContextMenu}
          onRetryImage={() => state.setImgReloadKey((k) => k + 1)}
          onFinishPolygon={() => editing.finishPolygon()}
          onCancelPolygon={() => state.setDrawingPoly([])}
          onResetZoom={resetZoomToFit}
        />

        <aside
          ref={imageListHeight.containerRef}
          className="w-80 shrink-0 border-l border-[var(--border)] bg-[var(--bg-deep)] flex flex-col min-h-0 overflow-hidden"
        >
          <AnnotationPanel
            dataset={dataset}
            useDefaultLabel={useDefaultLabel}
            onUseDefaultLabelChange={state.setUseDefaultLabel}
            defaultClass={defaultClass}
            onDefaultClassChange={state.setDefaultClass}
            autoSave={autoSave}
            onAutoSaveChange={(checked) => {
              if (readOnly) return;
              state.setAutoSave(checked);
            }}
            onOpenClassesModal={() => state.setClassesModalOpen(true)}
            isSeg={isSeg}
            shapesCount={shapesCount}
            allHidden={allHidden}
            draft={draft}
            imgRes={imgRes}
            hiddenKeys={hiddenKeys}
            lockedKeys={lockedKeys}
            selectedTarget={selectedTarget}
            lockedByOther={readOnly}
            clsLabelOf={clsLabelOf}
            onToggleHideAll={toolSwitch.toggleHideAll}
            onToggleHidden={toolSwitch.toggleHidden}
            onToggleLocked={toolSwitch.toggleLocked}
            onSelectRow={toolSwitch.selectShapeRow}
            onOpenShapePicker={toolSwitch.openShapePickerFromList}
            onDuplicate={editing.duplicateShape}
            onDelete={editing.deleteShape}
          />
          <div
            {...imageListHeight.separatorProps}
            title="拖动调整图片列表高度（方向键微调）"
            className={`group h-2 shrink-0 cursor-row-resize touch-none select-none flex items-center justify-center border-y border-[var(--border)] bg-[var(--bg-deep)] hover:bg-[var(--accent-soft)] focus-visible:outline-none focus-visible:bg-[var(--accent-soft)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] ${
              imageListHeight.dragging ? 'bg-[var(--accent-soft)]' : ''
            }`}
          >
            <span
              aria-hidden="true"
              className={`h-[2px] w-10 rounded-full ${
                imageListHeight.dragging
                  ? 'bg-[var(--accent)]'
                  : 'bg-[var(--border)] group-hover:bg-[var(--accent)]'
              }`}
            />
          </div>
          <ImageListDock
            items={items}
            retainedItem={retainedItem}
            height={imageListHeight.height}
            selectedId={selectedId}
            pageOffset={pageOffset}
            totalMatched={totalMatched}
            statusFilter={statusFilter}
            itemLeases={itemLeases}
            hasPrevPage={hasPrevPage}
            hasNextPage={hasNextPage}
            onStatusFilterChange={(next) => void commands.handleStatusFilterChange(next)}
            onSelectItem={(id) => void commands.requestSwitchToItem(id)}
            onChangePage={(offset, select) => void commands.changePage(offset, select)}
          />
        </aside>
      </div>

      <WorkbenchModals
        dataset={dataset}
        isSeg={isSeg}
        activeItem={activeItem}
        history={historyQ.data?.history || []}
        lockedByOther={saveBlocked}
        rollbackLockedByOther={rollbackLockedByOther}
        resolutionBlockedReason={resolutionBlockedReason}
        submitPending={submitMut.isPending}
        updateClassesPending={updateClassesMut.isPending}
        createOrFindClass={createOrFindClass}
        updateClasses={async (opts) => {
          await updateClassesMut.mutateAsync(opts);
        }}
        rollbackMutate={(ver) => rollbackMut.mutate(ver)}
        editing={editing}
        conflict={conflict}
        onHistoryClose={() => state.setHistoryOpen(false)}
        onShortcutsClose={() => state.setShortcutsOpen(false)}
        onClassesModalClose={() => state.setClassesModalOpen(false)}
        draft={draft}
        labelPicker={labelPicker}
        pickerInput={pickerInput}
        onPickerInputChange={state.setPickerInput}
        pickerInputRef={pickerInputRef}
        defaultClass={defaultClass}
        onDefaultClassChange={state.setDefaultClass}
        historyOpen={historyOpen}
        shortcutsOpen={shortcutsOpen}
        classesModalOpen={classesModalOpen}
        classError={classError}
        newClassInput={newClassInput}
        onNewClassInputChange={state.setNewClassInput}
        classEdits={classEdits}
        setClassEdits={state.setClassEdits}
        conflictModal={conflictModal}
        onConflictModalClose={() => state.setConflictModal(null)}
        pendingSwitchOpen={state.pendingSwitchId !== null || state.pendingDiscardAction !== null}
        onPendingSwitchClose={() => {
          state.setPendingSwitchId(null);
          state.setPendingDiscardAction(null);
        }}
        discardPendingSwitch={commands.discardPendingSwitch}
        saveAndSwitch={commands.saveAndSwitch}
        notify={state.setToastMsg}
      />
    </div>
  );
}
