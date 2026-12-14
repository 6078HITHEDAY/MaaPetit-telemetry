import { useEffect, useState } from 'react';
import { ArrowRight, GitCompare } from 'lucide-react';
import { api, fmtDur, fmtNum, fmtPct, fmtPp } from '../api';
import type { ReleaseDiffData } from '../types';

interface Props {
  days: number;
}

export function DiffTab({ days }: Props) {
  const [baseVer, setBaseVer] = useState('');
  const [targetVer, setTargetVer] = useState('');
  const [diff, setDiff] = useState<ReleaseDiffData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .diff(Math.max(days, 14), baseVer, targetVer)
      .then((res) => {
        if (!active) return;
        setDiff(res);
        if (!baseVer && res.base_version) setBaseVer(res.base_version);
        if (!targetVer && res.target_version) setTargetVer(res.target_version);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [days, baseVer, targetVer]);

  const versions = diff?.versions ?? [];

  return (
    <>
      <div className="mp-card">
        <div className="mp-card-head">
          <div>
            <h2 className="mp-card-title"><GitCompare size={18} /> 双版本质量对照（Release Diff）</h2>
            <p className="mp-card-sub">对比任意两个版本的综合成功率、异常率、单任务变化与钓鱼效率 Delta</p>
          </div>
          <div className="mp-controls">
            <select className="mp-select" value={baseVer} onChange={(e) => setBaseVer(e.target.value)}>
              {versions.map((v) => <option key={v} value={v}>基准: {v}</option>)}
            </select>
            <ArrowRight size={15} color="var(--ink-muted)" />
            <select className="mp-select" value={targetVer} onChange={(e) => setTargetVer(e.target.value)}>
              {versions.map((v) => <option key={v} value={v}>目标: {v}</option>)}
            </select>
          </div>
        </div>

        {loading && !diff ? (
          <div className="mp-empty">正在计算双版本差异...</div>
        ) : !diff?.available || !diff.overview ? (
          <div className="mp-empty">请选择两个不同的有样本版本进行对照</div>
        ) : (
          <div className="mp-kpi-grid">
            <div className="mp-card-soft">
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>有效成功率变化</div>
              <div style={{ fontSize: 24, fontWeight: 800, marginTop: 4 }}>
                {fmtPct(diff.overview.base_rate)} → {fmtPct(diff.overview.target_rate)}
              </div>
              <span className={`mp-chip ${(diff.overview.rate_delta ?? 0) >= 0 ? 'mp-chip-ok' : 'mp-chip-err'}`} style={{ marginTop: 6 }}>
                {fmtPp(diff.overview.rate_delta)}
              </span>
            </div>

            <div className="mp-card-soft">
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>异常崩溃率变化</div>
              <div style={{ fontSize: 24, fontWeight: 800, marginTop: 4 }}>
                {fmtPct(diff.overview.base_exc_rate)} → {fmtPct(diff.overview.target_exc_rate)}
              </div>
              <span className={`mp-chip ${(diff.overview.exc_rate_delta ?? 0) <= 0 ? 'mp-chip-ok' : 'mp-chip-err'}`} style={{ marginTop: 6 }}>
                {fmtPp(diff.overview.exc_rate_delta)}
              </span>
            </div>

            <div className="mp-card-soft">
              <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>活跃客户端对比</div>
              <div style={{ fontSize: 24, fontWeight: 800, marginTop: 4 }}>
                {fmtNum(diff.overview.base_clients)} → {fmtNum(diff.overview.target_clients)}
              </div>
              <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 4 }}>
                事件 {fmtNum(diff.overview.base_events)} → {fmtNum(diff.overview.target_events)}
              </div>
            </div>
          </div>
        )}
      </div>

      {diff?.available && (diff.fishing?.length ?? 0) > 0 && (
        <div className="mp-card">
          <div className="mp-card-head">
            <h2 className="mp-card-title">钓鱼模式版本对比</h2>
          </div>
          <div className="mp-grid-3">
            {diff.fishing!.map((f) => (
              <div key={f.mode} className="mp-card-soft">
                <div style={{ fontWeight: 700, marginBottom: 8 }}>{f.label}</div>
                <div style={{ fontSize: 13, color: 'var(--ink-secondary)' }}>
                  条/小时：<strong>{f.base_cph ?? '—'}</strong> → <strong>{f.target_cph ?? '—'}</strong>
                  {f.cph_delta !== null && (
                    <span className={`mp-chip ${f.cph_delta >= 0 ? 'mp-chip-ok' : 'mp-chip-err'}`} style={{ marginLeft: 8 }}>
                      {f.cph_delta >= 0 ? `+${f.cph_delta}` : f.cph_delta}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 13, color: 'var(--ink-secondary)', marginTop: 6 }}>
                  上鱼率：<strong>{fmtPct(f.base_cast_rate)}</strong> → <strong>{fmtPct(f.target_cast_rate)}</strong>
                  {f.cast_rate_delta !== null && (
                    <span className={`mp-chip ${f.cast_rate_delta >= 0 ? 'mp-chip-ok' : 'mp-chip-err'}`} style={{ marginLeft: 8 }}>
                      {fmtPp(f.cast_rate_delta)}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginTop: 6 }}>
                  有效场次：{fmtNum(f.base_sessions)} → {fmtNum(f.target_sessions)}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {diff?.available && (diff.features?.length ?? 0) > 0 && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title">分任务成功率与耗时对比</h2>
              <p className="mp-card-sub">按成功率变化升序排列（优先暴露潜在回归项）</p>
            </div>
          </div>
          <div className="mp-table-wrap">
            <table className="mp-table">
              <thead>
                <tr>
                  <th>任务</th>
                  <th className="mp-num">{diff.base_version} 样本</th>
                  <th className="mp-num">{diff.target_version} 样本</th>
                  <th className="mp-num">基准成功率</th>
                  <th className="mp-num">目标成功率</th>
                  <th className="mp-num">变化</th>
                  <th className="mp-num">中位耗时</th>
                </tr>
              </thead>
              <tbody>
                {diff.features!.map((r) => (
                  <tr key={r.action}>
                    <td style={{ fontWeight: 700 }}>{r.label}</td>
                    <td className="mp-num">{fmtNum(r.base_runs)}</td>
                    <td className="mp-num">{fmtNum(r.target_runs)}</td>
                    <td className="mp-num">{fmtPct(r.base_rate)}</td>
                    <td className="mp-num">{fmtPct(r.target_rate)}</td>
                    <td className="mp-num">
                      {r.rate_delta !== null ? (
                        <span className={`mp-chip ${r.rate_delta >= 0 ? 'mp-chip-ok' : r.rate_delta <= -0.1 ? 'mp-chip-err' : 'mp-chip-warn'}`}>
                          {fmtPp(r.rate_delta)}
                        </span>
                      ) : '—'}
                    </td>
                    <td className="mp-num">{fmtDur(r.base_dur_p50)} → {fmtDur(r.target_dur_p50)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
}
