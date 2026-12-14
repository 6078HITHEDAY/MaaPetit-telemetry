import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, fmtEpoch } from '../../api/client';
import type { MeResponse } from '../../api/types';
import { AppIcon } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import { Select } from '../../components/Select';

export function McpModal({
  open,
  onClose,
  me,
}: {
  open: boolean;
  onClose: () => void;
  me: MeResponse;
}) {
  const [label, setLabel] = useState('Coding Agent');
  const [allowAnnotate, setAllowAnnotate] = useState(me.tier_rank >= 3);
  const [createdSecret, setCreatedSecret] = useState('');
  const [copied, setCopied] = useState(false);
  const [reqTier, setReqTier] = useState('maintainer');
  const [reqReason, setReqReason] = useState('');
  const qc = useQueryClient();

  const tokensQ = useQuery({
    queryKey: ['mcp-tokens'],
    queryFn: api.mcpTokens,
    enabled: open,
  });

  const reqsQ = useQuery({
    queryKey: ['access-requests'],
    queryFn: api.accessRequests,
    enabled: open && me.tier_rank < 3,
  });

  const createMut = useMutation({
    mutationFn: () => api.createMcpToken(label, allowAnnotate),
    onSuccess: (res) => {
      setCreatedSecret(res.token.token);
      qc.invalidateQueries({ queryKey: ['mcp-tokens'] });
    },
  });

  const revokeMut = useMutation({
    mutationFn: api.revokeMcpToken,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['mcp-tokens'] }),
  });

  const reqMut = useMutation({
    mutationFn: () => api.submitAccessRequest(reqTier, reqReason),
    onSuccess: () => {
      setReqReason('');
      qc.invalidateQueries({ queryKey: ['access-requests'] });
    },
  });

  const origin = me.public_origin || window.location.origin;
  const mcpConfig = JSON.stringify(
    {
      mcpServers: {
        'maapetit-telemetry': {
          url: `${origin}/mcp`,
          headers: { Authorization: `Bearer ${createdSecret || '<YOUR_MPT_TOKEN>'}` },
        },
      },
    },
    null,
    2,
  );

  return (
    <Modal open={open} onClose={onClose} title="MCP 接入" maxWidth={720}>
      <div className="space-y-8">
        <form
          className="flex flex-wrap items-center gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            createMut.mutate();
          }}
        >
          <input
            type="text"
            className="mp-input flex-1 min-w-[180px]"
            placeholder="Token 标签"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          {me.tier_rank >= 3 && (
            <label className="inline-flex items-center gap-2 text-[14px] cursor-pointer">
              <input
                type="checkbox"
                checked={allowAnnotate}
                onChange={(e) => setAllowAnnotate(e.target.checked)}
              />
              <span>允许 AI 打标与清洗</span>
            </label>
          )}
          <button type="submit" className="mp-btn mp-btn-primary" disabled={createMut.isPending}>
            <AppIcon name="add" color="#FFFFFF" />
            <span>生成 Token</span>
          </button>
        </form>

        {createdSecret && (
          <div className="bg-[var(--surface)] rounded-[16px] p-5 space-y-3">
            <div className="text-[14px] font-medium text-[#0071E3]">新 Token（仅显示一次）</div>
            <div className="mono text-[14px] break-all select-all">{createdSecret}</div>
          </div>
        )}

        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[14px] font-medium text-[var(--ink-muted)]">客户端配置</span>
            <button
              type="button"
              className="mp-btn"
              onClick={() => {
                navigator.clipboard?.writeText(mcpConfig);
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              <AppIcon name={copied ? 'check' : 'copy'} />
              <span>{copied ? '已复制' : '复制 JSON'}</span>
            </button>
          </div>
          <pre className="m-0 p-4 rounded-[12px] bg-[var(--surface)] text-[13px] mono overflow-x-auto">
            {mcpConfig}
          </pre>
        </div>

        {(tokensQ.data?.tokens || []).length > 0 && (
          <div className="space-y-3">
            <div className="text-[14px] font-medium text-[var(--ink-muted)]">有效 Token</div>
            <div className="space-y-2">
              {(tokensQ.data?.tokens || []).map((t) => (
                <div
                  key={t.id}
                  className="intent-host flex items-center justify-between gap-4 py-3 border-b border-[var(--line)]"
                >
                  <div className="flex items-center gap-4 text-[14px]">
                    <span className="font-medium">{t.label}</span>
                    <span className="mono text-[var(--ink-muted)]">{t.prefix}</span>
                    <span className="text-[var(--ink-muted)]">{t.scopes.join(', ')}</span>
                    <span className="text-[var(--ink-muted)] num">{fmtEpoch(t.created_at)}</span>
                  </div>
                  <div className="intent-actions">
                    <button
                      type="button"
                      className="mp-btn mp-btn-danger px-2.5"
                      onClick={() => revokeMut.mutate(t.id)}
                      aria-label="吊销"
                    >
                      <AppIcon name="trash" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {me.tier_rank < 3 && (
          <div className="space-y-4 pt-4 border-t border-[var(--line)]">
            <div className="text-[16px] font-semibold">申请更高权限</div>
            <form
              className="flex flex-wrap items-center gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (reqReason.trim().length >= 4) reqMut.mutate();
              }}
            >
              <Select
                value={reqTier}
                onChange={setReqTier}
                ariaLabel="目标权限等级"
                options={[
                  ...(me.tier_rank < 2 ? [{ value: 'core', label: 'L2 · 核心协作者' }] : []),
                  { value: 'maintainer', label: 'L3 · 视觉维护者' },
                ]}
              />
              <input
                type="text"
                className="mp-input flex-1 min-w-[200px]"
                placeholder="申请理由"
                value={reqReason}
                onChange={(e) => setReqReason(e.target.value)}
              />
              <button type="submit" className="mp-btn mp-btn-primary">
                提交申请
              </button>
            </form>
            {(reqsQ.data?.requests || []).map((r) => (
              <div key={r.id} className="text-[14px] text-[var(--ink-muted)]">
                {r.requested_tier} · {r.status} · {r.reason}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
