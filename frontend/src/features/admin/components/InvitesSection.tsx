import { useState } from 'react';
import { fmtEpoch } from '../../../api/client';
import { AppIcon } from '../../../components/Icon';
import { Select } from '../../../components/Select';

export interface InviteCodeItem {
  code: string;
  tier: string;
  note: string;
  max_uses: number;
  used_count: number;
  used_by: string[];
  status: 'active' | 'expired' | 'exhausted' | 'revoked';
  created_by: string;
  created_at: number;
  expires_at: number;
}

const STATUS_TAG: Record<string, { label: string; cls: string }> = {
  active: { label: '生效中', cls: 'mp-tag-ok' },
  exhausted: { label: '已用完', cls: 'mp-tag-warn' },
  expired: { label: '已过期', cls: '' },
  revoked: { label: '已撤销', cls: 'mp-tag-danger' },
};

export function InvitesSection({
  invites,
  publicOrigin,
  isPending,
  onMutate,
}: {
  invites: InviteCodeItem[];
  publicOrigin: string;
  isPending: boolean;
  onMutate: (payload: Record<string, any>) => void;
}) {
  const [tier, setTier] = useState<'contributor' | 'core'>('contributor');
  const [maxUses, setMaxUses] = useState(30);
  const [expiresDays, setExpiresDays] = useState(7);
  const [note, setNote] = useState('开发群河鱼协同标注');
  const [copiedCode, setCopiedCode] = useState('');

  const origin = (publicOrigin || window.location.origin).replace(/\/$/, '');

  const copyLink = async (code: string) => {
    const url = `${origin}/login?invite=${encodeURIComponent(code)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(''), 2000);
    } catch {
      // Fallback ignored
    }
  };

  return (
    <section className="mp-section space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="mp-title">开发群临时邀请码</h2>
          <p className="text-[13px] text-[var(--text-2)] mt-1 mb-0">
            未在白名单中的群友通过带邀请码的链接进行 GitHub 登录后，将自动获批进入对应等级并可参与在线打标（仅提交复核，不可导出私有训练包或看未清洗原图）。
          </p>
        </div>
      </div>

      <div className="mp-card flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label className="block text-[12px] text-[var(--text-2)]">授予等级</label>
          <Select
            className="w-40"
            value={tier}
            onChange={(v) => setTier(v as 'contributor' | 'core')}
            ariaLabel="邀请码授予等级"
            options={[
              { value: 'contributor', label: 'L1 贡献者（推荐）' },
              { value: 'core', label: 'L2 核心协作者' },
            ]}
          />
        </div>
        <div className="space-y-1">
          <label className="block text-[12px] text-[var(--text-2)]">最多使用人数</label>
          <input
            type="number"
            min={1}
            max={500}
            className="mp-input w-24 num"
            value={maxUses}
            onChange={(e) => setMaxUses(Number(e.target.value) || 1)}
          />
        </div>
        <div className="space-y-1">
          <label className="block text-[12px] text-[var(--text-2)]">有效期（天）</label>
          <input
            type="number"
            min={1}
            max={90}
            className="mp-input w-24 num"
            value={expiresDays}
            onChange={(e) => setExpiresDays(Number(e.target.value) || 1)}
          />
        </div>
        <div className="space-y-1 flex-1 min-w-[180px]">
          <label className="block text-[12px] text-[var(--text-2)]">备注</label>
          <input
            type="text"
            className="mp-input w-full"
            placeholder="例如：开发群河鱼标注"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={100}
          />
        </div>
        <button
          type="button"
          className="mp-btn mp-btn-primary"
          disabled={isPending}
          onClick={() =>
            onMutate({
              action: 'create_invite',
              tier,
              max_uses: maxUses,
              expires_in_days: expiresDays,
              note: note.trim(),
            })
          }
        >
          <AppIcon name="add" color="#FFFFFF" />
          <span>生成邀请码</span>
        </button>
      </div>

      {invites.length > 0 && (
        <div className="overflow-x-auto">
          <table className="mp-table w-full">
            <thead>
              <tr>
                <th>邀请码</th>
                <th>等级</th>
                <th>状态</th>
                <th>已用 / 上限</th>
                <th>到期时间</th>
                <th>备注 / 已加入</th>
                <th className="text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {invites.map((inv) => {
                const st = STATUS_TAG[inv.status] || { label: inv.status, cls: '' };
                return (
                  <tr key={inv.code}>
                    <td className="mono font-medium">{inv.code}</td>
                    <td>
                      <span className="mp-tag">{inv.tier === 'core' ? 'L2 核心' : 'L1 贡献者'}</span>
                    </td>
                    <td>
                      <span className={`mp-tag ${st.cls}`}>{st.label}</span>
                    </td>
                    <td className="mono num">
                      {inv.used_count} / {inv.max_uses}
                    </td>
                    <td className="mono text-[12px] text-[var(--text-2)]">
                      {inv.expires_at ? fmtEpoch(inv.expires_at) : '-'}
                    </td>
                    <td className="text-[12px] text-[var(--text-2)]">
                      <div>{inv.note || '-'}</div>
                      {inv.used_by.length > 0 && (
                        <div className="mono text-[11px] text-[var(--text-3)] mt-0.5">
                          已加入: {inv.used_by.map((u) => `@${u}`).join(', ')}
                        </div>
                      )}
                    </td>
                    <td className="text-right">
                      <div className="inline-flex items-center gap-2">
                        {inv.status === 'active' && (
                          <>
                            <button
                              type="button"
                              className="mp-btn h-8 px-2.5 text-[12px]"
                              onClick={() => void copyLink(inv.code)}
                            >
                              {copiedCode === inv.code ? '已复制链接' : '复制邀请链接'}
                            </button>
                            <button
                              type="button"
                              className="mp-btn mp-btn-danger h-8 px-2.5 text-[12px]"
                              disabled={isPending}
                              onClick={() => onMutate({ action: 'revoke_invite', invite_code: inv.code })}
                            >
                              撤销
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
