export type ThemeMode = 'day' | 'night';

export type TierKey = 'contributor' | 'core' | 'maintainer' | 'owner';

export interface TierMeta {
  rank: number;
  code: string;
  label: string;
  desc: string;
}

export interface Permissions {
  overview: boolean;
  features: boolean;
  env: boolean;
  fishing_deep: boolean;
  tree_ab: boolean;
  release_diff: boolean;
  errors: boolean;
  errors_triage: boolean;
  bundles: boolean;
  feedback_read: boolean;
  feedback_triage: boolean;
  feedback_delete: boolean;
  samples: boolean;
  datasets: boolean;
  admin: boolean;
}

export interface MeResponse {
  authenticated: boolean;
  login: string;
  name: string;
  avatar_url: string;
  role: TierKey;
  tier: TierKey;
  tier_rank: number;
  tier_code: string;
  tier_label: string;
  is_admin: boolean;
  permissions: Permissions;
  tiers: Record<TierKey, TierMeta>;
}

export interface VersionSummary {
  version: string;
  events: number;
  unique_clients: number;
  share: number;
  effective_runs: number;
  effective_success_rate: number | null;
}

export interface DailyPoint {
  date: string;
  events: number;
  unique_clients: number;
  completed: number;
  failed: number;
  exception: number;
  stopped: number;
  effective_runs: number;
  effective_success_rate: number | null;
}

export interface HealthAlert {
  type: string;
  severity: 'critical' | 'warn';
  action: string;
  label: string;
  message: string;
  effective_runs?: number;
}

export interface FeatureRow {
  action: string;
  label: string;
  category: string;
  total: number;
  completed: number;
  failed: number;
  exception: number;
  stopped: number;
  early_stop: number;
  effective_runs: number;
  effective_success_rate: number | null;
  exception_rate: number | null;
  stopped_rate: number | null;
  duration_p50_s: number | null;
  duration_avg_s: number | null;
  status: 'healthy' | 'watch' | 'degraded' | 'low_sample';
  daily_series: Array<{ date: string; effective_runs: number; rate: number | null }>;
}

export interface VersionMatrixCell {
  version: string;
  total: number;
  effective_runs: number;
  rate: number | null;
  exception_rate: number | null;
  delta: number | null;
}

export interface FishingBucket {
  mode?: string;
  label?: string;
  variant?: string;
  backend?: string;
  sessions: number;
  active_sessions: number;
  total_duration_s: number;
  total_casts: number;
  total_catches: number;
  total_gold_catches: number;
  total_eats: number;
  catches_per_hour: number | null;
  median_catches_per_hour: number | null;
  sec_per_catch: number | null;
  cast_success_rate: number | null;
  gold_ratio: number | null;
  walk_ratio: number | null;
  losses: Record<string, number>;
  cancel_reasons: Record<string, number>;
  stop_reasons: Record<string, number>;
  by_version?: Array<{
    version: string;
    active_sessions: number;
    total_catches: number;
    catches_per_hour: number | null;
    cast_success_rate: number | null;
  }>;
}

export interface TreeBucket {
  id?: string;
  detector?: string;
  backend?: string;
  label?: string;
  sessions: number;
  effective_runs: number;
  completed: number;
  failed: number;
  exception: number;
  stopped: number;
  effective_success_rate: number | null;
  total_trees: number;
  avg_trees: number | null;
  median_trees: number | null;
  avg_steps: number | null;
  trees_per_hour: number | null;
  total_eats: number;
  observe_ms_p50_median: number | null;
  stop_reasons: Record<string, number>;
}

