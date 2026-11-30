import { Database, Download, FileJson, FileSpreadsheet, ShieldCheck } from 'lucide-react';
import type { DatasetScope } from '@hma/shared';
import { apiClient, getExportDownloadUrl } from '../lib/api';
import { useArenaQuery } from '../lib/useArenaQuery';
import { ErrorBanner, LoadingPanel, ScopeBadge } from './StatusViews';

export function DataView({ scope }: { scope: DatasetScope }) {
  const {
    data: overview,
    loading,
    error,
    reload,
  } = useArenaQuery(
    () => apiClient.fetchStatsOverview(scope),
    [scope],
    'Failed to load export summary.',
  );

  const csvUrl = getExportDownloadUrl('csv', scope);
  const jsonUrl = getExportDownloadUrl('json', scope);

  return (
    <div className="space-y-5">
      <div className="surface-card rounded-2xl p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                Open Data Exports
              </h1>
              <ScopeBadge scope={scope} />
            </div>
            <p className="mt-1 text-sm text-[var(--text-secondary)]">
              Download reproducible de-identified vote logs, model metadata, video specifications,
              and Elo rating snapshots directly from SQLite.
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-300">
            <ShieldCheck className="h-4 w-4" />
            PII &amp; Voter Hashes Stripped
          </div>
        </div>
      </div>

      {error && <ErrorBanner message={error} onRetry={reload} />}
      {loading && <LoadingPanel label="Inspecting exportable dataset..." />}

      {!loading && !error && overview && (
        <>
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="surface-card flex flex-col justify-between rounded-2xl p-5 sm:p-6">
              <div>
                <div className="flex items-center gap-2.5">
                  <div className="rounded-xl bg-teal-500/12 p-2.5 text-teal-400">
                    <FileSpreadsheet className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-[var(--text-primary)]">
                      De-identified Votes CSV
                    </h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      {overview.totalVotes} vote rows · UTF-8 RFC 4180 CSV
                    </p>
                  </div>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
                  Contains <span className="font-mono-tabular">vote_id</span>,{' '}
                  <span className="font-mono-tabular">battle_id</span>,{' '}
                  <span className="font-mono-tabular">prompt_version</span>,{' '}
                  <span className="font-mono-tabular">video_a_id</span>,{' '}
                  <span className="font-mono-tabular">video_b_id</span>,{' '}
                  <span className="font-mono-tabular">model_a_id</span>,{' '}
                  <span className="font-mono-tabular">model_b_id</span>,{' '}
                  <span className="font-mono-tabular">choice</span>, and UTC{' '}
                  <span className="font-mono-tabular">created_at</span>.
                </p>
              </div>

              <a
                href={csvUrl}
                download={`harmonic-mean-arena-votes-${scope}.csv`}
                className="mt-5 inline-flex items-center justify-center gap-2 rounded-xl bg-teal-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-teal-400"
              >
                <Download className="h-4 w-4" />
                Download votes.csv
              </a>
            </div>

            <div className="surface-card flex flex-col justify-between rounded-2xl p-5 sm:p-6">
              <div>
                <div className="flex items-center gap-2.5">
                  <div className="rounded-xl bg-amber-500/12 p-2.5 text-amber-400">
                    <FileJson className="h-5 w-5" />
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-[var(--text-primary)]">
                      Full Benchmark Snapshot JSON
                    </h2>
                    <p className="text-xs text-[var(--text-muted)]">
                      {overview.participatingModels} models · {overview.eligibleVideos} videos ·{' '}
                      {overview.totalVotes} votes
                    </p>
                  </div>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
                  Includes prompt versions &amp; specs, model registries, video resolution/SHA-256
                  metadata, battles, sampling audit decisions, source sync &amp; eligibility
                  snapshots, vote records, rating events, and computed Elo leaderboard snapshot.
                </p>
              </div>

              <a
                href={jsonUrl}
                download={`harmonic-mean-arena-export-${scope}.json`}
                className="mt-5 inline-flex items-center justify-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-elevated)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-subtle)]"
              >
                <Download className="h-4 w-4" />
                Download export.json
              </a>
            </div>
          </div>

          <section className="surface-card rounded-2xl p-5 sm:p-6">
            <div className="mb-3 flex items-center gap-2">
              <Database className="h-4 w-4 text-indigo-400" />
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                Export Field Dictionary &amp; Redaction Policy
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs text-[var(--text-secondary)] sm:grid-cols-2">
              <div className="surface-elevated rounded-xl p-3.5">
                <div className="font-semibold text-[var(--text-primary)]">Included Fields</div>
                <ul className="mt-1.5 space-y-1 font-mono-tabular">
                  <li>vote_id / battle_id — ULID identifiers</li>
                  <li>prompt_version — Versioned task ID (e.g. v1.0.0)</li>
                  <li>video_a_id / video_b_id — Opaque video IDs</li>
                  <li>model_a_* / model_b_* — Model identities</li>
                  <li>choice — A_WIN | B_WIN | TIE | BOTH_BAD</li>
                  <li>samplingDecisions — Weights, pair repeats &amp; PRNG seed</li>
                  <li>modelSyncRuns / eligibilitySnapshots — Provenance hashes</li>
                  <li>sha256 — Rendered MP4 integrity hash</li>
                </ul>
              </div>
              <div className="surface-elevated rounded-xl p-3.5">
                <div className="font-semibold text-[var(--text-primary)]">Explicitly Redacted</div>
                <ul className="mt-1.5 space-y-1">
                  <li>• Server-salted voter token hashes</li>
                  <li>• Client request idempotency keys</li>
                  <li>• IP addresses or HTTP request headers</li>
                  <li>• Provider API keys, tokens, or local disk paths</li>
                </ul>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
