import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  Download,
  ExternalLink,
  FileArchive,
  Globe,
  Image as ImageIcon,
  Inbox,
  MessageSquare,
  Paperclip,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { api, fmtNum } from '../api';
import type {
  FeedbackAttachment,
  FeedbackStats,
  FeedbackTicketDetail,
  FeedbackTicketSummary,
  Permissions,
} from '../types';

interface Props {
  permissions: Permissions;
}

const STATUS_OPTIONS: Array<{ key: string; label: string; chip: string }> = [
  { key: 'all', label: '全部', chip: 'mp-chip-muted' },
  { key: 'pending', label: '待处理', chip: 'mp-chip-warn' },
  { key: 'triaging', label: '排查中', chip: 'mp-chip-info' },
  { key: 'need_info', label: '需补充', chip: 'mp-chip-warn' },
  { key: 'issue_created', label: '已转 Issue', chip: '' },
  { key: 'resolved', label: '已解决', chip: 'mp-chip-ok' },
  { key: 'duplicate', label: '重复', chip: 'mp-chip-muted' },
  { key: 'ignored', label: '已忽略', chip: 'mp-chip-muted' },
];

const CATEGORY_OPTIONS: Array<{ key: string; label: string }> = [
  { key: '', label: '全部分类' },
  { key: 'bug', label: 'Bug 报错' },
  { key: 'feature', label: '功能建议' },
  { key: 'ux', label: '体验优化' },
  { key: 'question', label: '使用咨询' },
];

const MODULE_OPTIONS: Array<{ key: string; label: string }> = [
  { key: '', label: '全部模块' },
  { key: 'fishing', label: '自动钓鱼' },
  { key: 'daily', label: '日常 / 寻路' },
  { key: 'resident_assist', label: '常驻辅助' },
  { key: 'cooking', label: '自动做菜' },
  { key: 'connection', label: '窗口 / HDR' },
  { key: 'ui_client', label: '桌面客户端' },
  { key: 'general', label: '通用 / 更新' },
  { key: 'workbench', label: '规划工作台' },
  { key: 'linux', label: 'Linux 兼容' },
  { key: 'other', label: '其他' },
];

const PRIORITY_OPTIONS: Array<{ key: string; label: string }> = [
  { key: 'low', label: '低 (low)' },
  { key: 'normal', label: '普通 (normal)' },
  { key: 'high', label: '高 (high)' },
  { key: 'critical', label: '紧急 (critical)' },
];

function statusChipClass(status: string): string {
  const found = STATUS_OPTIONS.find((s) => s.key === status);
  return found?.chip ?? 'mp-chip-muted';
}

function categoryChipClass(category: string): string {
  if (category === 'bug') return 'mp-chip-err';
  if (category === 'feature') return 'mp-chip-info';
  if (category === 'ux') return 'mp-chip-ok';
  return 'mp-chip-muted';
}

