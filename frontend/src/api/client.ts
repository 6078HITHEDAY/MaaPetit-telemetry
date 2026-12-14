import type {
  AccessRequestInfo,
  DashboardData,
  DatasetClassSpec,
  DatasetInfo,
  DatasetItem,
  DiffResponse,
  McpTokenInfo,
  MeResponse,
  SampleItem,
  SegPolygon,
  YoloBox,
} from './types';

export class ApiError extends Error {
  status: number;
  data: any;
  constructor(message: string, status: number, data: any) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
    ...init,
  });
  if (res.status === 401) {
    throw new Error('unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data && (data.error || data.detail)) || `HTTP ${res.status}`;
    throw new ApiError(String(msg), res.status, data);
  }
  return data as T;
}

export const api = {
  me: () => request<MeResponse>('/api/me'),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST' }),

  dashboard: (days: number, version: string) =>
    request<DashboardData>(`/api/dashboard?days=${days}${version ? `&version=${encodeURIComponent(version)}` : ''}`),
  diff: (days: number, base: string, target: string) =>
    request<DiffResponse>(
      `/api/diff?days=${days}${base ? `&base=${encodeURIComponent(base)}` : ''}${target ? `&target=${encodeURIComponent(target)}` : ''}`,
    ),
  failures: (days: number, version: string, outcome = 'all') =>
    request<{ ok: boolean; items: Array<Record<string, any>> }>(
      `/api/telemetry/failures?days=${days}&outcome=${outcome}${version ? `&version=${encodeURIComponent(version)}` : ''}`,
    ),

  errors: (status = 'unresolved') => request<Record<string, any>>(`/api/errors?status=${encodeURIComponent(status)}`),
  errorDetail: (id: string) => request<Record<string, any>>(`/api/errors/detail?id=${encodeURIComponent(id)}`),
  errorAction: (body: { issue_id: string; action: 'status' | 'note'; status?: string; text?: string }) =>
    request<Record<string, any>>('/api/errors/action', { method: 'POST', body: JSON.stringify(body) }),
  logs: (q = '', level = '', traceId = '', hours = 24) =>
    request<Record<string, any>>(
      `/api/logs?q=${encodeURIComponent(q)}&level=${encodeURIComponent(level)}&trace_id=${encodeURIComponent(traceId)}&hours=${hours}`,
    ),

  feedbackStats: () => request<Record<string, any>>('/api/feedback/stats'),
  feedbackList: (status = 'all', q = '') =>
    request<Record<string, any>>(`/api/feedback/list?status=${encodeURIComponent(status)}&q=${encodeURIComponent(q)}`),
  feedbackGet: (ticketId: string) => request<Record<string, any>>(`/api/feedback/item/${encodeURIComponent(ticketId)}`),
  feedbackPatch: (ticketId: string, body: Record<string, any>) =>
    request<Record<string, any>>(`/api/feedback/item/${encodeURIComponent(ticketId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  feedbackDelete: (ticketId: string) =>
    request<Record<string, any>>(`/api/feedback/item/${encodeURIComponent(ticketId)}`, { method: 'DELETE' }),

  bundles: () => request<Record<string, any>>('/api/bundles'),
  bundleInspect: (name: string) => request<Record<string, any>>(`/api/bundles/inspect?name=${encodeURIComponent(name)}`),

  samples: (params: Record<string, string | number | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    }
    return request<{
      total_all: number;
      total_matched: number;
      facets: Record<string, Array<{ id: string; label?: string; count: number }>>;
      items: SampleItem[];
    }>(`/api/samples?${qs.toString()}`);
  },
  sampleDuplicates: () =>
    request<{
      exact_duplicate_groups: Array<{ kind: string; sha256: string; samples: SampleItem[] }>;
      near_duplicate_groups: Array<{ kind: string; anchor_phash: string; samples: SampleItem[] }>;
    }>('/api/samples/duplicates'),
  sampleTriage: (token: string, status: string, note = '') =>
    request<{ ok: boolean; sample: SampleItem }>(`/api/samples/${encodeURIComponent(token)}/triage`, {
      method: 'POST',
      body: JSON.stringify({ status, note }),
    }),
  samplesBatchTriage: (tokens: string[], status: string, note = '') =>
    request<{ ok: boolean; updated: number }>('/api/samples/batch-triage', {
      method: 'POST',
      body: JSON.stringify({ tokens, status, note }),
    }),
  samplesPromote: (datasetId: string, sampleTokens: string[], split = 'train') =>
    request<{ ok: boolean; promoted: number; skipped: number }>('/api/samples/promote', {
      method: 'POST',
      body: JSON.stringify({ dataset_id: datasetId, sample_tokens: sampleTokens, split }),
    }),

  datasets: () => request<{ ok: boolean; available: boolean; datasets: DatasetInfo[] }>('/api/datasets'),
  createDataset: (body: { id: string; name: string; task_type: 'yolo' | 'seg'; description?: string; classes: Array<Record<string, any>> }) =>
    request<{ ok: boolean; dataset: DatasetInfo }>('/api/datasets', { method: 'POST', body: JSON.stringify(body) }),
  updateDatasetClasses: (datasetId: string, classes: DatasetClassSpec[], baseClassesVersion?: number) =>
    request<{ ok: boolean; dataset: DatasetInfo }>(`/api/datasets/${encodeURIComponent(datasetId)}/classes`, {
      method: 'PATCH',
      body: JSON.stringify({ classes, base_classes_version: baseClassesVersion }),
    }),
  datasetItems: (datasetId: string, split = '', status = '', q = '', offset = 0, limit = 60) => {
    const qs = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    if (split) qs.set('split', split);
    if (status) qs.set('status', status);
    if (q) qs.set('q', q);
    return request<{ ok: boolean; dataset: DatasetInfo; total_all: number; total_matched: number; items: DatasetItem[] }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/items?${qs.toString()}`,
    );
  },
  claimItem: (itemId: number, clientSessionId = '', takeoverOwn = false) =>
    request<{ ok: boolean; item: DatasetItem }>(`/api/datasets/items/${itemId}/claim`, {
      method: 'POST',
      body: JSON.stringify({ client_session_id: clientSessionId, takeover_own: takeoverOwn }),
    }),
  claimNextItem: (datasetId: string, clientSessionId = '', excludeItemId?: number) =>
    request<{ ok: boolean; empty: boolean; item: DatasetItem | null }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/claim-next`,
      {
        method: 'POST',
        body: JSON.stringify({ client_session_id: clientSessionId, exclude_item_id: excludeItemId ?? null }),
      },
    ),
  releaseItem: (itemId: number, clientSessionId = '') =>
    request<{ ok: boolean; item: DatasetItem }>(`/api/datasets/items/${itemId}/release`, {
      method: 'POST',
      body: JSON.stringify({ client_session_id: clientSessionId }),
    }),
  submitAnnotation: (
    itemId: number,
    body: {
      boxes?: YoloBox[];
      polygons?: SegPolygon[];
      note?: string;
      as_draft?: boolean;
      auto_approve?: boolean;
      base_version?: number;
      client_session_id?: string;
      keep_lock?: boolean;
      force_overwrite?: boolean;
    },
  ) =>
    request<{ ok: boolean; annotation_id: number; version: number; item: DatasetItem }>(
      `/api/datasets/items/${itemId}/annotations`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  annotationHistory: (itemId: number) =>
    request<{ ok: boolean; item: DatasetItem; history: Array<Record<string, any>> }>(`/api/datasets/items/${itemId}/annotations`),
  rollbackAnnotation: (itemId: number, version: number, clientSessionId = '') =>
    request<{ ok: boolean; version?: number; item: DatasetItem }>(`/api/datasets/items/${itemId}/rollback`, {
      method: 'POST',
      body: JSON.stringify({ version, client_session_id: clientSessionId }),
    }),
  reviewItem: (itemId: number, decision: 'approved' | 'rejected', note = '', clientSessionId = '') =>
    request<{ ok: boolean; item: DatasetItem }>(`/api/datasets/items/${itemId}/review`, {
      method: 'POST',
      body: JSON.stringify({ decision, note, client_session_id: clientSessionId }),
    }),
  datasetReleases: (datasetId: string) =>
    request<{ ok: boolean; releases: Array<Record<string, any>> }>(`/api/datasets/${encodeURIComponent(datasetId)}/releases`),
  createDatasetRelease: (datasetId: string, versionTag: string) =>
    request<{ ok: boolean; release: Record<string, any> }>(`/api/datasets/${encodeURIComponent(datasetId)}/releases`, {
      method: 'POST',
      body: JSON.stringify({ version_tag: versionTag }),
    }),

  mcpTokens: () => request<{ ok: boolean; tokens: McpTokenInfo[] }>('/api/mcp/tokens'),
  createMcpToken: (label: string, allowAnnotate: boolean) =>
    request<{ ok: boolean; token: McpTokenInfo & { token: string } }>('/api/mcp/tokens', {
      method: 'POST',
      body: JSON.stringify({ label, allow_annotate: allowAnnotate }),
    }),
  revokeMcpToken: (tokenId: string) => request<{ ok: boolean }>(`/api/mcp/tokens/${encodeURIComponent(tokenId)}`, { method: 'DELETE' }),
  accessRequests: () => request<{ ok: boolean; requests: AccessRequestInfo[] }>('/api/access-requests'),
  submitAccessRequest: (requestedTier: string, reason: string) =>
    request<{ ok: boolean; request: AccessRequestInfo }>('/api/access-requests', {
      method: 'POST',
      body: JSON.stringify({ requested_tier: requestedTier, reason }),
    }),

  adminAccess: () => request<Record<string, any>>('/api/admin/access'),
  adminAccessMutate: (body: Record<string, any>) =>
    request<Record<string, any>>('/api/admin/access', { method: 'POST', body: JSON.stringify(body) }),
  adminMcp: () => request<Record<string, any>>('/api/admin/mcp'),
  adminMcpMutate: (body: Record<string, any>) =>
    request<Record<string, any>>('/api/admin/mcp', { method: 'POST', body: JSON.stringify(body) }),
  adminSync: () => request<Record<string, any>>('/api/admin/sync'),
  adminTriggerSync: (target: string) =>
    request<Record<string, any>>('/api/admin/sync', { method: 'POST', body: JSON.stringify({ target }) }),
  adminHealth: () => request<Record<string, any>>('/api/admin/health'),
  adminQuarantine: () => request<Record<string, any>>('/api/admin/curation/quarantine'),
  adminQuarantineAction: (body: { action: 'restore' | 'purge'; token: string; restore_status?: string }) =>
    request<Record<string, any>>('/api/admin/curation/quarantine', { method: 'POST', body: JSON.stringify(body) }),
  adminLocks: () => request<Record<string, any>>('/api/admin/annotations/locks'),
  adminForceUnlock: (itemId: number) =>
    request<Record<string, any>>('/api/admin/annotations/locks', { method: 'POST', body: JSON.stringify({ item_id: itemId }) }),
  adminAudit: (category = '', limit = 100) =>
    request<Record<string, any>>(`/api/admin/audit?limit=${limit}${category ? `&category=${encodeURIComponent(category)}` : ''}`),
};

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined) return '—';
  return `${(v * 100).toFixed(digits)}%`;
}

export function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  return v.toLocaleString('en-US');
}

export function fmtEpoch(ts: number): string {
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false });
}
