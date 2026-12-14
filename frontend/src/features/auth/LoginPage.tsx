import { AppIcon } from '../../components/Icon';

export function LoginPage() {
  return (
    <div className="min-h-screen bg-[#FFFFFF] flex items-center justify-center px-6">
      <div className="w-full max-w-[360px] flex flex-col items-start gap-8">
        <div className="flex items-center gap-3">
          <AppIcon name="compass" color="#0071E3" />
          <h1 className="mp-page-title">MaaPetit</h1>
        </div>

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
