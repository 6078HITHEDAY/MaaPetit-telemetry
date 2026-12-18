import { useEffect } from 'react';
import type { RefObject } from 'react';
import type { DatasetInfo } from '../../../../../api/types';
import type { WorkbenchState } from '../../session';
import type { LabelPickerState } from '../../types';

/** Page-level effects: default-class sync, label picker focus and classes-modal initialization. */
export function useWorkbenchPageEffects({
  state,
  dataset,
  labelPicker,
  classesModalOpen,
  pickerInputRef,
}: {
  state: WorkbenchState;
  dataset: DatasetInfo | undefined;
  labelPicker: LabelPickerState | null;
  classesModalOpen: boolean;
  pickerInputRef: RefObject<HTMLInputElement | null>;
}) {
  const { defaultClass, setDefaultClass, setClassEdits, setClassError, setNewClassInput } = state;

  useEffect(() => {
    if (dataset?.classes && dataset.classes.length > 0) {
      if (!dataset.classes.some((c) => c.id === defaultClass)) {
        setDefaultClass(dataset.classes[0].id);
      }
    }
  }, [dataset, defaultClass, setDefaultClass]);

  useEffect(() => {
    if (labelPicker) {
      const timer = window.setTimeout(() => pickerInputRef.current?.focus(), 16);
      return () => window.clearTimeout(timer);
    }
  }, [labelPicker, pickerInputRef]);

  useEffect(() => {
    if (classesModalOpen && dataset) {
      const next: Record<number, string> = {};
      dataset.classes.forEach((c) => {
        next[c.id] = c.label || c.name;
      });
      setClassEdits(next);
      setClassError('');
      setNewClassInput('');
    }
    // The modal initialization intentionally reacts to open + dataset identity only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classesModalOpen, dataset]);
}
