import { useEffect, useMemo, useState } from 'react';
import { Ban, Check, History, KeyRound, RefreshCw, Shield, Trash2, UserCheck, UserPlus, X } from 'lucide-react';
import { api, fmtEpoch } from '../api';
import type { AdminMcpResponse, RosterSnapshot, TierKey } from '../types';

const ASSIGNABLE: Array<{ key: TierKey; label: string }> = [
  { key: 'maintainer', label: 'L3 · 维护者 (maintainer)' },
  { key: 'core', label: 'L2 · 核心开发者 (core)' },
  { key: 'contributor', label: 'L1 · 贡献者 (contributor)' },
];

const TIER_CHIP_CLASS: Record<string, string> = {
  owner: '',
  maintainer: 'mp-chip-ok',
  core: 'mp-chip-info',
  contributor: 'mp-chip-muted',
};

const ACTION_LABELS: Record<string, string> = {
  init_roster: '初始化白名单',
  add_member: '批准加入',
  upgrade_or_set: '调整层级',
  remove_member: '移出白名单',
  block_member: '拉黑拒绝',
  unblock_member: '解除拉黑',
};

export function AdminAccessTab() {
  const [roster, setRoster] = useState<RosterSnapshot | null>(null);
  const [mcpAdmin, setMcpAdmin] = useState<AdminMcpResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const [newLogin, setNewLogin] = useState('');
  const [newTier, setNewTier] = useState<TierKey>('contributor');
  const [newNote, setNewNote] = useState('');
  const [search, setSearch] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [snap, mres] = await Promise.all([api.adminRoster(), api.adminMcp()]);
      setRoster(snap);
      setMcpAdmin(mres);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleMcpAdmin = async (body: Record<string, string>, label: string, key: string) => {
    setBusyKey(key);
    setError('');
    setToast('');
    try {
      const mres = await api.adminMcpAction(body);
      setMcpAdmin(mres);
      if (body.action === 'approve_request') {
        setRoster(await api.adminRoster());
      }
      setToast(label);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyKey('');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const mutate = async (payload: Record<string, string>, label: string, key: string) => {
    setBusyKey(key);
    setError('');
    setToast('');
    try {
      const snap = await api.adminMutate(payload);
      setRoster(snap);
      setToast(label);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyKey('');
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newLogin.trim().replace(/^@/, '');
    if (!clean) return;
    await mutate(
      { action: 'set_tier', login: clean, tier: newTier, note: newNote.trim() },
      `已批准 @${clean}（${newTier}）`,
      'add-form'
    );
    setNewLogin('');
    setNewNote('');
  };

  const counts = useMemo(() => {
    const res = { owner: roster?.owners.length ?? 0, maintainer: 0, core: 0, contributor: 0 };
    for (const m of roster?.members || []) {
      if (m.tier === 'maintainer' || m.tier === 'core' || m.tier === 'contributor') {
        res[m.tier] += 1;
      }
    }
    return res;
  }, [roster]);

  const filteredMembers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = roster?.members || [];
    if (!q) return list;
    return list.filter((m) => m.login.toLowerCase().includes(q) || m.note.toLowerCase().includes(q) || m.tier.includes(q));
  }, [roster, search]);

  if (loading && !roster) {
    return (
      <div className="mp-card">
        <div className="mp-empty">正在读取严格白名单与权限审计记录...</div>
      </div>
    );
  }

  return (
    <>
      {error && (
        <div className="mp-alert mp-alert-err">
          <span>操作失败：{error}</span>
        </div>
      )}
      {toast && (
        <div className="mp-alert mp-alert-info">
          <Check size={16} />
          <span>{toast}</span>
        </div>
      )}

      {/* Tier Summary Cards */}
      <div className="mp-kpi-grid">
        {(['owner', 'maintainer', 'core', 'contributor'] as TierKey[]).map((t) => {
          const meta = roster?.tiers[t];
          return (
            <div key={t} className="mp-kpi">
              <div className="mp-kpi-label">
                <span>{meta?.code || t} · {meta?.label || t}</span>
                <span className={`mp-chip ${TIER_CHIP_CLASS[t] || ''}`}>{counts[t]} 人</span>
              </div>
              <div className="mp-kpi-hint" style={{ marginTop: 4, lineHeight: 1.55 }}>
                {meta?.desc || ''}
              </div>
            </div>
          );
        })}
      </div>

      {/* Pending Access Upgrade / Dataset Requests Queue */}
      {(mcpAdmin?.requests || []).length > 0 && (
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title">
                <KeyRound size={18} /> 权限 / 数据集自助申请队列（待审批 {(mcpAdmin?.requests || []).filter((r) => r.status === 'pending').length} 条）
              </h2>
              <p className="mp-card-sub">来自网页端或 Coding Agent MCP `request_access` 的申请；点「批准」将自动升档并写入审计</p>
            </div>
          </div>
          <div className="mp-table-wrap">
            <table className="mp-table">
              <thead>
                <tr>
                  <th>申请单 / 账号</th>
                  <th>层级变更</th>
                  <th>申请理由 & 来源</th>
                  <th>状态</th>
                  <th style={{ textAlign: 'right' }}>审批</th>
                </tr>
              </thead>
              <tbody>
                {(mcpAdmin?.requests || []).slice(0, 20).map((req) => (
                  <tr key={req.id}>
                    <td>
                      <div style={{ fontWeight: 700 }}>@{req.login}</div>
                      <div style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--ink-muted)' }}>
                        {req.id} · {fmtEpoch(req.created_at)}
                      </div>
                    </td>
                    <td>
                      <span className="mp-chip mp-chip-muted">{req.current_tier}</span>
                      <span style={{ margin: '0 6px', color: 'var(--ink-muted)' }}>→</span>
                      <span className="mp-chip mp-chip-ok">{req.requested_tier}</span>
                    </td>
                    <td style={{ fontSize: 12.5, maxWidth: 380, wordBreak: 'break-word' }}>
                      <div>{req.reason}</div>
                      <div style={{ fontSize: 11, color: 'var(--ink-muted)', marginTop: 2 }}>
                        来源：{req.source === 'mcp' ? 'Agent MCP' : 'Web 页面'}
                        {req.decision_note ? ` · 审批说明：${req.decision_note}` : ''}
                      </div>
                    </td>
                    <td>
                      <span className={`mp-chip ${req.status === 'approved' ? 'mp-chip-ok' : req.status === 'rejected' ? 'mp-chip-err' : 'mp-chip-warn'}`}>
                        {req.status === 'approved' ? '已批准' : req.status === 'rejected' ? '已拒绝' : '待审批'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      {req.status === 'pending' ? (
                        <div style={{ display: 'inline-flex', gap: 6 }}>
                          <button
                            type="button"
                            className="mp-btn mp-btn-sm mp-btn-primary"
                            disabled={busyKey === `app-${req.id}`}
                            onClick={() =>
                              handleMcpAdmin(
                                { action: 'approve_request', id: req.id },
                                `已批准 @${req.login} 升档为 ${req.requested_tier}`,
                                `app-${req.id}`
                              )
                            }
                          >
                            <Check size={12} /> 批准升档
                          </button>
                          <button
                            type="button"
                            className="mp-btn mp-btn-sm mp-btn-danger"
                            disabled={busyKey === `rej-${req.id}`}
                            onClick={() =>
                              handleMcpAdmin(
                                { action: 'reject_request', id: req.id },
                                `已拒绝 @${req.login} 的申请`,
                                `rej-${req.id}`
                              )
                            }
                          >
                            <X size={12} /> 拒绝
                          </button>
                        </div>
                      ) : (
                        <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>by @{req.decided_by || '—'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add Member Form */}
      <div className="mp-card">
        <div className="mp-card-head">
          <div>
            <h2 className="mp-card-title"><UserPlus size={18} /> 手动批准成员加入白名单</h2>
            <p className="mp-card-sub">
              严格显式白名单模式已启用：任何未在下方列表中的 GitHub 账号均无法登录看板，权限变动实时生效
            </p>
          </div>
          <span className="mp-chip mp-chip-ok"><Shield size={13} /> 仅 Owner 可审批</span>
        </div>
        <form onSubmit={handleAdd} style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <input
            className="mp-input"
            placeholder="GitHub 用户名（如 architect9331）"
            value={newLogin}
            onChange={(e) => setNewLogin(e.target.value)}
            style={{ minWidth: 230, flex: '1 1 220px' }}
          />
          <select
            className="mp-select"
            value={newTier}
            onChange={(e) => setNewTier(e.target.value as TierKey)}
          >
            {ASSIGNABLE.map((t) => (
              <option key={t.key} value={t.key}>{t.label}</option>
            ))}
          </select>
          <input
            className="mp-input"
            placeholder="备注（可选，如 PR #578 协作）"
            value={newNote}
            onChange={(e) => setNewNote(e.target.value)}
            style={{ minWidth: 200, flex: '1 1 200px' }}
          />
          <button
            type="submit"
            className="mp-btn mp-btn-primary"
            disabled={!newLogin.trim() || busyKey === 'add-form'}
          >
            <UserCheck size={15} /> 批准授权
          </button>
        </form>
      </div>

      {/* Approved Roster Table */}
      <div className="mp-card">
        <div className="mp-card-head">
          <div>
            <h2 className="mp-card-title">已授权成员名单（Owner {counts.owner} + 成员 {roster?.members.length ?? 0}）</h2>
            <p className="mp-card-sub">可直接行内升降级（L1 / L2 / L3）、移除白名单或拉黑</p>
          </div>
          <input
            className="mp-input"
            placeholder="搜索用户名 / 备注..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 220 }}
          />
        </div>

        <div className="mp-table-wrap">
          <table className="mp-table">
            <thead>
              <tr>
                <th>GitHub 账号</th>
                <th>权限层级</th>
                <th>审批人 / 备注</th>
                <th>最近更新</th>
                <th style={{ textAlign: 'right' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {(roster?.owners || []).map((login) => (
                <tr key={`owner-${login}`}>
                  <td style={{ fontWeight: 700 }}>@{login}</td>
                  <td><span className="mp-chip">Owner · 仓库所有者</span></td>
                  <td style={{ color: 'var(--ink-muted)' }}>系统配置固定所有者</td>
                  <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)' }}>永久</td>
                  <td style={{ textAlign: 'right', color: 'var(--ink-muted)', fontSize: 12 }}>不可移除</td>
                </tr>
              ))}
              {filteredMembers.map((m) => (
                <tr key={m.login}>
                  <td style={{ fontWeight: 700 }}>@{m.login}</td>
                  <td>
                    <select
                      className="mp-select"
                      style={{ height: 30, fontSize: 12.5 }}
                      value={m.tier}
                      disabled={busyKey === `tier-${m.login}`}
                      onChange={(e) =>
                        mutate(
                          { action: 'set_tier', login: m.login, tier: e.target.value, note: m.note },
                          `已将 @${m.login} 调整为 ${e.target.value}`,
                          `tier-${m.login}`
                        )
                      }
                    >
                      {ASSIGNABLE.map((t) => (
                        <option key={t.key} value={t.key}>{t.label}</option>
                      ))}
                    </select>
                  </td>
                  <td style={{ fontSize: 12.5, color: 'var(--ink-secondary)' }}>
                    <span>by {m.added_by || '—'}</span>
                    {m.note && <span style={{ marginLeft: 8, color: 'var(--ink-muted)' }}>· {m.note}</span>}
                  </td>
                  <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--ink-muted)' }}>
                    {fmtEpoch(m.updated_at || m.added_at)}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'inline-flex', gap: 6 }}>
                      <button
                        type="button"
                        className="mp-btn mp-btn-sm"
                        disabled={busyKey === `rm-${m.login}`}
                        onClick={() =>
                          mutate({ action: 'remove', login: m.login }, `已移出 @${m.login}`, `rm-${m.login}`)
                        }
                      >
                        <Trash2 size={13} /> 移出
                      </button>
                      <button
                        type="button"
                        className="mp-btn mp-btn-sm mp-btn-danger"
                        disabled={busyKey === `blk-${m.login}`}
                        onClick={() =>
                          mutate({ action: 'block', login: m.login }, `已拉黑 @${m.login}`, `blk-${m.login}`)
                        }
                      >
                        <Ban size={13} /> 拉黑
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* GitHub Reference Candidates + Blocked + Audit */}
      <div className="mp-grid-2">
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title">GitHub 仓库候选参考（不会自动放行）</h2>
              <p className="mp-card-sub">
                来自 {roster?.repo} 的公开提交/PR 作者；上次同步：{roster?.synced_at ? fmtEpoch(roster.synced_at) : '未同步'}
              </p>
            </div>
            <button
              type="button"
              className="mp-btn mp-btn-sm"
              disabled={busyKey === 'refresh-gh'}
              onClick={() => mutate({ action: 'refresh' }, '已刷新 GitHub 候选参考列表', 'refresh-gh')}
            >
              <RefreshCw size={13} /> 同步候选
            </button>
          </div>
          {roster?.last_error && (
            <div className="mp-alert mp-alert-warn" style={{ marginBottom: 12 }}>
              <span>GitHub 同步提示：{roster.last_error}</span>
            </div>
          )}
          {(roster?.candidates || []).length === 0 ? (
            <div className="mp-empty" style={{ padding: 24 }}>暂无未审批的仓库候选人</div>
          ) : (
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th>候选人</th>
                    <th>来源</th>
                    <th style={{ textAlign: 'right' }}>一键批准</th>
                  </tr>
                </thead>
                <tbody>
                  {(roster?.candidates || []).slice(0, 30).map((cand) => (
                    <tr key={cand.login}>
                      <td style={{ fontWeight: 600 }}>@{cand.login}</td>
                      <td>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                          {cand.sources.map((s) => (
                            <span key={s} className="mp-chip mp-chip-muted">{s}</span>
                          ))}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          {(['contributor', 'core', 'maintainer'] as TierKey[]).map((t, idx) => (
                            <button
                              key={t}
                              type="button"
                              className="mp-btn mp-btn-sm"
                              disabled={busyKey === `cand-${cand.login}-${t}`}
                              onClick={() =>
                                mutate(
                                  { action: 'set_tier', login: cand.login, tier: t, note: 'from GitHub candidates' },
                                  `已批准 @${cand.login} 为 L${idx + 1}`,
                                  `cand-${cand.login}-${t}`
                                )
                              }
                            >
                              L{idx + 1}
                            </button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {(roster?.blocked || []).length > 0 && (
            <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--border-subtle)' }}>
              <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>已拉黑账号</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {roster!.blocked.map((login) => (
                  <span key={login} className="mp-chip mp-chip-err">
                    @{login}
                    <button
                      type="button"
                      style={{ marginLeft: 4, textDecoration: 'underline', fontWeight: 700 }}
                      onClick={() =>
                        mutate({ action: 'unblock', login }, `已解除拉黑 @${login}`, `unblk-${login}`)
                      }
                    >
                      解除
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title"><History size={17} /> 权限变更审计日志</h2>
              <p className="mp-card-sub">保留最近 40 条白名单审批与层级调整记录</p>
            </div>
          </div>
          {(roster?.audit_log || []).length === 0 ? (
            <div className="mp-empty" style={{ padding: 24 }}>暂无审计记录</div>
          ) : (
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>动作</th>
                    <th>目标</th>
                    <th>层级变化</th>
                  </tr>
                </thead>
                <tbody>
                  {(roster?.audit_log || []).slice(0, 20).map((row, idx) => (
                    <tr key={`${row.ts}-${idx}`}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {fmtEpoch(row.ts)}
                      </td>
                      <td>
                        <span className="mp-chip mp-chip-muted">{ACTION_LABELS[row.action] || row.action}</span>
                      </td>
                      <td style={{ fontWeight: 600 }}>{row.target}</td>
                      <td style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                        {row.prev_tier ? `${row.prev_tier} → ` : ''}
                        <strong>{row.tier || '无'}</strong>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Active MCP Tokens & MCP Tool Call Audit */}
      <div className="mp-grid-2">
        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title"><KeyRound size={17} /> 活跃 MCP 个人 Token（{mcpAdmin?.tokens.length ?? 0}）</h2>
              <p className="mp-card-sub">成员降级或移出白名单后 Token 会实时降权/失效，也可在此强制吊销</p>
            </div>
          </div>
          {(mcpAdmin?.tokens || []).length === 0 ? (
            <div className="mp-empty" style={{ padding: 24 }}>暂无成员生成 MCP Token</div>
          ) : (
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th>成员 / 备注</th>
                    <th>前缀</th>
                    <th>最近使用</th>
                    <th style={{ textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {(mcpAdmin?.tokens || []).slice(0, 30).map((tk) => (
                    <tr key={tk.id}>
                      <td>
                        <div style={{ fontWeight: 700 }}>@{tk.login}</div>
                        <div style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>{tk.label}</div>
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{tk.prefix}</td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {tk.last_used_at ? fmtEpoch(tk.last_used_at) : '未使用'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="mp-btn mp-btn-sm mp-btn-danger"
                          disabled={busyKey === `rev-${tk.id}`}
                          onClick={() =>
                            handleMcpAdmin(
                              { action: 'revoke_token', id: tk.id },
                              `已吊销 @${tk.login} 的 MCP Token (${tk.prefix})`,
                              `rev-${tk.id}`
                            )
                          }
                        >
                          <Trash2 size={12} /> 吊销
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="mp-card">
          <div className="mp-card-head">
            <div>
              <h2 className="mp-card-title"><History size={17} /> MCP 工具调用审计（最近 30 条）</h2>
              <p className="mp-card-sub">每次 Agent 调用遥测或数据集工具均留痕</p>
            </div>
          </div>
          {(mcpAdmin?.audit_log || []).length === 0 ? (
            <div className="mp-empty" style={{ padding: 24 }}>暂无 MCP 调用记录</div>
          ) : (
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>成员</th>
                    <th>工具</th>
                    <th className="mp-num">耗时</th>
                  </tr>
                </thead>
                <tbody>
                  {(mcpAdmin?.audit_log || []).slice(0, 20).map((row, idx) => (
                    <tr key={`${row.ts}-${idx}`}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {fmtEpoch(row.ts)}
                      </td>
                      <td style={{ fontWeight: 600 }}>@{row.login}</td>
                      <td>
                        <code style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{row.tool}</code>
                        {!row.ok && <span className="mp-chip mp-chip-err" style={{ marginLeft: 6 }}>err</span>}
                      </td>
                      <td className="mp-num">{row.duration_ms}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