export interface DashboardData {
  overview: {
    days: number;
    version_filter: string;
    include_unreleased?: boolean;
    filtered_unreleased_events?: number;
    date_range: string[];
    generated_at: string;
    total_events: number;
    unique_clients: number;
    by_kind: Record<string, number>;
    task_runs: number;
    effective_runs: number;
    completed: number;
    failed: number;
    exception: number;
    stopped: number;
    effective_success_rate: number | null;
    exception_rate: number | null;
    stopped_rate: number | null;
  };
  versions: VersionSummary[];
  daily_trend: DailyPoint[];
  health_alerts: HealthAlert[];
  features: FeatureRow[];
  action_details?: Record<string, ActionDetailSpec>;
  panels?: DynamicPanelSpec[];
  version_matrix: {
    versions: string[];
    rows: Array<{ action: string; label: string; category: string; cells: VersionMatrixCell[] }>;
  };
  fishing?: {
    by_mode: FishingBucket[];
    by_variant: FishingBucket[];
    inland_breakdown: {
      by_backend: FishingBucket[];
      by_sprint: FishingBucket[];
    };
  };
  tree_chopping?: {
    by_route_style: TreeBucket[];
    white_line_ab: TreeBucket[];
    white_line_by_backend: TreeBucket[];
  };
  recipe_explore?: {
    runs: number;
    completed: number;
    completion_rate: number | null;
    new_unlocked: number;
    reused_catalog: number;
    missed_cards: number;
    modes: Record<string, number>;
    stop_reasons: Record<string, number>;
  };
  auto_recovery?: {
    runs: number;
    succeeded: number;
    success_rate: number | null;
    stages: Record<string, number>;
  };
  navigation: Array<{
    mode: string;
    label: string;
    total: number;
    reached: number;
    failed: number;
    timeout: number;
    map_track_failed: number;
    reach_rate: number | null;
    duration_p50_s: number | null;
  }>;
  rhythm: {
    sessions: number;
    completed: number;
    completion_rate: number | null;
    avg_rounds: number | null;
    avg_notes: number | null;
    avg_bar_sec: number | null;
    duration_p50_s: number | null;
  };
  assist: {
    sessions: number;
    total_duration_s: number;
    enabled_modules: Array<{ id: string; label: string; sessions: number; rate: number }>;
    triggers: Array<{ id: string; label: string; count: number }>;
  };
  env: {
    samples: number;
    aspect: Record<string, number>;
    resolutions: Record<string, number>;
    gfx_preset: Record<string, number>;
    hdr: Record<string, number>;
    dpi_scale: Record<string, number>;
    monitors: Record<string, number>;
    os: Record<string, number>;
    os_major: Record<string, number>;
    cpu_cores: Record<string, number>;
    ort_provider: Record<string, number>;
    capture_ms_p50_median: number | null;
    capture_ms_p95_median: number | null;
    ocr_ms_p50_median: number | null;
  };
}

export interface ReleaseDiffData {
  available: boolean;
  days?: number;
  versions: string[];
  base_version: string;
  target_version: string;
  overview?: {
    base_events: number;
    target_events: number;
    base_clients: number;
    target_clients: number;
    base_rate: number | null;
    target_rate: number | null;
    rate_delta: number | null;
    base_exc_rate: number | null;
    target_exc_rate: number | null;
    exc_rate_delta: number | null;
  };
  features?: Array<{
    action: string;
    label: string;
    category: string;
    base_runs: number;
    target_runs: number;
    base_rate: number | null;
    target_rate: number | null;
    rate_delta: number | null;
    base_dur_p50: number | null;
    target_dur_p50: number | null;
  }>;
  fishing?: Array<{
    mode: string;
    label: string;
    base_sessions: number;
    target_sessions: number;
    base_cph: number | null;
    target_cph: number | null;
    cph_delta: number | null;
    base_cast_rate: number | null;
    target_cast_rate: number | null;
    cast_rate_delta: number | null;
  }>;
}

export interface ErrorsData {
  available: boolean;
  reason?: string;
  updated_at: string;
  total_count: number;
  issues: Array<{
    id?: string;
    short_id: string;
    title: string;
    level: string;
    status: string;
    count: number;
    first_seen: string;
    last_seen: string;
    action: string;
    action_label: string;
  }>;
}

export interface ErrorDetailResponse {
  ok: boolean;
  issue: {
    id: string;
    short_id: string;
    title: string;
    level: string;
    status: string;
    count: number;
    first_seen: string;
    last_seen: string;
    action: string;
    action_label: string;
    first_release: string;
    last_release: string;
  };
  latest_event: {
    date_created: string;
    message: string;
    trace_id: string;
    tags: Record<string, string>;
    hardware: Record<string, string>;
    diag_meta: Record<string, string | number>;
    options: Record<string, string>;
    exceptions: Array<{
      type: string;
      value: string;
      frames: Array<{
        filename: string;
        function: string;
        lineno?: number;
        context_line: string;
      }>;
    }>;
    bundle_name: string;
  };
  recent_events: Array<{
    event_id: string;
    date_created: string;
    app_version: string;
    task_name: string;
    failure_node: string;
    failure_stage: string;
    os: string;
  }>;
  comments: Array<{
    id: string;
    date_created: string;
    text: string;
  }>;
}

