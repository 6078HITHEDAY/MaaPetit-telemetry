import { useCallback, useMemo, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import type { MeResponse } from '../../api/types';
import { getStatusMeta } from './labelHelpers';
import {
  WorkbenchPageView,
  getModeHint,
  useToolSwitch,
  useWorkbenchCanvasStack,
  useWorkbenchCommands,
  useWorkbenchImageListHeight,
  useWorkbenchPageEffects,
} from './workbench/ui';
import {
  getAnnotationReadOnlyInfo,
  getItemLeaseState,
  getReviewReadiness,
  getTabSessionId,
  isDraftSaveBlocked,
  useWorkbenchLease,
  useWorkbenchState,
} from './workbench/session';
import { useWorkbenchDataset } from './workbench/dataset';
import {
  allRegionKeys,
  isTargetLocked,
  useAnnotationMutations,
  useAutosave,
  useConflictResolution,
  useDraftActions,
  useDraftRenderSnapshot,
  useDraftRuntime,
  useDraftSync,
} from './workbench/draft';
import { usePointerInteraction } from './workbench/canvas';
import {
  computeReviewAdvance,
  useWorkbenchHeaderActions,
  useWorkbenchNavigation,
} from './workbench/navigation';
import { useKeyboardShortcuts } from './workbench/shortcuts';

export function LabelingWorkbenchPage({ me }: { me: MeResponse }) {
  const { datasetId = '' } = useParams();
  // App's route does not key the workbench by datasetId. Remount the inner workbench on dataset
  // change so selection latches, retained snapshots, refs and queries reset completely.
  return <LabelingWorkbenchInner key={datasetId} me={me} datasetId={datasetId} />;
}

function LabelingWorkbenchInner({ me, datasetId }: { me: MeResponse; datasetId: string }) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const rawItem = Number(searchParams.get('item'));
  const initialItemId = Number.isFinite(rawItem) && rawItem > 0 ? rawItem : null;
  const clientSessionId = useMemo(() => getTabSessionId(), []);
  const pickerInputRef = useRef<HTMLInputElement | null>(null);

  const state = useWorkbenchState(initialItemId);
  const draftRuntime = useDraftRuntime(clientSessionId);
  const draftAccess = draftRuntime.access;
  const {
    selectedId, pendingLocateId, isDirty, autoSave, draft, imgLoadState, drawingPoly, hiddenKeys,
    lockedKeys, selectedTarget, tool, brushSize,
  } = state;
  const notify = useCallback((msg: string) => state.setToastMsg(msg), [state.setToastMsg]);

  const {
    dataset, items, isSeg, totalMatched, hasItemsPage, currentIdx, pageActiveItem, patchItemInCache,
    patchClassesInCache, clsLabelOf,
  } = useWorkbenchDataset({ state, datasetId, clientSessionId, qc });

  const session = useWorkbenchLease({
    datasetId, clientSessionId, meLogin: me.login, selectedId, setSelectedId: state.setSelectedId,
    pendingLocateId, pageActiveItem, items, hasItemsPage, isDirty, notify,
    patchPageItem: patchItemInCache, onServerVersion: draftRuntime.noteServerVersion,
  });
  const {
    activeItem, retainedItem, retainedReadOnly, lockedByOther, lockOwnerDisplay,
    isSameUserOtherTab, leaseState, leaseInvalid, needsRevalidation,
  } = session;

  // Unified annotation read-only derivation: lock/other-tab, retained verification, released lease
  // and blocked statuses. Review readiness is derived separately so in_review stays reviewable.
  const { readOnly, statusBlocked } = getAnnotationReadOnlyInfo({
    status: activeItem?.status, lockedByOther, retainedReadOnly, leaseState,
  });
  const isInReview = activeItem?.status === 'in_review';
  const statusViewOnly = activeItem?.status === 'approved';
  const canvasReady = imgLoadState === 'ready';
  const { canReview } = getReviewReadiness({
    status: activeItem?.status, canvasReady, lockedByOther, retainedReadOnly, leaseState,
    needsRevalidation, leaseInvalid,
  });
  const navigationLockedByOther = readOnly && !canReview;
  const editBlocked = readOnly || (activeItem !== undefined && !canvasReady);
  const interactionBlocked = readOnly;
  // Saving is blocked by a real other-lock, an approved (view-only) status, a terminal invalid
  // lease (deleted item) or a lease awaiting guarded revalidation. A leased in_review item is
  // editable by the reviewer; in the blocked states the dirty guard must allow leaving via an
  // explicit discard instead of retrying a save that can never succeed.
  const saveBlocked = isDraftSaveBlocked({
    lockedByOther,
    statusViewOnly,
    leaseInvalid,
    needsRevalidation,
  });
  const resolutionBlockedReason = lockedByOther ? 'lock' : statusViewOnly ? 'status' : null;
  const leaseHeld = activeItem ? session.isLeaseHeldFor(activeItem.id) : false;

  useDraftRenderSnapshot(draftRuntime, {
    activeItem, dataset, draft, isDirty, autoSave, lockedByOther, saveBlocked, needsRevalidation,
    leaseHeld, datasetId,
  });
  useDraftSync({ state, runtime: draftRuntime, activeItem, isDirty });

  const suppressServerMask =
    isSeg &&
    (draft.polygons.length > 0 || draft.brush_masks.length > 0 || isDirty ||
      drawingPoly.length > 0 || state.liveBrushRef.current !== null || draftRuntime.strokeActiveRef.current);

  const canvas = useWorkbenchCanvasStack({
    state, draftAccess, strokeActiveRef: draftRuntime.strokeActiveRef, activeItem, dataset, isSeg,
    readOnly, canvasReady, suppressServerMask, interactionBlocked, clsLabelOf, notify,
  });
  const { canvasRefs, editing, drawCanvas, brush, abortActiveStroke, actualSize, selectedBox } = canvas;

  const mutations = useAnnotationMutations({
    state, runtime: draftRuntime, session, datasetId, activeItem, dataset, draft, clientSessionId,
    isSeg, qc, notify, historyOpen: state.historyOpen, patchClassesInCache,
  });
  const { submitMut, reviewMut } = mutations;
  // Annotation editability and review actions are separate: a leased in_review item is editable
  // and approvable while its review context is ready; approved stays view-only.
  const verifyBlocked =
    !activeItem || submitMut.isPending || reviewMut.isPending || (isInReview ? !canReview : editBlocked);

  const { handleSubmitError } = useAutosave({ state, runtime: draftRuntime, session, me, qc, notify });
  const { saveDraftNow } = useDraftActions({
    activeItem, lockedByOther: saveBlocked, needsRevalidation, submitMut, handleSubmitError,
    draftAccess, notify, getActivationEpoch: () => draftRuntime.activationEpochRef.current,
    isStrokeActive: () => draftRuntime.strokeActiveRef.current,
  });

  const navigation = useWorkbenchNavigation({
    state, session, draftAccess, activeItem, items, currentIdx, totalMatched, hasItemsPage,
    datasetId, clientSessionId, isDirty, autoSave, lockedByOther: navigationLockedByOther,
    // saveBlocked also covers externally in_review/approved items: their dirty drafts cannot be
    // saved, so the dirty guard must not trap switching/paging/back in a failing saveDraftNow().
    draftLockedByOther: saveBlocked, canvasReady, submitMut, reviewMut, handleSubmitError,
    saveDraftNow, notify, qc,
  });
  const {
    switchToItem, discardPendingSwitch, saveAndSwitch, handleStatusFilterChange, changePage,
    claimNextAndSelect, goPrev, goNext, verifyAndNext, advanceToNextAvailable, hasPrevPage,
    hasNextPage,
  } = navigation;

  const pointer = usePointerInteraction({
    state, dragRef: canvasRefs.dragRef, draftAccess, isSeg, lockedByOther: readOnly, canvasReady,
    editing, brush, drawCanvas, activeItemId: activeItem?.id ?? null,
  });

  const onReviewAdvance = useCallback(
    async (itemId: number, intent: 'review' | 'approve', serverStatus: string) => {
      const action = computeReviewAdvance({
        statusFilter: state.statusFilter,
        intent,
        serverStatus,
        activeStatus: activeItem?.status,
      });
      if (!action) return;
      await advanceToNextAvailable(
        itemId,
        action.filter,
        action.switchFilter,
        action.errorMessage,
        action.options,
      );
    },
    [activeItem?.status, advanceToNextAvailable, state.statusFilter],
  );

  const conflict = useConflictResolution({
    state, runtime: draftRuntime, session, isSeg, clientSessionId, qc, submitMut,
    handleSubmitError, notify, onReviewAdvance,
  });

  const headerActions = useWorkbenchHeaderActions({
    state, session, draftAccess, activeItem, datasetId, clientSessionId, isDirty, autoSave,
    lockedByOther: readOnly,
    // See navigation: saveBlocked lets leaving proceed (discarding the unsavable draft) instead
    // of cancelling forever because saveDraftNow() returns false in a status-blocked state.
    draftLockedByOther: saveBlocked, canReview, navigate, qc, submitMut, reviewMut,
    releaseMut: mutations.releaseMut, handleSubmitError, saveDraftNow, advanceToNextAvailable,
    abortStroke: abortActiveStroke, notify,
  });
  const { leaveTo, takeoverSameTab, forceTakeover, submitForReview, markNeedsChanges } = headerActions;

  const commands = useWorkbenchCommands({
    state, activeItem, selectedId, isDirty, saveBlocked, switchToItem, discardPendingSwitch,
    saveAndSwitch, changePage, goPrev, goNext, claimNextAndSelect, verifyAndNext,
    handleStatusFilterChange, leaveTo, abortActiveStroke, saveDraftNow, actualSize,
  });

  useKeyboardShortcuts({
    state, classes: dataset?.classes, isSeg, lockedByOther: readOnly, verifyBlocked, canvasReady,
    editing, commands: commands.shortcutCommands,
  });

  useWorkbenchPageEffects({
    state, dataset, labelPicker: state.labelPicker, classesModalOpen: state.classesModalOpen,
    pickerInputRef,
  });

  const shapesCount = isSeg ? draft.polygons.length + draft.brush_masks.length : draft.boxes.length;
  const regionKeys = allRegionKeys(draft);
  const allHidden = shapesCount > 0 && regionKeys.length > 0 && regionKeys.every((k) => hiddenKeys.has(k));
  const selectedEditable =
    selectedTarget !== null && !readOnly && !isTargetLocked(selectedTarget, lockedKeys);
  const toolSwitch = useToolSwitch({
    state, draft, allHidden, lockedKeys, lockedByOther: readOnly, editing,
    abortStroke: abortActiveStroke,
  });

  const itemLeases = useMemo(() => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const leases: Record<number, ReturnType<typeof getItemLeaseState>> = {};
    for (const item of items) {
      leases[item.id] = getItemLeaseState(item, me.login, clientSessionId, nowSeconds);
    }
    if (retainedItem) {
      leases[retainedItem.id] = getItemLeaseState(retainedItem, me.login, clientSessionId, nowSeconds);
    }
    return leases;
  }, [clientSessionId, items, me.login, retainedItem]);

  const modeHint = getModeHint({
    activeItem, lockedByOther, isSameUserOtherTab, lockOwnerDisplay, statusBlocked, isInReview,
    canReview, retainedReadOnly, needsRevalidation, leaseState, leaseInvalid, isSeg, tool, brushSize,
  });
  const imageListHeight = useWorkbenchImageListHeight(datasetId);

  return (
    <WorkbenchPageView
      me={me}
      datasetId={datasetId}
      dataset={dataset}
      items={items}
      activeItem={activeItem}
      retainedItem={retainedItem}
      state={state}
      currentIdx={currentIdx}
      totalMatched={totalMatched}
      statusMeta={getStatusMeta(activeItem?.status)}
      isSeg={isSeg}
      readOnly={readOnly}
      statusViewOnly={statusViewOnly}
      retainedReadOnly={retainedReadOnly}
      releasedReadOnly={leaseState === 'released'}
      needsRevalidation={needsRevalidation}
      canReview={canReview}
      isSameUserOtherTab={isSameUserOtherTab}
      lockOwnerDisplay={lockOwnerDisplay}
      lockedByOther={lockedByOther}
      rollbackLockedByOther={lockedByOther}
      resolutionBlockedReason={resolutionBlockedReason}
      editBlocked={editBlocked}
      verifyBlocked={verifyBlocked}
      canvasReady={canvasReady}
      saveBlocked={saveBlocked}
      shapesCount={shapesCount}
      allHidden={allHidden}
      selectedEditable={selectedEditable}
      modeHint={modeHint}
      selectedBox={selectedBox}
      itemLeases={itemLeases}
      clsLabelOf={clsLabelOf}
      editing={editing}
      conflict={conflict}
      canvasRefs={canvasRefs}
      imageListHeight={imageListHeight}
      pointer={pointer}
      toolSwitch={toolSwitch}
      commands={commands}
      headerActions={{ takeoverSameTab, forceTakeover, submitForReview, markNeedsChanges }}
      mutations={mutations}
      hasPrevPage={hasPrevPage}
      hasNextPage={hasNextPage}
      pickerInputRef={pickerInputRef}
    />
  );
}
