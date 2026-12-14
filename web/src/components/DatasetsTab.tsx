import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Eye,
  EyeOff,
  History,
  Lock,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { api, fmtEpoch, fmtNum } from '../api';
import type {
  DatasetAuditRow,
  DatasetClassSpec,
  DatasetInfo,
  DatasetItem,
  DatasetItemsResponse,
} from '../types';

const PAGE_SIZE = 24;

function fmtMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function SegMaskOverlay({
  maskUrl,
  classes,
}: {
  maskUrl: string;
  classes: DatasetClassSpec[];
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let active = true;
    const img = new Image();
    img.crossOrigin = 'use-credentials';
    img.onload = () => {
      if (!active || !canvasRef.current) return;
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const cvs = canvasRef.current;
      cvs.width = w;
      cvs.height = h;
      const ctx = cvs.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0);
      const idata = ctx.getImageData(0, 0, w, h);
      const data = idata.data;
      const lut = new Map<number, [number, number, number, number]>();
      for (const c of classes) {
        lut.set(c.id, c.color);
      }
      for (let i = 0; i < data.length; i += 4) {
        const cls = data[i];
        const col = lut.get(cls);
        if (col && col[3] > 0) {
          data[i] = col[0];
          data[i + 1] = col[1];
          data[i + 2] = col[2];
          data[i + 3] = col[3];
        } else {
          data[i + 3] = 0;
        }
      }
      ctx.putImageData(idata, 0, 0);
    };
    img.src = maskUrl;
    return () => {
      active = false;
    };
  }, [maskUrl, classes]);

  return (
    <canvas
      ref={canvasRef}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        objectFit: 'contain',
        pointerEvents: 'none',
      }}
    />
  );
}

function AnnotatedPreview({
  item,
  dataset,
  showOverlay,
  contain = false,
}: {
  item: DatasetItem;
  dataset: DatasetInfo;
  showOverlay: boolean;
  contain?: boolean;
}) {
  const imgUrl = `/api/datasets/file?id=${encodeURIComponent(item.image_token)}`;
  const maskUrl = item.mask_token ? `/api/datasets/file?id=${encodeURIComponent(item.mask_token)}` : '';
  const colorMap = new Map(dataset.classes.map((c) => [c.id, c]));

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: contain ? undefined : '16 / 9',
        background: '#0b1220',
        overflow: 'hidden',
      }}
    >
      <img
        src={imgUrl}
        alt={item.name}
        loading="lazy"
        style={{
          width: '100%',
          height: contain ? 'auto' : '100%',
          maxHeight: contain ? '66vh' : undefined,
          objectFit: contain ? 'contain' : 'fill',
          display: 'block',
        }}
      />
      {showOverlay && dataset.task_type === 'seg' && maskUrl && (
        <SegMaskOverlay maskUrl={maskUrl} classes={dataset.classes} />
      )}
      {showOverlay && dataset.task_type === 'det' && item.boxes.length > 0 && (
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            pointerEvents: 'none',
          }}
        >
          {item.boxes.map((b, idx) => {
            const c = colorMap.get(b.cls);
            const stroke = c ? `rgb(${c.color[0]},${c.color[1]},${c.color[2]})` : '#34D399';
            const x = (b.cx - b.w / 2) * 100;
            const y = (b.cy - b.h / 2) * 100;
            return (
              <rect
                key={idx}
                x={x}
                y={y}
                width={b.w * 100}
                height={b.h * 100}
                fill="none"
                stroke={stroke}
                strokeWidth={contain ? 0.45 : 0.75}
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
        </svg>
      )}
    </div>
  );
}

