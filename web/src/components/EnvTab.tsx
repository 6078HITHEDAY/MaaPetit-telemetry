import { useMemo } from 'react';
import { Cpu, Gauge, Monitor, Sparkles } from 'lucide-react';
import { fmtNum, getChartColors } from '../api';
import type { DashboardData, ThemeMode } from '../types';
import { EChartBox } from './EChartBox';

interface Props {
  data: DashboardData;
  theme: ThemeMode;
}

function topEntries(rec: Record<string, number> | undefined, limit = 8): Array<[string, number]> {
  return Object.entries(rec || {})
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit);
}

function BarBreakdownCard({
  title,
  sub,
  entries,
}: {
  title: string;
  sub?: string;
  entries: Array<[string, number]>;
}) {
  const total = entries.reduce((acc, [, v]) => acc + v, 0);
  return (
    <div className="mp-card-soft" style={{ padding: 18 }}>
      <div style={{ marginBottom: 12 }}>
        <div style={{ fontWeight: 700, fontSize: 14 }}>{title}</div>
        {sub && <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>{sub}</div>}
      </div>
      {entries.length === 0 ? (
        <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', padding: '12px 0' }}>暂无样本</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          {entries.map(([k, v]) => {
            const pct = total > 0 ? (v / total) * 100 : 0;
            return (
              <div key={k} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                  <span style={{ fontWeight: 600 }}>{k}</span>
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--ink-secondary)' }}>
                    {fmtNum(v)} ({pct.toFixed(1)}%)
                  </span>
                </div>
                <div className="mp-bar-track">
                  <div className="mp-bar-fill" style={{ width: `${Math.max(2, pct)}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function EnvTab({ data, theme }: Props) {
  const env = data.env;
  const c = getChartColors(theme);

  const aspectEntries = useMemo(() => topEntries(env.aspect, 6), [env.aspect]);
  const ortEntries = useMemo(() => topEntries(env.ort_provider, 6), [env.ort_provider]);
  const osEntries = useMemo(() => topEntries(env.os_major, 8), [env.os_major]);
  const cpuEntries = useMemo(() => topEntries(env.cpu_cores, 8), [env.cpu_cores]);
  const hdrEntries = useMemo(() => topEntries(env.hdr, 4), [env.hdr]);
  const gfxEntries = useMemo(() => topEntries(env.gfx_preset, 6), [env.gfx_preset]);
  const resEntries = useMemo(() => topEntries(env.resolutions, 8), [env.resolutions]);
  const dpiEntries = useMemo(() => topEntries(env.dpi_scale, 6), [env.dpi_scale]);
  const monEntries = useMemo(() => topEntries(env.monitors, 6), [env.monitors]);

  const makeDonutOption = (entries: Array<[string, number]>, palette: string[]) => ({
    tooltip: {
      trigger: 'item',
      backgroundColor: c.tooltipBg,
      borderColor: c.tooltipBorder,
      textStyle: { color: c.ink, fontSize: 12 },
      formatter: '{b}: {c} ({d}%)',
    },
    legend: {
      bottom: 0,
      textStyle: { color: c.muted, fontSize: 11.5 },
    },
    color: palette,
    series: [
      {
        type: 'pie',
        radius: ['46%', '72%'],
        center: ['50%', '43%'],
        itemStyle: { borderRadius: 6, borderColor: 'transparent', borderWidth: 2 },
        label: { show: false },
        data: entries.map(([name, value]) => ({ name, value })),
      },
    ],
  });

  const aspectOption = useMemo(
    () => makeDonutOption(aspectEntries, [c.c1, c.c2, c.c3, c.c5, c.c4]),
    [aspectEntries, c]
  );

  const ortOption = useMemo(
    () => makeDonutOption(ortEntries, [c.c2, c.c1, c.c3, c.c4, c.c5]),
    [ortEntries, c]
  );

  const osOption = useMemo(
    () => ({
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.ink, fontSize: 12 },
      },
      grid: { left: 100, right: 24, top: 14, bottom: 20 },
      xAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: c.grid } },
        axisLabel: { color: c.muted, fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: osEntries.map(([k]) => k),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: c.ink, fontSize: 12 },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 22,
          itemStyle: { borderRadius: [0, 8, 8, 0], color: c.c1 },
          data: osEntries.map(([, v]) => v),
        },
      ],
    }),
    [osEntries, c]
  );

  if (!env || env.samples === 0) {
    return (
      <div className="mp-card">
        <div className="mp-empty">当前筛选条件下暂无客户端运行环境与性能画像数据</div>
      </div>
    );
  }

  return (
    <>
      <div className="mp-kpi-grid">
        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>环境画像样本</span>
            <Monitor size={15} />
          </div>
          <div className="mp-kpi-val">{fmtNum(env.samples)}</div>
          <div className="mp-kpi-hint">匿名硬件与渲染配置快照</div>
        </div>
        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>截图延迟 p50 中位</span>
            <Gauge size={15} />
          </div>
          <div className="mp-kpi-val">
            {env.capture_ms_p50_median !== null ? `${env.capture_ms_p50_median}ms` : '—'}
          </div>
          <div className="mp-kpi-hint">正常期望 &lt; 25ms（含 HDR 映射）</div>
        </div>
        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>截图延迟 p95 中位</span>
            <Gauge size={15} />
          </div>
          <div className="mp-kpi-val">
            {env.capture_ms_p95_median !== null ? `${env.capture_ms_p95_median}ms` : '—'}
          </div>
          <div className="mp-kpi-hint">尾部抖动监测</div>
        </div>
        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>OCR 延迟 p50 中位</span>
            <Sparkles size={15} />
          </div>
          <div className="mp-kpi-val">
            {env.ocr_ms_p50_median !== null ? `${env.ocr_ms_p50_median}ms` : '—'}
          </div>
          <div className="mp-kpi-hint">单次中文/数值文本识别耗时</div>
        </div>
      </div>

      <div className="mp-grid-3">
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title">画面宽高比分布</h2>
              <p className="mp-card-sub">16:9 / 16:10 / 带鱼屏适配参考</p>
            </div>
          </div>
          {aspectEntries.length > 0 ? (
            <EChartBox option={aspectOption} height={235} />
          ) : (
            <div className="mp-empty">暂无数据</div>
          )}
        </div>

        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title"><Cpu size={16} /> ONNX 推理后端</h2>
              <p className="mp-card-sub">DirectML GPU 加速与 CPU 占比</p>
            </div>
          </div>
          {ortEntries.length > 0 ? (
            <EChartBox option={ortOption} height={235} />
          ) : (
            <div className="mp-empty">暂无数据</div>
          )}
        </div>

        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title">操作系统大版本</h2>
              <p className="mp-card-sub">Windows 10 / 11 等主流运行环境</p>
            </div>
          </div>
          {osEntries.length > 0 ? (
            <EChartBox option={osOption} height={235} />
          ) : (
            <div className="mp-empty">暂无数据</div>
          )}
        </div>
      </div>

      <div className="mp-card">
        <div className="mp-card-head">
          <div>
            <h2 className="mp-card-title">分辨率、显示与硬件细项</h2>
            <p className="mp-card-sub">全部字段均为脱敏分桶统计，不含设备序列号或本机路径</p>
          </div>
        </div>
        <div className="mp-grid-3">
          <BarBreakdownCard title="窗口分辨率 Top 8" entries={resEntries} />
          <BarBreakdownCard title="HDR 状态 & 画质预设" entries={[...hdrEntries.map(([k, v]) => [`HDR: ${k}`, v] as [string, number]), ...gfxEntries.map(([k, v]) => [`画质: ${k}`, v] as [string, number])].slice(0, 8)} />
          <BarBreakdownCard title="CPU 核心数分桶" entries={cpuEntries} />
          <BarBreakdownCard title="DPI 缩放比例" entries={dpiEntries} />
          <BarBreakdownCard title="显示器数量" entries={monEntries} />
          <BarBreakdownCard title="系统平台明细" entries={topEntries(env.os, 6)} />
        </div>
      </div>
    </>
  );
}
