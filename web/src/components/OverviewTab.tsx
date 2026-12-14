import { useMemo, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, ShieldAlert, Users } from 'lucide-react';
import { fmtNum, fmtPct, getChartColors } from '../api';
import type { DashboardData, ThemeMode } from '../types';
import { EChartBox } from './EChartBox';

interface Props {
  data: DashboardData;
  theme: ThemeMode;
}

export function OverviewTab({ data, theme }: Props) {
  const { overview, daily_trend, versions, health_alerts } = data;
  const c = getChartColors(theme);
  const [showAllAlerts, setShowAllAlerts] = useState(false);

  const trendOption = useMemo(() => {
    const dates = daily_trend.map((d) => d.date.slice(5));
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.ink, fontSize: 12 },
      },
      legend: {
        top: 0,
        textStyle: { color: c.muted, fontSize: 12 },
      },
      grid: { left: 48, right: 48, top: 38, bottom: 26 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLine: { lineStyle: { color: c.grid } },
        axisLabel: { color: c.muted, fontSize: 11.5 },
      },
      yAxis: [
        {
          type: 'value',
          name: '事件/设备',
          nameTextStyle: { color: c.muted, fontSize: 11 },
          splitLine: { lineStyle: { color: c.grid } },
          axisLabel: { color: c.muted, fontSize: 11 },
        },
        {
          type: 'value',
          name: '有效成功率',
          min: 0,
          max: 100,
          nameTextStyle: { color: c.muted, fontSize: 11 },
          splitLine: { show: false },
          axisLabel: { color: c.muted, fontSize: 11, formatter: '{value}%' },
        },
      ],
      series: [
        {
          name: '匿名事件量',
          type: 'bar',
          barMaxWidth: 24,
          itemStyle: { color: c.c3, borderRadius: [8, 8, 0, 0], opacity: 0.88 },
          data: daily_trend.map((d) => d.events),
        },
        {
          name: '活跃设备',
          type: 'line',
          smooth: true,
          symbolSize: 6,
          lineStyle: { width: 2.5, color: c.c2 },
          itemStyle: { color: c.c2 },
          data: daily_trend.map((d) => d.unique_clients),
        },
        {
          name: '有效成功率',
          type: 'line',
          yAxisIndex: 1,
          smooth: true,
          symbolSize: 6,
          lineStyle: { width: 2.5, color: c.c1 },
          itemStyle: { color: c.c1 },
          data: daily_trend.map((d) => (d.effective_success_rate !== null ? Number((d.effective_success_rate * 100).toFixed(1)) : null)),
        },
      ],
    };
  }, [daily_trend, c]);

  const topVersions = useMemo(
    () => [...versions].sort((a, b) => b.events - a.events),
    [versions]
  );

  const versionPieOption = useMemo(() => {
    const top = topVersions.slice(0, 6);
    const other = topVersions.slice(6).reduce((acc, v) => acc + v.events, 0);
    const items = top.map((v) => ({ name: v.version, value: v.events }));
    if (other > 0) items.push({ name: '其他已发布版本', value: other });
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.ink, fontSize: 12 },
        formatter: '{b}: {c} ({d}%)',
      },
      legend: {
        orient: 'vertical',
        right: 4,
        top: 'middle',
        textStyle: { color: c.muted, fontSize: 11.5 },
      },
      color: [c.c1, c.c2, c.c3, c.c5, c.c4, '#47A8BD', '#9A8C98', '#84A59D'],
      series: [
        {
          type: 'pie',
          radius: ['48%', '76%'],
          center: ['34%', '50%'],
          itemStyle: { borderRadius: 6, borderColor: 'transparent', borderWidth: 2 },
          label: { show: false },
          data: items,
        },
      ],
    };
  }, [topVersions, c]);

  const filteredOut = overview.filtered_unreleased_events ?? 0;

  return (
    <>
      <div className="mp-kpi-grid">
        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>有效综合成功率</span>
            <CheckCircle2 size={16} color="var(--accent-solid)" />
          </div>
          <div className="mp-kpi-val" style={{ color: 'var(--accent-solid)' }}>
            {fmtPct(overview.effective_success_rate)}
          </div>
          <div className="mp-kpi-hint">
            完成 {fmtNum(overview.completed)} / 有效 {fmtNum(overview.effective_runs)}（排除手动停止）
          </div>
        </div>

        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>活跃匿名客户端</span>
            <Users size={16} color="var(--chart-3)" />
          </div>
          <div className="mp-kpi-val">{fmtNum(overview.unique_clients)}</div>
          <div className="mp-kpi-hint">
            统计区间：{overview.date_range.length === 2 ? `${overview.date_range[0]} ~ ${overview.date_range[1]}` : '—'}
          </div>
        </div>

        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>总遥测事件</span>
            <Activity size={16} color="var(--chart-2)" />
          </div>
          <div className="mp-kpi-val">{fmtNum(overview.total_events)}</div>
          <div className="mp-kpi-hint">
            任务 {fmtNum(overview.task_runs)} · 环境 {fmtNum(overview.by_kind.env_profile || 0)}
            {filteredOut > 0 ? ` · 已过滤 ${fmtNum(filteredOut)} 条未发布版本` : ''}
          </div>
        </div>

        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>异常崩溃率</span>
            <ShieldAlert size={16} color="var(--err-ink)" />
          </div>
          <div className="mp-kpi-val" style={{ color: (overview.exception_rate ?? 0) >= 0.05 ? 'var(--err-ink)' : 'var(--ink-primary)' }}>
            {fmtPct(overview.exception_rate)}
          </div>
          <div className="mp-kpi-hint">
            异常 {fmtNum(overview.exception)} · 业务失败 {fmtNum(overview.failed)} · 手动停止 {fmtNum(overview.stopped)}
          </div>
        </div>
      </div>

      {health_alerts.length > 0 && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title">
                <AlertTriangle size={18} color="var(--warn-ink)" />
                <span>健康预警与版本回归提醒</span>
              </h2>
              <p className="mp-card-sub">自动检出有效成功率 &lt; 70%、异常率 ≥ 8% 或相对前版本下降 ≥ 10pp 的模块</p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="mp-chip mp-chip-warn">{health_alerts.length} 条关注</span>
              {health_alerts.length > 4 && (
                <button
                  type="button"
                  className="mp-btn mp-btn-sm"
                  onClick={() => setShowAllAlerts((v) => !v)}
                >
                  {showAllAlerts ? '收起' : `展开全部 ${health_alerts.length} 条`}
                </button>
              )}
            </div>
          </div>
          <div className="mp-alerts-grid">
            {(showAllAlerts ? health_alerts : health_alerts.slice(0, 4)).map((a, idx) => (
              <div key={`${a.action}-${idx}`} className={`mp-alert ${a.severity === 'critical' ? 'mp-alert-err' : 'mp-alert-warn'}`}>
                <span className={`mp-chip ${a.severity === 'critical' ? 'mp-chip-err' : 'mp-chip-warn'}`}>
                  {a.severity === 'critical' ? '高优' : '关注'}
                </span>
                <span>{a.message}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="mp-grid-2">
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title">每日活跃度与有效成功率趋势</h2>
              <p className="mp-card-sub">按自然日聚合匿名事件量、去重客户端数与任务有效成功率</p>
            </div>
          </div>
          {daily_trend.length > 0 ? (
            <EChartBox option={trendOption} height={310} />
          ) : (
            <div className="mp-empty">暂无日维度遥测数据</div>
          )}
        </div>

        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title">已发布版本分布与质量概览</h2>
              <p className="mp-card-sub">自动对齐 GitHub Releases，已过滤未发布/自编译版本</p>
            </div>
          </div>
          {versions.length > 0 ? (
            <>
              <EChartBox option={versionPieOption} height={190} />
              <div className="mp-table-wrap" style={{ marginTop: 8 }}>
                <table className="mp-table">
                  <thead>
                    <tr>
                      <th>版本</th>
                      <th className="mp-num">客户端</th>
                      <th className="mp-num">占比</th>
                      <th className="mp-num">有效成功率</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topVersions.slice(0, 6).map((v) => (
                      <tr key={v.version}>
                        <td><span className="mp-chip mp-chip-muted">{v.version}</span></td>
                        <td className="mp-num">{fmtNum(v.unique_clients)}</td>
                        <td className="mp-num">{fmtPct(v.share)}</td>
                        <td className="mp-num">{fmtPct(v.effective_success_rate)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="mp-empty">暂无已发布版本统计</div>
          )}
        </div>
      </div>
    </>
  );
}
