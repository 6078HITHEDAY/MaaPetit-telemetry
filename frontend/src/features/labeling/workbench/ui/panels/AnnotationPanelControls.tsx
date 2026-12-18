import { AppIcon } from '../../../../../components/Icon';
import { Select } from '../../../../../components/Select';
import type { DatasetInfo } from '../../../../../api/types';

/** Top controls of the annotation panel: default label/class and autosave options. */
export function AnnotationPanelControls({
  dataset,
  useDefaultLabel,
  onUseDefaultLabelChange,
  defaultClass,
  onDefaultClassChange,
  autoSave,
  onAutoSaveChange,
  onOpenClassesModal,
  lockedByOther,
}: {
  dataset: DatasetInfo | undefined;
  useDefaultLabel: boolean;
  onUseDefaultLabelChange: (checked: boolean) => void;
  defaultClass: number;
  onDefaultClassChange: (clsId: number) => void;
  autoSave: boolean;
  onAutoSaveChange: (checked: boolean) => void;
  onOpenClassesModal: () => void;
  lockedByOther: boolean;
}) {
  return (
    <div className="p-3 border-b border-[var(--border)] space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <label className="inline-flex items-center gap-1.5 text-[13px] text-[var(--text)] cursor-pointer shrink-0">
          <input
            type="checkbox"
            className="accent-[var(--accent-solid)]"
            checked={useDefaultLabel}
            onChange={(e) => onUseDefaultLabelChange(e.target.checked)}
          />
          <span>默认标签</span>
        </label>

        {dataset && (
          <div className="flex items-center gap-1.5 flex-1 min-w-0">
            <Select
              className="h-8 text-[13px] flex-1 min-w-0"
              value={String(defaultClass)}
              onChange={(v) => onDefaultClassChange(Number(v))}
              ariaLabel="默认标注类别"
              options={dataset.classes.map((c, idx) => ({
                value: String(c.id),
                label: `${idx + 1}. ${c.label || c.name}`,
              }))}
            />
            <button
              type="button"
              className="mp-btn h-8 w-8 px-0 shrink-0"
              title="添加或编辑标签类别"
              aria-label="管理标签"
              onClick={onOpenClassesModal}
            >
              <AppIcon name="add" />
            </button>
          </div>
        )}
      </div>

      <div className="flex items-center justify-between gap-2">
        <label
          className={`inline-flex items-center gap-1.5 text-[13px] ${
            lockedByOther
              ? 'text-[var(--text-3)] cursor-not-allowed'
              : 'text-[var(--text)] cursor-pointer'
          }`}
          title={lockedByOther ? '只读模式下不可修改自动保存设置' : undefined}
        >
          <input
            type="checkbox"
            className="accent-[var(--accent-solid)] disabled:cursor-not-allowed"
            checked={autoSave}
            disabled={lockedByOther}
            title={lockedByOther ? '只读模式下不可修改自动保存设置' : undefined}
            onChange={(e) => {
              if (lockedByOther) return;
              onAutoSaveChange(e.target.checked);
            }}
          />
          <span>自动保存</span>
        </label>
        <span className="text-[12px] text-[var(--text-3)]">
          {autoSave ? '离开当前图自动保存' : '手动 Ctrl+S'}
        </span>
      </div>
    </div>
  );
}
