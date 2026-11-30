import { useState } from 'react';
import { ChevronLeft, ChevronRight, Eye, EyeOff, History } from 'lucide-react';
import type { DatasetScope, HistoryEntry } from '@hma/shared';
import { apiClient, resolveMediaUrl } from '../lib/api';
import { useArenaQuery } from '../lib/useArenaQuery';
import { EmptyStateCard, ErrorBanner, LoadingPanel, ScopeBadge } from './StatusViews';

const PAGE_SIZE = 12;

function OutcomePill({ entry }: { entry: HistoryEntry }) {
  if (entry.status === 'skipped') {
    return (
      <span className="rounded-full border border-slate-500/35 bg-slate-500/12 px-2.5 py-0.5 text-xs font-medium text-slate-300">
        Skipped
      </span>
    );
  }
  switch (entry.choice) {
    case 'A_WIN':
      return (
        <span className="rounded-full border border-teal-500/35 bg-teal-500/12 px-2.5 py-0.5 text-xs font-medium text-teal-300">
          Model A Won
        </span>
      );
    case 'B_WIN':
      return (
        <span className="rounded-full border border-amber-500/35 bg-amber-500/12 px-2.5 py-0.5 text-xs font-medium text-amber-300">
          Model B Won
        </span>
      );
    case 'TIE':
      return (
        <span className="rounded-full border border-indigo-500/35 bg-indigo-500/12 px-2.5 py-0.5 text-xs font-medium text-indigo-300">
          Tie
        </span>
      );
    case 'BOTH_BAD':
      return (
        <span className="rounded-full border border-rose-500/35 bg-rose-500/12 px-2.5 py-0.5 text-xs font-medium text-rose-300">
          Both Bad
        </span>
      );
    default:
      return null;
  }
}

export function HistoryView({ scope, refreshKey }: { scope: DatasetScope; refreshKey: number }) {
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const { data, loading, error, reload } = useArenaQuery(
    () => apiClient.fetchHistory(scope, PAGE_SIZE, page * PAGE_SIZE),
    [scope, page, refreshKey],
    'Failed to load battle history.',
  );

  const totalPages = data ? Math.max(1, Math.ceil(data.totalCount / PAGE_SIZE)) : 1;

  return (
    <div className="space-y-5">
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl p-5 sm:p-6">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
              Battle History
            </h1>
            <ScopeBadge scope={scope} />
          </div>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Recent completed and skipped matchups. No voter identifiers or IP addresses are exposed.
          </p>
        </div>

        {data && (
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs text-[var(--text-secondary)]">
            {data.modelsRevealed ? (
              <>
                <Eye className="h-3.5 w-3.5 text-teal-400" />
                Completed model identities disclosed
              </>
            ) : (
              <>
                <EyeOff className="h-3.5 w-3.5 text-amber-400" />
                Model identities masked by server policy
              </>
            )}
          </span>
        )}
      </div>

      {error && <ErrorBanner message={error} onRetry={reload} />}
      {loading && <LoadingPanel label="Loading recent battle history..." />}

      {!loading && !error && data && data.items.length === 0 && (
        <EmptyStateCard
          icon={<History className="h-6 w-6" />}
          title="No Completed Battles Yet"
          description="Once visitors submit votes or skip matchups in the Arena, recent records will appear here."
        />
      )}

      {!loading && !error && data && data.items.length > 0 && (
        <>
          <div className="space-y-3">
            {data.items.map((item) => {
              const isExpanded = expandedId === item.battleId;
              return (
                <div key={item.battleId} className="surface-card overflow-hidden rounded-2xl">
                  <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <OutcomePill entry={item} />
                        <span className="rounded bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-xs text-[var(--text-muted)]">
                          {item.promptVersion}
                        </span>
                        <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                          #{item.battleId.slice(-10)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-medium text-teal-300">
                          A: {item.sideA.modelName ?? `Video ${item.sideA.videoId.slice(-6)}`}
                        </span>
                        <span className="text-[var(--text-muted)]">vs</span>
                        <span className="font-medium text-amber-300">
                          B: {item.sideB.modelName ?? `Video ${item.sideB.videoId.slice(-6)}`}
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-4 sm:justify-end">
                      <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                        {new Date(item.completedAt ?? item.createdAt).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedId((prev) => (prev === item.battleId ? null : item.battleId))
                        }
                        className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                      >
                        {isExpanded ? 'Hide Videos' : 'Inspect Videos'}
                      </button>
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="grid grid-cols-1 gap-4 border-t border-[var(--border-hairline)] bg-[var(--bg-elevated)]/40 p-4 lg:grid-cols-2">
                      {item.sideA.videoUrl && (
                        <div>
                          <div className="mb-1.5 text-xs font-semibold text-teal-300">
                            Model A {item.sideA.modelName ? `— ${item.sideA.modelName}` : ''}
                          </div>
                          <video
                            src={resolveMediaUrl(item.sideA.videoUrl)}
                            controls
                            muted
                            playsInline
                            preload="metadata"
                            className="aspect-video w-full rounded-xl bg-black"
                          />
                        </div>
                      )}
                      {item.sideB.videoUrl && (
                        <div>
                          <div className="mb-1.5 text-xs font-semibold text-amber-300">
                            Model B {item.sideB.modelName ? `— ${item.sideB.modelName}` : ''}
                          </div>
                          <video
                            src={resolveMediaUrl(item.sideB.videoUrl)}
                            controls
                            muted
                            playsInline
                            preload="metadata"
                            className="aspect-video w-full rounded-xl bg-black"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex items-center justify-between pt-2 text-xs text-[var(--text-muted)]">
            <span>
              Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, data.totalCount)} of{' '}
              {data.totalCount} records
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 font-medium text-[var(--text-secondary)] disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <span className="font-mono-tabular">
                {page + 1} / {totalPages}
              </span>
              <button
                type="button"
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 font-medium text-[var(--text-secondary)] disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
