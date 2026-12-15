import { useState } from 'react';
import { keepPreviousData, QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { api } from './api/client';
import { AppShell } from './components/AppShell';
import { LoginPage } from './features/auth/LoginPage';
import { OverviewPage } from './features/telemetry/OverviewPage';
import { FeaturesPage } from './features/telemetry/FeaturesPage';
import { FeatureDetailPage } from './features/telemetry/FeatureDetailPage';
import { DiffPage } from './features/telemetry/DiffPage';
import { EnvPage } from './features/telemetry/EnvPage';
import { ErrorsPage } from './features/diagnostics/ErrorsPage';
import { FeedbackPage } from './features/diagnostics/FeedbackPage';
import { BundlesPage } from './features/diagnostics/BundlesPage';
import { CurationPage } from './features/curation/CurationPage';
import { DatasetsPage } from './features/labeling/DatasetsPage';
import { DatasetOrganizePage } from './features/labeling/DatasetOrganizePage';
import { LabelingWorkbenchPage } from './features/labeling/LabelingWorkbenchPage';
import { McpPage } from './features/mcp/McpPage';
import { AdminPage } from './features/admin/AdminPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      staleTime: 20_000,
    },
  },
});

function AuthenticatedApp() {
  const [days, setDays] = useState(7);
  const [version, setVersion] = useState('');
  const [includeUnreleased, setIncludeUnreleased] = useState(false);

  const meQ = useQuery({
    queryKey: ['me'],
    queryFn: api.me,
  });

  const allowUnreleased = (meQ.data?.tier_rank ?? 0) >= 3;
  const effectiveUnreleased = allowUnreleased && includeUnreleased;

  const dashQ = useQuery({
    queryKey: ['dashboard', days, version, effectiveUnreleased],
    queryFn: () => api.dashboard(days, version, effectiveUnreleased),
    enabled: Boolean(meQ.data),
    placeholderData: keepPreviousData,
  });

  if (meQ.isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center text-[14px] text-[var(--ink-muted)]">
        加载中
      </div>
    );
  }

  if (meQ.isError || !meQ.data) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  const me = meQ.data;
  const p = me.permissions;
  const dash = dashQ.data;

  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/overview" replace />} />
      <Route
        element={
          <AppShell
            me={me}
            days={days}
            setDays={setDays}
            version={version}
            setVersion={setVersion}
            versions={dash?.versions || []}
            includeUnreleased={effectiveUnreleased}
            setIncludeUnreleased={setIncludeUnreleased}
            allowUnreleased={allowUnreleased}
            isRefreshing={dashQ.isFetching}
            onRefresh={() => dashQ.refetch()}
          />
        }
      >
        <Route path="/" element={<Navigate to="/overview" replace />} />
        <Route
          path="/overview"
          element={
            dash ? (
              <OverviewPage data={dash} releaseDiffAllowed={Boolean(p.release_diff)} />
            ) : (
              <div className="py-12 text-[14px] text-[var(--ink-muted)]">正在聚合数据</div>
            )
          }
        />
        <Route
          path="/features"
          element={
            dash ? (
              <FeaturesPage data={dash} releaseDiffAllowed={Boolean(p.release_diff)} />
            ) : (
              <div className="py-12 text-[14px] text-[var(--ink-muted)]">正在聚合数据</div>
            )
          }
        />
        <Route
          path="/features/:action"
          element={
            dash ? (
              <FeatureDetailPage data={dash} releaseDiffAllowed={Boolean(p.release_diff)} />
            ) : (
              <div className="py-12 text-[14px] text-[var(--ink-muted)]">正在聚合数据</div>
            )
          }
        />
        <Route
          path="/env"
          element={
            dash ? (
              <EnvPage data={dash} releaseDiffAllowed={Boolean(p.release_diff)} />
            ) : (
              <div className="py-12 text-[14px] text-[var(--ink-muted)]">正在聚合数据</div>
            )
          }
        />
        {p.release_diff && (
          <Route
            path="/diff"
            element={
              <DiffPage
                days={days}
                includeUnreleased={effectiveUnreleased}
                releaseDiffAllowed={Boolean(p.release_diff)}
              />
            }
          />
        )}
        {p.errors && <Route path="/errors" element={<ErrorsPage days={days} version={version} me={me} />} />}
        {p.feedback_read && <Route path="/feedback" element={<FeedbackPage me={me} />} />}
        {p.bundles && <Route path="/bundles" element={<BundlesPage />} />}
        {(p.samples || p.curate) && <Route path="/curation" element={<CurationPage />} />}
        {p.datasets && <Route path="/datasets" element={<DatasetsPage />} />}
        {p.datasets && <Route path="/datasets/:datasetId/organize" element={<DatasetOrganizePage />} />}
        {p.datasets && <Route path="/datasets/:datasetId/label" element={<LabelingWorkbenchPage me={me} />} />}
        <Route path="/mcp" element={<McpPage me={me} />} />
        {p.admin && <Route path="/admin/mcp" element={<Navigate to="/admin/access" replace />} />}
        {p.admin && <Route path="/admin/:section" element={<AdminPage />} />}
        {p.admin && <Route path="/admin" element={<Navigate to="/admin/access" replace />} />}
        <Route path="*" element={<Navigate to="/overview" replace />} />
      </Route>
    </Routes>
  );
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <AuthenticatedApp />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
