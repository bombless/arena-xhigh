import { useState } from 'react';
import { AlertCircle, Award, Info, Trophy } from 'lucide-react';
import type { DatasetScope } from '@hma/shared';
import { apiClient } from '../lib/api';
import { useArenaQuery } from '../lib/useArenaQuery';
import { EmptyStateCard, ErrorBanner, LoadingPanel, ScopeBadge } from './StatusViews';

export function LeaderboardView({
  scope,
  refreshKey,
}: {
  scope: DatasetScope;
  refreshKey: number;
}) {
  const [promptFilter, setPromptFilter] = useState<string>('');
  const { data, loading, error, reload } = useArenaQuery(
    () => apiClient.fetchLeaderboard(scope, promptFilter || undefined),
    [scope, promptFilter, refreshKey],
    'Failed to load leaderboard from API.',
  );

  const formatPercent = (value: number | null) =>
    value === null ? '—' : `${(value * 100).toFixed(1)}%`;

  const formatDate = (iso: string | null) => {
    if (!iso) return 'No votes yet';
    return new Date(iso).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="space-y-5">
      <div className="surface-card flex flex-col gap-4 rounded-2xl p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
              Model Preference Leaderboard
            </h1>
            <ScopeBadge scope={scope} />
          </div>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Dynamic Elo ratings (init{' '}
            <span className="font-mono-tabular">{data?.eloConfig.initialRating ?? 1000}</span>, K=
            <span className="font-mono-tabular">{data?.eloConfig.kFactor ?? 32}</span>). Win rate is
            computed strictly as <span className="font-mono-tabular">W / (W + L)</span> excluding
            ties; score rate gives <span className="font-mono-tabular">0.5</span> for ties.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <label htmlFor="prompt-filter" className="text-xs font-medium text-[var(--text-muted)]">
            Prompt Version
          </label>
          <select
            id="prompt-filter"
            value={promptFilter}
            onChange={(e) => setPromptFilter(e.target.value)}
            className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-2 font-mono-tabular text-xs text-[var(--text-primary)]"
          >
            <option value="">All active versions</option>
            {data?.availablePromptVersions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/8 px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <div>
          <span className="font-semibold text-[var(--text-primary)]">Sample Size Uncertainty:</span>{' '}
          Models with fewer than{' '}
          <span className="font-mono-tabular font-semibold">{data?.minSampleThreshold ?? 10}</span>{' '}
          scored battles are flagged{' '}
          <span className="font-medium text-amber-300">Insufficient data</span>. Early Elo swings
          reflect small-sample variance and personal preference, not absolute model capability.
        </div>
      </div>

      {error && <ErrorBanner message={error} onRetry={reload} />}
      {loading && <LoadingPanel label="Calculating leaderboard from SQLite ratings..." />}

      {!loading && !error && data && data.entries.length === 0 && (
        <EmptyStateCard
          icon={<Trophy className="h-6 w-6" />}
          title="No Models in This Leaderboard"
          description={
            scope === 'real'
              ? 'No official models have been imported yet. Use the CLI importer to register models and HyperFrames renders.'
              : 'No demo models are seeded yet.'
          }
        />
      )}

      {!loading && !error && data && data.entries.length > 0 && (
        <>
          <div className="surface-card hidden overflow-hidden rounded-2xl md:block">
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-xs uppercase tracking-wider text-[var(--text-muted)]">
                    <th className="px-4 py-3.5 font-medium">Rank</th>
                    <th className="px-4 py-3.5 font-medium">Model</th>
                    <th className="px-4 py-3.5 text-right font-medium">Elo</th>
                    <th className="px-4 py-3.5 text-right font-medium">Matches</th>
                    <th className="px-4 py-3.5 text-right font-medium">W / L / T</th>
                    <th
                      className="px-4 py-3.5 text-right font-medium"
                      title="Wins / (Wins + Losses)"
                    >
                      Win Rate
                    </th>
                    <th
                      className="px-4 py-3.5 text-right font-medium"
                      title="(Wins + 0.5 × Ties) / Scored Matches"
                    >
                      Score Rate
                    </th>
                    <th className="px-4 py-3.5 text-right font-medium">Both Bad</th>
                    <th className="px-4 py-3.5 font-medium">Status</th>
                    <th className="px-4 py-3.5 text-right font-medium">Last Battle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {data.entries.map((entry) => (
                    <tr
                      key={entry.modelId}
                      className="transition-colors hover:bg-[var(--bg-elevated)]/60"
                    >
                      <td className="px-4 py-3.5 font-mono-tabular font-semibold">
                        <span
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-lg text-xs ${
                            entry.rank === 1 && entry.scoredMatches > 0
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-[var(--bg-elevated)] text-[var(--text-secondary)]'
                          }`}
                        >
                          {entry.rank === 1 && entry.scoredMatches > 0 ? (
                            <Award className="h-4 w-4" />
                          ) : (
                            `#${entry.rank}`
                          )}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[var(--text-primary)]">
                            {entry.displayName}
                          </span>
                          {entry.isDemo && (
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                              DEMO
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 font-mono-tabular text-xs text-[var(--text-muted)]">
                          {entry.provider} · {entry.providerModelId}
                          {entry.modelVersion ? ` (${entry.modelVersion})` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-base font-bold text-[var(--text-primary)]">
                        {entry.rating.toFixed(1)}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-[var(--text-secondary)]">
                        {entry.scoredMatches}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-xs text-[var(--text-secondary)]">
                        <span className="text-emerald-400">{entry.wins}</span> /{' '}
                        <span className="text-rose-400">{entry.losses}</span> /{' '}
                        <span className="text-indigo-400">{entry.ties}</span>
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-[var(--text-secondary)]">
                        {formatPercent(entry.winRate)}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-[var(--text-secondary)]">
                        {formatPercent(entry.scoreRate)}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-rose-400/90">
                        {entry.bothBadCount}
                      </td>
                      <td className="px-4 py-3.5">
                        {entry.lowSample ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/35 bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-300">
                            <AlertCircle className="h-3 w-3" />
                            Insufficient data
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
                            Active
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono-tabular text-xs text-[var(--text-muted)]">
                        {formatDate(entry.lastBattleAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:hidden">
            {data.entries.map((entry) => (
              <div key={entry.modelId} className="surface-card rounded-xl p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono-tabular text-xs font-bold text-[var(--text-muted)]">
                        #{entry.rank}
                      </span>
                      <span className="font-semibold text-[var(--text-primary)]">
                        {entry.displayName}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono-tabular text-xs text-[var(--text-muted)]">
                      {entry.provider} · {entry.providerModelId}
                    </p>
                  </div>
                  <div className="text-right">
                    <div className="font-mono-tabular text-lg font-bold text-[var(--text-primary)]">
                      {entry.rating.toFixed(1)}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">Elo</div>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2 border-t border-[var(--border-hairline)] pt-3 text-center font-mono-tabular text-xs">
                  <div>
                    <div className="text-[var(--text-muted)]">Matches</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {entry.scoredMatches}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--text-muted)]">Win Rate</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {formatPercent(entry.winRate)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[var(--text-muted)]">W/L/T</div>
                    <div className="mt-0.5 font-semibold text-[var(--text-primary)]">
                      {entry.wins}/{entry.losses}/{entry.ties}
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
