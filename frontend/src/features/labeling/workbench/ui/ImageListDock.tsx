import type { DatasetItem } from '../../../../api/types';
import { AppIcon } from '../../../../components/Icon';
import { Select } from '../../../../components/Select';
import { getItemLeaseState, getStatusMeta } from '../../labelHelpers';
import type { ListScope } from '../types';
import { PAGE_SIZE } from '../workbenchUtils';

const SCOPE_TABS: Array<{ value: ListScope; label: string; title: string }> = [
  { value: 'all', label: '全部', title: '显示当前状态下的全部样本' },
  { value: 'available', label: '仅空闲', title: '隐藏已被他人锁定的样本，避免撞车' },
  { value: 'mine', label: '我标过的', title: '只看我标注过的样本（按最近标注在前排序）' },
];

export function ImageListDock({
  items,
  selectedId,
  pageOffset,
  currentIdx,
  totalMatched,
  statusFilter,
  listScope,
  meLogin,
  clientSessionId,
  hasPrevPage,
  hasNextPage,
  fileBtnRefs,
  onStatusFilterChange,
  onListScopeChange,
  onSelectItem,
  onChangePage,
}: {
  items: DatasetItem[];
  selectedId: number | null;
  pageOffset: number;
  currentIdx: number;
  totalMatched: number;
  statusFilter: string;
  listScope: ListScope;
  meLogin: string;
  clientSessionId: string;
  hasPrevPage: boolean;
  hasNextPage: boolean;
  fileBtnRefs: { current: Record<number, HTMLButtonElement | null> };
  onStatusFilterChange: (next: string) => void;
  onListScopeChange: (next: ListScope) => void;
  onSelectItem: (itemId: number) => void;
  onChangePage: (nextOffset: number, select: 'first' | 'last') => void;
}) {
  return (
    <div className="h-[46%] min-h-[230px] flex flex-col">
      <div className="p-2.5 border-b border-[var(--border)] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-[var(--text)] shrink-0">
            图片列表 (
            {items.length > 0 && currentIdx >= 0
              ? `${pageOffset + currentIdx + 1}/${totalMatched || items.length}`
              : totalMatched || items.length}
            )
          </span>
          <Select
            className="h-8 text-[12px] min-w-[108px]"
            value={statusFilter}
            onChange={onStatusFilterChange}
            ariaLabel="按状态筛选图片"
            options={[
              { value: '', label: '全部状态' },
              { value: 'pending', label: '未标注' },
              { value: 'annotating', label: '标注中' },
              { value: 'ai_draft', label: 'AI 预标注' },
              { value: 'in_review', label: '待审核' },
              { value: 'approved', label: '已通过' },
              { value: 'rejected', label: '需修改' },
            ]}
          />
        </div>
        <div className="grid grid-cols-3 gap-1 p-0.5 rounded-[8px] bg-[var(--surface)]" role="tablist" aria-label="列表范围筛选">
          {SCOPE_TABS.map((tab) => {
            const active = listScope === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                title={tab.title}
                onClick={() => onListScopeChange(tab.value)}
                className={`h-6 rounded-[6px] text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[var(--bg-deep)] text-[var(--text)] shadow-xs'
                    : 'text-[var(--text-2)] hover:text-[var(--text)]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {items.length === 0 && (
          <div className="px-3 py-6 text-center text-[12px] text-[var(--text-3)]">
            {listScope === 'mine'
              ? '当前筛选下还没有你标注过的样本'
              : listScope === 'available'
                ? '当前筛选下暂无空闲未锁定样本'
                : '当前筛选下暂无样本'}
          </div>
        )}
        {items.map((it, idx) => {
          const active = it.id === selectedId;
          const sm = getStatusMeta(it.status);
          const lease = getItemLeaseState(it, meLogin, clientSessionId);
          return (
            <button
              key={it.id}
              ref={(el) => {
                fileBtnRefs.current[it.id] = el;
              }}
              type="button"
              onClick={() => onSelectItem(it.id)}
              className={`w-full text-left px-2.5 py-2 rounded-[8px] text-[13px] flex items-center justify-between gap-2 cursor-pointer ${
                active
                  ? 'bg-[var(--surface)] font-medium text-[var(--text)]'
                  : 'text-[var(--text-2)] hover:bg-[var(--surface)]'
              }`}
            >
              <span className="truncate">
                <span className="num text-[11px] opacity-60 mr-1.5">{idx + 1}.</span>
                {it.name}
              </span>
              <span className="inline-flex items-center gap-1 shrink-0">
                {(lease.otherUser || lease.otherTab) && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-[6px] text-[10px] font-medium bg-[var(--warn-soft)] text-[var(--warn)]">
                    <AppIcon name="lock" className="w-3 h-3" color="var(--warning)" />
                    <span>{lease.otherTab ? '他页' : `@${lease.owner}`}</span>
                  </span>
                )}
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[6px] text-[11px] font-medium"
                  style={{ background: sm.bg, color: sm.text }}
                >
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: sm.dot }} />
                  {sm.label}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      {(hasPrevPage || hasNextPage) && (
        <div className="px-3 py-2 border-t border-[var(--border)] flex items-center justify-between gap-2 text-[12px] text-[var(--text-2)]">
          <button
            type="button"
            className="mp-btn h-7 px-2.5 text-[12px]"
            disabled={!hasPrevPage}
            onClick={() => onChangePage(Math.max(0, pageOffset - PAGE_SIZE), 'last')}
          >
            上一页
          </button>
          <span className="mono num shrink-0">
            {totalMatched > 0
              ? `${Math.floor(pageOffset / PAGE_SIZE) + 1} / ${Math.max(1, Math.ceil(totalMatched / PAGE_SIZE))}`
              : '1 / 1'}
          </span>
          <button
            type="button"
            className="mp-btn h-7 px-2.5 text-[12px]"
            disabled={!hasNextPage}
            onClick={() => onChangePage(pageOffset + PAGE_SIZE, 'first')}
          >
            下一页
          </button>
        </div>
      )}
    </div>
  );
}
