import { fmtNum, getChartColors } from '../api';
import type { DynamicPanelSpec, DynamicWidgetSpec, ThemeMode } from '../types';
import { EChartBox } from './EChartBox';

interface Props {
  panel: DynamicPanelSpec;
  theme: ThemeMode;
}

function toneChipClass(tone?: string): string {
  if (tone === 'ok') return 'mp-chip-ok';
  if (tone === 'warn') return 'mp-chip-warn';
  if (tone === 'err') return 'mp-chip-err';
  if (tone === 'info') return 'mp-chip-info';
  if (tone === 'muted') return 'mp-chip-muted';
  return '';
}

function GenericChartWidget({
  widget,
  theme,
}: {
  widget: Extract<DynamicWidgetSpec, { type: 'chart' }>;
  theme: ThemeMode;
}) {
  const c = getChartColors(theme);
  const x = widget.x || [];
  const series = widget.series || [];
  const palette = [c.c1, c.c2, c.c3, c.c5, c.c4, '#47A8BD'];

  let option: Record<string, unknown>;
  if (widget.chart_type === 'donut') {
    const first = series[0]?.data || [];
    option = {
      tooltip: {
        trigger: 'item',
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.ink, fontSize: 12 },
        formatter: '{b}: {c} ({d}%)',
      },
      legend: { bottom: 0, textStyle: { color: c.muted, fontSize: 11.5 } },
      color: palette,
      series: [
        {
          type: 'pie',
          radius: ['46%', '72%'],
          center: ['50%', '43%'],
          itemStyle: { borderRadius: 6, borderColor: 'transparent', borderWidth: 2 },
          label: { show: false },
          data: x.map((name, i) => ({ name, value: first[i] ?? 0 })),
        },
      ],
    };
  } else {
    const isLine = widget.chart_type === 'line';
    option = {
      tooltip: {
        trigger: 'axis',
        backgroundColor: c.tooltipBg,
        borderColor: c.tooltipBorder,
        textStyle: { color: c.ink, fontSize: 12 },
      },
      legend: { top: 0, textStyle: { color: c.muted, fontSize: 12 } },
      grid: { left: 52, right: 20, top: 38, bottom: 28 },
      xAxis: {
        type: 'category',
        data: x,
        axisLabel: { color: c.muted, fontSize: 11.5 },
        axisLine: { lineStyle: { color: c.grid } },
      },
      yAxis: {
        type: 'value',
        name: widget.y_label || '',
        nameTextStyle: { color: c.muted, fontSize: 11 },
        splitLine: { lineStyle: { color: c.grid } },
        axisLabel: { color: c.muted, fontSize: 11 },
      },
      color: palette,
      series: series.map((s) =>
        isLine
          ? {
              name: s.name,
              type: 'line',
              smooth: true,
              connectNulls: true,
              symbolSize: 7,
              lineStyle: { width: 2.5 },
              data: s.data,
            }
          : {
              name: s.name,
              type: 'bar',
              barMaxWidth: 28,
              itemStyle: { borderRadius: [8, 8, 0, 0] },
              data: s.data,
            }
      ),
    };
  }

  return (
    <div className="mp-card" style={{ gridColumn: widget.span === 2 ? '1 / -1' : undefined }}>
      <div className="mp-card-head">
        <div>
          <h3 className="mp-card-title">{widget.title}</h3>
          {widget.subtitle && <p className="mp-card-sub">{widget.subtitle}</p>}
        </div>
      </div>
      {x.length > 0 ? <EChartBox option={option} height={260} /> : <div className="mp-empty">暂无图表数据</div>}
    </div>
  );
}

