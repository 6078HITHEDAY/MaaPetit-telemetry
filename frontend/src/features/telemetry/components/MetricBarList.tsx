import { fmtNum } from '../../../api/client';

export interface MetricBarItem {
  label: string;
  value: number;
  display?: string;
  accent?: boolean;
}

export function MetricBarList({
  title,
  items,
  maxValue,
  valueSuffix = '',
  emptyText = '暂无数据',
}: {
  title?: string;
  items: MetricBarItem[];
  maxValue?: number;
  valueSuffix?: string;
  emptyText?: string;
}) {
  const computedMax =
    maxValue && maxValue > 0
      ? maxValue
      : Math.max(1, ...items.map((it) => (Number.isFinite(it.value) ? it.value : 0)));

  return (
    <div className="space-y-4">
      {title && <h2 className="mp-title">{title}</h2>}
      {items.length === 0 ? (
        <div className="py-8 text-[14px] text-[var(--ink-muted)]">{emptyText}</div>
      ) : (
        <div className="space-y-3">
          {items.map((it, idx) => {
            const pct = Math.max(2, Math.min(100, (it.value / computedMax) * 100));
            const useAccent = it.accent !== undefined ? it.accent : idx === 0;
            return (
              <div key={`${it.label}-${idx}`} className="space-y-1.5">
                <div className="flex items-center justify-between gap-4 text-[14px]">
                  <span className="text-[#181818] font-medium truncate">{it.label}</span>
                  <span className="text-[var(--ink-muted)] num shrink-0">
                    {it.display ?? `${fmtNum(it.value)}${valueSuffix}`}
                  </span>
                </div>
                <div className="h-2 w-full rounded-[4px] bg-[var(--surface)] overflow-hidden">
                  <div
                    className={`h-full rounded-[4px] ${useAccent ? 'bg-[#0071E3]' : 'bg-[#8E8E93]'}`}
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
