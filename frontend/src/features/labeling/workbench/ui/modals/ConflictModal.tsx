import { Modal } from '../../../../../components/Modal';
import type { ConflictModalState, LabelState } from '../../types';

export function ConflictModal({
  conflictModal,
  draft,
  isSeg,
  submitPending,
  resolutionBlocked = false,
  resolutionBlockedReason = null,
  onClose,
  onAdoptLatest,
  onMergeAndSave,
  onMergeToCanvas,
  onOverwrite,
}: {
  conflictModal: ConflictModalState | null;
  draft: LabelState;
  isSeg: boolean;
  submitPending: boolean;
  resolutionBlocked?: boolean;
  resolutionBlockedReason?: 'lock' | 'status' | null;
  onClose: () => void;
  onAdoptLatest: () => void;
  onMergeAndSave: () => void;
  onMergeToCanvas: () => void;
  onOverwrite: () => void;
}) {
  const sameVersion =
    conflictModal !== null && conflictModal.serverVersion === conflictModal.baseVersion;
  const intent = conflictModal?.intent;
  const isReviewIntent = intent === 'review';
  const mergeLabel = isReviewIntent ? '智能合并并提交审核' : '智能合并保存';
  const overwriteLabel =
    intent === 'draft' || intent === undefined
      ? '以我的版本覆盖'
      : isReviewIntent
        ? '以我的版本覆盖并提交审核'
        : '以我的版本覆盖并通过';
  const serverStatus = conflictModal?.serverItem.status;
  const actionsDisabled = submitPending || resolutionBlocked;
  const statusLabel =
    serverStatus === 'in_review' ? '待审核' : serverStatus === 'approved' ? '已通过' : '只读';
  const blockedCopy =
    resolutionBlockedReason === 'lock'
      ? '服务端样本当前被其他会话锁定，当前不允许直接合并或覆盖；请先取得编辑锁或采用最新版本刷新后再继续。'
      : resolutionBlocked
        ? `服务端样本当前为${statusLabel}状态，当前不允许直接合并或覆盖；请先采用最新版本刷新后再继续。`
        : serverStatus === 'in_review' || serverStatus === 'approved'
          ? `服务端样本当前为${statusLabel}状态；请选择下方处理方式后再继续。`
          : '你的本地草稿完整保留，请选择处理方式：';
  return (
    <Modal open={conflictModal !== null} onClose={onClose} title="检测到并发版本冲突">
      {conflictModal && (
        <div className="space-y-6">
          <div className="p-4 rounded-[8px] bg-[var(--warn-soft)] text-[var(--warn)] text-[13.5px] space-y-1">
            {sameVersion ? (
              <>
                <div className="font-medium">样本状态已变更，当前无法安全合并或覆盖</div>
                <div>请采用服务端最新数据后重新操作，避免覆盖他人的修改。</div>
              </>
            ) : (
              <>
                <div className="font-medium">
                  服务器已有更新版本 v{conflictModal.serverVersion}（由 @
                  {conflictModal.serverItem.annotation_author || '协作者'} 保存）
                </div>
                <div>
                  你当前的编辑基于旧版本 v{conflictModal.baseVersion}。
                  {blockedCopy}
                </div>
              </>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4 text-[13px]">
            <div className="p-3 rounded-[8px] bg-[var(--surface)]">
              <div className="text-[var(--text-2)] mb-1">服务端最新版 (v{conflictModal.serverVersion})</div>
              <div className="font-medium text-[var(--text)]">
                {isSeg
                  ? `${conflictModal.serverItem.polygons.length} 个多边形 · ${conflictModal.serverItem.brush_masks?.length ?? 0} 个画笔区域`
                  : `${conflictModal.serverItem.boxes.length} 个目标框`}
              </div>
            </div>
            <div className="p-3 rounded-[8px] bg-[var(--accent-soft)]">
              <div className="text-[var(--accent-text)] mb-1">你的本地改动</div>
              <div className="font-medium text-[var(--text)]">
                {isSeg
                  ? `${draft.polygons.length} 个多边形 · ${draft.brush_masks.length} 个画笔区域`
                  : `${draft.boxes.length} 个目标框`}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" className="mp-btn" disabled={submitPending} onClick={onAdoptLatest}>
              {sameVersion ? '刷新并采用最新版本' : '采用最新版本'}
            </button>

            {!sameVersion && (
              <>
                <button
                  type="button"
                  className="mp-btn mp-btn-primary"
                  disabled={actionsDisabled}
                  onClick={conflictModal.intent === 'approve' ? onMergeToCanvas : onMergeAndSave}
                >
                  {conflictModal.intent === 'approve' ? '合并到画布检查' : mergeLabel}
                </button>

                <button
                  type="button"
                  className="mp-btn mp-btn-danger"
                  disabled={actionsDisabled}
                  onClick={onOverwrite}
                >
                  {overwriteLabel}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
