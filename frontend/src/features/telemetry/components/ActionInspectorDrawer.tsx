import { useMemo } from 'react';
import { fmtDur, fmtNum, fmtPct } from '../../../api/client';
import type { DashboardData, FeatureRow } from '../../../api/types';
import { Chart } from '../../../components/Chart';
import { DataTable } from '../../../components/DataTable';
import { SlideOver } from '../../../components/SlideOver';

export function ActionInspectorDrawer({
  feature,
  detail,
  onClose,
}: {
  feature: FeatureRow | null;
  detail?: NonNullable<DashboardData['action_details']>[string];
  onClose: () => void;
}) {
  const dailySeries = useMemo(() => feature?.daily_series || [], [feature]);
  const hasDailyData = useMemo(
    () => dailySeries.some((d) => d.effective_runs > 0 || d.stopped > 0),
    [dailySeries],
  );

  const dailyOption = useMemo(
    () => ({
      tooltip: { trigger: 'axis' as const },
      legend: { top: 0, right: 0, textStyle: { color: '#6A6A6A', fontSize: 12 } },
      grid: { left: 12, right: 12, top: 32, bottom: 20, containLabel: true },
      xAxis: {
        type: 'category' as const,
        data: dailySeries.map((d) => d.date.slice(5)),
        axisLine: { lineStyle: { color: '#E8E8ED' } },
        axisTick: { show: false },
      },
      yAxis: [
        {
          type: 'value' as const,
          splitLine: { lineStyle: { color: '#F5F5F7' } },
          axisLabel: { color: '#6A6A6A' },
        },
        {
          type: 'value' as const,
          min: 0,
          max: 100,
          splitLine: { show: false },
          axisLabel: { formatter: '{value}%', color: '#6A6A6A' },
        },
      ],
      series: [
        {
          name: '有效运行',
          type: 'bar' as const,
          barMaxWidth: 16,
          itemStyle: { color: '#E8E8ED', borderRadius: [4, 4, 0, 0] },
          data: dailySeries.map((d) => d.effective_runs),
        },
        {
          name: '成功率',
          type: 'line' as const,
          yAxisIndex: 1,
          smooth: true,
          connectNulls: true,
          symbolSize: 5,
          lineStyle: { width: 2, color: '#0071E3' },
          itemStyle: { color: '#0071E3' },
          data: dailySeries.map((d) =>
            d.rate !== null ? Number((d.rate * 100).toFixed(1)) : null,
          ),
        },
      ],
    }),
    [dailySeries],
  );

  const byVersion = feature?.by_version || [];

  return (
    <SlideOver
      open={Boolean(feature)}
      onClose={onClose}
      title={feature?.label || feature?.action || ''}
    >
      {feature && (
        <>
          <div className="flex items-center justify-between gap-4 text-[13px] text-[var(--ink-muted)]">
            <span className="mono truncate">{feature.action}</span>
            <span className="shrink-0">{feature.category}</span>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="bg-[var(--surface)] rounded-[12px] p-4">
              <div className="text-[13px] text-[var(--ink-muted)]">有效成功率</div>
              <div className="text-[24px] font-bold text-[#0071E3] num">
                {fmtPct(feature.effective_success_rate)}
              </div>
            </div>
            <div className="bg-[var(--surface)] rounded-[12px] p-4">
              <div className="text-[13px] text-[var(--ink-muted)]">有效运行</div>
              <div className="text-[24px] font-bold text-[#181818] num">
                {fmtNum(feature.effective_runs)}
              </div>
            </div>
            <div className="bg-[var(--surface)] rounded-[12px] p-4">
              <div className="text-[13px] text-[var(--ink-muted)]">异常率</div>
              <div className="text-[24px] font-bold text-[#181818] num">
                {fmtPct(feature.exception_rate)}
              </div>
            </div>
            <div className="bg-[var(--surface)] rounded-[12px] p-4">
              <div className="text-[13px] text-[var(--ink-muted)]">耗时 p50</div>
              <div className="text-[24px] font-bold text-[#181818] num">
                {fmtDur(feature.duration_p50_s)}
              </div>
            </div>
          </div>

          {hasDailyData && (
            <div className="space-y-3">
              <h2 className="mp-title">每日趋势</h2>
              <Chart height={200} option={dailyOption} />
            </div>
          )}

          {byVersion.length > 0 && (
            <div className="space-y-3">
              <h2 className="mp-title">分版本表现</h2>
              <DataTable
                caption="分版本表现"
                rows={byVersion}
                rowKey={(v) => v.version}
                columns={[
                  {
                    key: 'version',
                    label: '版本',
                    render: (v) => <span className="mono font-medium">v{v.version}</span>,
                  },
                  {
                    key: 'effective',
                    label: '有效样本',
                    align: 'right',
                    render: (v) => <span className="num">{fmtNum(v.effective_runs)}</span>,
                  },
                  {
                    key: 'rate',
                    label: '成功率',
                    align: 'right',
                    render: (v) => (
                      <span className="num font-semibold text-[#0071E3]">{fmtPct(v.rate)}</span>
                    ),
                  },
                  {
                    key: 'exception',
                    label: '异常',
                    align: 'right',
                    render: (v) => <span className="num">{fmtNum(v.exception)}</span>,
                  },
                  {
                    key: 'stopped',
                    label: '停止',
                    align: 'right',
                    render: (v) => (
                      <span className="num text-[var(--ink-muted)]">{fmtNum(v.stopped)}</span>
                    ),
                  },
                ]}
              />
            </div>
          )}

          {detail?.numeric && detail.numeric.length > 0 && (
            <div className="space-y-3">
              <h2 className="mp-title">数值指标</h2>
              <DataTable
                caption="数值指标"
                rows={detail.numeric}
                rowKey={(n) => n.key}
                columns={[
                  { key: 'label', label: '指标', render: (n) => n.label },
                  {
                    key: 'p50',
                    label: 'p50',
                    align: 'right',
                    render: (n) => <span className="num">{n.p50 ?? '—'}</span>,
                  },
                  {
                    key: 'avg',
                    label: '均值',
                    align: 'right',
                    render: (n) => <span className="num">{n.avg}</span>,
                  },
                  {
                    key: 'sum',
                    label: '总计',
                    align: 'right',
                    render: (n) => <span className="num">{fmtNum(n.sum)}</span>,
                  },
                  {
                    key: 'samples',
                    label: '样本',
                    align: 'right',
                    render: (n) => (
                      <span className="num text-[var(--ink-muted)]">{fmtNum(n.samples)}</span>
                    ),
                  },
                ]}
              />
            </div>
          )}

          {detail?.categorical && detail.categorical.length > 0 && (
            <div className="space-y-6">
              <h2 className="mp-title">维度拆解</h2>
              {detail.categorical.map((c) => (
                <div key={c.key} className="space-y-2">
                  <div className="text-[14px] font-medium text-[var(--ink-muted)]">
                    {c.label}
                  </div>
                  <DataTable
                    caption={c.label}
                    rows={c.values}
                    rowKey={(v) => v.value}
                    columns={[
                      { key: 'label', label: '值', render: (v) => v.label },
                      {
                        key: 'total',
                        label: '次数',
                        align: 'right',
                        render: (v) => <span className="num">{fmtNum(v.total)}</span>,
                      },
                      {
                        key: 'rate',
                        label: '成功率',
                        align: 'right',
                        render: (v) => (
                          <span className="num text-[#0071E3]">{fmtPct(v.success_rate)}</span>
                        ),
                      },
                    ]}
                  />
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </SlideOver>
  );
}
