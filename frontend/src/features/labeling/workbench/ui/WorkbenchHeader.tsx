import { AppIcon } from '../../../../components/Icon';
import type { DatasetItem, MeResponse } from '../../../../api/types';
import type { StatusMeta } from '../../labelHelpers';
import type { LeasePhase } from '../types';

export function WorkbenchHeader({
  me,
  datasetName,
  activeItem,
  pageOffset,
  currentIdx,
  totalMatched,
  itemsLength,
  statusMeta,
  isDirty,
  submitPending,
  reviewPending,
  lockedByOther,
  isSameUserOtherTab,
  lockOwnerDisplay,
  leaseState,
  needsRevalidation,
  leaseInvalid,
  toastMsg,
  canUndo,
  canRedo,
  editBlocked,
  canReviewItem,
  canEditApproved,
  approvedEditUnlocked,
  hasRecentDone,
  onNavigateBack,
  onNavigateOrganize,
  onStartEditApproved,
  onGoLastLabeled,
  onTakeoverSameTab,
  onClaimNext,
  onForceTakeover,
  onRetryClaim,
  onUndo,
  onRedo,
  onSubmitReview,
  onMarkNeedsChanges,
  onOpenHistory,
  onOpenShortcuts,
}: {
  me: MeResponse;
  datasetName: string;
  activeItem: DatasetItem | undefined;
  pageOffset: number;
  currentIdx: number;
  totalMatched: number;
  itemsLength: number;
  statusMeta: StatusMeta;
  isDirty: boolean;
  submitPending: boolean;
  reviewPending: boolean;
  lockedByOther: boolean;
  isSameUserOtherTab: boolean;
  lockOwnerDisplay: string;
  leaseState: LeasePhase;
  needsRevalidation: boolean;
  leaseInvalid: boolean;
  toastMsg: string | null;
  canUndo: boolean;
  canRedo: boolean;
  editBlocked: boolean;
  canReviewItem: boolean;
  canEditApproved: boolean;
  approvedEditUnlocked: boolean;
  hasRecentDone: boolean;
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
  onOpenShortcuts: () => void;
}) {
  const approvedLocked = activeItem?.status === 'approved' && !approvedEditUnlocked;
  const showClaimingBanner =
    !lockedByOther &&
    !leaseInvalid &&
    activeItem &&
    !approvedLocked &&
    (leaseState === 'claiming' || leaseState === 'verifying');
  const showRetryBanner =
    !lockedByOther &&
    !leaseInvalid &&
    activeItem &&
    !approvedLocked &&
    (needsRevalidation || leaseState === 'idle');
  const showReopenApprovedBtn =
    Boolean(activeItem) && approvedLocked && canEditApproved && !lockedByOther && !leaseInvalid;

  return (
    <header className="h-12 shrink-0 flex items-center justify-between gap-3 px-4 border-b border-[var(--border)] bg-[var(--bg-deep)]">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          className="mp-btn h-8 px-2.5 shrink-0"
          onClick={onNavigateBack}
          aria-label="返回数据集列表"
        >
          <AppIcon name="arrowLeft" />
          <span className="hidden sm:inline">返回</span>
        </button>

        {me.permissions.dataset_manage && (
          <button
            type="button"
            className="mp-btn h-8 px-2.5 shrink-0"
            onClick={onNavigateOrganize}
            title="整理样本 Split / 批量审核与导出"
          >
            <AppIcon name="sliders" />
            <span className="hidden sm:inline">整理与导出</span>
          </button>
        )}

        <span className="text-[14px] font-medium text-[var(--text)] truncate">{datasetName}</span>

        {activeItem && (
          <>
            <span className="mp-meta truncate">
              {currentIdx >= 0 ? `${pageOffset + currentIdx + 1}/${totalMatched || itemsLength}` : '跨页'} · {activeItem.name}
            </span>
            <span
              className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[8px] text-[12px] font-medium shrink-0"
              style={{ background: statusMeta.bg, color: statusMeta.text }}
            >
              <span className="w-1.5 h-1.5 rounded-full" style={{ background: statusMeta.dot }} />
              {statusMeta.label}
            </span>
            <span className="text-[12px] shrink-0" style={{ color: isDirty ? 'var(--warn)' : 'var(--text-3)' }}>
              {submitPending ? '保存中...' : isDirty ? '● 未保存' : '已保存'}
            </span>
          </>
        )}

        {toastMsg && <span className="mp-tag mp-tag-accent shrink-0">{toastMsg}</span>}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {lockedByOther && activeItem && (
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-[8px] bg-[var(--warn-soft)] text-[var(--warn)] text-[12px] font-medium">
            <span>
              {isSameUserOtherTab
                ? '你已在另一标签页编辑此图（只读）'
                : `正由 @${lockOwnerDisplay} 标注中（只读）`}
            </span>
            {isSameUserOtherTab ? (
              <button type="button" className="underline cursor-pointer" onClick={onTakeoverSameTab}>
                在此标签页接管
              </button>
            ) : (
              <>
                <button type="button" className="underline cursor-pointer" onClick={onClaimNext}>
                  领下一张空闲图
                </button>
                {me.permissions.force_unlock && (
                  <button
                    type="button"
                    className="underline cursor-pointer text-[var(--danger-text)]"
                    onClick={onForceTakeover}
                  >
                    强制接管
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {leaseInvalid && activeItem && (
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-[8px] bg-[var(--danger-soft)] text-[var(--danger-text)] text-[12px] font-medium">
            <span>样本不存在或已失效（只读）</span>
          </div>
        )}

        {showClaimingBanner && (
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] bg-[var(--surface)] text-[var(--text-2)] text-[12px] font-medium">
            <span>获取编辑锁中...</span>
          </div>
        )}

        {showRetryBanner && (
          <div className="flex items-center gap-2 px-2.5 py-1 rounded-[8px] bg-[var(--warn-soft)] text-[var(--warn)] text-[12px] font-medium">
            <span>编辑锁未就绪（只读）</span>
            <button type="button" className="underline cursor-pointer" onClick={onRetryClaim}>
              重试获取锁
            </button>
          </div>
        )}

        {showReopenApprovedBtn && (
          <button
            type="button"
            className="mp-btn mp-btn-primary h-8 px-3"
            onClick={onStartEditApproved}
            title="解锁并重新编辑此已通过样本"
          >
            <AppIcon name="pen" color="#FFFFFF" />
            <span>重新编辑</span>
          </button>
        )}

        {approvedEditUnlocked && (
          <span className="mp-tag mp-tag-accent shrink-0">重新编辑中</span>
        )}

        {hasRecentDone && (
          <button
            type="button"
            className="mp-btn h-8 px-2.5"
            onClick={onGoLastLabeled}
            title="回到上一张我刚标完的图 (Shift+A)"
          >
            <AppIcon name="arrowLeft" />
            <span className="hidden xl:inline">回刚标的</span>
          </button>
        )}

        <button
          type="button"
          className="mp-btn h-8 px-2"
          onClick={onUndo}
          disabled={!canUndo || editBlocked}
          title="撤销 (Ctrl+Z)"
          aria-label="撤销"
        >
          <AppIcon name="undo" />
        </button>
        <button
          type="button"
          className="mp-btn h-8 px-2"
          onClick={onRedo}
          disabled={!canRedo || editBlocked}
          title="重做 (Ctrl+Shift+Z)"
          aria-label="重做"
        >
          <AppIcon name="redo" />
        </button>

        {activeItem && activeItem.status !== 'in_review' && activeItem.status !== 'approved' && (
          <button
            type="button"
            className="mp-btn h-8 px-3"
            disabled={editBlocked || submitPending}
            onClick={onSubmitReview}
            title={
              me.permissions.annotation_review
                ? '提交到待审核队列供他人复核（不直接通过）'
                : '提交当前标注等待审核'
            }
          >
            {me.permissions.annotation_review ? '转待审核' : '提交审核'}
          </button>
        )}

        {activeItem && activeItem.status === 'in_review' && me.permissions.annotation_review && (
          <button
            type="button"
            className="mp-btn mp-btn-danger h-8 px-3"
            disabled={!canReviewItem || reviewPending}
            onClick={onMarkNeedsChanges}
          >
            需修改
          </button>
        )}

        {activeItem && (
          <button type="button" className="mp-btn h-8 px-3" onClick={onOpenHistory}>
            版本历史
          </button>
        )}

        <button type="button" className="mp-btn h-8 px-3" onClick={onOpenShortcuts} title="查看快捷键">
          <AppIcon name="code" />
          <span className="hidden lg:inline">快捷键</span>
        </button>
      </div>
    </header>
  );
}
