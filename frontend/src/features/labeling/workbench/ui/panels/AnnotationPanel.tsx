import { useMemo } from 'react';
import type { BrushMask, DatasetInfo } from '../../../../../api/types';
import { getClassColor } from '../../../labelHelpers';
import { countRlePaintedPixels } from '../../draft';
import type { LabelState, ShapeTarget } from '../../types';
import { AnnotationPanelControls } from './AnnotationPanelControls';
import { AnnotationRow } from './AnnotationRow';

export interface AnnotationPanelProps {
  dataset: DatasetInfo | undefined;
  useDefaultLabel: boolean;
  onUseDefaultLabelChange: (checked: boolean) => void;
  defaultClass: number;
  onDefaultClassChange: (clsId: number) => void;
  autoSave: boolean;
  onAutoSaveChange: (checked: boolean) => void;
  onOpenClassesModal: () => void;
  isSeg: boolean;
  shapesCount: number;
  allHidden: boolean;
  draft: LabelState;
  imgRes: { w: number; h: number };
  hiddenKeys: Set<string>;
  lockedKeys: Set<string>;
  selectedTarget: ShapeTarget | null;
  lockedByOther: boolean;
  clsLabelOf: (id: number) => string;
  onToggleHideAll: () => void;
  onToggleHidden: (key: string) => void;
  onToggleLocked: (key: string) => void;
  onSelectRow: (target: ShapeTarget) => void;
  onOpenShapePicker: (
    target: ShapeTarget,
    clientX: number,
    clientY: number,
    canEditActions: boolean,
  ) => void;
  onDuplicate: (target: ShapeTarget) => void;
  onDelete: (target: ShapeTarget) => void;
}

function brushPixelCount(brush: BrushMask): number | null {
  try {
    return countRlePaintedPixels(brush.mask.data, brush.mask.width, brush.mask.height);
  } catch {
    return null;
  }
}

function polygonAreaPixels(
  points: Array<[number, number]>,
  imgW: number,
  imgH: number,
): number | null {
  if (imgW <= 0 || imgH <= 0 || points.length < 3) return null;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[(i + 1) % points.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum / 2) * imgW * imgH;
}

