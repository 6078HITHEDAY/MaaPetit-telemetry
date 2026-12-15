import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fmtDur, fmtNum, fmtPct } from '../../api/client';
import type { DashboardData, FeatureRow } from '../../api/types';
import { Chart } from '../../components/Chart';
import { DataTable } from '../../components/DataTable';
import { AppIcon } from '../../components/Icon';
import { ActionInspectorDrawer } from './components/ActionInspectorDrawer';
import { TelemetrySubNav } from './components/TelemetrySubNav';
import { VersionMatrix } from './components/VersionMatrix';

const STATUS_DOT: Record<string, string> = {
  healthy: 'bg-[var(--ok)]',
  watch: 'bg-[var(--warn)]',
  degraded: 'bg-[var(--danger)]',
  low_sample: 'bg-[#C7C7CC]',
};

const DONUT_PALETTE = ['#0071E3', '#181818', '#6A6A6A', '#AEAEB2', '#D1D1D6', '#E8E8ED'];

function panelHeadline(panelId: string, data: DashboardData): string {
  if (panelId === 'fishing') {
    const top = data.fishing?.by_mode?.[0];
    if (!top) return '—';
    const cph = top.catches_per_hour != null ? `${top.catches_per_hour} 条/h` : '—';
    return `${top.label || top.mode} · ${cph}`;
  }
  if (panelId === 'tree_chopping') {
    const ab = data.tree_chopping?.white_line_ab || [];
    const ai = ab.find((x) => x.detector === 'ai') || ab[0];
    if (!ai) return '—';
    return `${ai.label || ai.detector} · ${fmtPct(ai.effective_success_rate)}`;
  }
  if (panelId === 'subsystems') {
    const assistSess = Number(data.assist?.sessions || 0);
    const navCnt = Array.isArray(data.navigation)
      ? data.navigation.reduce((acc, n) => acc + Number(n.total || 0), 0)
      : 0;
    return `寻路 ${fmtNum(navCnt)} · 常驻 ${fmtNum(assistSess)}`;
  }
  return '查看详情';
}

