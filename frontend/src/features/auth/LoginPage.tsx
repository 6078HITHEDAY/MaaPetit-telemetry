import { useSearchParams } from 'react-router-dom';
import { AppIcon } from '../../components/Icon';

function buildLoginError(errorCode: string, login: string): string {
  const who = login ? `@${login}` : '当前 GitHub 账号';
  if (errorCode === 'not_in_allowlist') {
    return `${who} 暂未在 MaaPetit 授权开发者名单中，请联系仓库 Owner 授权或确认已在仓库参与贡献。`;
  }
  if (errorCode === 'blocked') {
    return `${who} 已被管理员禁用，如需恢复请联系仓库 Owner。`;
  }
  return `登录被拒绝（${errorCode}），请联系管理员检查权限配置。`;
}

export function LoginPage() {
  const [searchParams] = useSearchParams();
  const errorCode = searchParams.get('error') || '';
  const login = searchParams.get('login') || '';

  return (
    <div className="min-h-screen bg-[#FFFFFF] flex items-center justify-center px-6">
      <div className="w-full max-w-[380px] flex flex-col items-start gap-8">
        <div className="flex items-center gap-3">
          <AppIcon name="compass" color="#0071E3" />
          <h1 className="mp-page-title">MaaPetit</h1>
        </div>

        {errorCode && (
          <div className="w-full rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-[13px] leading-relaxed text-[#B91C1C]">
            {buildLoginError(errorCode, login)}
          </div>
        )}

        <a
          href="/auth/github/login"
          className="mp-btn mp-btn-primary w-full justify-center no-underline"
        >
          <AppIcon name="github" color="#FFFFFF" />
          <span>使用 GitHub 登录</span>
        </a>
      </div>
    </div>
  );
}
