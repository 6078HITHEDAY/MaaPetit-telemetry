import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bug,
  Compass,
  Database,
  GitCompareArrows,
  Image as ImageIcon,
  Inbox,
  KeyRound,
  LogOut,
  Monitor,
  Moon,
  RefreshCw,
  Shield,
  Sun,
} from 'lucide-react';
import { api } from './api';
import type { DashboardData, MeResponse, ThemeMode } from './types';
import { OverviewTab } from './components/OverviewTab';
import { FeaturesTab } from './components/FeaturesTab';
import { DiffTab } from './components/DiffTab';
import { EnvTab } from './components/EnvTab';
import { ErrorsTab } from './components/ErrorsTab';
import { FeedbackTab } from './components/FeedbackTab';
import { SamplesTab } from './components/SamplesTab';
import { DatasetsTab } from './components/DatasetsTab';
import { AdminAccessTab } from './components/AdminAccessTab';
import { McpModal } from './components/McpModal';

type TabKey = 'overview' | 'features' | 'diff' | 'env' | 'errors' | 'feedback' | 'samples' | 'datasets' | 'admin';

const DAY_OPTIONS = [1, 3, 7, 14, 30];

function detectInitialTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('mp-telemetry-theme');
    if (saved === 'day' || saved === 'night') return saved;
  } catch {
    // ignore
  }
  const h = new Date().getHours();
  return h >= 19 || h < 6 ? 'night' : 'day';
}

