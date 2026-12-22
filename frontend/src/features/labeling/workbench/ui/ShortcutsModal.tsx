import { Modal } from '../../../../components/Modal';

export function ShortcutsModal({
  open,
  onClose,
  isSeg,
}: {
  open: boolean;
  onClose: () => void;
  isSeg: boolean;
}) {
  return (
    <Modal open={open} onClose={onClose} title="标注快捷键 (LabelImg)">
      <div className="grid grid-cols-2 gap-x-8 gap-y-3 text-[14px]">
        {[
          ['W', isSeg ? '切换至画区域模式' : '切换至画框模式'],
          ['E', '切换至编辑模式（移动 / 缩放）'],
          ['A / ←', '上一张图片'],
          ['D / →', '下一张图片'],
          ['Shift + A', '回到上一张我刚标完的图片'],
          ['N', '领取下一张空闲图片'],
          ['Space', '通过审核 / 提交复核并进入下一张'],
          ['Ctrl + S', '保存当前草稿'],
          ['Ctrl + D', '复制选中标注'],
          ['Delete / Backspace', isSeg ? '删除选中标注（画多边形时 Backspace 退一点）' : '删除选中标注'],
          ['Ctrl + Z / Ctrl + Shift + Z / Ctrl + Y', '撤销 / 重做'],
          ['1 - 9', '切换类别 / 修改选中标注类别'],
          ['B', '切换暗图辅助提亮（100% / 140% / 180%）'],
          ['H', '一键隐藏 / 显示全部标注'],
          ...(isSeg
            ? [
                ['M', '切换分割掩码叠加层'],
                ['Enter / 双击 / 点起点', '闭合当前绘制的多边形（≥ 3 点）'],
                ['Shift + 点击边线', '在多边形边上插入新顶点'],
                ['右键点击顶点', '删除当前顶点（至少保留 3 点）'],
              ]
            : []),
          ['+ / - / 滚轮', '放大 / 缩小画布'],
          ['F / 0', '恢复适应屏幕比例'],
          ['Alt + 拖拽 / 中键', '平移画布'],
          ['Esc', '取消当前绘制 / 退出画图模式 / 取消选中'],
        ].map(([k, desc]) => (
          <div key={k} className="flex items-center justify-between gap-3 py-1.5 border-b border-[var(--line)]">
            <span className="text-[var(--ink-muted)]">{desc}</span>
            <kbd className="mono text-[12px] px-2 py-0.5 rounded-[6px] bg-[var(--surface)] text-[var(--text)] shrink-0">
              {k}
            </kbd>
          </div>
        ))}
      </div>
    </Modal>
  );
}
