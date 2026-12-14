import { useMemo, useState } from 'react';
import { fmtNum, fmtPct } from '../../api/client';
import type { DashboardData } from '../../api/types';
import { Chart } from '../../components/Chart';
import { DataTable } from '../../components/DataTable';
import { SlideOver } from '../../components/SlideOver';

export function FeaturesPage({ data }: { data: DashboardData }) {
  const [category, setCategory] = useState('');
  const [selectedAction, setSelectedAction] = useState<string | null>(null);

  const categories = useMemo(
    () => Array.from(new Set(data.features.map((f) => f.category).filter(Boolean))),
    [data.features],
  );

  const filtered = useMemo(
    () => (category ? data.features.filter((f) => f.category === category) : data.features),
    [data.features, category],
  );

  const selectedFeature = data.features.find((f) => f.action === selectedAction);
  const selectedDetail = selectedAction ? data.action_details?.[selectedAction] : undefined;

  return (
    <div className="space-y-16">
      <section>
        <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
          <h1 className="mp-page-title">功能健康</h1>
          <div className="mp-seg">
            <button type="button" className={category === '' ? 'active' : ''} onClick={() => setCategory('')}>
              全部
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
              render: (f) => <span className="font-medium text-[#181818]">{f.label}</span>,
            },
            {
              key: 'category',
              label: '分类',
              render: (f) => <span className="text-[var(--ink-muted)]">{f.category}</span>,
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
              render: (f) => <span className="num font-semibold text-[#0071E3]">{fmtPct(f.effective_success_rate)}</span>,
            },
            {
              key: 'exc',
              label: '异常率',
              align: 'right',
              render: (f) => <span className="num text-[var(--ink-muted)]">{fmtPct(f.exception_rate)}</span>,
            },
            {
              key: 'dur',
              label: '耗时 p50',
              align: 'right',
              render: (f) => (
                <span className="num text-[var(--ink-muted)]">
                  {f.duration_p50_s !== null ? `${f.duration_p50_s}s` : '—'}
                </span>
              ),
            },
          ]}
        />
      </section>

      {data.panels.map((panel) => (
        <section key={panel.id} className="space-y-8">
          <h2 className="mp-title">{panel.title}</h2>
          {panel.widgets.map((w, idx) => {
            if (w.type === 'kpi_row' && Array.isArray(w.items)) {
              return (
                <div key={idx} className="grid grid-cols-2 lg:grid-cols-4 gap-8">
                  {w.items.map((it: any, k: number) => (
                    <div key={k} className="bg-[var(--surface)] rounded-[16px] p-6">
                      <div className="text-[14px] text-[var(--ink-muted)] mb-2">{it.label}</div>
                      <div className="text-[24px] font-semibold text-[#181818] num">{it.value}</div>
                    </div>
                  ))}
                </div>
              );
            }
            if (w.type === 'comparison_cards' && Array.isArray(w.cards)) {
              return (
                <div key={idx} className="grid grid-cols-1 md:grid-cols-2 gap-8">
                  {w.cards.map((c: any, k: number) => (
                    <div key={k} className="bg-[var(--surface)] rounded-[16px] p-6 space-y-4">
                      <div className="text-[16px] font-semibold text-[#181818]">{c.title}</div>
                      <div className="grid grid-cols-3 gap-4">
                        {(c.metrics || []).map((m: any, j: number) => (
                          <div key={j}>
                            <div className="text-[14px] text-[var(--ink-muted)]">{m.label}</div>
                            <div className={`text-[18px] font-semibold num ${m.highlight ? 'text-[#0071E3]' : 'text-[#181818]'}`}>
                              {m.value}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              );
            }
            if (w.type === 'chart' && Array.isArray(w.x)) {
              return (
                <div key={idx}>
                  <div className="text-[16px] font-medium mb-4">{w.title}</div>
                  <Chart
                    height={260}
                    option={{
                      tooltip: { trigger: 'axis' },
                      grid: { left: 16, right: 16, top: 24, bottom: 24, containLabel: true },
                      xAxis: { type: 'category', data: w.x },
                      yAxis: { type: 'value', splitLine: { lineStyle: { color: '#F5F5F7' } } },
                      series: (w.series || []).map((s: any) => ({
                        name: s.name,
                        type: w.chart_type === 'grouped_bar' ? 'bar' : 'line',
                        smooth: true,
                        data: s.data,
                      })),
                    }}
                  />
                </div>
              );
            }
            if (w.type === 'table' && Array.isArray(w.columns)) {
              return (
                <div key={idx}>
                  <div className="text-[16px] font-medium mb-4">{w.title}</div>
                  <DataTable
                    caption={w.title}
                    rows={w.rows || []}
                    rowKey={(_, i) => i}
                    columns={w.columns.map((c: any) => ({
                      key: c.key,
                      label: c.label,
                      align: c.align,
                      render: (r: any) => <span className="num">{r[c.key]}</span>,
                    }))}
                  />
                </div>
              );
            }
            return null;
          })}
        </section>
      ))}

      <SlideOver
        open={Boolean(selectedAction)}
        onClose={() => setSelectedAction(null)}
        title={selectedFeature?.label || selectedAction || ''}
      >
        {selectedFeature && (
          <div className="grid grid-cols-2 gap-6">
            <div className="bg-[var(--surface)] rounded-[12px] p-4">
              <div className="text-[14px] text-[var(--ink-muted)]">有效成功率</div>
              <div className="text-[24px] font-bold text-[#0071E3] num">
                {fmtPct(selectedFeature.effective_success_rate)}
              </div>
            </div>
            <div className="bg-[var(--surface)] rounded-[12px] p-4">
              <div className="text-[14px] text-[var(--ink-muted)]">有效运行</div>
              <div className="text-[24px] font-bold text-[#181818] num">
                {fmtNum(selectedFeature.effective_runs)}
              </div>
            </div>
          </div>
        )}

        {selectedDetail?.numeric && selectedDetail.numeric.length > 0 && (
          <div>
            <h2 className="mp-title mb-4">数值指标</h2>
            <DataTable
              caption="数值指标"
              rows={selectedDetail.numeric}
              rowKey={(n) => n.key}
              columns={[
                { key: 'label', label: '指标', render: (n) => n.label },
                { key: 'p50', label: 'p50', align: 'right', render: (n) => <span className="num">{n.p50 ?? '—'}</span> },
                { key: 'avg', label: '均值', align: 'right', render: (n) => <span className="num">{n.avg}</span> },
                { key: 'sum', label: '总计', align: 'right', render: (n) => <span className="num">{n.sum}</span> },
              ]}
            />
          </div>
        )}

        {selectedDetail?.categorical && selectedDetail.categorical.length > 0 && (
          <div className="space-y-6">
            <h2 className="mp-title">维度拆解</h2>
            {selectedDetail.categorical.map((c) => (
              <div key={c.key}>
                <div className="text-[14px] font-medium text-[var(--ink-muted)] mb-2">{c.label}</div>
                <DataTable
                  caption={c.label}
                  rows={c.values}
                  rowKey={(v) => v.value}
                  columns={[
                    { key: 'label', label: '值', render: (v) => v.label },
                    { key: 'total', label: '次数', align: 'right', render: (v) => <span className="num">{v.total}</span> },
                    { key: 'rate', label: '成功率', align: 'right', render: (v) => <span className="num text-[#0071E3]">{fmtPct(v.success_rate)}</span> },
                  ]}
                />
              </div>
            ))}
          </div>
        )}
      </SlideOver>
    </div>
  );
}
