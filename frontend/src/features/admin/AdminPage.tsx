import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { api, fmtEpoch } from '../../api/client';
import { DataTable } from '../../components/DataTable';
import { AppIcon } from '../../components/Icon';
import { Select } from '../../components/Select';

export function AdminPage() {
  const { section = 'access' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [newLogin, setNewLogin] = useState('');
  const [newTier, setNewTier] = useState('contributor');
  const [newNote, setNewNote] = useState('');
  const [auditCat, setAuditCat] = useState('');

  const accessQ = useQuery({ queryKey: ['admin-access'], queryFn: api.adminAccess, enabled: section === 'access' });
  const mcpQ = useQuery({ queryKey: ['admin-mcp'], queryFn: api.adminMcp, enabled: section === 'mcp' });
  const syncQ = useQuery({ queryKey: ['admin-sync'], queryFn: api.adminSync, enabled: section === 'ops' });
  const healthQ = useQuery({ queryKey: ['admin-health'], queryFn: api.adminHealth, enabled: section === 'ops' });
  const quarQ = useQuery({ queryKey: ['admin-quar'], queryFn: api.adminQuarantine, enabled: section === 'curation' });
  const locksQ = useQuery({ queryKey: ['admin-locks'], queryFn: api.adminLocks, enabled: section === 'curation' });
  const auditQ = useQuery({ queryKey: ['admin-audit', auditCat], queryFn: () => api.adminAudit(auditCat, 100), enabled: section === 'audit' });

  const accessMut = useMutation({
    mutationFn: api.adminAccessMutate,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-access'] }),
  });
  const mcpMut = useMutation({
    mutationFn: api.adminMcpMutate,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-mcp'] });
      qc.invalidateQueries({ queryKey: ['admin-access'] });
    },
  });
  const syncMut = useMutation({
    mutationFn: api.adminTriggerSync,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-sync'] });
      qc.invalidateQueries({ queryKey: ['admin-health'] });
    },
  });
  const quarMut = useMutation({
    mutationFn: api.adminQuarantineAction,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-quar'] }),
  });
  const unlockMut = useMutation({
    mutationFn: api.adminForceUnlock,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-locks'] }),
  });

  const tabs = [
    ['access', '成员权限'],
    ['mcp', 'MCP 与提权'],
    ['ops', '同步与健康'],
    ['curation', '标注锁与隔离'],
    ['audit', '安全审计'],
  ];

  return (
    <div className="space-y-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="mp-page-title">系统管理</h1>
        <div className="mp-seg">
          {tabs.map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              className={section === k ? 'active' : ''}
              onClick={() => navigate(`/admin/${k}`)}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {section === 'access' && accessQ.data && (
        <div className="space-y-12">
          <form
            className="flex flex-wrap items-center gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newLogin.trim()) return;
              accessMut.mutate({ action: 'set_tier', login: newLogin.trim(), tier: newTier, note: newNote.trim() });
              setNewLogin('');
              setNewNote('');
            }}
          >
            <input
              type="text"
              className="mp-input w-56"
              placeholder="GitHub 用户名"
              value={newLogin}
              onChange={(e) => setNewLogin(e.target.value)}
            />
            <Select
              value={newTier}
              onChange={setNewTier}
              ariaLabel="成员权限等级"
              options={[
                { value: 'contributor', label: 'L1 · 贡献者' },
                { value: 'core', label: 'L2 · 核心协作者' },
                { value: 'maintainer', label: 'L3 · 视觉维护者' },
              ]}
            />
            <input
              type="text"
              className="mp-input w-56"
              placeholder="备注"
              value={newNote}
              onChange={(e) => setNewNote(e.target.value)}
            />
            <button type="submit" className="mp-btn mp-btn-primary">
              添加成员
            </button>
            <button
              type="button"
              className="mp-btn"
              onClick={() => accessMut.mutate({ action: 'sync_candidates' })}
            >
              <AppIcon name="refresh" /> 同步仓库候选人
            </button>
          </form>

          <DataTable
            caption="授权名单"
            rows={accessQ.data.members || []}
            rowKey={(m: any) => m.login}
            columns={[
              { key: 'login', label: '成员', render: (m: any) => <span className="font-medium">@{m.login}</span> },
              { key: 'tier', label: '等级', render: (m: any) => <span className="text-[#0071E3] font-medium">{m.tier_code} · {m.tier_label}</span> },
              { key: 'note', label: '备注', render: (m: any) => <span className="text-[var(--ink-muted)]">{m.note || '—'}</span> },
              {
                key: 'actions',
                label: '',
                align: 'right',
                render: (m: any) => (
                  <div className="intent-actions inline-flex items-center gap-2">
                    <button
                      type="button"
                      className="mp-btn h-8"
                      onClick={() => accessMut.mutate({ action: 'remove', login: m.login })}
                    >
                      移除
                    </button>
                    <button
                      type="button"
                      className="mp-btn mp-btn-danger h-8"
                      onClick={() => accessMut.mutate({ action: 'block', login: m.login })}
                    >
                      拉黑
                    </button>
                  </div>
                ),
              },
            ]}
          />

          {(accessQ.data.candidates || []).length > 0 && (
            <section className="space-y-4">
              <h2 className="mp-title">GitHub 仓库候选人</h2>
              <DataTable
                caption="仓库候选人"
                rows={accessQ.data.candidates}
                rowKey={(c: any) => c.login}
                columns={[
                  { key: 'login', label: 'GitHub', render: (c: any) => <span className="font-medium">@{c.login}</span> },
                  { key: 'sources', label: '来源', render: (c: any) => <span className="text-[var(--ink-muted)]">{(c.sources || []).join(', ')}</span> },
                  {
                    key: 'approve',
                    label: '',
                    align: 'right',
                    render: (c: any) => (
                      <div className="intent-actions inline-flex gap-2">
                        <button
                          type="button"
                          className="mp-btn h-8"
                          onClick={() => accessMut.mutate({ action: 'set_tier', login: c.login, tier: 'contributor' })}
                        >
                          批准 L1
                        </button>
                        <button
                          type="button"
                          className="mp-btn h-8"
                          onClick={() => accessMut.mutate({ action: 'set_tier', login: c.login, tier: 'core' })}
                        >
                          批准 L2
                        </button>
                      </div>
                    ),
                  },
                ]}
              />
            </section>
          )}
        </div>
      )}

      {section === 'mcp' && mcpQ.data && (
        <div className="space-y-12">
          <section className="space-y-4">
            <h2 className="mp-title">提权申请</h2>
            <DataTable
              caption="提权申请"
              rows={mcpQ.data.access_requests || []}
              rowKey={(r: any) => r.id}
              emptyText="暂无提权申请"
              columns={[
                { key: 'login', label: '申请者', render: (r: any) => <span className="font-medium">@{r.login}</span> },
                { key: 'target', label: '目标', render: (r: any) => <span>{r.current_tier} → {r.requested_tier}</span> },
                { key: 'reason', label: '理由', render: (r: any) => <span className="text-[var(--ink-muted)]">{r.reason}</span> },
                { key: 'status', label: '状态', render: (r: any) => <span>{r.status}</span> },
                {
                  key: 'actions',
                  label: '',
                  align: 'right',
                  render: (r: any) =>
                    r.status === 'pending' ? (
                      <div className="intent-actions inline-flex gap-2">
                        <button
                          type="button"
                          className="mp-btn h-8"
                          onClick={() => mcpMut.mutate({ action: 'approve_request', request_id: r.id })}
                        >
                          批准
                        </button>
                        <button
                          type="button"
                          className="mp-btn mp-btn-danger h-8"
                          onClick={() => mcpMut.mutate({ action: 'reject_request', request_id: r.id })}
                        >
                          拒绝
                        </button>
                      </div>
                    ) : null,
                },
              ]}
            />
          </section>

          <section className="space-y-4">
            <h2 className="mp-title">全站 MCP Token</h2>
            <DataTable
              caption="全站 Token"
              rows={mcpQ.data.tokens || []}
              rowKey={(t: any) => t.id}
              columns={[
                { key: 'login', label: '用户', render: (t: any) => <span className="font-medium">@{t.login}</span> },
                { key: 'label', label: '标签', render: (t: any) => t.label },
                { key: 'prefix', label: '前缀', render: (t: any) => <span className="mono text-[var(--ink-muted)]">{t.prefix}</span> },
                { key: 'scopes', label: 'Scopes', render: (t: any) => <span className="mono">{(t.scopes || []).join(', ')}</span> },
                {
                  key: 'revoke',
                  label: '',
                  align: 'right',
                  render: (t: any) =>
                    !t.revoked_at ? (
                      <div className="intent-actions inline-flex">
                        <button
                          type="button"
                          className="mp-btn mp-btn-danger h-8"
                          onClick={() => mcpMut.mutate({ action: 'revoke_token', token_id: t.id })}
                        >
                          吊销
                        </button>
                      </div>
                    ) : (
                      <span className="text-[var(--ink-muted)]">已吊销</span>
                    ),
                },
              ]}
            />
          </section>
        </div>
      )}

      {section === 'ops' && (
        <div className="space-y-12">
          <div className="flex flex-wrap items-center gap-3">
            {[
              ['telemetry', '同步遥测'],
              ['samples', '同步采样'],
              ['releases', '同步 Releases'],
              ['candidates', '同步贡献者'],
              ['legacy_datasets', '导入历史数据集'],
            ].map(([t, lbl]) => (
              <button key={t} type="button" className="mp-btn" onClick={() => syncMut.mutate(t)}>
                <AppIcon name="refresh" /> {lbl}
              </button>
            ))}
          </div>

          {healthQ.data && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-8">
              <div className="bg-[var(--surface)] rounded-[16px] p-6">
                <div className="text-[14px] text-[var(--ink-muted)] mb-2">数据库</div>
                <div className="text-[20px] font-semibold">
                  {healthQ.data.database?.ok ? '正常' : '异常'} ({healthQ.data.database?.dialect})
                </div>
              </div>
              <div className="bg-[var(--surface)] rounded-[16px] p-6">
                <div className="text-[14px] text-[var(--ink-muted)] mb-2">GlitchTip</div>
                <div className="text-[20px] font-semibold">
                  {healthQ.data.glitchtip?.configured ? (healthQ.data.glitchtip?.ok ? '正常' : '异常') : '未配置'}
                </div>
              </div>
              <div className="bg-[var(--surface)] rounded-[16px] p-6">
                <div className="text-[14px] text-[var(--ink-muted)] mb-2">反馈服务</div>
                <div className="text-[20px] font-semibold">
                  {healthQ.data.feedback?.configured ? (healthQ.data.feedback?.ok ? '正常' : '异常') : '未配置'}
                </div>
              </div>
              <div className="bg-[var(--surface)] rounded-[16px] p-6">
                <div className="text-[14px] text-[var(--ink-muted)] mb-2">数据集文件</div>
                <div className="text-[20px] font-semibold num">
                  {healthQ.data.storage?.datasets_dir?.file_count ?? 0}
                </div>
              </div>
            </div>
          )}

          <DataTable
            caption="同步任务"
            rows={syncQ.data?.jobs || []}
            rowKey={(j: any) => j.id}
            columns={[
              { key: 'type', label: '任务', render: (j: any) => <span className="mono font-medium">{j.job_type}</span> },
              { key: 'status', label: '状态', render: (j: any) => <span>{j.status}</span> },
              { key: 'by', label: '触发人', render: (j: any) => <span>@{j.triggered_by}</span> },
              { key: 'at', label: '时间', align: 'right', render: (j: any) => <span className="num text-[var(--ink-muted)]">{fmtEpoch(j.created_at)}</span> },
            ]}
          />
        </div>
      )}

      {section === 'curation' && (
        <div className="space-y-12">
          <section className="space-y-4">
            <h2 className="mp-title">标注锁</h2>
            <DataTable
              caption="标注锁"
              rows={locksQ.data?.locks || []}
              rowKey={(l: any) => l.item_id}
              emptyText="当前无锁定中的样本"
              columns={[
                { key: 'ds', label: '数据集', render: (l: any) => <span className="mono">{l.dataset_id}</span> },
                { key: 'file', label: '文件', render: (l: any) => l.filename },
                { key: 'owner', label: '持有者', render: (l: any) => <span>@{l.lock_owner}</span> },
                {
                  key: 'unlock',
                  label: '',
                  align: 'right',
                  render: (l: any) => (
                    <div className="intent-actions inline-flex">
                      <button type="button" className="mp-btn h-8" onClick={() => unlockMut.mutate(l.item_id)}>
                        强制解锁
                      </button>
                    </div>
                  ),
                },
              ]}
            />
          </section>

          <section className="space-y-4">
            <h2 className="mp-title">敏感图隔离区</h2>
            <DataTable
              caption="隔离区"
              rows={quarQ.data?.items || []}
              rowKey={(q: any) => q.token}
              emptyText="隔离区为空"
              columns={[
                { key: 'token', label: 'Token', render: (q: any) => <span className="mono">{q.token}</span> },
                { key: 'scene', label: '场景', render: (q: any) => `${q.scene} / ${q.lighting}` },
                { key: 'by', label: '隔离人', render: (q: any) => <span>@{q.triage_by} ({q.triage_source})</span> },
                {
                  key: 'act',
                  label: '',
                  align: 'right',
                  render: (q: any) => (
                    <div className="intent-actions inline-flex gap-2">
                      <button
                        type="button"
                        className="mp-btn h-8"
                        onClick={() => quarMut.mutate({ action: 'restore', token: q.token })}
                      >
                        恢复
                      </button>
                      <button
                        type="button"
                        className="mp-btn mp-btn-danger h-8"
                        onClick={() => quarMut.mutate({ action: 'purge', token: q.token })}
                      >
                        彻底删除
                      </button>
                    </div>
                  ),
                },
              ]}
            />
          </section>
        </div>
      )}

      {section === 'audit' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <Select
              value={auditCat}
              onChange={setAuditCat}
              ariaLabel="审计分类"
              options={[
                { value: '', label: '全部分类' },
                { value: 'rbac', label: 'rbac' },
                { value: 'mcp', label: 'mcp' },
                { value: 'curation', label: 'curation' },
                { value: 'annotation', label: 'annotation' },
                { value: 'dataset', label: 'dataset' },
                { value: 'system', label: 'system' },
              ]}
            />
            <a href="/api/admin/audit?format=csv" className="mp-btn no-underline">
              <AppIcon name="download" /> 导出 CSV
            </a>
          </div>

          <DataTable
            caption="安全审计日志"
            rows={auditQ.data?.logs || []}
            rowKey={(l: any) => l.id}
            columns={[
              { key: 'ts', label: '时间', render: (l: any) => <span className="num text-[var(--ink-muted)]">{fmtEpoch(l.ts)}</span> },
              { key: 'actor', label: '操作人', render: (l: any) => <span className="font-medium">@{l.actor}</span> },
              { key: 'cat', label: '分类', render: (l: any) => <span className="mono">{l.category}</span> },
              { key: 'act', label: '动作', render: (l: any) => <span className="mono">{l.action}</span> },
              { key: 'target', label: '目标', render: (l: any) => <span className="mono text-[var(--ink-muted)]">{l.target}</span> },
            ]}
          />
        </div>
      )}
    </div>
  );
}