export function DatasetsTab() {
  const [datasets, setDatasets] = useState<DatasetInfo[]>([]);
  const [audit, setAudit] = useState<DatasetAuditRow[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [error, setError] = useState('');

  const [activeId, setActiveId] = useState('');
  const [split, setSplit] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [showOverlay, setShowOverlay] = useState(true);

  const [itemsRes, setItemsRes] = useState<DatasetItemsResponse | null>(null);
  const [loadingItems, setLoadingItems] = useState(false);
  const [selected, setSelected] = useState<DatasetItem | null>(null);

  useEffect(() => {
    setLoadingList(true);
    api
      .datasetsList()
      .then((res) => {
        setDatasets(res.datasets || []);
        setAudit(res.audit_log || []);
        if ((res.datasets || []).length > 0) {
          setActiveId(res.datasets[0].id);
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoadingList(false));
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let active = true;
    setLoadingItems(true);
    api
      .datasetItems({
        dataset: activeId,
        split: split === 'all' ? undefined : split,
        q: search || undefined,
        offset,
        limit: PAGE_SIZE,
      })
      .then((res) => {
        if (active) setItemsRes(res);
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLoadingItems(false);
      });
    return () => {
      active = false;
    };
  }, [activeId, split, search, offset]);

  const activeDs = datasets.find((d) => d.id === activeId) || null;
  const totalMatched = itemsRes?.total_matched ?? 0;

  return (
    <>
      {error && (
        <div className="mp-alert mp-alert-err">
          <span>加载私有数据集失败：{error}</span>
        </div>
      )}

      <div className="mp-card">
        <div className="mp-card-head">
          <div>
            <h2 className="mp-card-title"><Database size={18} /> 私有手标训练数据集库（L3 维护者及以上）</h2>
            <p className="mp-card-sub">
              收录 MaaPetit 4 套最新训练主干手标集；入库前已统一遮黑右下角玩家 UID 并剥离本机路径，所有 ZIP 下载均记录操作审计
            </p>
          </div>
          <span className="mp-chip mp-chip-ok">
            <Lock size={12} /> L3 严格隔离 · <ShieldCheck size={12} /> UID 已遮黑
          </span>
        </div>

        {loadingList ? (
          <div className="mp-empty">正在读取私有手标数据集目录...</div>
        ) : datasets.length === 0 ? (
          <div className="mp-empty">服务端尚未挂载手标数据集目录</div>
        ) : (
          <div className="mp-grid-2">
            {datasets.map((ds) => {
              const isAct = ds.id === activeId;
              return (
                <div
                  key={ds.id}
                  className="mp-card-soft"
                  style={{
                    padding: 18,
                    borderColor: isAct ? 'var(--accent-solid)' : 'var(--border-subtle)',
                    background: isAct ? 'var(--bg-elevated)' : 'var(--bg-soft)',
                    boxShadow: isAct ? 'var(--card-shadow-sm)' : 'none',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                    <div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 4 }}>
                        <strong style={{ fontSize: 15.5 }}>{ds.title}</strong>
                        <span className={`mp-chip ${ds.task_type === 'det' ? 'mp-chip-info' : ''}`}>
                          {ds.task_type === 'det' ? 'YOLO 检测' : '语义分割'}
                        </span>
                      </div>
                      <div style={{ fontSize: 12.5, color: 'var(--ink-secondary)', lineHeight: 1.5 }}>{ds.subtitle}</div>
                    </div>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)', flexShrink: 0 }}>
                      {fmtMb(ds.zip_size_bytes)}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
                    <span className="mp-chip mp-chip-muted">总计 {fmtNum(ds.total_images)} 张</span>
                    {Object.entries(ds.splits).map(([sp, cnt]) => (
                      <span key={sp} className="mp-chip mp-chip-muted">
                        {sp}: {fmtNum(cnt)}
                      </span>
                    ))}
                    {ds.total_boxes ? (
                      <span className="mp-chip mp-chip-ok">标注框 {fmtNum(ds.total_boxes)}</span>
                    ) : null}
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10, fontSize: 11.5, color: 'var(--ink-muted)' }}>
                    {ds.classes
                      .filter((c) => c.color[3] > 0)
                      .map((c) => (
                        <span key={c.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <span
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: 3,
                              background: `rgb(${c.color[0]},${c.color[1]},${c.color[2]})`,
                              display: 'inline-block',
                            }}
                          />
                          {c.label}
                        </span>
                      ))}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 14 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--ink-muted)' }}>
                      SHA256: {ds.zip_sha256.slice(0, 12)}…
                    </span>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className={`mp-btn mp-btn-sm ${isAct ? 'mp-btn-primary' : ''}`}
                        onClick={() => {
                          setActiveId(ds.id);
                          setSplit('all');
                          setSearch('');
                          setSearchInput('');
                          setOffset(0);
                        }}
                      >
                        <Eye size={13} /> {isAct ? '正在浏览' : '浏览标注'}
                      </button>
                      <a
                        href={`/api/datasets/download?dataset=${encodeURIComponent(ds.id)}`}
                        className="mp-btn mp-btn-sm"
                        style={{ textDecoration: 'none' }}
                      >
                        <Download size={13} /> 下载 ZIP
                      </a>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Interactive Annotation Browser */}
      {activeDs && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h3 className="mp-card-title">{activeDs.title} · 标注抽检浏览器</h3>
              <p className="mp-card-sub">
                点击任意样本可放大查看原图与标注叠加；{activeDs.task_type === 'seg' ? '浏览器实时渲染语义掩码层' : '浏览器实时叠加 YOLO 检测框'}
              </p>
            </div>
            <button
              type="button"
              className={`mp-btn mp-btn-sm ${showOverlay ? 'mp-btn-primary' : ''}`}
              onClick={() => setShowOverlay((v) => !v)}
            >
              {showOverlay ? <Eye size={13} /> : <EyeOff size={13} />}
              {showOverlay ? '标注叠加：开' : '标注叠加：关'}
            </button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 16 }}>
            <div className="mp-seg">
              <button
                type="button"
                className={split === 'all' ? 'active' : ''}
                onClick={() => {
                  setSplit('all');
                  setOffset(0);
                }}
              >
                全部 ({fmtNum(activeDs.total_images)})
              </button>
              {Object.entries(activeDs.splits).map(([sp, cnt]) => (
                <button
                  key={sp}
                  type="button"
                  className={split === sp ? 'active' : ''}
                  onClick={() => {
                    setSplit(sp);
                    setOffset(0);
                  }}
                >
                  {sp} ({fmtNum(cnt)})
                </button>
              ))}
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSearch(searchInput.trim());
                setOffset(0);
              }}
              style={{ display: 'flex', gap: 6, flex: '1 1 200px', maxWidth: 320 }}
            >
              <input
                className="mp-input"
                style={{ flex: 1 }}
                placeholder="按文件名筛选..."
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              <button type="submit" className="mp-btn">
                <Search size={13} />
              </button>
            </form>

            <span style={{ marginLeft: 'auto', fontSize: 12.5, color: 'var(--ink-muted)' }}>
              匹配 {fmtNum(totalMatched)} 张
            </span>
          </div>

          {loadingItems && !itemsRes ? (
            <div className="mp-empty">正在加载标注样本...</div>
          ) : itemsRes && itemsRes.items.length === 0 ? (
            <div className="mp-empty">当前筛选下暂无样本</div>
          ) : itemsRes ? (
            <>
              <div className="mp-gallery">
                {itemsRes.items.map((item) => (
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
                    <AnnotatedPreview item={item} dataset={activeDs} showOverlay={showOverlay} />
                    <div className="mp-sample-body">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            fontFamily: 'var(--font-mono)',
                            fontSize: 11.5,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={item.name}
                        >
                          {item.name}
                        </span>
                        <span className="mp-chip mp-chip-muted">{item.split}</span>
                      </div>
                      {activeDs.task_type === 'det' && (
                        <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>
                          标注框：{item.box_count} 个
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {totalMatched > PAGE_SIZE && (
                <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 12, marginTop: 20 }}>
                  <button
                    type="button"
                    className="mp-btn"
                    disabled={offset <= 0 || loadingItems}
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
                    disabled={offset + PAGE_SIZE >= totalMatched || loadingItems}
                    onClick={() => setOffset(offset + PAGE_SIZE)}
                  >
                    下一页 <ChevronRight size={15} />
                  </button>
                </div>
              )}
            </>
          ) : null}
        </div>
      )}

      {/* Owner Download Audit Log */}
      {audit.length > 0 && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h3 className="mp-card-title"><History size={16} /> 数据集下载审计日志（仅 Owner 可见）</h3>
              <p className="mp-card-sub">每次 ZIP 下载自动记录操作人与时间</p>
            </div>
          </div>
          <div className="mp-table-wrap">
            <table className="mp-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>操作人</th>
                  <th>层级</th>
                  <th>数据集</th>
                  <th>动作</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((row, idx) => (
                  <tr key={`${row.ts}-${idx}`}>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)' }}>{fmtEpoch(row.ts)}</td>
                    <td style={{ fontWeight: 700 }}>@{row.actor}</td>
                    <td><span className="mp-chip mp-chip-muted">{row.tier}</span></td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12.5 }}>{row.dataset_id}</td>
                    <td><span className="mp-chip mp-chip-info">{row.action}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* High-Res Lightbox */}
      {selected && activeDs && (
        <div className="mp-modal-backdrop" onClick={() => setSelected(null)}>
          <div className="mp-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 10 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, fontFamily: 'var(--font-mono)' }}>{selected.name}</h3>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
                  {activeDs.title} · split: {selected.split}
                  {activeDs.task_type === 'det' ? ` · ${selected.box_count} 个标注框` : ''}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className={`mp-btn mp-btn-sm ${showOverlay ? 'mp-btn-primary' : ''}`}
                  onClick={() => setShowOverlay((v) => !v)}
                >
                  {showOverlay ? '隐藏标注层' : '显示标注层'}
                </button>
                <button type="button" className="mp-btn mp-btn-sm" onClick={() => setSelected(null)}>
                  <X size={15} /> 关闭
                </button>
              </div>
            </div>
            <div style={{ borderRadius: 14, overflow: 'hidden' }}>
              <AnnotatedPreview item={selected} dataset={activeDs} showOverlay={showOverlay} contain />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
