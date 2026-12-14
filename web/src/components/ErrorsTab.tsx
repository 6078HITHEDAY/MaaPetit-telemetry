import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Archive,
  Bug,
  Check,
  CheckCircle2,
  ChevronRight,
  Download,
  FileText,
  RefreshCw,
  Search,
  Send,
  Terminal,
  X,
} from 'lucide-react';
import { api, fmtDur, fmtEpoch, fmtNum } from '../api';
import type {
  BundleInspectResponse,
  BundlesListResponse,
  ErrorDetailResponse,
  ErrorsData,
  GlitchTipLogsResponse,
  Permissions,
  TelemetryFailuresResponse,
} from '../types';

interface Props {
  days: number;
  version: string;
  permissions: Permissions;
}

type SubTab = 'issues' | 'logs' | 'telemetry' | 'bundles';

function fmtSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function ErrorsTab({ days, version, permissions }: Props) {
  const canTriage = Boolean(permissions.errors_triage);
  const canBundles = Boolean(permissions.bundles);

  const [sub, setSub] = useState<SubTab>('issues');

  // 1. GlitchTip Issues state
  const [status, setStatus] = useState<'unresolved' | 'resolved' | 'ignored' | 'all'>('unresolved');
  const [issuesData, setIssuesData] = useState<ErrorsData | null>(null);
  const [loadingIssues, setLoadingIssues] = useState(false);
  const [issuesErr, setIssuesErr] = useState('');

  const [detail, setDetail] = useState<ErrorDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [noteInput, setNoteInput] = useState('');
  const [triageBusy, setTriageBusy] = useState(false);
  const [toast, setToast] = useState('');

  // 2. GlitchTip Structured Logs state
  const [logHours, setLogHours] = useState<number>(24);
  const [logLevel, setLogLevel] = useState<string>('');
  const [logQueryInput, setLogQueryInput] = useState<string>('');
  const [logQuery, setLogQuery] = useState<string>('');
  const [logTraceId, setLogTraceId] = useState<string>('');
  const [logsRes, setLogsRes] = useState<GlitchTipLogsResponse | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [expandedLogId, setExpandedLogId] = useState<string>('');

  // 3. Telemetry Failures JSONL feed state
  const [tfOutcome, setTfOutcome] = useState<'all' | 'exception' | 'failed'>('exception');
  const [tfAction, setTfAction] = useState<string>('');
  const [tfRes, setTfRes] = useState<TelemetryFailuresResponse | null>(null);
  const [loadingTf, setLoadingTf] = useState(false);

  // 4. L3 Failure Bundles (ZIP) state
  const [bundlesRes, setBundlesRes] = useState<BundlesListResponse | null>(null);
  const [loadingBundles, setLoadingBundles] = useState(false);
  const [inspectBundleName, setInspectBundleName] = useState<string>('');
  const [bundleDetail, setBundleDetail] = useState<BundleInspectResponse | null>(null);
  const [loadingBundleDetail, setLoadingBundleDetail] = useState(false);

  const loadIssues = useCallback(async () => {
    setLoadingIssues(true);
    setIssuesErr('');
    try {
      setIssuesData(await api.errors(status, 50));
    } catch (e) {
      setIssuesErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingIssues(false);
    }
  }, [status]);

  useEffect(() => {
    if (sub === 'issues') loadIssues();
  }, [sub, loadIssues]);

  const openIssueDetail = async (id: string) => {
    if (!id) return;
    setLoadingDetail(true);
    setToast('');
    try {
      setDetail(await api.errorDetail(id));
    } catch (e) {
      setIssuesErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleStatusUpdate = async (nextStatus: 'resolved' | 'unresolved' | 'ignored') => {
    if (!detail || !canTriage) return;
    setTriageBusy(true);
    setToast('');
    try {
      await api.errorAction({ id: detail.issue.id, action: 'status', status: nextStatus });
      setToast(`已更新 ${detail.issue.short_id} 状态为 ${nextStatus}`);
      await openIssueDetail(detail.issue.id);
      loadIssues();
    } catch (e) {
      setIssuesErr(e instanceof Error ? e.message : String(e));
    } finally {
      setTriageBusy(false);
    }
  };

  const handleAddNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !canTriage || !noteInput.trim()) return;
    setTriageBusy(true);
    setToast('');
    try {
      await api.errorAction({ id: detail.issue.id, action: 'note', text: noteInput.trim() });
      setNoteInput('');
      setToast('已写入排查备注至 GlitchTip');
      await openIssueDetail(detail.issue.id);
    } catch (err) {
      setIssuesErr(err instanceof Error ? err.message : String(err));
    } finally {
      setTriageBusy(false);
    }
  };

  const loadLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      setLogsRes(
        await api.logs({
          q: logQuery || undefined,
          level: logLevel || undefined,
          trace_id: logTraceId || undefined,
          hours: logHours,
          limit: 40,
        })
      );
    } catch (e) {
      setLogsRes({ available: false, reason: e instanceof Error ? e.message : String(e), logs: [] });
    } finally {
      setLoadingLogs(false);
    }
  }, [logQuery, logLevel, logTraceId, logHours]);

  useEffect(() => {
    if (sub === 'logs') loadLogs();
  }, [sub, loadLogs]);

  const loadTelemetryFailures = useCallback(async () => {
    setLoadingTf(true);
    try {
      setTfRes(
        await api.telemetryFailures({
          days,
          version: version || undefined,
          action: tfAction || undefined,
          outcome: tfOutcome,
          limit: 80,
        })
      );
    } catch {
      setTfRes(null);
    } finally {
      setLoadingTf(false);
    }
  }, [days, version, tfAction, tfOutcome]);

  useEffect(() => {
    if (sub === 'telemetry') loadTelemetryFailures();
  }, [sub, loadTelemetryFailures]);

  const loadBundles = useCallback(async () => {
    if (!canBundles) return;
    setLoadingBundles(true);
    try {
      setBundlesRes(await api.bundlesList(40));
    } finally {
      setLoadingBundles(false);
    }
  }, [canBundles]);

  useEffect(() => {
    if (sub === 'bundles' && canBundles) loadBundles();
  }, [sub, canBundles, loadBundles]);

  const openBundleInspector = async (bundleName: string) => {
    if (!canBundles || !bundleName) return;
    setInspectBundleName(bundleName);
    setLoadingBundleDetail(true);
    setBundleDetail(null);
    try {
      setBundleDetail(await api.bundleInspect(bundleName));
    } finally {
      setLoadingBundleDetail(false);
    }
  };

  const jumpToTraceLogs = (traceId: string) => {
    setDetail(null);
    setLogTraceId(traceId);
    setLogHours(72);
    setSub('logs');
  };

  const maxCount = Math.max(1, ...(issuesData?.issues.map((i) => i.count) || [1]));

  return (
    <>
      {/* Sub-Navigation Bar */}
      <div className="mp-card" style={{ padding: '12px 18px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            <button
              type="button"
              className={`mp-btn mp-btn-sm ${sub === 'issues' ? 'mp-btn-primary' : ''}`}
              onClick={() => setSub('issues')}
            >
              <Bug size={13} /> GlitchTip 异常榜
            </button>
            <button
              type="button"
              className={`mp-btn mp-btn-sm ${sub === 'logs' ? 'mp-btn-primary' : ''}`}
              onClick={() => setSub('logs')}
            >
              <Terminal size={13} /> 结构化报错日志
            </button>
            <button
              type="button"
              className={`mp-btn mp-btn-sm ${sub === 'telemetry' ? 'mp-btn-primary' : ''}`}
              onClick={() => setSub('telemetry')}
            >
              <Activity size={13} /> 遥测异常流水
            </button>
            {canBundles && (
              <button
                type="button"
                className={`mp-btn mp-btn-sm ${sub === 'bundles' ? 'mp-btn-primary' : ''}`}
                onClick={() => setSub('bundles')}
              >
                <Archive size={13} /> 故障诊断包 (ZIP) <span style={{ fontSize: 10.5, opacity: 0.8 }}>L3</span>
              </button>
            )}
          </div>
          <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
            全部堆栈与日志正文均已自动脱敏本机路径、IP 与 UID
          </span>
        </div>
      </div>

      {/* 1. GLITCHTIP ISSUES */}
      {sub === 'issues' && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title"><Bug size={18} /> GlitchTip 脱敏异常榜（点击任意行展开堆栈与上下文）</h2>
              <p className="mp-card-sub">
                直连同机 GlitchTip，支持查看脱敏堆栈、硬件与任务参数、关联日志{canBundles ? '及 L3 故障诊断包' : ''}
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <div className="mp-seg">
                {([
                  ['unresolved', '未解决'],
                  ['resolved', '已解决'],
                  ['ignored', '已忽略'],
                  ['all', '全部'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={status === key ? 'active' : ''}
                    onClick={() => setStatus(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button type="button" className="mp-btn" onClick={loadIssues} disabled={loadingIssues}>
                <RefreshCw size={14} /> 刷新
              </button>
            </div>
          </div>

          {issuesErr && (
            <div className="mp-alert mp-alert-err" style={{ marginBottom: 14 }}>
              <AlertTriangle size={16} />
              <span>{issuesErr}</span>
            </div>
          )}

          {issuesData && !issuesData.available && (
            <div className="mp-alert mp-alert-warn" style={{ marginBottom: 14 }}>
              <AlertTriangle size={16} />
              <span>GlitchTip 数据源暂不可用（{issuesData.reason || '未配置或超时'}）。</span>
            </div>
          )}

          {loadingIssues && !issuesData ? (
            <div className="mp-empty">正在读取脱敏异常榜...</div>
          ) : issuesData && issuesData.issues.length === 0 ? (
            <div className="mp-empty">
              <CheckCircle2 size={24} style={{ marginBottom: 8, color: 'var(--ok-ink)' }} />
              <div>当前筛选下暂无异常记录</div>
            </div>
          ) : issuesData ? (
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th style={{ width: 100 }}>编号</th>
                    <th>归属模块</th>
                    <th>异常摘要</th>
                    <th style={{ width: 165 }}>上报频次</th>
                    <th style={{ width: 145 }}>最近出现</th>
                    <th style={{ width: 78 }}>状态</th>
                    <th style={{ width: 28 }} />
                  </tr>
                </thead>
                <tbody>
                  {issuesData.issues.map((it) => {
                    const pct = Math.max(4, Math.round((it.count / maxCount) * 100));
                    const levelChip =
                      it.level === 'fatal' || it.level === 'error'
                        ? 'mp-chip-err'
                        : it.level === 'warning'
                        ? 'mp-chip-warn'
                        : 'mp-chip-info';
                    return (
                      <tr
                        key={it.id || it.short_id}
                        style={{ cursor: it.id ? 'pointer' : 'default' }}
                        onClick={() => it.id && openIssueDetail(it.id)}
                      >
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)' }}>
                          {it.short_id}
                        </td>
                        <td>
                          <span className="mp-chip mp-chip-muted">{it.action_label || it.action || '通用'}</span>
                        </td>
                        <td>
                          <div style={{ fontWeight: 600, wordBreak: 'break-word' }}>{it.title}</div>
                          <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginTop: 2 }}>
                            首次：{it.first_seen ? it.first_seen.slice(0, 16).replace('T', ' ') : '—'}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div className="mp-bar-track">
                              <div className="mp-bar-fill" style={{ width: `${pct}%` }} />
                            </div>
                            <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, minWidth: 46, textAlign: 'right' }}>
                              {fmtNum(it.count)}
                            </span>
                          </div>
                        </td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-secondary)' }}>
                          {it.last_seen ? it.last_seen.slice(0, 16).replace('T', ' ') : '—'}
                        </td>
                        <td>
                          <span className={`mp-chip ${it.status === 'resolved' ? 'mp-chip-ok' : levelChip}`}>
                            {it.status === 'resolved' ? '已解决' : it.status === 'ignored' ? '已忽略' : it.level || 'error'}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right', color: 'var(--ink-muted)' }}>
                          {it.id ? <ChevronRight size={15} /> : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      )}

      {/* 2. GLITCHTIP STRUCTURED LOGS */}
      {sub === 'logs' && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title"><Terminal size={18} /> GlitchTip 结构化报错与诊断日志</h2>
              <p className="mp-card-sub">按时间窗、级别、关键词或 Trace ID 检索脱敏客户端报错日志与 route_telemetry</p>
            </div>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginBottom: 14 }}>
            <div className="mp-seg">
              {[1, 6, 24, 72].map((h) => (
                <button
                  key={h}
                  type="button"
                  className={logHours === h ? 'active' : ''}
                  onClick={() => setLogHours(h)}
                >
                  {h}h
                </button>
              ))}
            </div>

            <select className="mp-select" value={logLevel} onChange={(e) => setLogLevel(e.target.value)}>
              <option value="">全部级别</option>
              <option value="error">error</option>
              <option value="warn">warn</option>
              <option value="info">info</option>
            </select>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                setLogQuery(logQueryInput.trim());
              }}
              style={{ display: 'flex', gap: 6, flex: '1 1 220px' }}
            >
              <input
                className="mp-input"
                style={{ flex: 1 }}
                placeholder="关键词搜索（如 TreeChopping / route_telemetry / exception）..."
                value={logQueryInput}
                onChange={(e) => setLogQueryInput(e.target.value)}
              />
              <button type="submit" className="mp-btn">
                <Search size={14} /> 搜索
              </button>
            </form>

            {logTraceId && (
              <span className="mp-chip mp-chip-info">
                trace: {logTraceId.slice(0, 13)}…
                <button type="button" onClick={() => setLogTraceId('')} style={{ marginLeft: 4 }}>
                  <X size={12} />
                </button>
              </span>
            )}

            <button type="button" className="mp-btn" onClick={loadLogs} disabled={loadingLogs}>
              <RefreshCw size={14} /> 刷新
            </button>
          </div>

          {logsRes && !logsRes.available && (
            <div className="mp-alert mp-alert-warn" style={{ marginBottom: 14 }}>
              <AlertTriangle size={16} />
              <span>日志查询暂不可用：{logsRes.reason || '超时或未配置'}</span>
            </div>
          )}

          {loadingLogs && !logsRes ? (
            <div className="mp-empty">正在检索最近 {logHours} 小时结构化日志...</div>
          ) : logsRes && logsRes.logs.length === 0 ? (
            <div className="mp-empty">当前筛选条件下暂无匹配日志</div>
          ) : logsRes ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {logsRes.logs.map((lg) => {
                const open = expandedLogId === lg.id;
                return (
                  <div key={lg.id} className="mp-card-soft" style={{ padding: 14 }}>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        cursor: 'pointer',
                      }}
                      onClick={() => setExpandedLogId(open ? '' : lg.id)}
                    >
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                        <span
                          className={`mp-chip ${
                            lg.level === 'error' || lg.level === 'fatal'
                              ? 'mp-chip-err'
                              : lg.level === 'warn' || lg.level === 'warning'
                              ? 'mp-chip-warn'
                              : 'mp-chip-info'
                          }`}
                        >
                          {lg.level}
                        </span>
                        {lg.task_name && <span className="mp-chip mp-chip-muted">{lg.task_name}</span>}
                        {lg.failure_node && <span className="mp-chip mp-chip-muted">{lg.failure_node}</span>}
                        {lg.source && (
                          <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--ink-secondary)' }}>
                            {lg.source}
                            {lg.chunk_index !== undefined && lg.chunk_count ? ` (${lg.chunk_index}/${lg.chunk_count})` : ''}
                          </span>
                        )}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {lg.release && <span>{lg.release.split('+').pop()}</span>}
                        <span style={{ fontFamily: 'var(--font-mono)' }}>
                          {lg.timestamp ? lg.timestamp.slice(0, 19).replace('T', ' ') : '—'}
                        </span>
                      </div>
                    </div>
                    <pre
                      className="mp-pre"
                      style={{
                        marginTop: 10,
                        maxHeight: open ? 460 : 120,
                      }}
                    >
                      {lg.body}
                    </pre>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      )}

      {/* 3. TELEMETRY FAILURES JSONL STREAM */}
      {sub === 'telemetry' && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title"><Activity size={18} /> 遥测异常与失败任务流水（近 {days} 天）</h2>
              <p className="mp-card-sub">
                来自匿名 JSONL 汇总事件（已自动过滤未发布版本与客户端哈希），快速查看报错任务的停止原因与现场指标
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <div className="mp-seg">
                {([
                  ['exception', '仅异常 (exception)'],
                  ['failed', '业务失败 (failed)'],
                  ['all', '全部失败'],
                ] as const).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    className={tfOutcome === k ? 'active' : ''}
                    onClick={() => setTfOutcome(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <select className="mp-select" value={tfAction} onChange={(e) => setTfAction(e.target.value)}>
                <option value="">全部任务模块</option>
                {(tfRes?.actions || []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label} ({a.count})
                  </option>
                ))}
              </select>
              <button type="button" className="mp-btn" onClick={loadTelemetryFailures} disabled={loadingTf}>
                <RefreshCw size={14} /> 刷新
              </button>
            </div>
          </div>

          {loadingTf && !tfRes ? (
            <div className="mp-empty">正在读取匿名异常任务流水...</div>
          ) : tfRes && tfRes.items.length === 0 ? (
            <div className="mp-empty">当前筛选条件下暂无异常或失败任务记录</div>
          ) : tfRes ? (
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th style={{ width: 145 }}>时间 (UTC)</th>
                    <th style={{ width: 115 }}>版本</th>
                    <th>任务模块</th>
                    <th style={{ width: 84 }}>结果</th>
                    <th style={{ width: 76 }} className="mp-num">耗时</th>
                    <th>停止原因 / 关键指标</th>
                  </tr>
                </thead>
                <tbody>
                  {tfRes.items.map((it, idx) => (
                    <tr key={`${it.ts}-${idx}`}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)' }}>
                        {it.ts ? it.ts.slice(0, 19).replace('T', ' ') : '—'}
                      </td>
                      <td><span className="mp-chip mp-chip-muted">{it.version}</span></td>
                      <td>
                        <div style={{ fontWeight: 700 }}>{it.action_label}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)', fontFamily: 'var(--font-mono)' }}>{it.action}</div>
                      </td>
                      <td>
                        <span className={`mp-chip ${it.outcome === 'exception' ? 'mp-chip-err' : 'mp-chip-warn'}`}>
                          {it.outcome}
                        </span>
                      </td>
                      <td className="mp-num">{fmtDur(it.duration_s)}</td>
                      <td>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {it.stop_reason && (
                            <span className="mp-chip mp-chip-warn">{it.stop_reason_label || it.stop_reason}</span>
                          )}
                          {it.error && <span className="mp-chip mp-chip-err">{it.error}</span>}
                          {Object.entries(it.metrics || {})
                            .filter(([k]) => k !== 'stop_reason')
                            .slice(0, 6)
                            .map(([k, v]) => (
                              <span key={k} className="mp-chip mp-chip-muted">
                                {k}: {String(v)}
                              </span>
                            ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      )}

      {/* 4. L3 FAILURE DIAGNOSTIC ZIP BUNDLES */}
      {sub === 'bundles' && canBundles && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title"><Archive size={18} /> 故障诊断包 (ZIP · L3 维护者及以上)</h2>
              <p className="mp-card-sub">
                直连服务端故障诊断包目录（共 {fmtNum(bundlesRes?.total ?? 0)} 个），支持在线展开预览故障截图与脱敏文本，下载记入审计
              </p>
            </div>
            <button type="button" className="mp-btn" onClick={loadBundles} disabled={loadingBundles}>
              <RefreshCw size={14} /> 刷新
            </button>
          </div>

          {loadingBundles && !bundlesRes ? (
            <div className="mp-empty">正在扫描最新故障诊断包...</div>
          ) : bundlesRes && bundlesRes.bundles.length === 0 ? (
            <div className="mp-empty">暂无故障诊断包</div>
          ) : bundlesRes ? (
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th>包 ID</th>
                    <th>首个文件提示</th>
                    <th className="mp-num">内容</th>
                    <th className="mp-num">大小</th>
                    <th>时间</th>
                    <th style={{ textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {bundlesRes.bundles.map((b) => (
                    <tr key={b.name}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{b.short_id}…</td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-secondary)' }}>
                        {b.hint || '—'}
                      </td>
                      <td className="mp-num">
                        {b.image_count} 图 / {b.text_count} 文本
                      </td>
                      <td className="mp-num">{fmtSize(b.size_bytes)}</td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)' }}>
                        {fmtEpoch(b.mtime)}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            className="mp-btn mp-btn-sm mp-btn-primary"
                            onClick={() => openBundleInspector(b.name)}
                          >
                            <FileText size={12} /> 在线查看
                          </button>
                          <a
                            href={`/api/bundles/download?bundle=${encodeURIComponent(b.name)}`}
                            className="mp-btn mp-btn-sm"
                            style={{ textDecoration: 'none' }}
                          >
                            <Download size={12} /> 下载
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      )}

      {/* ISSUE DETAIL MODAL */}
      {(loadingDetail || detail) && (
        <div className="mp-modal-backdrop" onClick={() => setDetail(null)}>
          <div className="mp-modal" onClick={(e) => e.stopPropagation()}>
            {loadingDetail && !detail ? (
              <div className="mp-empty">正在加载异常详情、脱敏堆栈与上下文...</div>
            ) : detail ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
                  <div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)' }}>
                        {detail.issue.short_id}
                      </span>
                      <span className="mp-chip mp-chip-muted">{detail.issue.action_label}</span>
                      <span className={`mp-chip ${detail.issue.status === 'resolved' ? 'mp-chip-ok' : 'mp-chip-err'}`}>
                        {detail.issue.status}
                      </span>
                      <span className="mp-chip mp-chip-info">累计 {fmtNum(detail.issue.count)} 次</span>
                    </div>
                    <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800 }}>{detail.issue.title}</h3>
                  </div>
                  <button type="button" className="mp-btn mp-btn-sm" onClick={() => setDetail(null)}>
                    <X size={15} /> 关闭
                  </button>
                </div>

                {toast && (
                  <div className="mp-alert mp-alert-info">
                    <Check size={15} />
                    <span>{toast}</span>
                  </div>
                )}

                {/* Quick cross-links + L3 Triage Controls */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  {detail.latest_event.trace_id && (
                    <button
                      type="button"
                      className="mp-btn mp-btn-sm mp-btn-primary"
                      onClick={() => jumpToTraceLogs(detail.latest_event.trace_id)}
                    >
                      <Terminal size={13} /> 查看关联诊断日志
                    </button>
                  )}
                  {canBundles && detail.latest_event.bundle_name && (
                    <button
                      type="button"
                      className="mp-btn mp-btn-sm"
                      onClick={() => {
                        const bn = detail.latest_event.bundle_name;
                        setDetail(null);
                        openBundleInspector(bn);
                      }}
                    >
                      <Archive size={13} /> 在线查看关联故障包 (ZIP)
                    </button>
                  )}
                  {canTriage && (
                    <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                      {detail.issue.status !== 'resolved' ? (
                        <button
                          type="button"
                          className="mp-btn mp-btn-sm"
                          disabled={triageBusy}
                          onClick={() => handleStatusUpdate('resolved')}
                        >
                          标为已解决
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="mp-btn mp-btn-sm"
                          disabled={triageBusy}
                          onClick={() => handleStatusUpdate('unresolved')}
                        >
                          重新打开
                        </button>
                      )}
                      {detail.issue.status !== 'ignored' && (
                        <button
                          type="button"
                          className="mp-btn mp-btn-sm"
                          disabled={triageBusy}
                          onClick={() => handleStatusUpdate('ignored')}
                        >
                          忽略
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Tags & Hardware */}
                <div className="mp-card-soft" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
                  {Object.entries(detail.latest_event.tags || {}).slice(0, 12).map(([k, v]) => (
                    <span key={k} className="mp-chip mp-chip-muted">
                      {k}: {v}
                    </span>
                  ))}
                  {Object.entries(detail.latest_event.hardware || {}).map(([k, v]) => (
                    <span key={`hw-${k}`} className="mp-chip mp-chip-info">
                      {k}: {v}
                    </span>
                  ))}
                </div>

                {/* Sanitized Exception Stacktrace */}
                {detail.latest_event.exceptions.length > 0 && (
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>
                      脱敏异常堆栈
                    </div>
                    {detail.latest_event.exceptions.map((ex, i) => (
                      <div key={i} className="mp-card-soft" style={{ padding: 12, marginBottom: 8 }}>
                        <div style={{ fontWeight: 700, color: 'var(--err-ink)', marginBottom: 6 }}>
                          {ex.type}: {ex.value}
                        </div>
                        {ex.frames.length > 0 && (
                          <pre className="mp-pre">
                            {ex.frames
                              .map((fr) => `  at ${fr.function || '<anon>'} (${fr.filename}:${fr.lineno ?? '?'})${fr.context_line ? `\n     ${fr.context_line}` : ''}`)
                              .join('\n')}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Task Options */}
                {Object.keys(detail.latest_event.options || {}).length > 0 && (
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>
                      触发时的任务配置（脱敏）
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      {Object.entries(detail.latest_event.options).map(([k, v]) => (
                        <span key={k} className="mp-chip mp-chip-muted">
                          {k}={v}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Recent Events */}
                {detail.recent_events.length > 0 && (
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>
                      最近触发记录（Top {detail.recent_events.length}）
                    </div>
                    <div className="mp-table-wrap">
                      <table className="mp-table">
                        <thead>
                          <tr>
                            <th>时间 (UTC)</th>
                            <th>版本</th>
                            <th>任务 / 节点</th>
                            <th>阶段</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.recent_events.map((ev, idx) => (
                            <tr key={`${ev.event_id}-${idx}`}>
                              <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5 }}>
                                {ev.date_created ? ev.date_created.slice(0, 19).replace('T', ' ') : '—'}
                              </td>
                              <td><span className="mp-chip mp-chip-muted">{ev.app_version || '—'}</span></td>
                              <td style={{ fontSize: 12 }}>{ev.task_name} / {ev.failure_node}</td>
                              <td><span className="mp-chip mp-chip-warn">{ev.failure_stage || '—'}</span></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {/* L3 GlitchTip Notes */}
                {canTriage && (
                  <form onSubmit={handleAddNote} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <input
                      className="mp-input"
                      style={{ flex: 1 }}
                      placeholder="添加排查备注（同步写入 GlitchTip Comments）..."
                      value={noteInput}
                      onChange={(e) => setNoteInput(e.target.value)}
                    />
                    <button type="submit" className="mp-btn mp-btn-primary" disabled={triageBusy || !noteInput.trim()}>
                      <Send size={13} /> 写入备注
                    </button>
                  </form>
                )}

                {detail.comments.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {detail.comments.map((cm) => (
                      <div key={cm.id} className="mp-card-soft" style={{ padding: 10, fontSize: 12.5 }}>
                        <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginBottom: 3 }}>
                          {cm.date_created.slice(0, 16).replace('T', ' ')}
                        </div>
                        <div style={{ whiteSpace: 'pre-wrap' }}>{cm.text}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* L3 BUNDLE INLINE INSPECTOR MODAL */}
      {inspectBundleName && (
        <div className="mp-modal-backdrop" onClick={() => { setInspectBundleName(''); setBundleDetail(null); }}>
          <div className="mp-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
                  故障包：{inspectBundleName.slice(0, 16)}….zip
                </h3>
                <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
                  {bundleDetail ? `${fmtSize(bundleDetail.bundle.size_bytes)} · ${fmtEpoch(bundleDetail.bundle.mtime)}` : '加载中...'}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <a
                  href={`/api/bundles/download?bundle=${encodeURIComponent(inspectBundleName)}`}
                  className="mp-btn mp-btn-sm mp-btn-primary"
                  style={{ textDecoration: 'none' }}
                >
                  <Download size={13} /> 下载完整 ZIP
                </a>
                <button
                  type="button"
                  className="mp-btn mp-btn-sm"
                  onClick={() => { setInspectBundleName(''); setBundleDetail(null); }}
                >
                  <X size={15} /> 关闭
                </button>
              </div>
            </div>

            {loadingBundleDetail ? (
              <div className="mp-empty">正在内存解析 ZIP 内容（不落盘）...</div>
            ) : !bundleDetail ? (
              <div className="mp-empty">故障包不存在或已被清理</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                {/* Image entries */}
                {bundleDetail.bundle.entries.filter((e) => e.kind === 'image').length > 0 && (
                  <div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 8 }}>
                      故障现场截图（UID 已遮黑）
                    </div>
                    <div className="mp-grid-2">
                      {bundleDetail.bundle.entries
                        .filter((e) => e.kind === 'image')
                        .map((e) => (
                          <div key={e.path} className="mp-card-soft" style={{ padding: 10 }}>
                            <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, marginBottom: 6, color: 'var(--ink-secondary)' }}>
                              {e.name} ({fmtSize(e.size_bytes)})
                            </div>
                            <img
                              src={`/api/bundles/entry?bundle=${encodeURIComponent(inspectBundleName)}&entry=${encodeURIComponent(e.path)}`}
                              alt={e.name}
                              style={{ width: '100%', borderRadius: 10, display: 'block', background: '#0b1220' }}
                            />
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {/* Sanitized text/JSON entries */}
                {bundleDetail.bundle.entries.filter((e) => e.kind === 'text').map((e) => (
                  <div key={e.path}>
                    <div style={{ fontSize: 12, fontWeight: 700, fontFamily: 'var(--font-mono)', marginBottom: 4 }}>
                      {e.path} ({fmtSize(e.size_bytes)})
                    </div>
                    <pre className="mp-pre">{e.preview || '（空文件或超出预览体积）'}</pre>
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
