import type { KeyboardEvent, MouseEvent } from 'react';
import { AppIcon } from '../../../../../components/Icon';
import type { ShapeTarget } from '../../types';

const INTERACTIVE_SELECTOR =
  'button, input, select, textarea, a, [role="button"], [contenteditable="true"]';

/** True when a pointer event landed on a nested interactive control (not the row body). */
function isAnnotationRowInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(INTERACTIVE_SELECTOR));
}

export interface AnnotationRowProps {
  target: ShapeTarget;
  shapeNoun: '多边形' | '画笔区域' | '目标框';
  rowKey: string;
  ariaLabel: string;
  title: string;
  titleAttr?: string;
  subtitle?: string;
  subtitleTitle?: string;
  subtitleIcon?: 'shapes' | 'brush';
  colorTagBg: string;
  isSelected: boolean;
  isHidden: boolean;
  isLocked: boolean;
  actionsDisabled: boolean;
  lockTitle: string;
  onSelect: (target: ShapeTarget) => void;
  onToggleHidden: (key: string) => void;
  onToggleLocked: (key: string) => void;
  onOpenPicker: (
    target: ShapeTarget,
    clientX: number,
    clientY: number,
    canEditActions: boolean,
  ) => void;
  onDuplicate: (target: ShapeTarget) => void;
  onDelete: (target: ShapeTarget) => void;
}

/** Shared row presentation for polygon/brush/box entries in the annotation list. */
export function AnnotationRow({
  target,
  shapeNoun,
  rowKey,
  ariaLabel,
  title,
  titleAttr,
  subtitle,
  subtitleTitle,
  subtitleIcon,
  colorTagBg,
  isSelected,
  isHidden,
  isLocked,
  actionsDisabled,
  lockTitle,
  onSelect,
  onToggleHidden,
  onToggleLocked,
  onOpenPicker,
  onDuplicate,
  onDelete,
}: AnnotationRowProps) {
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      // Keep row activation from bubbling to global canvas shortcuts (Space would otherwise also
      // approve/advance the current item).
      e.preventDefault();
      e.stopPropagation();
      onSelect(target);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      // Consume delete keys even when the row is locked/read-only so the global handler cannot
      // delete a different selected region behind the focused row.
      e.preventDefault();
      e.stopPropagation();
      if (!actionsDisabled) onDelete(target);
    }
  };

  const handleDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    if (actionsDisabled) return;
    if (isAnnotationRowInteractiveTarget(e.target)) return;
    // Existing rows open the picker for an existing shape with edit actions enabled.
    onOpenPicker(target, e.clientX, e.clientY, true);
  };

  const disabledTitle = isLocked ? '区域已锁定，请先解锁' : '只读模式，请先接管编辑权';

  return (
    <div
      role="option"
      aria-selected={isSelected}
      aria-label={ariaLabel}
      tabIndex={0}
      data-active={isSelected ? 'true' : undefined}
      onClick={() => onSelect(target)}
      onKeyDown={handleKeyDown}
      onDoubleClick={handleDoubleClick}
      className={`intent-host flex items-center justify-between gap-2 px-2.5 py-2 rounded-[8px] text-[13px] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--accent)] ${
        isSelected ? 'bg-[var(--accent-soft)] text-[var(--accent-text)]' : 'hover:bg-[var(--surface)]'
      } ${isHidden ? 'opacity-45' : ''}`}
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <button
          type="button"
          className="text-[var(--text-2)] hover:text-[var(--text)] cursor-pointer shrink-0"
          title={isHidden ? '显示' : '隐藏'}
          aria-label={isHidden ? `显示该${shapeNoun}` : `隐藏该${shapeNoun}`}
          aria-pressed={isHidden}
          onClick={(e) => {
            e.stopPropagation();
            onToggleHidden(rowKey);
          }}
        >
          <AppIcon name={isHidden ? 'eyeOff' : 'eye'} />
        </button>
        <button
          type="button"
          className={`shrink-0 cursor-pointer ${
            isLocked ? 'text-[var(--warning)]' : 'text-[var(--text-2)] hover:text-[var(--text)]'
          }`}
          title={isLocked ? '解锁区域' : lockTitle}
          aria-label={isLocked ? `解锁该${shapeNoun}` : `锁定该${shapeNoun}`}
          aria-pressed={isLocked}
          onClick={(e) => {
            e.stopPropagation();
            onToggleLocked(rowKey);
          }}
        >
          <AppIcon name={isLocked ? 'lock' : 'unlock'} />
        </button>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: colorTagBg }} />
            <span className="truncate font-medium" title={titleAttr}>
              {title}
            </span>
          </div>
          {subtitle && (
            <div
              className="mt-0.5 flex items-center gap-1 text-[11px] text-[var(--ink-muted)] min-w-0"
              title={subtitleTitle}
            >
              {subtitleIcon && <AppIcon name={subtitleIcon} className="!w-3 !h-3 shrink-0" />}
              <span className="truncate">{subtitle}</span>
            </div>
          )}
        </div>
      </div>

      <div className="intent-actions flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          disabled={actionsDisabled}
          className="p-1 text-[var(--text-2)] hover:text-[var(--text)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          title={actionsDisabled ? disabledTitle : '修改标签'}
          aria-label={`修改${shapeNoun}标签`}
          onClick={(e) => {
            e.stopPropagation();
            if (actionsDisabled) return;
            onOpenPicker(target, e.clientX, e.clientY, false);
          }}
        >
          <AppIcon name="pen" />
        </button>
        <button
          type="button"
          disabled={actionsDisabled}
          className="p-1 text-[var(--text-2)] hover:text-[var(--text)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          title={actionsDisabled ? disabledTitle : '复制'}
          aria-label={`复制${shapeNoun}`}
          onClick={(e) => {
            e.stopPropagation();
            if (actionsDisabled) return;
            onDuplicate(target);
          }}
        >
          <AppIcon name="copy" />
        </button>
        <button
          type="button"
          disabled={actionsDisabled}
          className="p-1 text-[var(--danger)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
          title={actionsDisabled ? disabledTitle : '删除'}
          aria-label={`删除${shapeNoun}`}
          onClick={(e) => {
            e.stopPropagation();
            if (actionsDisabled) return;
            onDelete(target);
          }}
        >
          <AppIcon name="trash" />
        </button>
      </div>
    </div>
  );
}
