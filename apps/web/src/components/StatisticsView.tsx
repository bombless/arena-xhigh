import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, CheckSquare, Film, Layers, TrendingUp } from 'lucide-react';
import type { DatasetScope } from '@hma/shared';
import { apiClient } from '../lib/api';
import { useArenaQuery } from '../lib/useArenaQuery';
import { EmptyStateCard, ErrorBanner, LoadingPanel, ScopeBadge } from './StatusViews';

const MODEL_COLORS = ['#2dd4bf', '#fbbf24', '#818cf8', '#fb7185', '#38bdf8', '#a78bfa'];

export function StatisticsView({ scope, refreshKey }: { scope: DatasetScope; refreshKey: number }) {
  const { data, loading, error, reload } = useArenaQuery(
    async () => {
      const [overview, history] = await Promise.all([
        apiClient.fetchStatsOverview(scope),
        apiClient.fetchRatingsHistory(scope),
      ]);
      return { overview, history };
    },
    [scope, refreshKey],
    'Failed to load benchmark statistics.',
  );

  const overview = data?.overview ?? null;
  const history = data?.history ?? null;

  const outcomeData = useMemo(() => {
    if (!overview) return [];
    return [
      { name: 'Model A Wins', value: overview.outcomes.aWin, color: '#2dd4bf' },
      { name: 'Model B Wins', value: overview.outcomes.bWin, color: '#fbbf24' },
      { name: 'Tie (Both Good)', value: overview.outcomes.tie, color: '#818cf8' },
      { name: 'Both Bad', value: overview.outcomes.bothBad, color: '#fb7185' },
    ];
  }, [overview]);

  const { chartRows, hasRatingEvents } = useMemo(() => {
    if (!history || history.series.length === 0) {
      return { chartRows: [], hasRatingEvents: false };
    }
    const maxLen = Math.max(...history.series.map((s) => s.points.length));
    const anyEvents = history.series.some((s) => s.points.length > 1);
    const rows: Array<Record<string, string | number>> = [];
    for (let i = 0; i < maxLen; i++) {
      const row: Record<string, string | number> = { step: i === 0 ? 'Init' : `#${i}` };
      for (const series of history.series) {
        const pt = series.points[i];
        if (pt) {
          row[series.displayName] = pt.rating;
        }
      }
      rows.push(row);
    }
    return { chartRows: rows, hasRatingEvents: anyEvents };
  }, [history]);

  return (
    <div className="space-y-5">
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-5 sm:p-6">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
              Benchmark Statistics
            </h1>
            <ScopeBadge scope={scope} />
          </div>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Every counter and chart below reflects actual records persisted in SQLite.
          </p>
        </div>
        {overview?.lastVoteAt && (
          <div className="font-mono-tabular text-xs text-[var(--text-muted)]">
            Last vote: {new Date(overview.lastVoteAt).toLocaleString()}
          </div>
        )}
      </div>

      {error && <ErrorBanner message={error} onRetry={reload} />}
      {loading && <LoadingPanel label="Aggregating SQLite statistics..." />}

      {!loading && !error && overview && (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="surface-card rounded-2xl p-4 sm:p-5">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>Total Formal Votes</span>
                <CheckSquare className="h-4 w-4 text-teal-400" />
              </div>
              <div className="mt-2 font-mono-tabular text-2xl font-bold text-[var(--text-primary)] sm:text-3xl">
                {overview.totalVotes}
              </div>
              <div className="mt-1 text-xs text-[var(--text-muted)]">
                {overview.skippedBattles} skipped matchups
              </div>
            </div>

            <div className="surface-card rounded-2xl p-4 sm:p-5">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>Completed Battles</span>
                <BarChart3 className="h-4 w-4 text-amber-400" />
              </div>
              <div className="mt-2 font-mono-tabular text-2xl font-bold text-[var(--text-primary)] sm:text-3xl">
                {overview.completedBattles}
              </div>
              <div className="mt-1 text-xs text-[var(--text-muted)]">
                {overview.totalBattles} total served
              </div>
            </div>

            <div className="surface-card rounded-2xl p-4 sm:p-5">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>Active Models</span>
                <Layers className="h-4 w-4 text-indigo-400" />
              </div>
              <div className="mt-2 font-mono-tabular text-2xl font-bold text-[var(--text-primary)] sm:text-3xl">
                {overview.participatingModels}
              </div>
              <div className="mt-1 text-xs text-[var(--text-muted)]">
                {scope === 'demo' ? 'Demo placeholders' : 'Registered models'}
              </div>
            </div>

            <div className="surface-card rounded-2xl p-4 sm:p-5">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>Eligible Videos</span>
                <Film className="h-4 w-4 text-sky-400" />
              </div>
              <div className="mt-2 font-mono-tabular text-2xl font-bold text-[var(--text-primary)] sm:text-3xl">
                {overview.eligibleVideos}
              </div>
              <div className="mt-1 text-xs text-[var(--text-muted)]">1920×1080 @ 30fps MP4</div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <section className="surface-card rounded-2xl p-5 sm:p-6">
              <div className="mb-4">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  Vote Outcome Distribution
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Monitors A/B side symmetry, tie rate, and Both Bad rejections
                </p>
              </div>

              {overview.totalVotes === 0 ? (
                <EmptyStateCard
                  icon={<BarChart3 className="h-5 w-5" />}
                  title="No Votes Recorded Yet"
                  description="Cast votes in the Arena to populate real outcome distribution metrics."
                />
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={outcomeData}
                      margin={{ top: 12, right: 12, left: -12, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.16)" />
                      <XAxis
                        dataKey="name"
                        tick={{ fill: 'var(--text-muted)', fontSize: 12 }}
                        axisLine={{ stroke: 'var(--border-hairline)' }}
                      />
                      <YAxis
                        allowDecimals={false}
                        tick={{ fill: 'var(--text-muted)', fontSize: 12 }}
                        axisLine={{ stroke: 'var(--border-hairline)' }}
                      />
                      <Tooltip
                        cursor={{ fill: 'rgba(148,163,184,0.08)' }}
                        contentStyle={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          borderRadius: '12px',
                          color: 'var(--text-primary)',
                          fontSize: '12px',
                        }}
                      />
                      <Bar dataKey="value" name="Votes" radius={[8, 8, 0, 0]}>
                        {outcomeData.map((entry) => (
                          <Cell key={entry.name} fill={entry.color} />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>

            <section className="surface-card rounded-2xl p-5 sm:p-6">
              <div className="mb-4">
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  Elo Trajectory Over Rating Events
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  Sequential rating updates per model (excluding BOTH_BAD votes)
                </p>
              </div>

              {!hasRatingEvents || !history ? (
                <EmptyStateCard
                  icon={<TrendingUp className="h-5 w-5" />}
                  title="No Elo Trajectories Yet"
                  description="Submit decisive or tie votes in the Arena to observe Elo trajectories across rating events."
                />
              ) : (
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={chartRows}
                      margin={{ top: 12, right: 16, left: -8, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.16)" />
                      <XAxis
                        dataKey="step"
                        tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                        axisLine={{ stroke: 'var(--border-hairline)' }}
                      />
                      <YAxis
                        domain={['auto', 'auto']}
                        tick={{ fill: 'var(--text-muted)', fontSize: 11 }}
                        axisLine={{ stroke: 'var(--border-hairline)' }}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          borderRadius: '12px',
                          color: 'var(--text-primary)',
                          fontSize: '12px',
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: '12px' }} />
                      {history.series.map((series, idx) => (
                        <Line
                          key={series.modelId}
                          type="monotone"
                          dataKey={series.displayName}
                          stroke={MODEL_COLORS[idx % MODEL_COLORS.length]}
                          strokeWidth={2.2}
                          dot={{ r: 3 }}
                          activeDot={{ r: 5 }}
                          connectNulls
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
