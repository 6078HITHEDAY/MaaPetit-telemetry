import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api, fmtNum } from '../../api/client';
import type { DatasetInfo } from '../../api/types';
import { DataTable } from '../../components/DataTable';
import { AppIcon } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import { Select } from '../../components/Select';

export function DatasetsPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [releaseDs, setReleaseDs] = useState<DatasetInfo | null>(null);

  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<'yolo' | 'seg'>('yolo');
  const [newClassesText, setNewClassesText] = useState('0:fish:鱼影');
  const [versionTag, setVersionTag] = useState('v1.0');

  const dsQ = useQuery({
    queryKey: ['datasets'],
    queryFn: api.datasets,
  });

  const createMut = useMutation({
    mutationFn: () => {
      const classes = newClassesText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, i) => {
          const [idStr, name, label] = line.split(':');
          return {
            id: Number(idStr ?? i),
            name: (name || `cls_${i}`).trim(),
            label: (label || name || `cls_${i}`).trim(),
            color: [0, 113, 227, 160],
          };
        });
      return api.createDataset({ id: newId.trim(), name: newName.trim(), task_type: newType, classes });
    },
    onSuccess: () => {
      setCreateOpen(false);
      setNewId('');
      setNewName('');
      qc.invalidateQueries({ queryKey: ['datasets'] });
    },
  });

  const releaseMut = useMutation({
    mutationFn: () => api.createDatasetRelease(releaseDs!.id, versionTag.trim()),
    onSuccess: () => {
      setReleaseDs(null);
      qc.invalidateQueries({ queryKey: ['datasets'] });
    },
  });

  const datasets = dsQ.data?.datasets || [];

  return (
    <div className="space-y-12">
      <div className="flex items-center justify-between gap-4">
        <h1 className="mp-page-title">数据集与打标</h1>
        <button type="button" className="mp-btn mp-btn-primary" onClick={() => setCreateOpen(true)}>
          <AppIcon name="add" color="#FFFFFF" />
          <span>新建数据集</span>
        </button>
      </div>

      <DataTable
        caption="数据集列表"
        rows={datasets}
        rowKey={(d) => d.id}
        onRowClick={(d) => navigate(`/datasets/${encodeURIComponent(d.id)}/label`)}
        emptyText="暂无数据集"
        columns={[
          {
            key: 'name',
            label: '数据集',
            render: (d) => <span className="font-semibold text-[#181818]">{d.name}</span>,
          },
          {
            key: 'type',
            label: '类型',
            render: (d) => (
              <span className="text-[var(--ink-muted)]">
                {d.task_type === 'yolo' ? 'YOLO 目标检测' : '语义分割'}
              </span>
            ),
          },
          {
            key: 'total',
            label: '样本',
            align: 'right',
            render: (d) => <span className="num">{fmtNum(d.total_items)}</span>,
          },
          {
            key: 'approved',
            label: '已通过',
            align: 'right',
            render: (d) => (
              <span className="num font-semibold text-[#0071E3]">
                {fmtNum(d.status_counts?.approved ?? 0)}
              </span>
            ),
          },
          {
            key: 'review',
            label: '待审核',
            align: 'right',
            render: (d) => (
              <span className="num text-[var(--ink-muted)]">
                {fmtNum(d.status_counts?.in_review ?? 0)}
              </span>
            ),
          },
          {
            key: 'actions',
            label: '',
            align: 'right',
            render: (d) => (
              <div className="intent-actions inline-flex items-center gap-2">
                <button
                  type="button"
                  className="mp-btn h-8"
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate(`/datasets/${encodeURIComponent(d.id)}/label`);
                  }}
                >
                  开始标注
                </button>
                <button
                  type="button"
                  className="mp-btn h-8"
                  onClick={(e) => {
                    e.stopPropagation();
                    setReleaseDs(d);
                  }}
                >
                  发布
                </button>
                {d.zip_filename && (
                  <a
                    href={`/api/datasets/download?id=${encodeURIComponent(d.id)}`}
                    className="mp-btn h-8 px-2.5 no-underline"
                    onClick={(e) => e.stopPropagation()}
                    aria-label="下载 ZIP"
                  >
                    <AppIcon name="download" />
                  </a>
                )}
              </div>
            ),
          },
        ]}
      />

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="新建数据集" maxWidth={520}>
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            createMut.mutate();
          }}
        >
          <div className="space-y-2">
            <label className="text-[14px] text-[var(--ink-muted)] block">ID（小写字母/数字/下划线）</label>
            <input
              type="text"
              className="mp-input w-full mono"
              placeholder="fish_det_v1"
              value={newId}
              onChange={(e) => setNewId(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <label className="text-[14px] text-[var(--ink-muted)] block">名称</label>
            <input
              type="text"
              className="mp-input w-full"
              placeholder="鱼影目标检测"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <label className="text-[14px] text-[var(--ink-muted)] block">任务类型</label>
            <Select
              className="w-full"
              value={newType}
              onChange={(v) => setNewType(v as 'yolo' | 'seg')}
              ariaLabel="任务类型"
              options={[
                { value: 'yolo', label: 'YOLO 目标检测' },
                { value: 'seg', label: '语义分割 (Polygon → PNG Mask)' },
              ]}
            />
          </div>
          <div className="space-y-2">
            <label className="text-[14px] text-[var(--ink-muted)] block">类别（每行 id:name:label）</label>
            <textarea
              className="w-full p-3 rounded-[8px] border border-[var(--line)] mono text-[14px] outline-none focus:border-[var(--accent)]"
              rows={3}
              value={newClassesText}
              onChange={(e) => setNewClassesText(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-3">
            <button type="button" className="mp-btn" onClick={() => setCreateOpen(false)}>
              取消
            </button>
            <button type="submit" className="mp-btn mp-btn-primary" disabled={createMut.isPending}>
              创建
            </button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(releaseDs)} onClose={() => setReleaseDs(null)} title="发布训练快照" maxWidth={440}>
        <form
          className="space-y-6"
          onSubmit={(e) => {
            e.preventDefault();
            releaseMut.mutate();
          }}
        >
          <div className="space-y-2">
            <label className="text-[14px] text-[var(--ink-muted)] block">版本标签</label>
            <input
              type="text"
              className="mp-input w-full mono"
              value={versionTag}
              onChange={(e) => setVersionTag(e.target.value)}
              required
            />
          </div>
          {releaseMut.error && (
            <div className="text-[14px] text-[var(--danger)]">{String(releaseMut.error)}</div>
          )}
          <div className="flex justify-end gap-3">
            <button type="button" className="mp-btn" onClick={() => setReleaseDs(null)}>
              取消
            </button>
            <button type="submit" className="mp-btn mp-btn-primary" disabled={releaseMut.isPending}>
              生成 ZIP
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
