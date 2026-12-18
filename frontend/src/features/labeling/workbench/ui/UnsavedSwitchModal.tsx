import { Modal } from '../../../../components/Modal';

export function UnsavedSwitchModal({
  open,
  activeItemName,
  submitPending,
  canSave = true,
  onClose,
  onDiscard,
  onSaveAndSwitch,
}: {
  open: boolean;
  activeItemName: string | undefined;
  submitPending: boolean;
  canSave?: boolean;
  onClose: () => void;
  onDiscard: () => void;
  onSaveAndSwitch: () => void;
}) {
  return (
    <Modal open={open} onClose={onClose} title="有未保存的标注修改">
      <div className="space-y-6">
        <p className="text-[14px] text-[var(--ink-muted)] m-0">
          {canSave
            ? `当前图片「${activeItemName}」有未保存修改，切换前是否保存草稿？`
            : `当前图片「${activeItemName}」有未保存修改，但当前处于只读/锁失效状态无法保存。确认放弃本地修改并继续吗？`}
        </p>
        <div className="flex justify-end gap-3">
          <button type="button" className="mp-btn" onClick={onClose}>
            取消
          </button>
          <button type="button" className="mp-btn mp-btn-danger" onClick={onDiscard}>
            放弃修改
          </button>
          {canSave && (
            <button
              type="button"
              className="mp-btn mp-btn-primary"
              disabled={submitPending}
              onClick={onSaveAndSwitch}
            >
              保存并切换
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