export interface GlitchTipLogsResponse {
  available: boolean;
  reason?: string;
  count?: number;
  hours?: number;
  logs: Array<{
    id: string;
    timestamp: string;
    level: string;
    trace_id: string;
    task_name: string;
    failure_node: string;
    source: string;
    reason: string;
    release: string;
    chunk_index?: number;
    chunk_count?: number;
    body: string;
  }>;
}

export interface TelemetryFailuresResponse {
  ok: boolean;
  days: number;
  total_shown: number;
  actions: Array<{ id: string; label: string; count: number }>;
  items: Array<{
    ts: string;
    version: string;
    action: string;
    action_label: string;
    category: string;
    outcome: string;
    duration_s: number;
    stop_reason: string;
    stop_reason_label: string;
    error: string;
    metrics: Record<string, string | number | boolean>;
  }>;
}

export interface BundlesListResponse {
  ok: boolean;
  available: boolean;
  total: number;
  bundles: Array<{
    name: string;
    short_id: string;
    size_bytes: number;
    mtime: number;
    entry_count: number;
    image_count: number;
    text_count: number;
    hint: string;
  }>;
  audit_log?: Array<{
    ts: number;
    actor: string;
    tier: string;
    bundle: string;
    action: string;
  }>;
}

export interface BundleInspectResponse {
  ok: boolean;
  bundle: {
    name: string;
    size_bytes: number;
    mtime: number;
    entries: Array<{
      path: string;
      name: string;
      size_bytes: number;
      kind: 'image' | 'text' | 'other';
      preview?: string;
    }>;
  };
}

export interface SampleItem {
  id: string;
  event: string;
  event_label: string;
  scene: string;
  scene_label: string;
  lighting: string;
  lighting_label: string;
  version: string;
  ts: string;
  mtime: number;
  size_kb: number;
  meta: Record<string, string | number | boolean>;
}

export interface SamplesResponse {
  total_all: number;
  total_matched: number;
  offset: number;
  limit: number;
  facets: {
    scenes: Array<{ id: string; label: string; count: number }>;
    events: Array<{ id: string; label: string; scene: string; count: number }>;
    lighting: Array<{ id: string; label: string; count: number }>;
    versions: Array<{ id: string; count: number }>;
  };
  items: SampleItem[];
}

export interface RosterSnapshot {
  repo: string;
  strict_allowlist: boolean;
  tiers: Record<TierKey, TierMeta>;
  owners: string[];
  members: Array<{
    login: string;
    tier: TierKey;
    tier_rank: number;
    tier_code: string;
    tier_label: string;
    added_at: number;
    updated_at: number;
    added_by: string;
    note: string;
  }>;
  blocked: string[];
  candidates: Array<{ login: string; sources: string[] }>;
  audit_log: Array<{
    ts: number;
    actor: string;
    action: string;
    target: string;
    tier: string;
    prev_tier: string;
    note: string;
  }>;
  synced_at: number;
  last_error: string;
}

export interface FeedbackStats {
  total: number;
  by_status: Record<string, number>;
  by_category: Record<string, number>;
  by_source: Record<string, number>;
  attachments_count: number;
  attachments_bytes: number;
}

export interface FeedbackAttachment {
  id: string;
  followup_id: number | null;
  filename: string;
  content_type: string;
  size_bytes: number;
  sha256: string;
  created_at: string;
}

export interface FeedbackFollowup {
  id: number;
  author_role: string;
  message: string;
  created_at: string;
}

export interface FeedbackTicketSummary {
  ticket_id: string;
  category: string;
  category_label: string;
  module: string;
  module_label: string;
  title: string;
  app_version: string;
  os_info: string;
  display_info: string;
  contact: string;
  source: string;
  status: string;
  status_label: string;
  priority: string;
  github_issue_url: string;
  github_issue_number: number | null;
  public_reply: string;
  maintainer_note: string;
  created_at: string;
  updated_at: string;
  description_preview?: string;
  attachment_count?: number;
  followup_count?: number;
}