export function AnnotationPanel(props: AnnotationPanelProps) {
  const {
    dataset, useDefaultLabel, onUseDefaultLabelChange, defaultClass, onDefaultClassChange,
    autoSave, onAutoSaveChange, onOpenClassesModal, isSeg, shapesCount, allHidden, draft,
    imgRes, hiddenKeys, lockedKeys, selectedTarget, lockedByOther, clsLabelOf,
    onToggleHideAll, onToggleHidden, onToggleLocked, onSelectRow, onOpenShapePicker,
    onDuplicate, onDelete,
  } = props;
  const classes = dataset?.classes;
  const brushPixels = useMemo(() => {
    const map = new Map<string, number | null>();
    for (const b of draft.brush_masks) {
      if (b.id) map.set(b.id, brushPixelCount(b));
    }
    return map;
  }, [draft.brush_masks]);

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
      <AnnotationPanelControls
        dataset={dataset}
        useDefaultLabel={useDefaultLabel}
        onUseDefaultLabelChange={onUseDefaultLabelChange}
        defaultClass={defaultClass}
        onDefaultClassChange={onDefaultClassChange}
        autoSave={autoSave}
        onAutoSaveChange={onAutoSaveChange}
        onOpenClassesModal={onOpenClassesModal}
        lockedByOther={lockedByOther}
      />

      <div className="px-3 py-2 border-b border-[var(--border)] flex items-center justify-between">
        <span className="text-[13px] font-medium text-[var(--text)]">标注列表 ({shapesCount})</span>
        {shapesCount > 0 && (
          <button
            type="button"
            className="text-[12px] text-[var(--text-2)] hover:text-[var(--text)] cursor-pointer"
            onClick={onToggleHideAll}
            aria-label={allHidden ? '显示全部标注' : '隐藏全部标注'}
          >
            {allHidden ? '全部显示' : '全部隐藏'}
          </button>
        )}
      </div>

      <div
        className="flex-1 overflow-y-auto p-2 space-y-1"
        role={shapesCount > 0 ? 'listbox' : undefined}
        aria-label={isSeg ? '分割区域列表' : '目标框列表'}
        aria-multiselectable="false"
      >
        {shapesCount === 0 ? (
          <div className="py-8 text-center text-[13px] text-[var(--ink-muted)]">
            {isSeg ? '在画布单击描绘多边形，或用画笔 (B) 涂抹区域' : '在画布拖拽即可绘制目标框'}
          </div>
        ) : isSeg ? (
          <>
            {draft.polygons.map((p, i) => {
              const target: ShapeTarget = { kind: 'polygon', id: p.id ?? `__poly_${i}` };
              const key = p.id ? `polygon:${p.id}` : `polygon:${i}`;
              const isHidden = hiddenKeys.has(key);
              const isLocked = lockedKeys.has(key);
              const isSel = selectedTarget?.kind === 'polygon' && selectedTarget.id === p.id;
              const area = polygonAreaPixels(p.points, imgRes.w, imgRes.h);
              const areaText = area !== null ? ` · ${Math.round(area)}px²` : '';
              const label = clsLabelOf(p.cls);
              return (
                <AnnotationRow
                  key={key}
                  rowKey={key}
                  target={target}
                  shapeNoun="多边形"
                  ariaLabel={`多边形 ${i + 1}，${label}，${p.points.length} 个顶点${isLocked ? '，已锁定' : ''}${isHidden ? '，已隐藏' : ''}`}
                  title={`#${i + 1} ${label}`}
                  titleAttr={`#${i + 1} ${label}`}
                  subtitle={`多边形 · ${p.points.length}点${areaText}`}
                  subtitleTitle={`多边形 · ${p.points.length}点${areaText}`}
                  subtitleIcon="shapes"
                  colorTagBg={getClassColor(p.cls, classes).tagBg}
                  isSelected={isSel}
                  isHidden={isHidden}
                  isLocked={isLocked}
                  actionsDisabled={lockedByOther || isLocked}
                  lockTitle="锁定区域（禁止编辑/移动/删除）"
                  onSelect={onSelectRow}
                  onToggleHidden={onToggleHidden}
                  onToggleLocked={onToggleLocked}
                  onOpenPicker={onOpenShapePicker}
                  onDuplicate={onDuplicate}
                  onDelete={onDelete}
                />
              );
            })}
            {draft.brush_masks.map((b, bi) => {
              const target: ShapeTarget = { kind: 'brush', id: b.id ?? `__brush_${bi}` };
              const key = b.id ? `brush:${b.id}` : `brush:${bi}`;
              const isHidden = hiddenKeys.has(key);
              const isLocked = lockedKeys.has(key);
              const isSel = selectedTarget?.kind === 'brush' && selectedTarget.id === b.id;
              const pixels = b.id ? brushPixels.get(b.id) : brushPixelCount(b);
              const order = draft.polygons.length + bi + 1;
              const label = clsLabelOf(b.cls);
              const meta = `画笔 · ${pixels !== null ? `${pixels} 像素` : `${b.mask.width}×${b.mask.height}`}`;
              return (
                <AnnotationRow
                  key={key}
                  rowKey={key}
                  target={target}
                  shapeNoun="画笔区域"
                  ariaLabel={`画笔区域 ${order}，${label}，${pixels ?? '未知'} 像素${isLocked ? '，已锁定' : ''}${isHidden ? '，已隐藏' : ''}`}
                  title={`#${order} ${label}`}
                  titleAttr={`#${order} ${label}`}
                  subtitle={meta}
                  subtitleTitle={meta}
                  subtitleIcon="brush"
                  colorTagBg={getClassColor(b.cls, classes).tagBg}
                  isSelected={isSel}
                  isHidden={isHidden}
                  isLocked={isLocked}
                  actionsDisabled={lockedByOther || isLocked}
                  lockTitle="锁定区域（禁止编辑/擦除/删除）"
                  onSelect={onSelectRow}
                  onToggleHidden={onToggleHidden}
                  onToggleLocked={onToggleLocked}
                  onOpenPicker={onOpenShapePicker}
                  onDuplicate={onDuplicate}
                  onDelete={onDelete}
                />
              );
            })}
          </>
        ) : (
          draft.boxes.map((b, i) => {
            const target: ShapeTarget = { kind: 'box', idx: i };
            const key = `box:${i}`;
            const isHidden = hiddenKeys.has(key);
            const isLocked = lockedKeys.has(key);
            const isSel = selectedTarget?.kind === 'box' && selectedTarget.idx === i;
            const label = clsLabelOf(b.cls);
            const title = `#${i + 1} ${label}${b.conf !== undefined ? ` ${(b.conf * 100).toFixed(0)}%` : ''}`;
            return (
              <AnnotationRow
                key={key}
                rowKey={key}
                target={target}
                shapeNoun="目标框"
                ariaLabel={`目标框 ${i + 1}，${label}${isLocked ? '，已锁定' : ''}${isHidden ? '，已隐藏' : ''}`}
                title={title}
                colorTagBg={getClassColor(b.cls, classes).tagBg}
                isSelected={isSel}
                isHidden={isHidden}
                isLocked={isLocked}
                actionsDisabled={lockedByOther || isLocked}
                lockTitle="锁定区域（禁止编辑/移动/删除）"
                onSelect={onSelectRow}
                onToggleHidden={onToggleHidden}
                onToggleLocked={onToggleLocked}
                onOpenPicker={onOpenShapePicker}
                onDuplicate={onDuplicate}
                onDelete={onDelete}
              />
            );
          })
        )}
      </div>
    </div>
  );
}
