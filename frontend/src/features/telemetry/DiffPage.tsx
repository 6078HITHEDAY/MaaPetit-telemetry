import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, fmtNum, fmtPct } from '../../api/client';
import { DataTable } from '../../components/DataTable';
import { Select } from '../../components/Select';

export function DiffPage({ days }: { days: number }) {
  const [base, setBase] = useState('');
  const [target, setTarget] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['diff', days, base, target],
    queryFn: () => api.diff(days, base, target),
  });

  const versions = data?.versions || [];

  return (
    <div className="space-y-12">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="mp-page-title">版本对比</h1>
        <div className="flex items-center gap-3">
          <Select
            value={base || data?.base_version || ''}
            onChange={setBase}
            ariaLabel="基准版本"
            options={versions.map((v) => ({ value: v, label: `v${v}` }))}
          />
          <span className="text-[var(--ink-muted)]">→</span>
          <Select
            value={target || data?.target_version || ''}
            onChange={setTarget}
            ariaLabel="目标版本"
            options={versions.map((v) => ({ value: v, label: `v${v}` }))}
          />
        </div>
      </div>

      {isLoading ? (
        <div className="py-12 text-[14px] text-[var(--ink-muted)]">正在加载对比数据</div>
      ) : !data?.available || !data.overview ? (
        <div className="py-12 text-[14px] text-[var(--ink-muted)]">需要至少两个有足够样本的已发布版本</div>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-8">
            <div className="bg-[var(--surface)] rounded-[16px] p-6">
              <div className="text-[14px] text-[var(--ink-muted)] mb-2">基准成功率</div>
              <div className="text-[28px] font-bold num">{fmtPct(data.overview.base_rate)}</div>
            </div>
            <div className="bg-[var(--surface)] rounded-[16px] p-6">
              <div className="text-[14px] text-[var(--ink-muted)] mb-2">目标成功率</div>
              <div className="text-[28px] font-bold num text-[#0071E3]">{fmtPct(data.overview.target_rate)}</div>
            </div>
            <div className="bg-[var(--surface)] rounded-[16px] p-6">
              <div className="text-[14px] text-[var(--ink-muted)] mb-2">成功率变化</div>
              <div className="text-[28px] font-bold num">
                {data.overview.rate_delta !== null
                  ? `${data.overview.rate_delta >= 0 ? '+' : ''}${(data.overview.rate_delta * 100).toFixed(1)}pp`
                  : '—'}
              </div>
            </div>
            <div className="bg-[var(--surface)] rounded-[16px] p-6">
              <div className="text-[14px] text-[var(--ink-muted)] mb-2">目标客户端</div>
              <div className="text-[28px] font-bold num">{fmtNum(data.overview.target_clients)}</div>
            </div>
          </div>

          <DataTable
            caption="功能对比"
            rows={data.features || []}
            rowKey={(f) => f.action}
            columns={[
              { key: 'label', label: '功能', render: (f) => <span className="font-medium">{f.label}</span> },
              { key: 'base', label: '基准', align: 'right', render: (f) => <span className="num">{fmtPct(f.base_rate)}</span> },
              { key: 'target', label: '目标', align: 'right', render: (f) => <span className="num text-[#0071E3]">{fmtPct(f.target_rate)}</span> },
              {
                key: 'delta',
                label: '差值',
                align: 'right',
                render: (f) => (
                  <span className="num font-medium">
                    {f.rate_delta !== null ? `${f.rate_delta >= 0 ? '+' : ''}${(f.rate_delta * 100).toFixed(1)}pp` : '—'}
                  </span>
                ),
              },
            ]}
          />
        </>
      )}
    </div>
  );
}