export function DynamicPanelRenderer({ panel, theme }: Props) {
  const widgets = panel.widgets || [];
  if (widgets.length === 0) {
    return (
      <div className="mp-card">
        <div className="mp-empty">当前筛选条件下「{panel.title}」暂无数据</div>
      </div>
    );
  }

  // Group consecutive single-span widgets into a 2-col grid; full-width widgets span across
  return (
    <div className="mp-grid-2">
      {widgets.map((w, idx) => {
        if (w.type === 'kpi_row') {
          return (
            <div key={`kpi-${idx}`} className="mp-kpi-grid" style={{ gridColumn: '1 / -1' }}>
              {w.items.map((item, j) => (
                <div key={`k-${j}`} className="mp-kpi">
                  <div className="mp-kpi-label"><span>{item.label}</span></div>
                  <div className="mp-kpi-val" style={{ fontSize: 24 }}>{item.value}</div>
                  {item.hint && <div className="mp-kpi-hint">{item.hint}</div>}
                </div>
              ))}
            </div>
          );
        }

        if (w.type === 'comparison_cards') {
          return (
            <div key={`cmp-${idx}`} className="mp-card" style={{ gridColumn: '1 / -1' }}>
              <div className="mp-card-head">
                <div>
                  <h3 className="mp-card-title">{w.title}</h3>
                  {w.subtitle && <p className="mp-card-sub">{w.subtitle}</p>}
                </div>
              </div>
              <div className={w.columns === 3 ? 'mp-grid-3' : 'mp-grid-2'}>
                {w.cards.map((card, j) => (
                  <div
                    key={`card-${j}`}
                    className="mp-card-soft"
                    style={{
                      padding: 18,
                      borderColor: card.badge_tone === 'accent' ? 'var(--accent-chip-border)' : 'var(--border-subtle)',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 15 }}>{card.title}</strong>
                        {card.badge && (
                          <span className={`mp-chip ${toneChipClass(card.badge_tone)}`}>{card.badge}</span>
                        )}
                      </div>
                      {card.meta && <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{card.meta}</span>}
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: `repeat(${Math.min(3, Math.max(1, card.metrics.length))}, 1fr)`,
                        gap: 10,
                      }}
                    >
                      {card.metrics.map((m, k) => (
                        <div
                          key={`m-${k}`}
                          style={{
                            background: 'var(--bg-elevated)',
                            padding: '10px 12px',
                            borderRadius: 14,
                            border: '1px solid var(--border-subtle)',
                          }}
                        >
                          <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>{m.label}</div>
                          <div
                            style={{
                              fontSize: 20,
                              fontWeight: 800,
                              fontVariantNumeric: 'tabular-nums',
                              color: m.highlight ? 'var(--accent-solid)' : 'var(--ink-primary)',
                            }}
                          >
                            {m.value}
                          </div>
                        </div>
                      ))}
                    </div>

                    {card.footnotes && card.footnotes.length > 0 && (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 11, fontSize: 12, color: 'var(--ink-secondary)' }}>
                        {card.footnotes.map((fn, fidx) => (
                          <span key={`fn-${fidx}`}>{fidx > 0 ? '· ' : ''}{fn}</span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        }

        if (w.type === 'chart') {
          return <GenericChartWidget key={`chart-${idx}`} widget={w} theme={theme} />;
        }

        if (w.type === 'table') {
          return (
            <div key={`tbl-${idx}`} className="mp-card" style={{ gridColumn: w.span === 2 ? '1 / -1' : undefined }}>
              <div className="mp-card-head">
                <div>
                  <h3 className="mp-card-title">{w.title}</h3>
                  {w.subtitle && <p className="mp-card-sub">{w.subtitle}</p>}
                </div>
              </div>
              {w.rows.length > 0 ? (
                <div className="mp-table-wrap">
                  <table className="mp-table">
                    <thead>
                      <tr>
                        {w.columns.map((col) => (
                          <th key={col.key} className={col.align === 'right' ? 'mp-num' : ''}>
                            {col.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {w.rows.map((row, ridx) => (
                        <tr key={`r-${ridx}`}>
                          {w.columns.map((col, cidx) => {
                            const raw = row[col.key];
                            const val = typeof raw === 'number' ? fmtNum(raw) : String(raw ?? '—');
                            return (
                              <td
                                key={col.key}
                                className={col.align === 'right' ? 'mp-num' : ''}
                                style={cidx === 0 ? { fontWeight: 700 } : undefined}
                              >
                                {val}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="mp-empty">暂无明细数据</div>
              )}
            </div>
          );
        }

        if (w.type === 'bar_list') {
          const maxVal = w.max_value ?? Math.max(1, ...w.items.map((it) => it.value));
          return (
            <div key={`bars-${idx}`} className="mp-card" style={{ gridColumn: w.span === 2 ? '1 / -1' : undefined }}>
              <div className="mp-card-head">
                <div>
                  <h3 className="mp-card-title">{w.title}</h3>
                  {w.subtitle && <p className="mp-card-sub">{w.subtitle}</p>}
                </div>
              </div>
              {w.items.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {w.items.map((it, bidx) => {
                    const pct = Math.max(2, Math.min(100, (it.value / maxVal) * 100));
                    return (
                      <div key={`b-${bidx}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                          <span style={{ fontWeight: 600 }}>{it.label}</span>
                          <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--ink-secondary)' }}>
                            {fmtNum(it.value)}{w.value_suffix || ''}
                          </span>
                        </div>
                        <div className="mp-bar-track">
                          <div className="mp-bar-fill" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="mp-empty">暂无统计数据</div>
              )}
            </div>
          );
        }

        return null;
      })}
    </div>
  );
}