export interface FeedbackTicketDetail extends FeedbackTicketSummary {
  description: string;
  repro_steps?: string;
  expected_behavior?: string;
  self_check_summary?: string;
  log_excerpt?: string;
  status_url?: string;
  attachments: FeedbackAttachment[];
  followups: FeedbackFollowup[];
}

export interface FeedbackListResponse {
  ok: boolean;
  available?: boolean;
  total: number;
  limit: number;
  offset: number;
  items: FeedbackTicketSummary[];
}

export interface ActionDetailSpec {
  numeric: Array<{
    key: string;
    label: string;
    samples: number;
    sum: number;
    avg: number;
    p50: number | null;
  }>;
  categorical: Array<{
    key: string;
    label: string;
    values: Array<{
      value: string;
      label: string;
      total: number;
      effective: number;
      success_rate: number | null;
    }>;
  }>;
}

export type DynamicWidgetSpec =
  | {
      type: 'kpi_row';
      items: Array<{ label: string; value: string; hint?: string }>;
    }
  | {
      type: 'comparison_cards';
      title: string;
      subtitle?: string;
      columns?: number;
      cards: Array<{
        title: string;
        badge?: string;
        badge_tone?: string;
        meta?: string;
        metrics: Array<{ label: string; value: string; highlight?: boolean }>;
        footnotes?: string[];
      }>;
    }
  | {
      type: 'chart';
      span?: number;
      chart_type: 'line' | 'bar' | 'grouped_bar' | 'donut';
      title: string;
      subtitle?: string;
      y_label?: string;
      x: string[];
      series: Array<{ name: string; data: Array<number | null> }>;
    }
  | {
      type: 'table';
      span?: number;
      title: string;
      subtitle?: string;
      columns: Array<{ key: string; label: string; align?: 'left' | 'right' }>;
      rows: Array<Record<string, string | number | null>>;
    }
  | {
      type: 'bar_list';
      span?: number;
      title: string;
      subtitle?: string;
      value_suffix?: string;
      max_value?: number;
      items: Array<{ label: string; value: number }>;
    };

export interface DynamicPanelSpec {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  min_rank: number;
  widgets: DynamicWidgetSpec[];
}

export interface DatasetClassSpec {
  id: number;
  name: string;
  label: string;
  color: [number, number, number, number];
}

export interface DatasetInfo {
  id: string;
  title: string;
  subtitle: string;
  task_type: 'seg' | 'det';
  classes: DatasetClassSpec[];
  splits: Record<string, number>;
  total_images: number;
  total_boxes?: number | null;
  uid_masked: boolean;
  updated_at: string;
  zip_filename: string;
  zip_size_bytes: number;
  zip_sha256: string;
}

export interface DatasetAuditRow {
  ts: number;
  actor: string;
  tier: string;
  dataset_id: string;
  action: string;
}

export interface DatasetsListResponse {
  ok: boolean;
  available: boolean;
  datasets: DatasetInfo[];
  audit_log?: DatasetAuditRow[];
}

export interface DatasetBox {
  cls: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

export interface DatasetItem {
  id: string;
  name: string;
  split: string;
  image_token: string;
  mask_token: string;
  boxes: DatasetBox[];
  box_count: number;
}

export interface DatasetItemsResponse {
  ok: boolean;
  dataset: DatasetInfo;
  total_all: number;
  total_matched: number;
  offset: number;
  limit: number;
  items: DatasetItem[];
}

export interface McpTokenInfo {
  id: string;
  prefix: string;
  login: string;
  label: string;
  created_at: number;
  last_used_at: number;
  revoked_at: number;
}

export interface AccessRequestInfo {
  id: string;
  login: string;
  current_tier: string;
  requested_tier: string;
  requested_label: string;
  reason: string;
  source: string;
  status: 'pending' | 'approved' | 'rejected';
  created_at: number;
  updated_at: number;
  decided_at: number;
  decided_by: string;
  decision_note: string;
}

export interface McpAuditRow {
  ts: number;
  login: string;
  tier: string;
  tool: string;
  ok: boolean;
  duration_ms: number;
  args_hint: string;
}

export interface McpTokensResponse {
  ok: boolean;
  endpoint: string;
  tokens: McpTokenInfo[];
  requests: AccessRequestInfo[];
}

export interface AdminMcpResponse {
  ok: boolean;
  requests: AccessRequestInfo[];
  tokens: McpTokenInfo[];
  audit_log: McpAuditRow[];
}
