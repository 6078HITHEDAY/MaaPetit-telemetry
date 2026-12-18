import type { Dispatch, RefObject, SetStateAction } from 'react';
import type { DatasetClassSpec, DatasetInfo, DatasetItem } from '../../../../api/types';
import type { ConflictModalState, LabelPickerState, LabelState } from '../types';
import { ClassesModal } from './ClassesModal';
import { ConflictModal } from './ConflictModal';
import { HistorySlideOver } from './HistorySlideOver';
import { LabelPickerPopover } from './LabelPickerPopover';
import { ShortcutsModal } from './ShortcutsModal';
import { UnsavedSwitchModal } from './UnsavedSwitchModal';

/** Pure presentational container for all workbench popovers, slide-overs and modals. */
export function WorkbenchModals({
  dataset,
  isSeg,
  activeItem,
  draft,
  defaultClass,
  onDefaultClassChange,
  labelPicker,
  pickerInput,
  onPickerInputChange,
  pickerInputRef,
  historyOpen,
  onCloseHistory,
  history,
  shortcutsOpen,
  onCloseShortcuts,
  classesModalOpen,
  onCloseClassesModal,
  classError,
  newClassInput,
  onNewClassInputChange,
  classEdits,
  setClassEdits,
  conflictModal,
  onCloseConflictModal,
  unsavedModalOpen,
  canSaveUnsaved,
  onCloseUnsavedModal,
  readOnly,
  lockedByOther,
  submitPending,
  updateClassesPending,
  createOrFindClass,
  updateClasses,
  onRollback,
  onAssignShapeClass,
  onCancelNewPicker,
  onDuplicateShape,
  onDeleteShape,
  onAdoptLatest,
  onMergeAndSave,
  onMergeToCanvas,
  onOverwrite,
  onDiscardPending,
  onSaveAndSwitch,
  notify,
}: {
  dataset: DatasetInfo | undefined;
  isSeg: boolean;
  activeItem: DatasetItem | undefined;
  draft: LabelState;
  defaultClass: number;
  onDefaultClassChange: (clsId: number) => void;
  labelPicker: LabelPickerState | null;
  pickerInput: string;
  onPickerInputChange: (value: string) => void;
  pickerInputRef: RefObject<HTMLInputElement | null>;
  historyOpen: boolean;
  onCloseHistory: () => void;
  history: Array<Record<string, any>>;
  shortcutsOpen: boolean;
  onCloseShortcuts: () => void;
  classesModalOpen: boolean;
  onCloseClassesModal: () => void;
  classError: string;
  newClassInput: string;
  onNewClassInputChange: (value: string) => void;
  classEdits: Record<number, string>;
  setClassEdits: Dispatch<SetStateAction<Record<number, string>>>;
  conflictModal: ConflictModalState | null;
  onCloseConflictModal: () => void;
  unsavedModalOpen: boolean;
  canSaveUnsaved: boolean;
  onCloseUnsavedModal: () => void;
  readOnly: boolean;
  lockedByOther: boolean;
  submitPending: boolean;
  updateClassesPending: boolean;
  createOrFindClass: (rawLabel: string) => Promise<number | null>;
  updateClasses: (opts: { classes: DatasetClassSpec[]; baseClassesVersion?: number }) => Promise<unknown>;
  onRollback: (ver: number) => void;
  onAssignShapeClass: (idx: number, clsId: number, replacePrev?: boolean) => void;
  onCancelNewPicker: () => void;
  onDuplicateShape: (idx: number) => void;
  onDeleteShape: (idx: number) => void;
  onAdoptLatest: () => void;
  onMergeAndSave: () => void;
  onMergeToCanvas: () => void;
  onOverwrite: () => void;
  onDiscardPending: () => void;
  onSaveAndSwitch: () => void;
  notify: (msg: string) => void;
}) {
  return (
    <>
      <LabelPickerPopover
        dataset={dataset}
        isSeg={isSeg}
        draft={draft}
        labelPicker={labelPicker}
        pickerInput={pickerInput}
        onPickerInputChange={onPickerInputChange}
        pickerInputRef={pickerInputRef}
        updateClassesPending={updateClassesPending}
        defaultClass={defaultClass}
        createOrFindClass={createOrFindClass}
        assignShapeClass={onAssignShapeClass}
        cancelNewPicker={onCancelNewPicker}
        duplicateShape={onDuplicateShape}
        deleteShape={onDeleteShape}
        notify={notify}
      />

      <HistorySlideOver
        open={historyOpen}
        onClose={onCloseHistory}
        history={history}
        readOnly={readOnly}
        onRollback={onRollback}
      />

      <ShortcutsModal open={shortcutsOpen} onClose={onCloseShortcuts} isSeg={isSeg} />

      <ClassesModal
        open={classesModalOpen}
        onClose={onCloseClassesModal}
        dataset={dataset}
        classError={classError}
        newClassInput={newClassInput}
        onNewClassInputChange={onNewClassInputChange}
        classEdits={classEdits}
        setClassEdits={setClassEdits}
        updateClassesPending={updateClassesPending}
        createOrFindClass={createOrFindClass}
        updateClasses={updateClasses}
        notify={notify}
        defaultClass={defaultClass}
        onDefaultClassChange={onDefaultClassChange}
      />

      <ConflictModal
        conflictModal={conflictModal}
        draft={draft}
        isSeg={isSeg}
        submitPending={submitPending}
        lockedByOther={lockedByOther}
        onClose={onCloseConflictModal}
        onAdoptLatest={onAdoptLatest}
        onMergeAndSave={onMergeAndSave}
        onMergeToCanvas={onMergeToCanvas}
        onOverwrite={onOverwrite}
      />

      <UnsavedSwitchModal
        open={unsavedModalOpen}
        activeItemName={activeItem?.name}
        submitPending={submitPending}
        canSave={canSaveUnsaved}
        onClose={onCloseUnsavedModal}
        onDiscard={onDiscardPending}
        onSaveAndSwitch={onSaveAndSwitch}
      />
    </>
  );
}
