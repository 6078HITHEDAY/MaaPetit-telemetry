import { useEffect, useState } from 'react';
import { ArrowUpCircle, Check, Copy, KeyRound, Plus, Send, ShieldCheck, Trash2, X } from 'lucide-react';
import { api, fmtEpoch } from '../api';
import type { AccessRequestInfo, McpTokenInfo, MeResponse } from '../types';

interface Props {
  me: MeResponse;
  onClose: () => void;
}

const TOOL_TIERS = [
  {
    rank: 1,
    code: 'L1',
    tools: ['whoami', 'telemetry_overview', 'telemetry_features', 'telemetry_env', 'request_access'],
  },
  {
    rank: 2,
    code: 'L2',
    tools: [
      'telemetry_action_detail',
      'telemetry_panel',
      'telemetry_release_diff',
      'telemetry_failures',
      'errors_list / errors_detail',
      'logs_search',
      'feedback_stats / list / get',
    ],
  },
  {
    rank: 3,
    code: 'L3',
    tools: ['samples_list', 'datasets_list / items', 'datasets_download_url (10min)', 'bundles_list / inspect'],
  },
];

export function McpModal({ me, onClose }: Props) {
  const [endpoint, setEndpoint] = useState('https://telemetry.maapetit.com/mcp');
  const [tokens, setTokens] = useState<McpTokenInfo[]>([]);
  const [requests, setRequests] = useState<AccessRequestInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [label, setLabel] = useState('Cursor / Claude Code');
  const [creating, setCreating] = useState(false);
  const [justCreatedToken, setJustCreatedToken] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  // Self-service upgrade request form (for L1/L2)
  const [reqTier, setReqTier] = useState<'core' | 'maintainer'>(me.tier_rank < 2 ? 'core' : 'maintainer');
  const [reqReason, setReqReason] = useState('');
  const [reqBusy, setReqBusy] = useState(false);
  const [reqMsg, setReqMsg] = useState('');

  const [cfgMode, setCfgMode] = useState<'json' | 'cli'>('json');

  useEffect(() => {
    setLoading(true);
    api
      .mcpMyTokens()
      .then((res) => {
        setEndpoint(res.endpoint || 'https://telemetry.maapetit.com/mcp');
        setTokens(res.tokens || []);
        setRequests(res.requests || []);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, []);

  const copyText = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      // ignore
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError('');
    try {
      const res = await api.mcpCreateToken(label.trim() || 'Coding Agent');
      setJustCreatedToken(res.created.token);
      setTokens(res.tokens || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (id: string) => {
    setError('');
    try {
      const res = await api.mcpRevokeToken(id);
      setTokens(res.tokens || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reqReason.trim()) return;
    setReqBusy(true);
    setError('');
    setReqMsg('');
    try {
      const res = await api.submitAccessRequest(reqTier, reqReason.trim());
      setRequests(res.requests || []);
      setReqReason('');
      setReqMsg(`已提交申请单 ${res.request.id}，待 Owner (@architect9331) 审批。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setReqBusy(false);
    }
  };

  const displayToken = justCreatedToken || '<YOUR_MPT_TOKEN>';
  const jsonSnippet = JSON.stringify(
    {
      mcpServers: {
        'maapetit-telemetry': {
          url: endpoint,
          headers: {
            Authorization: `Bearer ${displayToken}`,
          },
        },
      },
    },
    null,
    2
  );
  const cliSnippet = `claude mcp add --transport http maapetit-telemetry "${endpoint}" --header "Authorization: Bearer ${displayToken}"`;

  return (
    <div className="mp-modal-backdrop" onClick={onClose}>
      <div className="mp-modal" onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 14 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 8 }}>
              <KeyRound size={18} /> Remote MCP / Coding Agent 接入（纯只读）
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: 12.5, color: 'var(--ink-muted)' }}>
              当前账号：<strong>@{me.login}</strong> · 权限：<strong>{me.tier_code} ({me.tier_label})</strong> · 权限变动实时生效
            </p>
          </div>
          <button type="button" className="mp-btn mp-btn-sm" onClick={onClose}>
            <X size={15} /> 关闭
          </button>
        </div>

        {error && (
          <div className="mp-alert mp-alert-err" style={{ marginBottom: 12 }}>
            <span>{error}</span>
          </div>
        )}

        {/* Create & List Personal Tokens */}
        <div className="mp-card-soft" style={{ padding: 16, marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <strong style={{ fontSize: 14 }}>1. 生成个人 MCP Token（最多保留 5 个）</strong>
            <span className="mp-chip mp-chip-ok"><ShieldCheck size={12} /> 仅存 SHA-256 哈希</span>
          </div>

          <form onSubmit={handleCreate} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            <input
              className="mp-input"
              style={{ flex: '1 1 220px' }}
              placeholder="备注（如 Cursor / Claude Code / Codex）"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <button type="submit" className="mp-btn mp-btn-primary" disabled={creating}>
              <Plus size={14} /> {creating ? '生成中...' : '生成新 Token'}
            </button>
          </form>

          {justCreatedToken && (
            <div className="mp-alert mp-alert-warn" style={{ marginBottom: 12, flexDirection: 'column', alignItems: 'stretch' }}>
              <div style={{ fontWeight: 700 }}>新 Token 仅明文展示这一次，请立即复制妥善保存（已自动填入下方配置示例）：</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6 }}>
                <code style={{ fontFamily: 'var(--font-mono)', fontSize: 12, wordBreak: 'break-all', flex: 1 }}>
                  {justCreatedToken}
                </code>
                <button
                  type="button"
                  className="mp-btn mp-btn-sm mp-btn-primary"
                  onClick={() => copyText(justCreatedToken, 'tok')}
                >
                  {copiedKey === 'tok' ? <Check size={13} /> : <Copy size={13} />}
                  {copiedKey === 'tok' ? '已复制' : '复制'}
                </button>
              </div>
            </div>
          )}

          {loading ? (
            <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>加载中...</div>
          ) : tokens.length === 0 ? (
            <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>暂无生效中的个人 Token，点击上方按钮即可生成。</div>
          ) : (
            <div className="mp-table-wrap">
              <table className="mp-table">
                <thead>
                  <tr>
                    <th>前缀</th>
                    <th>备注</th>
                    <th>创建时间</th>
                    <th>最近使用</th>
                    <th style={{ textAlign: 'right' }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((t) => (
                    <tr key={t.id}>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{t.prefix}</td>
                      <td style={{ fontWeight: 600 }}>{t.label}</td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {fmtEpoch(t.created_at)}
                      </td>
                      <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: 'var(--ink-muted)' }}>
                        {t.last_used_at ? fmtEpoch(t.last_used_at) : '未使用'}
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button type="button" className="mp-btn mp-btn-sm mp-btn-danger" onClick={() => handleRevoke(t.id)}>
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

        {/* Agent Config Snippet */}
        <div className="mp-card-soft" style={{ padding: 16, marginBottom: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
            <strong style={{ fontSize: 14 }}>2. 一键接入配置（Streamable HTTP · 零本地依赖）</strong>
            <div style={{ display: 'flex', gap: 6 }}>
              <div className="mp-seg">
                <button type="button" className={cfgMode === 'json' ? 'active' : ''} onClick={() => setCfgMode('json')}>
                  JSON（Cursor / Antigravity / Codex）
                </button>
                <button type="button" className={cfgMode === 'cli' ? 'active' : ''} onClick={() => setCfgMode('cli')}>
                  Claude Code CLI
                </button>
              </div>
              <button
                type="button"
                className="mp-btn mp-btn-sm"
                onClick={() => copyText(cfgMode === 'json' ? jsonSnippet : cliSnippet, 'cfg')}
              >
                {copiedKey === 'cfg' ? <Check size={13} /> : <Copy size={13} />}
                {copiedKey === 'cfg' ? '已复制' : '复制配置'}
              </button>
            </div>
          </div>
          <pre className="mp-pre" style={{ maxHeight: 170 }}>
            {cfgMode === 'json' ? jsonSnippet : cliSnippet}
          </pre>

          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {TOOL_TIERS.map((g) => {
              const unlocked = me.tier_rank >= g.rank;
              return (
                <div key={g.code} style={{ display: 'flex', flexWrap: 'wrap', gap: 5, alignItems: 'center', fontSize: 11.5, opacity: unlocked ? 1 : 0.48 }}>
                  <span className={`mp-chip ${unlocked ? 'mp-chip-ok' : 'mp-chip-muted'}`}>
                    {g.code} {unlocked ? '已解锁' : '未解锁'}
                  </span>
                  {g.tools.map((tn) => (
                    <code key={tn} style={{ fontFamily: 'var(--font-mono)', background: 'var(--bg-elevated)', padding: '2px 7px', borderRadius: 8, border: '1px solid var(--border-subtle)' }}>
                      {tn}
                    </code>
                  ))}
                </div>
              );
            })}
          </div>
        </div>

        {/* Self-service Upgrade / Dataset Access Request (L1 & L2) */}
        {me.tier_rank < 3 && (
          <div className="mp-card-soft" style={{ padding: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
              <ArrowUpCircle size={16} color="var(--accent-solid)" />
              <strong style={{ fontSize: 14 }}>3. 自助申请提权 / 申请手标数据集访问权限</strong>
            </div>
            <p style={{ margin: '0 0 10px', fontSize: 12, color: 'var(--ink-muted)' }}>
              提交后进入 Owner 待审队列（也可以直接让 Agent 调用 <code>request_access</code> 提交）；审批通过后立即生效。
            </p>
            {reqMsg && (
              <div className="mp-alert mp-alert-info" style={{ marginBottom: 10 }}>
                <Check size={14} />
                <span>{reqMsg}</span>
              </div>
            )}
            <form onSubmit={handleSubmitRequest} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <select
                  className="mp-select"
                  value={reqTier}
                  onChange={(e) => setReqTier(e.target.value as 'core' | 'maintainer')}
                >
                  {me.tier_rank < 2 && <option value="core">申请 L2 · 核心协作者（异常堆栈 / 日志 / Diff / 反馈只读）</option>}
                  <option value="maintainer">申请 L3 · 视觉维护者（含 4 套手标数据集、视觉样本库、故障包）</option>
                </select>
                <input
                  className="mp-input"
                  style={{ flex: '1 1 240px' }}
                  placeholder="说明开发/排查需求（如：优化鱼塘分割或排查某个 Issue）"
                  value={reqReason}
                  onChange={(e) => setReqReason(e.target.value)}
                />
                <button type="submit" className="mp-btn mp-btn-primary" disabled={reqBusy || reqReason.trim().length < 4}>
                  <Send size={13} /> 提交申请
                </button>
              </div>
            </form>

            {requests.length > 0 && (
              <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                {requests.slice(0, 4).map((r) => (
                  <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, padding: '6px 10px', background: 'var(--bg-elevated)', borderRadius: 10, border: '1px solid var(--border-subtle)' }}>
                    <span>
                      <strong>{r.id}</strong> · 申请 {r.requested_label} · {r.reason}
                      {r.decision_note ? `（审批说明：${r.decision_note}）` : ''}
                    </span>
                    <span className={`mp-chip ${r.status === 'approved' ? 'mp-chip-ok' : r.status === 'rejected' ? 'mp-chip-err' : 'mp-chip-warn'}`}>
                      {r.status === 'approved' ? '已批准' : r.status === 'rejected' ? '已拒绝' : '待审批'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
