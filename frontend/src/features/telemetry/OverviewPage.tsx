import { useMemo } from 'react';
import { fmtNum, fmtPct } from '../../api/client';
import type { DashboardData } from '../../api/types';
import { Chart } from '../../components/Chart';
import { DataTable } from '../../components/DataTable';

export function OverviewPage({ data }: { data: DashboardData }) {
  const ov = data.overview;

  const trendOption = useMemo(
    () => ({
      tooltip: { trigger: 'axis' as const },
      grid: { left: 16, right: 16, top: 24, bottom: 24, containLabel: true },
      xAxis: {
        type: 'category' as const,
        data: data.daily_trend.map((d) => d.date.slice(5)),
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
          barMaxWidth: 20,
          itemStyle: { color: '#E8E8ED', borderRadius: [4, 4, 0, 0] },
          data: data.daily_trend.map((d) => d.effective_runs),
        },
        {
          name: '成功率',
          type: 'line' as const,
          yAxisIndex: 1,
          smooth: true,
          symbolSize: 6,
          lineStyle: { width: 2, color: '#0071E3' },
          itemStyle: { color: '#0071E3' },
          data: data.daily_trend.map((d) =>
            d.effective_success_rate !== null ? Number((d.effective_success_rate * 100).toFixed(1)) : null,
          ),
        },
      ],
    }),
    [data.daily_trend],
  );

  return (
    <div className="space-y-16">
      <section>
        <h1 className="mp-page-title mb-8">健康总览</h1>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-8">
          <div className="bg-[var(--surface)] rounded-[16px] p-6">
            <div className="text-[14px] text-[var(--ink-muted)] mb-2">有效成功率</div>
            <div className="text-[32px] font-bold tracking-tight text-[#0071E3] num">
              {fmtPct(ov.effective_success_rate)}
            </div>
          </div>
          <div className="bg-[var(--surface)] rounded-[16px] p-6">
            <div className="text-[14px] text-[var(--ink-muted)] mb-2">有效运行</div>
            <div className="text-[32px] font-bold tracking-tight text-[#181818] num">
              {fmtNum(ov.effective_runs)}
            </div>
          </div>
          <div className="bg-[var(--surface)] rounded-[16px] p-6">
            <div className="text-[14px] text-[var(--ink-muted)] mb-2">活跃客户端</div>
            <div className="text-[32px] font-bold tracking-tight text-[#181818] num">
              {fmtNum(ov.unique_clients)}
            </div>
          </div>
          <div className="bg-[var(--surface)] rounded-[16px] p-6">
            <div className="text-[14px] text-[var(--ink-muted)] mb-2">异常率</div>
            <div className="text-[32px] font-bold tracking-tight text-[#181818] num">
              {fmtPct(ov.exception_rate)}
            </div>
          </div>
        </div>
      </section>

      <section>
        <h2 className="mp-title mb-6">每日趋势</h2>
        <Chart option={trendOption} height={300} />
      </section>

      {data.health_alerts.length > 0 && (
        <section>
          <h2 className="mp-title mb-6">告警</h2>
          <div className="space-y-3">
            {data.health_alerts.map((a, i) => (
              <div
                key={`${a.action}-${i}`}
                className="flex items-center justify-between gap-4 py-4 border-b border-[var(--line)]"
              >
                <span className="text-[16px] font-medium text-[#181818]">{a.label}</span>
                <span className="text-[14px] text-[var(--ink-muted)] text-right">{a.message}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="mp-title mb-6">已发布版本</h2>
        <DataTable
          caption="已发布版本"
          rows={data.versions}
          rowKey={(v) => v.version}
          columns={[
            { key: 'version', label: '版本', render: (v) => <span className="font-medium mono">v{v.version}</span> },
            { key: 'clients', label: '客户端', align: 'right', render: (v) => <span className="num">{fmtNum(v.unique_clients)}</span> },
            { key: 'runs', label: '有效运行', align: 'right', render: (v) => <span className="num">{fmtNum(v.effective_runs)}</span> },
            {
              key: 'rate',
              label: '成功率',
              align: 'right',
              render: (v) => <span className="num font-semibold text-[#0071E3]">{fmtPct(v.effective_success_rate)}</span>,
            },
            { key: 'share', label: '占比', align: 'right', render: (v) => <span className="num text-[var(--ink-muted)]">{fmtPct(v.share)}</span> },
          ]}
        />
      </section>
    </div>
  );
}
