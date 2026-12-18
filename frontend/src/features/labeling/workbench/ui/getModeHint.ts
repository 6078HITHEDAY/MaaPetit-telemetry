import type { DatasetItem } from '../../../../api/types';
import type { LeasePhase } from '../session';
import type { ToolMode } from '../types';

export interface ModeHintContext {
  activeItem: DatasetItem | undefined;
  lockedByOther: boolean;
  isSameUserOtherTab: boolean;
  lockOwnerDisplay: string;
  statusBlocked: boolean;
  isInReview: boolean;
  canReview: boolean;
  retainedReadOnly: boolean;
  needsRevalidation: boolean;
  leaseState: LeasePhase;
  leaseInvalid: boolean;
  isSeg: boolean;
  tool: ToolMode;
  brushSize: number;
}

const PAN_SUFFIX = ' · Shift/Alt+拖拽可平移画布';

/** Bottom-canvas status hint derived from lease/status/tool state. */
export function getModeHint({
  activeItem,
  lockedByOther,
  isSameUserOtherTab,
  lockOwnerDisplay,
  statusBlocked,
  isInReview,
  canReview,
  retainedReadOnly,
  needsRevalidation,
  leaseState,
  leaseInvalid,
  isSeg,
  tool,
  brushSize,
}: ModeHintContext): string {
  if (activeItem?.status === 'approved') {
    return `只读模式：样本已通过，仅可查看标注${PAN_SUFFIX}`;
  }
  if (lockedByOther) {
    return isSameUserOtherTab
      ? `只读模式：当前图片已在另一标签页编辑，点击上方「在此标签页接管」即可编辑${PAN_SUFFIX}`
      : `只读模式：当前图片正由 @${lockOwnerDisplay} 编辑，点击上方「领下一张空闲图」继续标注`;
  }
  if (statusBlocked) {
    if (!isInReview) {
      // isStatusBlocked currently only covers in_review/approved; approved returned above.
      return `只读模式：当前样本状态不可编辑${PAN_SUFFIX}`;
    }
    if (canReview && leaseState === 'leased' && !retainedReadOnly) {
      return `待审核：可微调标注后点击「通过」或「需修改」完成审核${PAN_SUFFIX}`;
    }
    return `只读模式：样本待审核，标注编辑已禁用 · 审核租约由他人/其他标签页持有或正在校验，暂不可审核${PAN_SUFFIX}`;
  }
  if (retainedReadOnly) {
    return needsRevalidation
      ? `只读模式：保留样本租约校验失败，正在重新校验，暂不可编辑${PAN_SUFFIX}`
      : `只读模式：正在校验当前保留样本的编辑租约，或该样本已提交/审核，暂不可编辑${PAN_SUFFIX}`;
  }
  if (leaseState === 'released') {
    if (leaseInvalid) {
      return `只读模式：样本不存在或租约已失效，暂不可编辑或审核${PAN_SUFFIX}`;
    }
    return needsRevalidation
      ? `只读模式：租约校验失败，正在重新校验，暂不可编辑${PAN_SUFFIX}`
      : `只读模式：当前样本编辑租约已释放，重新选择样本后可继续编辑${PAN_SUFFIX}`;
  }
  if (isSeg) {
    if (tool === 'draw') {
      return '画区域模式：左键逐点描边，点起点或双击/Enter 闭合 · Backspace 退一点 · B 画笔 · E 编辑';
    }
    if (tool === 'brush') {
      return `画笔模式：选中未锁定的可见画笔区域时继续绘制，否则新建区域 · 大小 ${brushSize}px ([ / ]) · Shift+E 橡皮 · Shift+1 1:1`;
    }
    if (tool === 'eraser') {
      return `橡皮模式：仅擦除当前选中的未锁定画笔区域 · 大小 ${brushSize}px ([ / ]) · B 画笔`;
    }
    return '编辑模式：拖拽顶点/框体移动；选中多边形边点击插点；Alt+点击顶点删除(≥3)；Shift/Alt+拖拽平移 · W 画区域 · B 画笔';
  }
  return tool === 'draw'
    ? '画框模式：按住拖拽或两次点击画框 · E 切换编辑 · Shift/Alt+拖拽平移 · A/D 切图 · Space 通过'
    : '编辑模式：拖拽框体移动或拖拽 8 个角边点缩放 · 右键/双击改标签 · W 继续画框 · Shift/Alt+拖拽平移';
}
