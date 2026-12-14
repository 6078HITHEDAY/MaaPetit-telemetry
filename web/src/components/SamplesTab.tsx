import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Image as ImageIcon, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { api, fmtNum } from '../api';
import type { SampleItem, SamplesResponse } from '../types';

const PAGE_SIZE = 24;

export function SamplesTab() {
  const [scene, setScene] = useState('');
  const [event, setEvent] = useState('');
  const [lighting, setLighting] = useState('');
  const [version, setVersion] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<SamplesResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<SampleItem | null>(null);

  const load = async (opts?: { resetOffset?: boolean }) => {
    const nextOffset = opts?.resetOffset ? 0 : offset;
    if (opts?.resetOffset && offset !== 0) {
      setOffset(0);
    }
    setLoading(true);
    setError('');
    try {
      const res = await api.samples({
        scene: scene || undefined,
        event: event || undefined,
        lighting: lighting || undefined,
        version: version || undefined,
        offset: nextOffset,
        limit: PAGE_SIZE,
      });
      setData(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene, event, lighting, version, offset]);

  const handleFilterChange = (setter: (v: string) => void) => (val: string) => {
    setter(val);
    setOffset(0);
  };

  const totalMatched = data?.total_matched ?? 0;
  const pageStart = totalMatched === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(totalMatched, offset + PAGE_SIZE);

  return (
    <>
      <div className="mp-card">
        <div className="mp-card-head">
          <div>
            <h2 className="mp-card-title"><ImageIcon size={18} /> 视觉场景脱敏采样库（L3 维护者只读）</h2>
            <p className="mp-card-sub">
              仅展示已自动遮黑右下角玩家 UID 的视觉场景采样图（海钓 / 鱼塘 / 砍树 / 集市），不暴露任何客户端哈希或故障日志压缩包
            </p>
          </div>
          <span className="mp-chip mp-chip-ok">
            <ShieldCheck size={13} /> UID 已遮黑 · 只读隔离
          </span>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', marginBottom: 16 }}>
          <select
            className="mp-select"
            value={scene}
            onChange={(e) => {
              setScene(e.target.value);
              setEvent('');
              setOffset(0);
            }}
          >
            <option value="">全部场景 ({fmtNum(data?.total_all ?? 0)})</option>
            {(data?.facets.scenes || []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({fmtNum(s.count)})
              </option>
            ))}
          </select>

          <select
            className="mp-select"
            value={event}
            onChange={(e) => handleFilterChange(setEvent)(e.target.value)}
          >
            <option value="">全部事件类型</option>
            {(data?.facets.events || [])
              .filter((ev) => !scene || ev.scene === scene)
              .map((ev) => (
                <option key={ev.id} value={ev.id}>
                  {ev.label} ({fmtNum(ev.count)})
                </option>
              ))}
          </select>

          <select
            className="mp-select"
            value={lighting}
            onChange={(e) => handleFilterChange(setLighting)(e.target.value)}
          >
            <option value="">全部光照时段</option>
            {(data?.facets.lighting || []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.label} ({fmtNum(l.count)})
              </option>
            ))}
          </select>

          <select
            className="mp-select"
            value={version}
            onChange={(e) => handleFilterChange(setVersion)(e.target.value)}
          >
            <option value="">全部版本</option>
            {(data?.facets.versions || []).map((v) => (
              <option key={v.id} value={v.id}>
                v{v.id} ({fmtNum(v.count)})
              </option>
            ))}
          </select>

          <button type="button" className="mp-btn" onClick={() => load()} disabled={loading}>
            <RefreshCw size={14} /> 刷新
          </button>

          <span style={{ marginLeft: 'auto', fontSize: 12.5, color: 'var(--ink-muted)' }}>
            显示 {pageStart}–{pageEnd} / 共 {fmtNum(totalMatched)} 张
          </span>
        </div>

        {error && (
          <div className="mp-alert mp-alert-err" style={{ marginBottom: 14 }}>
            <span>加载视觉样本失败：{error}</span>
          </div>
        )}

        {loading && !data ? (
          <div className="mp-empty">正在扫描脱敏视觉采样库...</div>
        ) : data && data.items.length === 0 ? (
          <div className="mp-empty">当前筛选条件下暂无采样截图</div>
        ) : data ? (
          <>
            <div className="mp-gallery">
              {data.items.map((item) => (
                <div
                  key={item.id}
                  className="mp-sample-card"
                  onClick={() => setSelected(item)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') setSelected(item);
                  }}
                >
                  <div className="mp-sample-img-wrap">
                    <img
                      src={`/api/samples/image?id=${encodeURIComponent(item.id)}`}
                      alt={item.event_label}
                      loading="lazy"
                    />
                  </div>
                  <div className="mp-sample-body">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <strong style={{ fontSize: 13 }}>{item.event_label}</strong>
                      <span className="mp-chip mp-chip-muted">{item.lighting_label}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                      <span>{item.scene_label} · v{item.version}</span>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{item.ts}</span>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {totalMatched > PAGE_SIZE && (
              <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 12, marginTop: 20 }}>
                <button
                  type="button"
                  className="mp-btn"
                  disabled={offset <= 0 || loading}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                >
                  <ChevronLeft size={15} /> 上一页
                </button>
                <span style={{ fontSize: 13, color: 'var(--ink-secondary)', fontFamily: 'var(--font-mono)' }}>
                  {Math.floor(offset / PAGE_SIZE) + 1} / {Math.ceil(totalMatched / PAGE_SIZE)}
                </span>
                <button
                  type="button"
                  className="mp-btn"
                  disabled={offset + PAGE_SIZE >= totalMatched || loading}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                >
                  下一页 <ChevronRight size={15} />
                </button>
              </div>
            )}
          </>
        ) : null}
      </div>

      {selected && (
        <div className="mp-modal-backdrop" onClick={() => setSelected(null)}>
          <div className="mp-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800 }}>
                  {selected.event_label} · {selected.scene_label}
                </h3>
                <div style={{ fontSize: 12.5, color: 'var(--ink-muted)', marginTop: 3 }}>
                  {selected.lighting_label} · v{selected.version} · {selected.ts} · {selected.size_kb} KB
                </div>
              </div>
              <button type="button" className="mp-btn" onClick={() => setSelected(null)}>
                <X size={16} /> 关闭
              </button>
            </div>
            <div style={{ borderRadius: 16, overflow: 'hidden', background: '#0b1220', marginBottom: 14 }}>
              <img
                src={`/api/samples/image?id=${encodeURIComponent(selected.id)}`}
                alt={selected.event_label}
                style={{ width: '100%', maxHeight: '64vh', objectFit: 'contain', display: 'block' }}
              />
            </div>
            {Object.keys(selected.meta || {}).length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {Object.entries(selected.meta).map(([k, v]) => (
                  <span key={k} className="mp-chip mp-chip-info">
                    {k}: {String(v)}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
