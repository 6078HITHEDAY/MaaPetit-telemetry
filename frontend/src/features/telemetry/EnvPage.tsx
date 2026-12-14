import { fmtNum } from '../../api/client';
import type { DashboardData } from '../../api/types';

function DistSection({ title, map }: { title: string; map: Record<string, number> }) {
  const entries = Object.entries(map);
  const total = entries.reduce((acc, [, v]) => acc + v, 0);
  if (entries.length === 0) return null;

  return (
    <div className="space-y-4">
      <h2 className="mp-title">{title}</h2>
      <div className="space-y-3">
        {entries.map(([k, v]) => {
          const pct = total > 0 ? Math.round((v / total) * 100) : 0;
          return (
            <div key={k} className="space-y-1.5">
              <div className="flex items-center justify-between text-[14px]">
                <span className="text-[#181818] font-medium">{k}</span>
                <span className="text-[var(--ink-muted)] num">{fmtNum(v)} · {pct}%</span>
              </div>
              <div className="h-2 w-full rounded-[4px] bg-[var(--surface)] overflow-hidden">
                <div className="h-full rounded-[4px] bg-[#0071E3]" style={{ width: `${pct}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function EnvPage({ data }: { data: DashboardData }) {
  const env = data.env;
  return (
    <div className="space-y-16">
      <section>
        <h1 className="mp-page-title mb-8">环境性能</h1>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-8">
          <div className="bg-[var(--surface)] rounded-[16px] p-6">
            <div className="text-[14px] text-[var(--ink-muted)] mb-2">环境样本</div>
            <div className="text-[32px] font-bold num">{fmtNum(env.samples)}</div>
          </div>
          <div className="bg-[var(--surface)] rounded-[16px] p-6">
            <div className="text-[14px] text-[var(--ink-muted)] mb-2">截图 p50</div>
            <div className="text-[32px] font-bold text-[#0071E3] num">
              {env.capture_ms_p50_median !== null ? `${env.capture_ms_p50_median}ms` : '—'}
            </div>
          </div>
          <div className="bg-[var(--surface)] rounded-[16px] p-6">
            <div className="text-[14px] text-[var(--ink-muted)] mb-2">截图 p95</div>
            <div className="text-[32px] font-bold num">
              {env.capture_ms_p95_median !== null ? `${env.capture_ms_p95_median}ms` : '—'}
            </div>
          </div>
          <div className="bg-[var(--surface)] rounded-[16px] p-6">
            <div className="text-[14px] text-[var(--ink-muted)] mb-2">OCR p50</div>
            <div className="text-[32px] font-bold num">
              {env.ocr_ms_p50_median !== null ? `${env.ocr_ms_p50_median}ms` : '—'}
            </div>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-12">
        <DistSection title="推理后端" map={env.ort_provider} />
        <DistSection title="操作系统" map={env.os_major} />
        <DistSection title="分辨率" map={env.resolutions} />
        <DistSection title="画面预设" map={env.gfx_preset} />
      </div>
    </div>
  );
}