function fmtSize(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtIso(iso: string): string {
  if (!iso) return '—';
  return iso.slice(0, 16).replace('T', ' ');
}

function isImageAttachment(att: FeedbackAttachment): boolean {
  const ct = (att.content_type || '').toLowerCase();
  if (ct.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|bmp)$/i.test(att.filename || '');
}

export function FeedbackTab({ permissions }: Props) {
  const canTriage = Boolean(permissions.feedback_triage);
  const canDelete = Boolean(permissions.feedback_delete);

  const [stats, setStats] = useState<FeedbackStats | null>(null);
  const [status, setStatus] = useState<string>('all');
  const [category, setCategory] = useState<string>('');
  const [module, setModule] = useState<string>('');
  const [source, setSource] = useState<string>('');
  const [queryInput, setQueryInput] = useState<string>('');
  const [query, setQuery] = useState<string>('');

  const [items, setItems] = useState<FeedbackTicketSummary[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [loadingList, setLoadingList] = useState<boolean>(true);
  const [error, setError] = useState<string>('');

  const [selectedId, setSelectedId] = useState<string>('');
  const [detail, setDetail] = useState<FeedbackTicketDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);

  // Triage form state
  const [editStatus, setEditStatus] = useState<string>('pending');
  const [editPriority, setEditPriority] = useState<string>('normal');
  const [editIssueUrl, setEditIssueUrl] = useState<string>('');
  const [editReply, setEditReply] = useState<string>('');
  const [editNote, setEditNote] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);
  const [toast, setToast] = useState<string>('');

  // Lightbox for image attachments
  const [lightboxAtt, setLightboxAtt] = useState<FeedbackAttachment | null>(null);

  const loadAll = useCallback(async () => {
    setLoadingList(true);
    setError('');
    try {
      const [stRes, listRes] = await Promise.all([
        api.feedbackStats(),
        api.feedbackList({
          status,
          category: category || undefined,
          module: module || undefined,
          source: source || undefined,
          q: query || undefined,
          limit: 60,
          offset: 0,
        }),
      ]);
      setStats(stRes.stats);
      setItems(listRes.items || []);
      setTotal(listRes.total || 0);
      if (listRes.items.length > 0) {
        setSelectedId((prev) =>
          prev && listRes.items.some((x) => x.ticket_id === prev) ? prev : listRes.items[0].ticket_id
        );
      } else {
        setSelectedId('');
        setDetail(null);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingList(false);
    }
  }, [status, category, module, source, query]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let active = true;
    setLoadingDetail(true);
    api
      .feedbackDetail(selectedId)
      .then((res) => {
        if (!active) return;
        const tk = res.ticket;
        setDetail(tk);
        setEditStatus(tk.status || 'pending');
        setEditPriority(tk.priority || 'normal');
        setEditIssueUrl(tk.github_issue_url || '');
        setEditReply(tk.public_reply || '');
        setEditNote(tk.maintainer_note || '');
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (active) setLoadingDetail(false);
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  const handleSaveTriage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail || !canTriage) return;
    setSaving(true);
    setToast('');
    setError('');
    try {
      const res = await api.feedbackUpdate(detail.ticket_id, {
        status: editStatus,
        priority: editPriority,
        github_issue_url: editIssueUrl.trim(),
        public_reply: editReply.trim(),
        maintainer_note: editNote.trim(),
      });
      setDetail(res.ticket);
      setToast(`已保存 ${detail.ticket_id} 分诊状态（用户可在反馈查询页实时看到公开回复）`);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!detail || !canDelete) return;
    if (!window.confirm(`确认永久删除反馈 ${detail.ticket_id}「${detail.title}」及其全部附件？此操作不可恢复。`)) {
      return;
    }
    setSaving(true);
    setToast('');
    setError('');
    try {
      await api.feedbackDelete(detail.ticket_id);
      setToast(`已删除反馈 ${detail.ticket_id}`);
      setSelectedId('');
      setDetail(null);
      loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const pendingCnt = stats?.by_status?.pending ?? 0;
  const activeCnt = (stats?.by_status?.triaging ?? 0) + (stats?.by_status?.need_info ?? 0);
  const doneCnt = (stats?.by_status?.issue_created ?? 0) + (stats?.by_status?.resolved ?? 0);
  const webCnt = stats?.by_source?.web ?? 0;
  const skillCnt = stats?.by_source?.['user-agent-skill'] ?? 0;

  return (
    <>
      {error && (
        <div className="mp-alert mp-alert-err">
          <AlertCircle size={16} />
          <span>反馈服务请求失败：{error}</span>
        </div>
      )}
      {toast && (
        <div className="mp-alert mp-alert-info">
          <Check size={16} />
          <span>{toast}</span>
        </div>
      )}

      {/* Top KPI Summary Strip */}
      <div className="mp-kpi-grid">
        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>待处理反馈</span>
            <Inbox size={15} />
          </div>
          <div className="mp-kpi-val" style={{ color: pendingCnt > 0 ? 'var(--warn-ink)' : 'var(--ok-ink)' }}>
            {fmtNum(pendingCnt)}
          </div>
          <div className="mp-kpi-hint">总计收到 {fmtNum(stats?.total ?? 0)} 条用户反馈</div>
        </div>

        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>排查中 / 待补充</span>
            <MessageSquare size={15} />
          </div>
          <div className="mp-kpi-val">{fmtNum(activeCnt)}</div>
          <div className="mp-kpi-hint">
            排查中 {stats?.by_status?.triaging ?? 0} · 待补充 {stats?.by_status?.need_info ?? 0}
          </div>
        </div>

        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>已转 Issue / 已解决</span>
            <Check size={15} />
          </div>
          <div className="mp-kpi-val" style={{ color: 'var(--accent-solid)' }}>
            {fmtNum(doneCnt)}
          </div>
          <div className="mp-kpi-hint">
            Bug {stats?.by_category?.bug ?? 0} · 建议 {stats?.by_category?.feature ?? 0} · 体验 {stats?.by_category?.ux ?? 0}
          </div>
        </div>

        <div className="mp-kpi">
          <div className="mp-kpi-label">
            <span>提交渠道 & 附件存储</span>
            <Paperclip size={15} />
          </div>
          <div className="mp-kpi-val" style={{ fontSize: 22 }}>
            Web {webCnt} / Skill {skillCnt}
          </div>
          <div className="mp-kpi-hint">
            附件 {fmtNum(stats?.attachments_count ?? 0)} 个 · 占用 {fmtSize(stats?.attachments_bytes ?? 0)}
          </div>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="mp-card" style={{ padding: '16px 20px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
            {STATUS_OPTIONS.map((opt) => {
              const cnt = opt.key === 'all' ? stats?.total : stats?.by_status?.[opt.key] ?? 0;
              const active = status === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  className={`mp-btn mp-btn-sm ${active ? 'mp-btn-primary' : ''}`}
                  onClick={() => setStatus(opt.key)}
                >
                  <span>{opt.label}</span>
                  {cnt !== undefined && cnt > 0 && (
                    <span style={{ opacity: active ? 0.9 : 0.65, fontFamily: 'var(--font-mono)' }}>{cnt}</span>
                  )}
                </button>
              );
            })}
          </div>

          <a
            href="https://feedback.maapetit.com"
            target="_blank"
            rel="noreferrer"
            className="mp-btn mp-btn-sm"
            style={{ textDecoration: 'none' }}
          >
            <ExternalLink size={13} /> 打开反馈表单页
          </a>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', marginTop: 12 }}>
          <select className="mp-select" value={category} onChange={(e) => setCategory(e.target.value)}>
            {CATEGORY_OPTIONS.map((c) => (
              <option key={c.key} value={c.key}>{c.label}</option>
            ))}
          </select>

          <select className="mp-select" value={module} onChange={(e) => setModule(e.target.value)}>
            {MODULE_OPTIONS.map((m) => (
              <option key={m.key} value={m.key}>{m.label}</option>
            ))}
          </select>

          <select className="mp-select" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">全部提交渠道</option>
            <option value="web">Web 反馈表单</option>
            <option value="user-agent-skill">AI Agent Skill</option>
          </select>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQuery(queryInput.trim());
            }}
            style={{ display: 'flex', gap: 6, flex: '1 1 220px' }}
          >
            <input
              className="mp-input"
              style={{ flex: 1 }}
              placeholder="搜索工单号 / 标题 / 问题描述..."
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
            />
            <button type="submit" className="mp-btn">
              <Search size={14} /> 搜索
            </button>
          </form>

          <button type="button" className="mp-btn" onClick={loadAll} disabled={loadingList}>
            <RefreshCw size={14} /> 刷新
          </button>

          <span className={`mp-chip ${canTriage ? 'mp-chip-ok' : 'mp-chip-info'}`}>
            {canDelete ? 'Owner 完全管理' : canTriage ? 'L3 分诊与附件查看' : 'L2 脱敏只读'}
          </span>
        </div>
      </div>

      {/* Master-Detail Split Workbench */}
      <div className="mp-fb-split">
        {/* Left List */}
        <div className="mp-card" style={{ padding: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <strong style={{ fontSize: 14 }}>反馈列表（匹配 {fmtNum(total)} 条）</strong>
            <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>按提交时间倒序</span>
          </div>

          {loadingList && items.length === 0 ? (
            <div className="mp-empty">正在读取反馈列表...</div>
          ) : items.length === 0 ? (
            <div className="mp-empty">当前筛选条件下暂无反馈工单</div>
          ) : (
            <div className="mp-fb-list">
              {items.map((item) => {
                const active = item.ticket_id === selectedId;
                return (
                  <button
                    key={item.ticket_id}
                    type="button"
                    className={`mp-fb-item ${active ? 'active' : ''}`}
                    onClick={() => setSelectedId(item.ticket_id)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, width: '100%' }}>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center' }}>
                        <span className={`mp-chip ${categoryChipClass(item.category)}`}>
                          {item.category_label || item.category}
                        </span>
                        <span className={`mp-chip ${statusChipClass(item.status)}`}>
                          {item.status_label || item.status}
                        </span>
                        {(item.priority === 'high' || item.priority === 'critical') && (
                          <span className="mp-chip mp-chip-err">{item.priority}</span>
                        )}
                      </div>
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--ink-muted)' }}>
                        {item.ticket_id}
                      </span>
                    </div>

                    <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--ink-primary)', lineHeight: 1.4 }}>
                      {item.title}
                    </div>

                    {item.description_preview && (
                      <div
                        style={{
                          fontSize: 12.5,
                          color: 'var(--ink-secondary)',
                          lineHeight: 1.5,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {item.description_preview}
                      </div>
                    )}

                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        fontSize: 11.5,
                        color: 'var(--ink-muted)',
                        marginTop: 2,
                      }}
                    >
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span>{item.module_label || item.module}</span>
                        {item.app_version && <span>· {item.app_version}</span>}
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                          {item.source === 'user-agent-skill' ? <Bot size={12} /> : <Globe size={12} />}
                          {item.source === 'user-agent-skill' ? 'Skill' : 'Web'}
                        </span>
                        {(item.attachment_count ?? 0) > 0 && (
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                            <Paperclip size={12} /> {item.attachment_count}
                          </span>
                        )}
                      </div>
                      <span style={{ fontFamily: 'var(--font-mono)' }}>{fmtIso(item.created_at)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Detail & Triage Panel */}
        <div className="mp-card">
          {loadingDetail ? (
            <div className="mp-empty">正在加载工单详情...</div>
          ) : !detail ? (
            <div className="mp-empty">在左侧选择一条反馈以查看详情与分诊信息</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Detail Header */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)' }}>
                      {detail.ticket_id}
                    </span>
                    <span className={`mp-chip ${categoryChipClass(detail.category)}`}>
                      {detail.category_label || detail.category}
                    </span>
                    <span className={`mp-chip ${statusChipClass(detail.status)}`}>
                      {detail.status_label || detail.status}
                    </span>
                    <span className="mp-chip mp-chip-muted">{detail.module_label || detail.module}</span>
                    <span className="mp-chip mp-chip-muted">
                      {detail.source === 'user-agent-skill' ? 'AI Agent Skill' : 'Web 表单'}
                    </span>
                  </div>
                  <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, lineHeight: 1.35 }}>{detail.title}</h2>
                </div>

                <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                  {detail.github_issue_url && (
                    <a
                      href={detail.github_issue_url}
                      target="_blank"
                      rel="noreferrer"
                      className="mp-btn mp-btn-sm"
                      style={{ textDecoration: 'none' }}
                    >
                      <ExternalLink size={13} /> Issue {detail.github_issue_number ? `#${detail.github_issue_number}` : ''}
                    </a>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      className="mp-btn mp-btn-sm mp-btn-danger"
                      onClick={handleDelete}
                      disabled={saving}
                    >
                      <Trash2 size={13} /> 删除
                    </button>
                  )}
                </div>
              </div>

              {/* Environment Meta Strip */}
              <div className="mp-card-soft" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12.5 }}>
                <span>版本：<strong>{detail.app_version || '未填'}</strong></span>
                <span>系统：<strong>{detail.os_info || '未填'}</strong></span>
                <span>显示：<strong>{detail.display_info || '未填'}</strong></span>
                <span>提交时间：<strong>{fmtIso(detail.created_at)}</strong></span>
                {canTriage && detail.contact && <span>联系方式：<strong>{detail.contact}</strong></span>}
                {detail.status_url && (
                  <a
                    href={detail.status_url}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: 'var(--accent-solid)', fontWeight: 600 }}
                  >
                    用户查询页 ↗
                  </a>
                )}
              </div>

              {/* Description */}
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>问题描述</div>
                <div
                  style={{
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    fontSize: 13.5,
                    lineHeight: 1.65,
                    background: 'var(--bg-soft)',
                    padding: '12px 14px',
                    borderRadius: 14,
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  {detail.description || detail.description_preview || '（无详细描述）'}
                </div>
              </div>

              {detail.repro_steps && (
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>复现步骤</div>
                  <pre className="mp-pre">{detail.repro_steps}</pre>
                </div>
              )}

              {detail.expected_behavior && (
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>期望行为</div>
                  <pre className="mp-pre">{detail.expected_behavior}</pre>
                </div>
              )}

              {detail.self_check_summary && (
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>客户端自检摘要</div>
                  <pre className="mp-pre">{detail.self_check_summary}</pre>
                </div>
              )}

              {detail.log_excerpt && (
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>脱敏日志摘录</div>
                  <pre className="mp-pre">{detail.log_excerpt}</pre>
                </div>
              )}

              {/* Attachments */}
              {(detail.attachments || []).length > 0 && (
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 8 }}>
                    附件（{detail.attachments.length}）{!canTriage && ' · L3 及以上可预览与下载'}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
                    {detail.attachments.map((att) => {
                      const img = isImageAttachment(att);
                      const url = `/api/feedback/attachment/${encodeURIComponent(att.id)}`;
                      return (
                        <div key={att.id} className="mp-card-soft" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                          {canTriage && img ? (
                            <div
                              style={{
                                aspectRatio: '16 / 10',
                                borderRadius: 10,
                                overflow: 'hidden',
                                background: '#0b1220',
                                cursor: 'pointer',
                              }}
                              onClick={() => setLightboxAtt(att)}
                            >
                              <img
                                src={url}
                                alt={att.filename}
                                loading="lazy"
                                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                              />
                            </div>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--ink-secondary)' }}>
                              {img ? <ImageIcon size={18} /> : <FileArchive size={18} />}
                              <span style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {att.filename}
                              </span>
                            </div>
                          )}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                            <span>{fmtSize(att.size_bytes)}</span>
                            {canTriage && (
                              <a
                                href={url}
                                target="_blank"
                                rel="noreferrer"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: 'var(--accent-solid)', fontWeight: 600, textDecoration: 'none' }}
                              >
                                <Download size={12} /> {img ? '原图' : '下载'}
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Followups */}
              {(detail.followups || []).length > 0 && (
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 6 }}>
                    用户补充记录（{detail.followups.length}）
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {detail.followups.map((f) => (
                      <div key={f.id} className="mp-card-soft" style={{ padding: 12 }}>
                        <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginBottom: 4 }}>
                          {f.author_role === 'submitter' ? '提交人补充' : f.author_role} · {fmtIso(f.created_at)}
                        </div>
                        <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{f.message}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Triage Form (L3+ / Owner) or Read-only Public Reply (L2) */}
              {canTriage ? (
                <form
                  onSubmit={handleSaveTriage}
                  className="mp-card-soft"
                  style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}
                >
                  <div style={{ fontWeight: 800, fontSize: 14 }}>分诊与状态回写（同步至 feedback.maapetit.com）</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-muted)' }}>
                      <span>工单状态</span>
                      <select className="mp-select" value={editStatus} onChange={(e) => setEditStatus(e.target.value)}>
                        {STATUS_OPTIONS.filter((s) => s.key !== 'all').map((s) => (
                          <option key={s.key} value={s.key}>{s.label}</option>
                        ))}
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-muted)' }}>
                      <span>优先级</span>
                      <select className="mp-select" value={editPriority} onChange={(e) => setEditPriority(e.target.value)}>
                        {PRIORITY_OPTIONS.map((p) => (
                          <option key={p.key} value={p.key}>{p.label}</option>
                        ))}
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-muted)' }}>
                      <span>关联 GitHub Issue 链接</span>
                      <input
                        className="mp-input"
                        placeholder="https://github.com/architect9331/MaaPetit/issues/..."
                        value={editIssueUrl}
                        onChange={(e) => setEditIssueUrl(e.target.value)}
                      />
                    </label>
                  </div>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-muted)' }}>
                    <span>公开进度回复（提交者在查询页可见）</span>
                    <textarea
                      className="mp-textarea"
                      placeholder="例如：已收录为 GitHub Issue #xxx，将在下个测试版修复..."
                      value={editReply}
                      onChange={(e) => setEditReply(e.target.value)}
                    />
                  </label>

                  <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: 'var(--ink-muted)' }}>
                    <span>维护者内部备注（仅 L3 / Owner 可见）</span>
                    <textarea
                      className="mp-textarea"
                      style={{ minHeight: 56 }}
                      placeholder="内部排查线索、关联提交或复现结论..."
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                    />
                  </label>

                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button type="submit" className="mp-btn mp-btn-primary" disabled={saving}>
                      <Save size={14} /> {saving ? '保存中...' : '保存分诊结果'}
                    </button>
                  </div>
                </form>
              ) : detail.public_reply ? (
                <div className="mp-card-soft" style={{ padding: 14 }}>
                  <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink-muted)', marginBottom: 4 }}>维护者公开回复</div>
                  <div style={{ fontSize: 13, whiteSpace: 'pre-wrap' }}>{detail.public_reply}</div>
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* Image Attachment Lightbox */}
      {lightboxAtt && (
        <div className="mp-modal-backdrop" onClick={() => setLightboxAtt(null)}>
          <div className="mp-modal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <strong>{lightboxAtt.filename} ({fmtSize(lightboxAtt.size_bytes)})</strong>
              <button type="button" className="mp-btn" onClick={() => setLightboxAtt(null)}>
                <X size={15} /> 关闭
              </button>
            </div>
            <div style={{ borderRadius: 14, overflow: 'hidden', background: '#0b1220' }}>
              <img
                src={`/api/feedback/attachment/${encodeURIComponent(lightboxAtt.id)}`}
                alt={lightboxAtt.filename}
                style={{ width: '100%', maxHeight: '72vh', objectFit: 'contain', display: 'block' }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