export function OverviewPage({
  data,
  releaseDiffAllowed,
}: {
  data: DashboardData;
  releaseDiffAllowed: boolean;
}) {
  const navigate = useNavigate();
  const [selectedAction, setSelectedAction] = useState<string | null>(null);
  const [showAllAlerts, setShowAllAlerts] = useState(false);

  const ov = data.overview;

  const trendOption = useMemo(
    () => ({
      tooltip: { trigger: 'axis' as const },
      legend: { top: 0, right: 0, textStyle: { color: '#6A6A6A', fontSize: 12 } },
      grid: { left: 16, right: 16, top: 36, bottom: 24, containLabel: true },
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
          name: '事件量',
          type: 'bar' as const,
          barMaxWidth: 20,
          itemStyle: { color: '#E8E8ED', borderRadius: [4, 4, 0, 0] },
          data: data.daily_trend.map((d) => d.events),
        },
        {
          name: '活跃客户端',
          type: 'line' as const,
          smooth: true,
          symbolSize: 5,
          lineStyle: { width: 2, color: '#181818' },
          itemStyle: { color: '#181818' },
          data: data.daily_trend.map((d) => d.unique_clients),
        },
        {
          name: '有效成功率',
          type: 'line' as const,
          yAxisIndex: 1,
          smooth: true,
          connectNulls: true,
          symbolSize: 6,
          lineStyle: { width: 2.5, color: '#0071E3' },
          itemStyle: { color: '#0071E3' },
          data: data.daily_trend.map((d) =>
            d.effective_success_rate !== null
              ? Number((d.effective_success_rate * 100).toFixed(1))
              : null,
          ),
        },
      ],
    }),
    [data.daily_trend],
  );

  const topVersions = useMemo(
    () => [...data.versions].sort((a, b) => b.events - a.events),
    [data.versions],
  );

  const versionPieOption = useMemo(() => {
    const top5 = topVersions.slice(0, 5);
    const other = topVersions.slice(5).reduce((acc, v) => acc + v.events, 0);
    const items = top5.map((v) => ({ name: `v${v.version}`, value: v.events }));
    if (other > 0) items.push({ name: '其他', value: other });
    return {
      color: DONUT_PALETTE,
      tooltip: { trigger: 'item' as const, formatter: '{b}: {c} ({d}%)' },
      series: [
        {
          type: 'pie' as const,
          radius: ['52%', '78%'],
          center: ['50%', '50%'],
          label: { show: false },
          itemStyle: { borderColor: '#FFFFFF', borderWidth: 2 },
          data: items,
        },
      ],
    };
  }, [topVersions]);

  const outcomeTotal = ov.task_runs || 0;
  const outcomeSegments = [
    { key: 'completed', label: '完成', count: ov.completed, color: '#0071E3' },
    { key: 'failed', label: '失败', count: ov.failed, color: '#8E8E93' },
    { key: 'exception', label: '异常', count: ov.exception, color: '#181818' },
    { key: 'stopped', label: '停止', count: ov.stopped, color: '#D1D1D6' },
  ];

  const topFeatures = useMemo(() => data.features.slice(0, 8), [data.features]);
  const selectedFeature: FeatureRow | null = useMemo(
    () => data.features.find((f) => f.action === selectedAction) || null,
    [data.features, selectedAction],
  );
  const selectedDetail = selectedAction ? data.action_details?.[selectedAction] : undefined;

  const visibleAlerts = showAllAlerts ? data.health_alerts : data.health_alerts.slice(0, 4);

  return (
    <div className="space-y-12">
      <TelemetrySubNav title="遥测总览" releaseDiffAllowed={releaseDiffAllowed} />

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-6">
        <div className="bg-[var(--surface)] rounded-[16px] p-6">
          <div className="text-[14px] text-[var(--ink-muted)] mb-2">有效成功率</div>
          <div className="text-[32px] font-bold tracking-tight text-[#0071E3] num">
            {fmtPct(ov.effective_success_rate)}
          </div>
          <div className="mt-2 text-[12px] text-[var(--ink-muted)] num">
            完成 {fmtNum(ov.completed)} / 有效 {fmtNum(ov.effective_runs)}
          </div>
        </div>

        <div className="bg-[var(--surface)] rounded-[16px] p-6">
          <div className="text-[14px] text-[var(--ink-muted)] mb-2">活跃客户端</div>
          <div className="text-[32px] font-bold tracking-tight text-[#181818] num">
            {fmtNum(ov.unique_clients)}
          </div>
          <div className="mt-2 text-[12px] text-[var(--ink-muted)] num">
            {ov.date_range.length === 2
              ? `${ov.date_range[0].slice(5)} ~ ${ov.date_range[1].slice(5)}`
              : '—'}
          </div>
        </div>

        <div className="bg-[var(--surface)] rounded-[16px] p-6">
          <div className="text-[14px] text-[var(--ink-muted)] mb-2">遥测事件</div>
          <div className="text-[32px] font-bold tracking-tight text-[#181818] num">
            {fmtNum(ov.total_events)}
          </div>
          <div className="mt-2 text-[12px] text-[var(--ink-muted)] num">
            任务 {fmtNum(ov.task_runs)} · 有效 {fmtNum(ov.effective_runs)}
            {ov.filtered_unreleased_events > 0
              ? ` · 过滤 ${fmtNum(ov.filtered_unreleased_events)}`
              : ''}
          </div>
        </div>

        <div className="bg-[var(--surface)] rounded-[16px] p-6">
          <div className="text-[14px] text-[var(--ink-muted)] mb-2">异常率</div>
          <div
            className={`text-[32px] font-bold tracking-tight num ${
              (ov.exception_rate ?? 0) >= 0.05 ? 'text-[var(--danger)]' : 'text-[#181818]'
            }`}
          >
            {fmtPct(ov.exception_rate)}
          </div>
          <div className="mt-2 text-[12px] text-[var(--ink-muted)] num">
            异常 {fmtNum(ov.exception)} · 失败 {fmtNum(ov.failed)} · 停止 {fmtNum(ov.stopped)}
          </div>
        </div>
      </section>

      {data.health_alerts.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <h2 className="mp-title">健康告警</h2>
              <span className="px-2.5 py-0.5 rounded-[8px] bg-[var(--surface)] text-[12px] font-medium text-[var(--ink-muted)] num">
                {data.health_alerts.length}
              </span>
            </div>
            {data.health_alerts.length > 4 && (
              <button
                type="button"
                className="mp-btn mp-btn-ghost h-8 px-3"
                onClick={() => setShowAllAlerts((v) => !v)}
              >
                {showAllAlerts ? '收起' : `展开全部 ${data.health_alerts.length}`}
              </button>
            )}
          </div>

          <div className="space-y-2">
            {visibleAlerts.map((a, i) => (
              <button
                key={`${a.action}-${i}`}
                type="button"
                onClick={() => setSelectedAction(a.action)}
                className="intent-host w-full flex items-center justify-between gap-4 px-4 py-3 rounded-[12px] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-left cursor-pointer transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      a.severity === 'critical' ? 'bg-[var(--danger)]' : 'bg-[var(--warn)]'
                    }`}
                  />
                  <span className="text-[14px] font-semibold text-[#181818] shrink-0">
                    {a.label}
                  </span>
                  <span className="text-[14px] text-[var(--ink-muted)] truncate">
                    {a.message}
                  </span>
                </div>
                <span className="intent-actions flex items-center gap-1 text-[13px] text-[#0071E3] shrink-0">
                  <span>详情</span>
                  <AppIcon name="chevronRight" color="#0071E3" />
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-10">
        <div className="lg:col-span-8 space-y-4">
          <h2 className="mp-title">每日趋势</h2>
          {data.daily_trend.length > 0 ? (
            <Chart option={trendOption} height={300} />
          ) : (
            <div className="py-12 text-center text-[14px] text-[var(--ink-muted)]">暂无趋势数据</div>
          )}
        </div>

        <div className="lg:col-span-4 space-y-4">
          <h2 className="mp-title">版本分布</h2>
          {topVersions.length > 0 ? (
            <div className="space-y-4">
              <Chart option={versionPieOption} height={176} />
              <div className="space-y-2">
                {topVersions.slice(0, 5).map((v, idx) => (
                  <div
                    key={v.version}
                    className="flex items-center justify-between gap-3 py-1.5 text-[14px]"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: DONUT_PALETTE[idx % DONUT_PALETTE.length] }}
                      />
                      <span className="mono font-medium text-[#181818] truncate">
                        v{v.version}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 num shrink-0">
                      <span className="text-[var(--ink-muted)]">{fmtNum(v.unique_clients)}</span>
                      <span className="text-[var(--ink-muted)]">{fmtPct(v.share)}</span>
                      <span className="font-semibold text-[#0071E3]">
                        {fmtPct(v.effective_success_rate)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="py-12 text-center text-[14px] text-[var(--ink-muted)]">暂无版本数据</div>
          )}
        </div>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-10">
        <div className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="mp-title">核心功能健康</h2>
            <button
              type="button"
              className="mp-btn mp-btn-ghost h-8 px-3"
              onClick={() => navigate('/features')}
            >
              <span>全部功能</span>
              <AppIcon name="arrowRight" />
            </button>
          </div>
          <DataTable
            caption="核心功能健康"
            rows={topFeatures}
            rowKey={(f) => f.action}
            onRowClick={(f) => setSelectedAction(f.action)}
            columns={[
              {
                key: 'label',
                label: '功能',
                render: (f) => (
                  <div className="flex items-center gap-2.5">
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${
                        STATUS_DOT[f.status] || STATUS_DOT.low_sample
                      }`}
                    />
                    <span className="font-medium text-[#181818]">{f.label}</span>
                  </div>
                ),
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
        </div>

        <div className="lg:col-span-5 space-y-8">
          <div className="space-y-4">
            <h2 className="mp-title">运行结果构成</h2>
            <div className="bg-[var(--surface)] rounded-[16px] p-6 space-y-4">
              <div className="h-3 w-full rounded-[4px] bg-[#E8E8ED] overflow-hidden flex">
                {outcomeTotal > 0 &&
                  outcomeSegments.map((seg) => {
                    const pct = (seg.count / outcomeTotal) * 100;
                    if (pct <= 0) return null;
                    return (
                      <div
                        key={seg.key}
                        style={{ width: `${pct}%`, backgroundColor: seg.color }}
                        title={`${seg.label}: ${fmtNum(seg.count)}`}
                      />
                    );
                  })}
              </div>
              <div className="grid grid-cols-2 gap-3 text-[13px] num">
                {outcomeSegments.map((seg) => (
                  <div key={seg.key} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 text-[var(--ink-muted)]">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: seg.color }}
                      />
                      {seg.label}
                    </span>
                    <span className="font-medium text-[#181818]">{fmtNum(seg.count)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {data.panels.length > 0 && (
            <div className="space-y-4">
              <h2 className="mp-title">专题速览</h2>
              <div className="space-y-2">
                {data.panels.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => navigate(`/features?panel=${encodeURIComponent(p.id)}`)}
                    className="w-full flex items-center justify-between gap-4 px-5 py-4 rounded-[16px] bg-[var(--surface)] hover:bg-[var(--surface-hover)] text-left cursor-pointer transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-[15px] font-semibold text-[#181818] truncate">
                        {p.title}
                      </div>
                      <div className="text-[13px] text-[var(--ink-muted)] num truncate mt-0.5">
                        {panelHeadline(p.id, data)}
                      </div>
                    </div>
                    <AppIcon name="chevronRight" color="#6A6A6A" />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {data.version_matrix.versions.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between gap-4">
            <h2 className="mp-title">版本回归矩阵</h2>
            {releaseDiffAllowed && (
              <button
                type="button"
                className="mp-btn mp-btn-ghost h-8 px-3"
                onClick={() => navigate('/diff')}
              >
                <span>版本对比</span>
                <AppIcon name="arrowRight" />
              </button>
            )}
          </div>
          <VersionMatrix
            matrix={data.version_matrix}
            maxRows={10}
            onSelectAction={setSelectedAction}
          />
        </section>
      )}

      <ActionInspectorDrawer
        feature={selectedFeature}
        detail={selectedDetail}
        onClose={() => setSelectedAction(null)}
      />
    </div>
  );
}
