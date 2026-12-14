import { useMemo, useState } from 'react';
import { ChevronRight, Layers, Search, Sparkles, X } from 'lucide-react';
import { fmtDur, fmtNum, fmtPct, fmtPp } from '../api';
import type { DashboardData, FeatureRow, ThemeMode } from '../types';
import { DynamicPanelRenderer } from './DynamicPanelRenderer';

interface Props {
  data: DashboardData;
  theme: ThemeMode;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  healthy: { label: '健康', cls: 'mp-chip-ok' },
  watch: { label: '观察', cls: 'mp-chip-warn' },
  degraded: { label: '退化', cls: 'mp-chip-err' },
  low_sample: { label: '低样本', cls: 'mp-chip-muted' },
};

export function FeaturesTab({ data, theme }: Props) {
  const panels = data.panels || [];
  const [subView, setSubView] = useState<string>('matrix');
  const [cat, setCat] = useState<string>('全部');
  const [query, setQuery] = useState<string>('');
  const [inspectAction, setInspectAction] = useState<FeatureRow | null>(null);

  const activePanel = useMemo(
    () => panels.find((p) => p.id === subView) || null,
    [panels, subView]
  );

  const categories = useMemo(() => {
    const s = new Set<string>(['全部']);
    data.features.forEach((f) => s.add(f.category));
    return Array.from(s);
  }, [data.features]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.features.filter((f) => {
      if (cat !== '全部' && f.category !== cat) return false;
      if (q && !f.label.toLowerCase().includes(q) && !f.action.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [data.features, cat, query]);

  const inspectDetail = inspectAction ? data.action_details?.[inspectAction.action] : undefined;

  return (
    <>
      {/* Schema-Driven Sub-Navigation (Zero Frontend Hardcoding for New Panels) */}
      <div className="mp-card" style={{ padding: '12px 18px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            <button
              type="button"
              className={`mp-btn mp-btn-sm ${subView === 'matrix' ? 'mp-btn-primary' : ''}`}
              onClick={() => setSubView('matrix')}
            >
              <Layers size={13} /> 全部功能矩阵 & 自动钻取
            </button>
            {panels.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`mp-btn mp-btn-sm ${subView === p.id ? 'mp-btn-primary' : ''}`}
                onClick={() => setSubView(p.id)}
              >
                <span>{p.title}</span>
                {p.badge && (
                  <span style={{ opacity: 0.78, fontSize: 11, fontFamily: 'var(--font-mono)' }}>{p.badge}</span>
                )}
              </button>
            ))}
          </div>
          <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            专题页与任务指标均由后端 Schema 自动生成，新增任务无需改前端
          </span>
        </div>
      </div>

      {activePanel ? (
        <DynamicPanelRenderer panel={activePanel} theme={theme} />
      ) : (
        <>
          <div className="mp-card">
            <div className="mp-card-head">
              <div>
                <h2 className="mp-card-title"><Layers size={18} /> 版本回归热力矩阵</h2>
                <p className="mp-card-sub">仅统计已发布官方版本，从左到右按版本号升序排列并标出相邻版本涨跌（pp）</p>
              </div>
            </div>
            {data.version_matrix.versions.length > 0 ? (
              <div className="mp-table-wrap">
                <table className="mp-table">
                  <thead>
                    <tr>
                      <th>功能模块</th>
                      <th>分组</th>
                      {data.version_matrix.versions.map((v) => (
                        <th key={v} style={{ textAlign: 'center' }}>{v}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.version_matrix.rows.map((row) => (
                      <tr key={row.action}>
                        <td style={{ fontWeight: 700 }}>{row.label}</td>
                        <td><span className="mp-chip mp-chip-muted">{row.category}</span></td>
                        {row.cells.map((cell) => {
                          let cls = 'mp-mat-empty';
                          if (cell.effective_runs >= 5 && cell.rate !== null) {
                            cls = cell.rate >= 0.85 ? 'mp-mat-ok' : cell.rate >= 0.65 ? 'mp-mat-warn' : 'mp-mat-err';
                          }
                          return (
                            <td key={cell.version} style={{ padding: '6px 6px' }}>
                              <div className={`mp-mat-cell ${cls}`}>
                                <div style={{ fontWeight: 800, fontSize: 13 }}>
                                  {cell.effective_runs > 0 ? fmtPct(cell.rate) : '—'}
                                </div>
                                <div style={{ fontSize: 11, opacity: 0.8 }}>
                                  n={cell.effective_runs}
                                  {cell.delta !== null ? ` · ${fmtPp(cell.delta)}` : ''}
                                </div>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="mp-empty">当前窗口暂无足够版本对比样本</div>
            )}
          </div>

          <div className="mp-card">
            <div className="mp-card-head">
              <div>
                <h2 className="mp-card-title">全功能健康明细（点击任意行自动钻取指标与 A/B 拆解）</h2>
                <p className="mp-card-sub">有效成功率 = 完成 / (完成 + 失败 + 异常)，自动排除用户主动停止</p>
              </div>
              <div className="mp-controls">
                <div style={{ position: 'relative' }}>
                  <Search size={14} style={{ position: 'absolute', left: 10, top: 10, color: 'var(--ink-muted)' }} />
                  <input
                    className="mp-input"
                    style={{ paddingLeft: 30, width: 190 }}
                    placeholder="筛选任务名称..."
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
                <div className="mp-seg">
                  {categories.map((cName) => (
                    <button key={cName} className={cat === cName ? 'active' : ''} onClick={() => setCat(cName)}>
                      {cName}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th>功能</th>
                    <th>分组</th>
                    <th>状态</th>
                    <th className="mp-num">总运行</th>
                    <th className="mp-num">有效样本</th>
                    <th className="mp-num">有效成功率</th>
                    <th className="mp-num">异常率</th>
                    <th className="mp-num">手动停止</th>
                    <th className="mp-num">中位耗时</th>
                    <th style={{ width: 32 }} />
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((f) => {
                    const st = STATUS_BADGE[f.status] || STATUS_BADGE.low_sample;
                    const hasDetail = Boolean(data.action_details?.[f.action]);
                    return (
                      <tr
                        key={f.action}
                        style={{ cursor: hasDetail ? 'pointer' : 'default' }}
                        onClick={() => {
                          if (hasDetail) setInspectAction(f);
                        }}
                      >
                        <td>
                          <div style={{ fontWeight: 700 }}>{f.label}</div>
                          <div style={{ fontSize: 11, color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)' }}>{f.action}</div>
                        </td>
                        <td><span className="mp-chip mp-chip-muted">{f.category}</span></td>
                        <td><span className={`mp-chip ${st.cls}`}>{st.label}</span></td>
                        <td className="mp-num">{fmtNum(f.total)}</td>
                        <td className="mp-num">{fmtNum(f.effective_runs)}</td>
                        <td className="mp-num" style={{ fontWeight: 700 }}>{fmtPct(f.effective_success_rate)}</td>
                        <td className="mp-num">{fmtPct(f.exception_rate)}</td>
                        <td className="mp-num">{fmtPct(f.stopped_rate)}</td>
                        <td className="mp-num">{fmtDur(f.duration_p50_s)}</td>
                        <td style={{ textAlign: 'right', color: 'var(--ink-muted)' }}>
                          {hasDetail ? <ChevronRight size={15} /> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {filtered.length === 0 && <div className="mp-empty">没有匹配的功能记录</div>}
            </div>
          </div>
        </>
      )}

      {/* Auto-Introspected Action Inspector Modal (works automatically for any future task!) */}
      {inspectAction && inspectDetail && (
        <div className="mp-modal-backdrop" onClick={() => setInspectAction(null)}>
          <div className="mp-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Sparkles size={17} /> {inspectAction.label}
                </h3>
                <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 3 }}>
                  <code style={{ fontFamily: 'var(--font-mono)' }}>{inspectAction.action}</code> · 自动指标内省 · 有效成功率{' '}
                  <strong>{fmtPct(inspectAction.effective_success_rate)}</strong>（有效样本 {fmtNum(inspectAction.effective_runs)}）
                </div>
              </div>
              <button type="button" className="mp-btn" onClick={() => setInspectAction(null)}>
                <X size={15} /> 关闭
              </button>
            </div>

            {inspectDetail.numeric.length > 0 && (
              <div style={{ marginBottom: 18 }}>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>自动发现的数值指标</div>
                <div className="mp-kpi-grid">
                  {inspectDetail.numeric.map((nm) => (
                    <div key={nm.key} className="mp-card-soft" style={{ padding: 14 }}>
                      <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{nm.label}</div>
                      <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>
                        {nm.p50 !== null ? nm.p50 : nm.avg}
                        <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--ink-muted)', marginLeft: 4 }}>p50</span>
                      </div>
                      <div style={{ fontSize: 11.5, color: 'var(--ink-secondary)', marginTop: 4 }}>
                        均值 {nm.avg} · 累计 {fmtNum(nm.sum)} · n={fmtNum(nm.samples)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {inspectDetail.categorical.length > 0 && (
              <div className="mp-grid-2">
                {inspectDetail.categorical.map((cm) => (
                  <div key={cm.key} className="mp-card-soft" style={{ padding: 16 }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>
                      维度拆解：{cm.label} <span style={{ fontSize: 11, color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)' }}>({cm.key})</span>
                    </div>
                    <table className="mp-table">
                      <thead>
                        <tr>
                          <th>取值</th>
                          <th className="mp-num">场次</th>
                          <th className="mp-num">有效成功率</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cm.values.map((v) => (
                          <tr key={v.value}>
                            <td style={{ fontWeight: 600 }}>{v.label}</td>
                            <td className="mp-num">{fmtNum(v.total)}</td>
                            <td className="mp-num">{fmtPct(v.success_rate)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
