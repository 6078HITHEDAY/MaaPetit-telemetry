import type {
  AccessRequestInfo,
  AdminMcpResponse,
  BundleInspectResponse,
  BundlesListResponse,
  DashboardData,
  DatasetItemsResponse,
  DatasetsListResponse,
  ErrorDetailResponse,
  ErrorsData,
  FeedbackListResponse,
  FeedbackStats,
  FeedbackTicketDetail,
  GlitchTipLogsResponse,
  McpTokenInfo,
  McpTokensResponse,
  MeResponse,
  ReleaseDiffData,
  RosterSnapshot,
  SamplesResponse,
  TelemetryFailuresResponse,
} from './types';

async function getJson<T>(url: string): Promise<T> {
  const resp = await fetch(url, { credentials: 'same-origin' });
  if (resp.status === 401) {
    window.location.href = '/';
    throw new Error('unauthorized');
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `HTTP ${resp.status}`);
  }
  return data as T;
}

export const api = {
  me: () => getJson<MeResponse>('/api/me'),
  dashboard: (days: number, version: string) => {
    const qs = new URLSearchParams({ days: String(days) });
    if (version) qs.set('version', version);
    return getJson<DashboardData>(`/api/dashboard?${qs}`);
  },
  diff: (days: number, base: string, target: string) => {
    const qs = new URLSearchParams({ days: String(days) });
    if (base) qs.set('base', base);
    if (target) qs.set('target', target);
    return getJson<ReleaseDiffData>(`/api/diff?${qs}`);
  },
  errors: (status: string, limit = 40) => {
    const qs = new URLSearchParams({ status, limit: String(limit) });
    return getJson<ErrorsData>(`/api/errors?${qs}`);
  },
  errorDetail: (id: string) =>
    getJson<ErrorDetailResponse>(`/api/errors/detail?id=${encodeURIComponent(id)}`),
  errorAction: async (body: { id: string; action: 'status' | 'note'; status?: string; text?: string }) => {
    const resp = await fetch('/api/errors/action', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data;
  },
  logs: (params: { q?: string; level?: string; trace_id?: string; hours?: number; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.level) qs.set('level', params.level);
    if (params.trace_id) qs.set('trace_id', params.trace_id);
    qs.set('hours', String(params.hours ?? 24));
    qs.set('limit', String(params.limit ?? 35));
    return getJson<GlitchTipLogsResponse>(`/api/logs?${qs}`);
  },
  telemetryFailures: (params: { days: number; version?: string; action?: string; outcome?: string; limit?: number }) => {
    const qs = new URLSearchParams({ days: String(params.days), limit: String(params.limit ?? 80) });
    if (params.version) qs.set('version', params.version);
    if (params.action) qs.set('action', params.action);
    if (params.outcome) qs.set('outcome', params.outcome);
    return getJson<TelemetryFailuresResponse>(`/api/telemetry/failures?${qs}`);
  },
  bundlesList: (limit = 40) => getJson<BundlesListResponse>(`/api/bundles?limit=${limit}`),
  bundleInspect: (bundle: string) =>
    getJson<BundleInspectResponse>(`/api/bundles/inspect?bundle=${encodeURIComponent(bundle)}`),
  samples: (params: { scene?: string; event?: string; lighting?: string; version?: string; offset?: number; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params.scene) qs.set('scene', params.scene);
    if (params.event) qs.set('event', params.event);
    if (params.lighting) qs.set('lighting', params.lighting);
    if (params.version) qs.set('version', params.version);
    qs.set('offset', String(params.offset ?? 0));
    qs.set('limit', String(params.limit ?? 36));
    return getJson<SamplesResponse>(`/api/samples?${qs}`);
  },
  datasetsList: () => getJson<DatasetsListResponse>('/api/datasets'),
  datasetItems: (params: { dataset: string; split?: string; q?: string; offset?: number; limit?: number }) => {
    const qs = new URLSearchParams({ dataset: params.dataset });
    if (params.split) qs.set('split', params.split);
    if (params.q) qs.set('q', params.q);
    qs.set('offset', String(params.offset ?? 0));
    qs.set('limit', String(params.limit ?? 24));
    return getJson<DatasetItemsResponse>(`/api/datasets/items?${qs}`);
  },
  feedbackStats: () => getJson<{ ok: boolean; available?: boolean; stats: FeedbackStats }>('/api/feedback/stats'),
  feedbackList: (params: {
    status?: string;
    category?: string;
    module?: string;
    source?: string;
    q?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.category) qs.set('category', params.category);
    if (params.module) qs.set('module', params.module);
    if (params.source) qs.set('source', params.source);
    if (params.q) qs.set('q', params.q);
    qs.set('limit', String(params.limit ?? 50));
    qs.set('offset', String(params.offset ?? 0));
    return getJson<FeedbackListResponse>(`/api/feedback/list?${qs}`);
  },
  feedbackDetail: (ticketId: string) =>
    getJson<{ ok: boolean; ticket: FeedbackTicketDetail }>(`/api/feedback/item/${encodeURIComponent(ticketId)}`),
  feedbackUpdate: async (
    ticketId: string,
    patch: {
      status?: string;
      priority?: string;
      github_issue_url?: string;
      public_reply?: string;
      maintainer_note?: string;
    }
  ): Promise<{ ok: boolean; ticket: FeedbackTicketDetail }> => {
    const resp = await fetch(`/api/feedback/item/${encodeURIComponent(ticketId)}`, {
      method: 'PATCH',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data as { ok: boolean; ticket: FeedbackTicketDetail };
  },
  feedbackDelete: async (ticketId: string): Promise<{ ok: boolean; deleted: string }> => {
    const resp = await fetch(`/api/feedback/item/${encodeURIComponent(ticketId)}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data as { ok: boolean; deleted: string };
  },
  adminRoster: () => getJson<RosterSnapshot>('/api/admin/access'),
  mcpMyTokens: () => getJson<McpTokensResponse>('/api/mcp/tokens'),
  mcpCreateToken: async (label: string): Promise<{ ok: boolean; created: { id: string; token: string; prefix: string; label: string; created_at: number }; tokens: McpTokenInfo[] }> => {
    const resp = await fetch('/api/mcp/tokens', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'create', label }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data;
  },
  mcpRevokeToken: async (id: string): Promise<{ ok: boolean; tokens: McpTokenInfo[] }> => {
    const resp = await fetch('/api/mcp/tokens', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'revoke', id }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data;
  },
  submitAccessRequest: async (requested_tier: string, reason: string): Promise<{ ok: boolean; request: AccessRequestInfo; requests: AccessRequestInfo[] }> => {
    const resp = await fetch('/api/access-requests', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requested_tier, reason }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data;
  },
  adminMcp: () => getJson<AdminMcpResponse>('/api/admin/mcp'),
  adminMcpAction: async (body: Record<string, string>): Promise<AdminMcpResponse> => {
    const resp = await fetch('/api/admin/mcp', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data as AdminMcpResponse;
  },
  adminMutate: async (body: Record<string, string>): Promise<RosterSnapshot> => {
    const resp = await fetch('/api/admin/access', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
    return data as RosterSnapshot;
  },
  logout: async () => {
    await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
    window.location.href = '/';
  },
};

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return `${(v * 100).toFixed(digits)}%`;
}

export function fmtPp(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  const pp = v * 100;
  return `${pp >= 0 ? '+' : ''}${pp.toFixed(1)}pp`;
}

export function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  return v.toLocaleString('zh-CN');
}

export function fmtDur(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || Number.isNaN(sec)) return '—';
  if (sec < 60) return `${sec.toFixed(0)}s`;
  if (sec < 3600) return `${(sec / 60).toFixed(1)}m`;
  return `${(sec / 3600).toFixed(1)}h`;
}

export function fmtEpoch(ts: number): string {
  if (!ts) return '—';
  return new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false });
}

export function getChartColors(theme: 'day' | 'night') {
  if (theme === 'night') {
    return {
      c1: '#F2C15B',
      c2: '#52C48A',
      c3: '#6DA8F8',
      c4: '#F08072',
      c5: '#B299F2',
      ink: '#F5F2E8',
      muted: '#8DA4C4',
      grid: 'rgba(173, 206, 255, 0.11)',
      tooltipBg: 'rgba(16, 33, 60, 0.96)',
      tooltipBorder: 'rgba(173, 206, 255, 0.22)',
    };
  }
  return {
    c1: '#2B8A5E',
    c2: '#E09A2B',
    c3: '#3C78C8',
    c4: '#C95B4A',
    c5: '#7A63B8',
    ink: '#1B2E26',
    muted: '#6C8177',
    grid: 'rgba(34, 62, 48, 0.09)',
    tooltipBg: 'rgba(255, 255, 255, 0.96)',
    tooltipBorder: 'rgba(34, 62, 48, 0.14)',
  };
}
