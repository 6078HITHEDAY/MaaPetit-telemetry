import { Link, useParams } from 'react-router-dom';
import type { DashboardData } from '../../api/types';
import { AppIcon } from '../../components/Icon';
import { FeatureDetailContent } from './components/FeatureDetailContent';
import { TelemetrySubNav } from './components/TelemetrySubNav';

const STATUS_META: Record<string, { label: string; dot: string }> = {
  healthy: { label: '健康', dot: 'bg-[var(--ok)]' },
  watch: { label: '观察', dot: 'bg-[var(--warn)]' },
  degraded: { label: '退化', dot: 'bg-[var(--danger)]' },
  low_sample: { label: '低样本', dot: 'bg-[#C7C7CC]' },
};

export function FeatureDetailPage({
  data,
  releaseDiffAllowed,
}: {
  data: DashboardData;
  releaseDiffAllowed: boolean;
}) {
  const { action = '' } = useParams<{ action: string }>();
  const feature = data.features.find((f) => f.action === action) || null;
  const detail = action ? data.action_details?.[action] : undefined;

  return (
    <div className="mp-dashboard">
      <TelemetrySubNav
        title={feature ? feature.label : '功能详情'}
        releaseDiffAllowed={releaseDiffAllowed}
      />

      <nav
        className="flex flex-wrap items-center gap-1.5 text-[13px] text-[var(--ink-muted)]"
        aria-label="面包屑"
      >
        <Link
          to="/overview"
          className="inline-flex items-center gap-1 rounded-[8px] px-1.5 py-0.5 hover:bg-[var(--surface)] hover:text-[var(--ink)]"
        >
          <AppIcon name="arrowLeft" />
          <span>总览</span>
        </Link>
        <span>/</span>
        <Link
          to="/features"
          className="rounded-[8px] px-1.5 py-0.5 hover:bg-[var(--surface)] hover:text-[var(--ink)]"
        >
          功能与专题
        </Link>
        {feature && (
          <>
            <span>/</span>
            <span className="mono text-[#181818]">{feature.action}</span>
            {feature.category && (
              <span className="rounded-[8px] bg-[var(--surface)] px-2 py-0.5 text-[12px]">
                {feature.category}
              </span>
            )}
            {(() => {
              const st = STATUS_META[feature.status] || STATUS_META.low_sample;
              return (
                <span className="inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--surface)] px-2 py-0.5 text-[12px]">
                  <span className={`w-2 h-2 rounded-full ${st.dot}`} />
                  {st.label}
                </span>
              );
            })()}
          </>
        )}
      </nav>

      {feature ? (
        <FeatureDetailContent feature={feature} detail={detail} />
      ) : (
        <div className="mp-card-tight flex flex-col items-center gap-3 py-10 text-center">
          <div className="text-[14px] text-[var(--ink-muted)]">
            未找到功能：<span className="mono">{action || '—'}</span>
          </div>
          <Link to="/features" className="mp-btn">
            <AppIcon name="arrowLeft" />
            <span>返回功能列表</span>
          </Link>
        </div>
      )}
    </div>
  );
}
