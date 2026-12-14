import type { McpTokenInfo } from '../../api/types';

export const SCOPE_META: Record<string, { label: string; isWrite: boolean; minRank: number }> = {
  'telemetry:read': { label: '遥测查询', isWrite: false, minRank: 1 },
  'diagnostics:read': { label: '诊断与反馈', isWrite: false, minRank: 2 },
  'dataset:read': { label: '数据集只读', isWrite: false, minRank: 3 },
  'curation:write': { label: 'AI 清洗入库', isWrite: true, minRank: 3 },
  'labeling:write': { label: 'AI 预标注与锁图', isWrite: true, minRank: 3 },
  // Legacy aliases
  read: { label: '只读访问', isWrite: false, minRank: 1 },
  annotate: { label: 'AI 清洗与打标', isWrite: true, minRank: 3 },
};

export function formatScopeLabel(scopeId: string): string {
  return SCOPE_META[scopeId]?.label || scopeId;
}

export function isWriteScope(scopeId: string): boolean {
  return Boolean(SCOPE_META[scopeId]?.isWrite);
}

export function hasWriteScope(scopes: string[] | undefined): boolean {
  return Boolean((scopes || []).some((s) => isWriteScope(s)));
}

export function getTokenStatusMeta(t: Pick<McpTokenInfo, 'status' | 'expires_at'>): {
  label: string;
  bg: string;
  text: string;
  dot: string;
} {
  if (t.status === 'revoked') {
    return { label: '已吊销', bg: '#F2F4F7', text: '#667085', dot: '#98A2B3' };
  }
  if (t.status === 'expired') {
    return { label: '已过期', bg: '#FEF2F2', text: '#DC2626', dot: '#DC2626' };
  }
  if (t.status === 'disabled') {
    return { label: '已暂停', bg: '#FFFBEB', text: '#B45309', dot: '#D97706' };
  }
  if (t.expires_at > 0 && t.expires_at * 1000 - Date.now() <= 3 * 86400 * 1000) {
    return { label: '即将过期', bg: '#FFFBEB', text: '#B45309', dot: '#D97706' };
  }
  return { label: '生效中', bg: '#F0FDF4', text: '#15803D', dot: '#16A34A' };
}

export function getRequestStatusMeta(status: string): { label: string; bg: string; text: string } {
  if (status === 'approved') return { label: '已批准', bg: '#F0FDF4', text: '#15803D' };
  if (status === 'rejected') return { label: '已拒绝', bg: '#FEF2F2', text: '#DC2626' };
  return { label: '待审批', bg: '#FFFBEB', text: '#B45309' };
}

export function rankLabel(rank: number): string {
  if (rank >= 4) return 'Owner';
  if (rank === 3) return 'L3 · 视觉维护者';
  if (rank === 2) return 'L2 · 核心协作者';
  return 'L1 · 贡献者';
}
