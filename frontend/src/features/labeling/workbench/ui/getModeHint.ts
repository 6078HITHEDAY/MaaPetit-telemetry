import type { DatasetItem } from '../../../../api/types';
import type { LeasePhase, ToolMode } from '../types';

export interface ModeHintContext {
  activeItem: DatasetItem | undefined;
  lockedByOther: boolean;
  isSameUserOtherTab: boolean;
  lockOwnerDisplay: string;
  retainedReadOnly: boolean;
  needsRevalidation: boolean;
  leaseState: LeasePhase;
  leaseInvalid: boolean;
  canReview: boolean;
  canReviewItem: boolean;
  canEditApproved: boolean;
  approvedEditUnlocked: boolean;
  isSeg: boolean;
  tool: ToolMode;
}

const PAN_SUFFIX = ' · Alt+拖拽/中键可平移画布';

/** Pure derivation of the bottom-canvas status hint from lease/status/permission/tool state. */
export function getModeHint({
  activeItem,
  lockedByOther,
  isSameUserOtherTab,
  lockOwnerDisplay,
  retainedReadOnly,
  needsRevalidation,
  leaseState,
  leaseInvalid,
  canReview,
  canReviewItem,
  canEditApproved,
  approvedEditUnlocked,
  isSeg,
  tool,
}: ModeHintContext): string {
  if (activeItem?.status === 'approved' && !approvedEditUnlocked) {
    if (canEditApproved) {
      return `只读模式：样本已通过审核，点击上方「重新编辑」可修改标注${PAN_SUFFIX}`;
    }
    const authorHint = activeItem.annotation_author ? `（由 @${activeItem.annotation_author} 标注）` : '';
    return `只读模式：样本已通过审核${authorHint}，仅可查看标注${PAN_SUFFIX}`;
  }
  if (lockedByOther) {
    return isSameUserOtherTab
      ? `只读模式：当前图片已在另一标签页编辑，点击上方「在此标签页接管」即可编辑${PAN_SUFFIX}`
      : `只读模式：当前图片正由 @${lockOwnerDisplay} 编辑，点击上方「领下一张空闲图」继续标注`;
  }
  if (leaseInvalid) {
    return `只读模式：样本不存在或已被删除，暂不可编辑或保存${PAN_SUFFIX}`;
  }
  if (leaseState === 'claiming' || leaseState === 'verifying') {
    return `正在获取编辑锁，请稍候…${PAN_SUFFIX}`;
  }
  if (needsRevalidation || (activeItem && leaseState === 'idle')) {
    return `只读模式：获取编辑锁失败，正在自动重试或点击上方「重试获取锁」${PAN_SUFFIX}`;
  }
  if (retainedReadOnly) {
    return `只读模式：正在校验当前保留样本的编辑租约，暂不可编辑${PAN_SUFFIX}`;
  }
  if (leaseState === 'released') {
    return `只读模式：当前样本编辑租约已释放，重新选择或点击「重试获取锁」后可继续编辑${PAN_SUFFIX}`;
  }
  if (activeItem?.status === 'approved' && approvedEditUnlocked) {
    return `重新编辑模式：修改后按 Space ${canReview ? '保存并维持通过' : '重新提交复核'} · Ctrl+S 保存草稿 · B 提亮暗图 · H 显隐标注${PAN_SUFFIX}`;
  }
  if (activeItem?.status === 'in_review') {
    if (canReviewItem) {
      return `待审核：可微调标注后按 Space 通过或点击上方「需修改」退回 · B 提亮暗图 · H 显隐标注${PAN_SUFFIX}`;
    }
    return `待审核状态 · B 提亮暗图 · H 显隐标注${PAN_SUFFIX}`;
  }
  if (isSeg) {
    return tool === 'draw'
      ? '画区域模式：左键逐点描边，点起点或双击/Enter 闭合 · Backspace 退一点 · B 提亮暗图 · H 显隐标注 · E 切换编辑'
      : '编辑模式：拖拽顶点调轮廓 · Shift+点边线插点 · 右键顶点删点 · B 提亮暗图 · H 显隐标注 · W 继续画区域';
  }
  return tool === 'draw'
    ? `画框模式：拖拽或两次点击画框 · 1-9 切类 · B 提亮暗图 · H 显隐标注 · Space ${canReview ? '通过' : '提交复核'}`
    : '编辑模式：拖拽框体移动或拖拽角边点缩放 · 右键/双击改标签 · B 提亮暗图 · H 显隐标注 · W 继续画框';
}
