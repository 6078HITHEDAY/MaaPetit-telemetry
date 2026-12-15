import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { fmtDur, fmtNum, fmtPct } from '../../api/client';
import type { DashboardData, FeatureRow } from '../../api/types';
import { DataTable } from '../../components/DataTable';
import { AppIcon } from '../../components/Icon';
import { ActionInspectorDrawer } from './components/ActionInspectorDrawer';
import { DynamicPanelView } from './components/DynamicPanelView';
import { TelemetrySubNav } from './components/TelemetrySubNav';
import { VersionMatrix } from './components/VersionMatrix';

const STATUS_META: Record<string, { label: string; dot: string }> = {
  healthy: { label: '健康', dot: 'bg-[var(--ok)]' },
  watch: { label: '观察', dot: 'bg-[var(--warn)]' },
  degraded: { label: '退化', dot: 'bg-[var(--danger)]' },
  low_sample: { label: '低样本', dot: 'bg-[#C7C7CC]' },
};

const STATUS_FILTERS = [
  { id: '', label: '全部状态' },
  { id: 'degraded', label: '退化' },
  { id: 'watch', label: '观察' },
  { id: 'healthy', label: '健康' },
];

export function FeaturesPage({
  data,
  releaseDiffAllowed,
}: {
  data: DashboardData;
  releaseDiffAllowed: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const [category, setCategory] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [query, setQuery] = useState('');
  const [selectedAction, setSelectedAction] = useState<string | null>(null);

  const requestedPanel = params.get('panel') || 'all';
  const activePanel = useMemo(
    () => data.panels.find((p) => p.id === requestedPanel) || null,
    [data.panels, requestedPanel],
  );
  const activeTabId = activePanel ? activePanel.id : 'all';

  const categories = useMemo(
    () => Array.from(new Set(data.features.map((f) => f.category).filter(Boolean))),
    [data.features],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.features.filter((f) => {
      if (category && f.category !== category) return false;
      if (statusFilter && f.status !== statusFilter) return false;
      if (q && !f.label.toLowerCase().includes(q) && !f.action.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [data.features, category, statusFilter, query]);

  const selectedFeature: FeatureRow | null = useMemo(
    () => data.features.find((f) => f.action === selectedAction) || null,
    [data.features, selectedAction],
  );
  const selectedDetail = selectedAction ? data.action_details?.[selectedAction] : undefined;

  const selectPanelTab = (id: string) => {
    if (id === 'all') {
      setParams({});
    } else {
      setParams({ panel: id });
    }
  };

  return (
    <div className="space-y-12">
      <TelemetrySubNav title="功能与专题" releaseDiffAllowed={releaseDiffAllowed} />

      {data.panels.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="mp-seg overflow-x-auto no-scrollbar max-w-full">
            <button
              type="button"
              className={activeTabId === 'all' ? 'active' : ''}
              onClick={() => selectPanelTab('all')}
            >
              全部功能
            </button>
            {data.panels.map((p) => (
              <button
                key={p.id}
                type="button"
                className={activeTabId === p.id ? 'active' : ''}
                onClick={() => selectPanelTab(p.id)}
              >
                {p.title}
              </button>
            ))}
          </div>
        </div>
      )}

      {activePanel ? (
        <DynamicPanelView panel={activePanel} />
      ) : (
        <div className="space-y-12">
          <section className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="relative">
                <span className="pointer-events-none absolute left-2.5 top-1.5 text-[var(--ink-muted)]">
                  <AppIcon name="search" />
                </span>
                <input
                  type="text"
                  className="mp-input pl-9 w-56"
                  placeholder="搜索功能名或 action"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <div className="mp-seg overflow-x-auto no-scrollbar max-w-full">
                  {STATUS_FILTERS.map((sf) => (
                    <button
                      key={sf.id || 'all'}
                      type="button"
                      className={statusFilter === sf.id ? 'active' : ''}
                      onClick={() => setStatusFilter(sf.id)}
                    >
                      {sf.label}
                    </button>
                  ))}
                </div>

                {categories.length > 0 && (
                  <div className="mp-seg overflow-x-auto no-scrollbar max-w-full">
                    <button
                      type="button"
                      className={category === '' ? 'active' : ''}
                      onClick={() => setCategory('')}
                    >
                      全部分类
                    </button>
                    {categories.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={category === c ? 'active' : ''}
                        onClick={() => setCategory(c)}
                      >
                        {c}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <DataTable
              caption="功能健康"
              rows={filtered}
              rowKey={(f) => f.action}
              onRowClick={(f) => setSelectedAction(f.action)}
              columns={[
                {
                  key: 'label',
                  label: '功能',
                  render: (f) => (
                    <div>
                      <div className="font-medium text-[#181818]">{f.label}</div>
                      <div className="text-[12px] mono text-[var(--ink-muted)]">{f.action}</div>
                    </div>
                  ),
                },
                {
                  key: 'category',
                  label: '分类',
                  render: (f) => <span className="text-[var(--ink-muted)]">{f.category}</span>,
                },
                {
                  key: 'status',
                  label: '状态',
                  render: (f) => {
                    const st = STATUS_META[f.status] || STATUS_META.low_sample;
                    return (
                      <span className="inline-flex items-center gap-2 text-[13px]">
                        <span className={`w-2 h-2 rounded-full ${st.dot}`} />
                        <span>{st.label}</span>
                      </span>
                    );
                  },
                },
                {
                  key: 'runs',
                  label: '有效运行',
                  align: 'right',
                  render: (f) => <span className="num">{fmtNum(f.effective_runs)}</span>,
                },
                {
                  key: 'rate',
                  label: '成功率',
                  align: 'right',
                  render: (f) => (
                    <span className="num font-semibold text-[#0071E3]">
                      {fmtPct(f.effective_success_rate)}
                    </span>
                  ),
                },
                {
                  key: 'exc',
                  label: '异常率',
                  align: 'right',
                  render: (f) => (
                    <span className="num text-[var(--ink-muted)]">
                      {fmtPct(f.exception_rate)}
                    </span>
                  ),
                },
                {
                  key: 'stopped',
                  label: '手动停止',
                  align: 'right',
                  render: (f) => (
                    <span className="num text-[var(--ink-muted)]">
                      {fmtPct(f.stopped_rate)}
                    </span>
                  ),
                },
                {
                  key: 'dur',
                  label: '耗时 p50',
                  align: 'right',
                  render: (f) => (
                    <span className="num text-[var(--ink-muted)]">
                      {fmtDur(f.duration_p50_s)}
                    </span>
                  ),
                },
              ]}
            />
          </section>

          {data.version_matrix.versions.length > 0 && (
            <section className="space-y-4">
              <h2 className="mp-title">版本回归矩阵</h2>
              <VersionMatrix matrix={data.version_matrix} onSelectAction={setSelectedAction} />
            </section>
          )}
        </div>
      )}

      <ActionInspectorDrawer
        feature={selectedFeature}
        detail={selectedDetail}
        onClose={() => setSelectedAction(null)}
      />
    </div>
  );
}
