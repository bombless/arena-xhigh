import { BookOpen, Cpu, FileCode2, ShieldAlert } from 'lucide-react';
import type { DatasetScope } from '@hma/shared';
import { apiClient } from '../lib/api';
import { useArenaQuery } from '../lib/useArenaQuery';
import { ErrorBanner, LoadingPanel } from './StatusViews';

export function MethodologyView({ scope }: { scope: DatasetScope }) {
  const { data, loading, error, reload } = useArenaQuery(
    () => apiClient.fetchMethodology(scope === 'demo'),
    [scope],
    'Failed to load methodology metadata.',
  );

  if (loading) return <LoadingPanel label="Loading protocol and methodology..." />;
  if (error) return <ErrorBanner message={error} onRetry={reload} />;
  if (!data) return null;

  const active = data.activePrompt;

  return (
    <div className="space-y-6">
      <section className="surface-card rounded-2xl p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <div className="rounded-xl bg-teal-500/12 p-2.5 text-teal-400">
            <BookOpen className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
              Methodology &amp; Disclosures
            </h1>
            <p className="mt-1 max-w-3xl text-sm leading-relaxed text-[var(--text-secondary)]">
              Harmonic Mean Arena is a public, reproducible experiment comparing how different
              language models write HyperFrames animations to explain a fixed geometric concept:{' '}
              <span className="font-mono-tabular text-[var(--text-primary)]">
                H(a, b) = 2ab / (a + b)
              </span>
              .
            </p>
          </div>
        </div>
      </section>

      {active && (
        <section className="grid grid-cols-1 gap-5 lg:grid-cols-5">
          <div className="surface-card rounded-2xl p-5 sm:p-6 lg:col-span-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 text-base font-semibold text-[var(--text-primary)]">
                <FileCode2 className="h-4 w-4 text-teal-400" />
                Fixed Prompt ({active.version})
              </h2>
              <span className="font-mono-tabular text-xs text-[var(--text-muted)]">
                Created {new Date(active.createdAt).toLocaleDateString()}
              </span>
            </div>
            <pre className="mt-4 overflow-x-auto whitespace-pre-wrap rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 font-mono-tabular text-xs leading-relaxed text-[var(--text-secondary)]">
              {active.promptText}
            </pre>

            {active.spec.mathChecklist.length > 0 && (
              <div className="mt-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Mathematical Correctness Checklist
                </h3>
                <ul className="mt-2 space-y-1.5 text-xs text-[var(--text-secondary)]">
                  {active.spec.mathChecklist.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-teal-400" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <div className="surface-card space-y-4 rounded-2xl p-5 sm:p-6 lg:col-span-2">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              Uniform Render &amp; Elo Specification
            </h2>
            <dl className="divide-y divide-[var(--border-hairline)] text-xs">
              <div className="flex justify-between py-2.5">
                <dt className="text-[var(--text-muted)]">Resolution</dt>
                <dd className="font-mono-tabular font-medium">
                  {active.spec.width} × {active.spec.height} (16:9)
                </dd>
              </div>
              <div className="flex justify-between py-2.5">
                <dt className="text-[var(--text-muted)]">Frame Rate</dt>
                <dd className="font-mono-tabular font-medium">{active.spec.fps} fps</dd>
              </div>
              <div className="flex justify-between py-2.5">
                <dt className="text-[var(--text-muted)]">Duration Window</dt>
                <dd className="font-mono-tabular font-medium">
                  {active.spec.minDurationMs / 1000}s – {active.spec.maxDurationMs / 1000}s (target{' '}
                  {active.spec.targetDurationMs / 1000}s)
                </dd>
              </div>
              <div className="flex justify-between py-2.5">
                <dt className="text-[var(--text-muted)]">Container / Codec</dt>
                <dd className="font-mono-tabular font-medium uppercase">
                  {active.spec.container} / {active.spec.codec} ({active.spec.audioPolicy})
                </dd>
              </div>
              <div className="flex justify-between py-2.5">
                <dt className="text-[var(--text-muted)]">Elo Parameters</dt>
                <dd className="font-mono-tabular font-medium">
                  R₀ = {data.eloConfig.initialRating}, K = {data.eloConfig.kFactor}
                </dd>
              </div>
            </dl>

            <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              <div className="font-semibold text-[var(--text-primary)]">Elo Update Rule</div>
              <p className="mt-1 font-mono-tabular">
                E_A = 1 / (1 + 10^((R_B - R_A) / 400))
                <br />
                R&apos;_A = R_A + K · (S_A - E_A)
              </p>
              <p className="mt-1.5">
                Scores: A Win (1, 0), B Win (0, 1), Tie (0.5, 0.5).{' '}
                <strong className="text-[var(--text-primary)]">Both Bad</strong> is recorded
                separately and never updates Elo ratings.
              </p>
            </div>
          </div>
        </section>
      )}

      <section className="surface-card rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex items-center gap-2">
          <Cpu className="h-4 w-4 text-amber-400" />
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            Registered Models Metadata
          </h2>
        </div>

        {data.models.length === 0 ? (
          <p className="text-sm text-[var(--text-muted)]">
            No official models have been registered yet. (Switch to Demo Sandbox to inspect
            placeholder models.)
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs sm:text-sm">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-xs uppercase tracking-wider text-[var(--text-muted)]">
                  <th className="py-2.5 pr-4 font-medium">Display Name</th>
                  <th className="py-2.5 pr-4 font-medium">Provider</th>
                  <th className="py-2.5 pr-4 font-medium">Exact Provider Model ID</th>
                  <th className="py-2.5 pr-4 font-medium">Version</th>
                  <th className="py-2.5 pr-4 text-right font-medium">Videos</th>
                  <th className="py-2.5 text-right font-medium">Added</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {data.models.map((m) => (
                  <tr key={m.id}>
                    <td className="py-2.5 pr-4 font-medium text-[var(--text-primary)]">
                      {m.displayName}
                      {m.isDemo && (
                        <span className="ml-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                          DEMO
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-4 text-[var(--text-secondary)]">{m.provider}</td>
                    <td className="py-2.5 pr-4 font-mono-tabular text-xs text-[var(--text-muted)]">
                      {m.providerModelId}
                    </td>
                    <td className="py-2.5 pr-4 font-mono-tabular text-xs text-[var(--text-muted)]">
                      {m.modelVersion ?? '—'}
                    </td>
                    <td className="py-2.5 pr-4 text-right font-mono-tabular">
                      {m.eligibleVideoCount}
                    </td>
                    <td className="py-2.5 text-right font-mono-tabular text-xs text-[var(--text-muted)]">
                      {new Date(m.createdAt).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="surface-card rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-rose-400" />
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            Dynamic Video Pool, Eligibility &amp; Sampling Policy
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 text-xs leading-relaxed text-[var(--text-secondary)] md:grid-cols-3">
          <div className="surface-elevated rounded-xl p-4">
            <h3 className="font-semibold text-[var(--text-primary)]">
              Catalog Intersection &amp; Alias Review
            </h3>
            <p className="mt-1">
              Eligible contestants require both explicit API catalog availability (excluding random
              auto-routers and non-text models), presence in configured Kaggle candidate sources,
              approved canonical ID / alias mapping (no fuzzy auto-merging), and a passed
              code-generation capability check. Kaggle rankings never feed into Arena Elo.
            </p>
          </div>
          <div className="surface-elevated rounded-xl p-4">
            <h3 className="font-semibold text-[var(--text-primary)]">
              Fair Exposure &amp; Pool Sampling
            </h3>
            <p className="mt-1">
              Battles draw two distinct eligible models from the ready video pool (initial gate: 10
              ready videos) using coverage, newcomer, and uncertainty weights alongside pair-repeat
              penalties and bounded Elo exploration. Selected videos stay in the pool for reuse,
              and at most one asynchronous replenishment job is queued per created battle.
            </p>
          </div>
          <div className="surface-elevated rounded-xl p-4">
            <h3 className="font-semibold text-[var(--text-primary)]">
              Isolated Rendering &amp; Model Retirement
            </h3>
            <p className="mt-1">
              LLM source generation and HyperFrames CLI rendering run asynchronously in separate
              stages; render retries reuse saved HTML source without re-invoking LLMs. When a model
              loses eligibility, new jobs stop while historical videos, votes, and Elo records remain
              intact.
            </p>
          </div>
        </div>
      </section>

      <section className="surface-card rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex items-center gap-2">
          <ShieldAlert className="h-4 w-4 text-rose-400" />
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            Limitations, Privacy &amp; Open-Source Attribution
          </h2>
        </div>

        <div className="grid grid-cols-1 gap-4 text-xs leading-relaxed text-[var(--text-secondary)] md:grid-cols-2">
          <div className="surface-elevated rounded-xl p-4">
            <h3 className="font-semibold text-[var(--text-primary)]">Single-Blind Scope</h3>
            <p className="mt-1">{data.disclosures.blindTestingNote}</p>
          </div>
          <div className="surface-elevated rounded-xl p-4">
            <h3 className="font-semibold text-[var(--text-primary)]">Small Sample Disclosure</h3>
            <p className="mt-1">{data.disclosures.sampleSizeWarning}</p>
          </div>
          <div className="surface-elevated rounded-xl p-4">
            <h3 className="font-semibold text-[var(--text-primary)]">
              Anonymous Tokens &amp; Privacy
            </h3>
            <p className="mt-1">{data.disclosures.privacyNote}</p>
          </div>
          <div className="surface-elevated rounded-xl p-4">
            <h3 className="font-semibold text-[var(--text-primary)]">
              Independence &amp; HyperFrames License
            </h3>
            <p className="mt-1">{data.disclosures.affiliationDisclaimer}</p>
            <p className="mt-2 text-[var(--text-muted)]">
              {data.disclosures.hyperframesAttribution}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
