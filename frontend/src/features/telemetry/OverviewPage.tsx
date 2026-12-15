import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { fmtDur, fmtNum, fmtPct } from '../../api/client';
import type { DashboardData } from '../../api/types';
import { Chart } from '../../components/Chart';
import { AppIcon } from '../../components/Icon';
import { TelemetrySubNav } from './components/TelemetrySubNav';

const STATUS_DOT: Record<string, string> = {
  healthy: 'bg-[var(--ok)]',
  watch: 'bg-[var(--warn)]',
  degraded: 'bg-[var(--danger)]',
  low_sample: 'bg-[#C7C7CC]',
};

const STATUS_RANK: Record<string, number> = {
  degraded: 0,
  watch: 1,
  healthy: 2,
  low_sample: 3,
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
  const ov = data.overview;

  const trendOption = useMemo(
    () => ({
      tooltip: { trigger: 'axis' as const },
      legend: {
        top: 0,
        right: 0,
        itemHeight: 8,
        itemWidth: 12,
        textStyle: { color: '#6A6A6A', fontSize: 11 },
      },
      grid: { left: 8, right: 8, top: 30, bottom: 4, containLabel: true },
      xAxis: {
        type: 'category' as const,
        data: data.daily_trend.map((d) => d.date.slice(5)),
        axisLine: { lineStyle: { color: '#E8E8ED' } },
        axisTick: { show: false },
        axisLabel: { fontSize: 11 },
      },
      yAxis: [
        {
          type: 'value' as const,
          splitLine: { lineStyle: { color: '#F5F5F7' } },
          axisLabel: { color: '#6A6A6A', fontSize: 11 },
        },
        {
          type: 'value' as const,
          min: 0,
          max: 100,
          splitLine: { show: false },
          axisLabel: { formatter: '{value}%', color: '#6A6A6A', fontSize: 11 },
        },
      ],
      series: [
        {
          name: '事件量',
          type: 'bar' as const,
          barMaxWidth: 18,
          itemStyle: { color: '#E8E8ED', borderRadius: [4, 4, 0, 0] },
          data: data.daily_trend.map((d) => d.events),
        },
        {
          name: '活跃客户端',
          type: 'line' as const,
          smooth: true,
          symbolSize: 4,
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
          symbolSize: 5,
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
    const top4 = topVersions.slice(0, 4);
    const other = topVersions.slice(4).reduce((acc, v) => acc + v.events, 0);
    const items = top4.map((v) => ({ name: `v${v.version}`, value: v.events }));
    if (other > 0) items.push({ name: '其他', value: other });
    return {
      color: DONUT_PALETTE,
      tooltip: { trigger: 'item' as const, formatter: '{b}: {c} ({d}%)' },
      series: [
        {
          type: 'pie' as const,
          radius: ['58%', '82%'],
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

  const topFeatures = useMemo(
    () =>
      [...data.features]
        .sort((a, b) => {
          const rank = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
          if (rank !== 0) return rank;
          return b.effective_runs - a.effective_runs;
        })
        .slice(0, 7),
    [data.features],
  );

  const alerts = data.health_alerts;

  return (
    <div className="mp-dashboard">
      <TelemetrySubNav title="遥测总览" releaseDiffAllowed={releaseDiffAllowed} />

      {alerts.length > 0 && (
        <section
          className="mp-card-tight flex flex-wrap items-center gap-2 py-1.5"
          aria-label="健康告警"
        >
          <span className="inline-flex items-center gap-1.5 shrink-0 text-[13px] font-semibold text-[#181818]">
            <AppIcon name="alert" color="var(--warn)" />
            <span>健康告警</span>
            <span className="num text-[var(--ink-muted)]">{alerts.length}</span>
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {alerts.slice(0, 2).map((a, i) => (
              <button
                key={`${a.action}-${i}`}
                type="button"
                onClick={() => navigate(`/features/${encodeURIComponent(a.action)}`)}
                className="inline-flex min-w-0 max-w-[280px] items-center gap-1.5 rounded-[8px] bg-[var(--bg)] px-2 py-1 text-left text-[12px] hover:bg-[var(--surface-hover)]"
                title={`${a.label}：${a.message}`}
              >
                <span
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    a.severity === 'critical' ? 'bg-[var(--danger)]' : 'bg-[var(--warn)]'
                  }`}
                />
                <span className="shrink-0 font-medium text-[#181818]">{a.label}</span>
                <span className="truncate text-[var(--ink-muted)]">{a.message}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className="shrink-0 text-[12px] font-medium text-[#0071E3] hover:underline"
            onClick={() => navigate('/features?status=degraded')}
          >
            查看全部
          </button>
        </section>
      )}

      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="mp-card flex items-start gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--bg)] text-[#0071E3]">
            <AppIcon name="shieldCheck" />
          </span>
          <div className="min-w-0">
            <div className="text-[12px] text-[var(--ink-muted)]">有效成功率</div>
            <div className="mp-kpi-value text-[#0071E3] num">
              {fmtPct(ov.effective_success_rate)}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)] num truncate">
              完成 {fmtNum(ov.completed)} / 有效 {fmtNum(ov.effective_runs)}
            </div>
          </div>
        </div>

        <div className="mp-card flex items-start gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--bg)] text-[#181818]">
            <AppIcon name="activity" />
          </span>
          <div className="min-w-0">
            <div className="text-[12px] text-[var(--ink-muted)]">活跃客户端</div>
            <div className="mp-kpi-value text-[#181818] num">{fmtNum(ov.unique_clients)}</div>
            <div className="text-[11px] text-[var(--ink-muted)] num truncate">
              {ov.date_range.length === 2
                ? `${ov.date_range[0].slice(5)} ~ ${ov.date_range[1].slice(5)}`
                : '—'}
            </div>
          </div>
        </div>

        <div className="mp-card flex items-start gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--bg)] text-[#181818]">
            <AppIcon name="chartBar" />
          </span>
          <div className="min-w-0">
            <div className="text-[12px] text-[var(--ink-muted)]">遥测事件</div>
            <div className="mp-kpi-value text-[#181818] num">{fmtNum(ov.total_events)}</div>
            <div className="text-[11px] text-[var(--ink-muted)] num truncate">
              任务 {fmtNum(ov.task_runs)} · 有效 {fmtNum(ov.effective_runs)}
              {ov.filtered_unreleased_events > 0
                ? ` · 过滤 ${fmtNum(ov.filtered_unreleased_events)}`
                : ''}
            </div>
          </div>
        </div>

        <div className="mp-card flex items-start gap-3">
          <span
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[8px] bg-[var(--bg)] ${
              (ov.exception_rate ?? 0) >= 0.05 ? 'text-[var(--danger)]' : 'text-[#181818]'
            }`}
          >
            <AppIcon name="alert" />
          </span>
          <div className="min-w-0">
            <div className="text-[12px] text-[var(--ink-muted)]">异常率</div>
            <div
              className={`mp-kpi-value num ${
                (ov.exception_rate ?? 0) >= 0.05 ? 'text-[var(--danger)]' : 'text-[#181818]'
              }`}
            >
              {fmtPct(ov.exception_rate)}
            </div>
            <div className="text-[11px] text-[var(--ink-muted)] num truncate">
              异常 {fmtNum(ov.exception)} · 失败 {fmtNum(ov.failed)} · 停止 {fmtNum(ov.stopped)}
            </div>
          </div>
        </div>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="mp-panel lg:col-span-8 space-y-2 min-w-0">
          <h2 className="mp-card-title">每日趋势</h2>
          {data.daily_trend.length > 0 ? (
            <Chart option={trendOption} height={220} />
          ) : (
            <div className="py-10 text-center text-[13px] text-[var(--ink-muted)]">暂无趋势数据</div>
          )}
        </div>

        <div className="mp-panel lg:col-span-4 flex min-w-0 flex-col gap-2">
          <h2 className="mp-card-title">版本分布</h2>
          {topVersions.length > 0 ? (
            <>
              <Chart option={versionPieOption} height={124} />
              <div className="space-y-1">
                {topVersions.slice(0, 4).map((v, idx) => (
                  <div
                    key={v.version}
                    className="flex items-center justify-between gap-2 text-[12px]"
                  >
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: DONUT_PALETTE[idx % DONUT_PALETTE.length] }}
                      />
                      <span className="mono truncate font-medium text-[#181818]">
                        v{v.version}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 num">
                      <span className="text-[var(--ink-muted)]">{fmtNum(v.unique_clients)}</span>
                      <span className="text-[var(--ink-muted)]">{fmtPct(v.share)}</span>
                      <span className="font-semibold text-[#0071E3]">
                        {fmtPct(v.effective_success_rate)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="py-10 text-center text-[13px] text-[var(--ink-muted)]">暂无版本数据</div>
          )}
        </div>
      </section>

      <section className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="mp-panel lg:col-span-7 min-w-0 space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="mp-card-title">核心功能健康</h2>
            <button
              type="button"
              className="inline-flex items-center gap-1 text-[12px] font-medium text-[#0071E3] hover:underline"
              onClick={() => navigate('/features')}
            >
              <span>全部功能</span>
              <AppIcon name="arrowRight" />
            </button>
          </div>
          {topFeatures.length > 0 ? (
            <div className="space-y-0.5">
              {topFeatures.map((f) => {
                const rate = f.effective_success_rate;
                const pct = rate === null ? 0 : Math.max(0, Math.min(100, rate * 100));
                return (
                  <button
                    key={f.action}
                    type="button"
                    onClick={() => navigate(`/features/${encodeURIComponent(f.action)}`)}
                    className="grid w-full grid-cols-[minmax(0,1fr)_84px_52px_56px] items-center gap-2 rounded-[8px] px-1.5 py-1.5 text-left text-[13px] hover:bg-[var(--surface)]"
                    title={`${f.label}：${fmtPct(rate)}（${fmtNum(f.effective_runs)} 次有效运行）`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`h-2 w-2 shrink-0 rounded-full ${
                          STATUS_DOT[f.status] || STATUS_DOT.low_sample
                        }`}
                      />
                      <span className="truncate font-medium text-[#181818]">{f.label}</span>
                    </span>
                    <span className="h-1.5 w-full overflow-hidden rounded-full bg-[#E8E8ED]">
                      <span
                        className="block h-full rounded-full bg-[#0071E3]"
                        style={{ width: `${pct}%` }}
                      />
                    </span>
                    <span className="num text-right font-semibold text-[#0071E3]">
                      {fmtPct(rate)}
                    </span>
                    <span className="num text-right text-[12px] text-[var(--ink-muted)]">
                      {fmtDur(f.duration_p50_s)}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="py-10 text-center text-[13px] text-[var(--ink-muted)]">暂无功能数据</div>
          )}
        </div>

        <div className="mp-panel lg:col-span-5 flex min-w-0 flex-col gap-3">
          <h2 className="mp-card-title">运行结果构成</h2>
          <div className="h-2.5 w-full overflow-hidden rounded-[4px] bg-[#E8E8ED] flex">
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
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12px] num">
            {outcomeSegments.map((seg) => (
              <div key={seg.key} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-[var(--ink-muted)]">
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: seg.color }}
                  />
                  {seg.label}
                </span>
                <span className="font-medium text-[#181818]">{fmtNum(seg.count)}</span>
              </div>
            ))}
          </div>
          <div className="mt-auto flex items-center justify-between gap-2 rounded-[8px] bg-[var(--surface)] px-2.5 py-2 text-[12px] num">
            <span className="text-[var(--ink-muted)]">任务运行</span>
            <span className="font-semibold text-[#181818]">{fmtNum(ov.task_runs)}</span>
            <span className="text-[var(--ink-muted)]">停止率</span>
            <span className="font-medium text-[#181818]">{fmtPct(ov.stopped_rate)}</span>
          </div>
        </div>
      </section>

      {data.panels.length > 0 && (
        <section className="space-y-2">
          <h2 className="mp-card-title">专题速览</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {data.panels.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => navigate(`/features?panel=${encodeURIComponent(p.id)}`)}
                className="mp-card flex min-w-0 items-center justify-between gap-2 py-2.5 text-left hover:bg-[var(--surface-hover)] transition-colors"
              >
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold text-[#181818]">
                    {p.title}
                  </div>
                  <div className="mt-0.5 truncate text-[12px] text-[var(--ink-muted)] num">
                    {panelHeadline(p.id, data)}
                  </div>
                </div>
                <AppIcon name="chevronRight" color="#6A6A6A" />
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
