import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AppIcon } from '../../components/Icon';
import { useTheme } from '../../styles/theme';

function buildLoginError(errorCode: string, login: string): string {
  const who = login ? `@${login}` : '当前 GitHub 账号';
  if (errorCode === 'not_in_allowlist') {
    return `${who} 暂未在 MaaPetit 授权开发者名单中。如果你有开发群标注邀请码，可在下方填入后重新登录；否则请联系仓库 Owner 授权。`;
  }
  if (errorCode === 'blocked') {
    return `${who} 已被管理员禁用，如需恢复请联系仓库 Owner。`;
  }
  if (errorCode === 'invite_invalid') {
    return '邀请码无效或格式错误，请核对后重试。';
  }
  if (errorCode === 'invite_expired') {
    return '该邀请码已过期，请联系开发群管理员获取新邀请码。';
  }
  if (errorCode === 'invite_exhausted') {
    return '该邀请码使用次数已达上限，请联系开发群管理员获取新邀请码。';
  }
  if (errorCode === 'invite_revoked') {
    return '该邀请码已被管理员撤销，请联系开发群管理员。';
  }
  return `登录被拒绝（${errorCode}），请联系管理员检查权限配置。`;
}

export function LoginPage() {
  const [searchParams] = useSearchParams();
  const { theme, toggleTheme } = useTheme();
  const errorCode = searchParams.get('error') || '';
  const login = searchParams.get('login') || '';
  const urlInvite = (searchParams.get('invite') || '').trim().toUpperCase();
  const [inviteCode, setInviteCode] = useState(urlInvite);
  const [showInviteInput, setShowInviteInput] = useState(
    Boolean(urlInvite || errorCode === 'not_in_allowlist' || errorCode.startsWith('invite_')),
  );

  const cleanInvite = inviteCode.trim().toUpperCase();
  const loginHref = cleanInvite
    ? `/auth/github/login?invite=${encodeURIComponent(cleanInvite)}`
    : '/auth/github/login';

  return (
    <div className="relative min-h-screen bg-[var(--bg-deep)] text-[var(--text)] flex items-center justify-center px-[var(--page-x)]">
      <button
        type="button"
        className="mp-btn mp-btn-ghost w-9 px-0 absolute top-5 right-6"
        onClick={toggleTheme}
        aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
        title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
      >
        <AppIcon name={theme === 'dark' ? 'sun' : 'moon'} />
      </button>

      <div className="mp-enter w-full max-w-[380px] flex flex-col items-start gap-7">
        <div className="space-y-3">
          <div className="flex items-center gap-3">
            <AppIcon name="compass" color="var(--blue-400)" />
            <h1 className="mp-page-title">MaaPetit</h1>
          </div>
          <div className="mp-meta">遥测分析 · 异常诊断 · 视觉标注控制台</div>
        </div>

        <div className="w-full h-px bg-[var(--border)]" />

        {errorCode && (
          <div className="w-full rounded-[8px] bg-[var(--danger-soft)] px-4 py-3 text-[13px] leading-relaxed text-[var(--danger-text)]">
            {buildLoginError(errorCode, login)}
          </div>
        )}

        {showInviteInput ? (
          <div className="w-full space-y-2">
            <label htmlFor="mp-invite-input" className="block text-[12px] text-[var(--text-2)]">
              开发群标注邀请码（可选，已有授权账号可留空）
            </label>
            <input
              id="mp-invite-input"
              type="text"
              className="mp-input w-full mono uppercase tracking-wider"
              placeholder="例如 MP-XXXX-XXXX"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
              maxLength={32}
            />
          </div>
        ) : (
          <button
            type="button"
            className="text-[12px] text-[var(--text-2)] hover:text-[var(--text)] underline cursor-pointer"
            onClick={() => setShowInviteInput(true)}
          >
            我有开发群临时邀请码
          </button>
        )}

        <a
          href={loginHref}
          className="mp-btn mp-btn-primary w-full h-10 justify-center no-underline"
        >
          <AppIcon name="github" color="#FFFFFF" />
          <span>{cleanInvite ? '使用 GitHub 登录并兑换邀请码' : '使用 GitHub 登录'}</span>
        </a>
      </div>
    </div>
  );
}