export function App() {
  const [theme, setTheme] = useState<ThemeMode>(detectInitialTheme);
  const [me, setMe] = useState<MeResponse | null>(null);
  const [days, setDays] = useState<number>(7);
  const [version, setVersion] = useState<string>('');
  const [tab, setTab] = useState<TabKey>('overview');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [showMcpModal, setShowMcpModal] = useState<boolean>(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('mp-telemetry-theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toggleTheme = () => {
    const next: ThemeMode = theme === 'day' ? 'night' : 'day';
    const doc = document as Document & { startViewTransition?: (cb: () => void) => void };
    if (typeof doc.startViewTransition === 'function') {
      doc.startViewTransition(() => setTheme(next));
    } else {
      setTheme(next);
    }
  };

  useEffect(() => {
    api
      .me()
      .then((res) => setMe(res))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.dashboard(days, version);
      setDashboard(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [days, version]);

  useEffect(() => {
    if (me) {
      loadDashboard();
    }
  }, [me, loadDashboard]);

  const navItems = useMemo(() => {
    const p = me?.permissions;
    const all: Array<{ key: TabKey; label: string; icon: React.ReactNode; show: boolean; badge?: string }> = [
      { key: 'overview', label: '健康总览', icon: <Activity size={15} />, show: true },
      { key: 'features', label: '功能与专题', icon: <BarChart3 size={15} />, show: true },
      { key: 'diff', label: '版本对比', icon: <GitCompareArrows size={15} />, show: Boolean(p?.release_diff), badge: 'L2' },
      { key: 'env', label: '环境性能', icon: <Monitor size={15} />, show: true },
      { key: 'errors', label: '异常与日志', icon: <Bug size={15} />, show: Boolean(p?.errors), badge: 'L2' },
      { key: 'feedback', label: '反馈看板', icon: <Inbox size={15} />, show: Boolean(p?.feedback_read), badge: p?.feedback_triage ? 'L3' : 'L2' },
      { key: 'samples', label: '样本库', icon: <ImageIcon size={15} />, show: Boolean(p?.samples), badge: 'L3' },
      { key: 'datasets', label: '标注数据集', icon: <Database size={15} />, show: Boolean(p?.datasets), badge: 'L3' },
      { key: 'admin', label: '权限管理', icon: <Shield size={15} />, show: Boolean(p?.admin), badge: 'Owner' },
    ];
    return all.filter((item) => item.show);
  }, [me]);

  useEffect(() => {
    if (navItems.length > 0 && !navItems.some((item) => item.key === tab)) {
      setTab('overview');
    }
  }, [navItems, tab]);

  const versions = dashboard?.versions || [];

  return (
    <div>
      <header className="mp-topbar">
        <div className="mp-topbar-inner">
          <div className="mp-brand">
            <div className="mp-brand-mark">
              <Compass size={20} />
            </div>
            <div>
              <div className="mp-brand-title">MaaPetit · 星布谷地遥测观察台</div>
              <div className="mp-brand-sub">
                仅已发布官方版本 · {theme === 'day' ? '白昼田园' : '星海夜航'}
                {dashboard?.overview.generated_at ? ` · 更新 ${dashboard.overview.generated_at.slice(11, 16)} UTC` : ''}
              </div>
            </div>
          </div>

          <div className="mp-controls">
            <div className="mp-seg" aria-label="统计天数">
              {DAY_OPTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={days === d ? 'active' : ''}
                  onClick={() => setDays(d)}
                >
                  {d}天
                </button>
              ))}
            </div>

            <select
              className="mp-select"
              value={version}
              onChange={(e) => setVersion(e.target.value)}
              aria-label="筛选已发布版本"
            >
              <option value="">全部已发布版本</option>
              {versions.map((v) => (
                <option key={v.version} value={v.version}>
                  v{v.version} ({v.events})
                </option>
              ))}
            </select>

            <button type="button" className="mp-btn" onClick={loadDashboard} disabled={loading} title="刷新数据">
              <RefreshCw size={14} /> 刷新
            </button>

            <button
              type="button"
              className="mp-btn"
              onClick={toggleTheme}
              title={theme === 'day' ? '切换至星海夜航' : '切换至白昼田园'}
            >
              {theme === 'day' ? <Moon size={15} /> : <Sun size={15} />}
              <span>{theme === 'day' ? '星海夜航' : '白昼田园'}</span>
            </button>

            {me && (
              <>
                <button
                  type="button"
                  className="mp-btn"
                  onClick={() => setShowMcpModal(true)}
                  title="Remote MCP / Coding Agent 接入与提权申请"
                >
                  <KeyRound size={14} /> MCP 接入
                </button>
                <div className="mp-user-pill">
                {me.avatar_url ? (
                  <img className="mp-avatar" src={me.avatar_url} alt={me.login} />
                ) : (
                  <span
                    className="mp-avatar"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontWeight: 800,
                      fontSize: 12,
                    }}
                  >
                    {me.login.slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span style={{ fontWeight: 700 }}>@{me.login}</span>
                <span className="mp-chip">{me.tier_code}</span>
                <button
                  type="button"
                  onClick={() => api.logout()}
                  title="退出登录"
                  style={{ display: 'inline-flex', padding: 4, color: 'var(--ink-muted)' }}
                >
                  <LogOut size={14} />
                </button>
              </div>
              </>
            )}
          </div>
        </div>
      </header>

      <div className="mp-nav-wrap">
        <nav className="mp-nav-tabs" aria-label="功能分区">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              className={`mp-tab-btn ${tab === item.key ? 'active' : ''}`}
              onClick={() => setTab(item.key)}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.badge && (
                <span
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: 999,
                    background: 'var(--accent-chip-bg)',
                    color: 'var(--accent-chip-ink)',
                  }}
                >
                  {item.badge}
                </span>
              )}
            </button>
          ))}
        </nav>
      </div>

      <main className="mp-main">
        {error && (
          <div className="mp-alert mp-alert-err">
            <span>加载数据失败：{error}</span>
          </div>
        )}

        {tab === 'errors' && me ? (
          <ErrorsTab days={days} version={version} permissions={me.permissions} />
        ) : tab === 'feedback' && me ? (
          <FeedbackTab permissions={me.permissions} />
        ) : tab === 'samples' ? (
          <SamplesTab />
        ) : tab === 'datasets' ? (
          <DatasetsTab />
        ) : tab === 'admin' ? (
          <AdminAccessTab />
        ) : tab === 'diff' ? (
          <DiffTab days={days} />
        ) : loading && !dashboard ? (
          <div className="mp-card">
            <div className="mp-empty">正在聚合最近 {days} 天匿名遥测数据...</div>
          </div>
        ) : dashboard ? (
          <>
            {tab === 'overview' && <OverviewTab data={dashboard} theme={theme} />}
            {tab === 'features' && <FeaturesTab data={dashboard} theme={theme} />}
            {tab === 'env' && <EnvTab data={dashboard} theme={theme} />}
          </>
        ) : null}
      </main>

      {showMcpModal && me && (
        <McpModal me={me} onClose={() => setShowMcpModal(false)} />
      )}
    </div>
  );
}
