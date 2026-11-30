import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  DatabaseBackup,
  HardDrive,
  KeyRound,
  Lock,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import type {
  AdminModelsResponse,
  GenerationJobRecord,
  PoolStatusResponse,
  SamplingAuditResponse,
} from '@hma/shared';
import { apiClient, ApiClientError } from '../lib/api';
import { getAdminSessionToken, setAdminSessionToken } from '../lib/voter';
import { ErrorBanner, LoadingPanel } from './StatusViews';

type AdminSubTab = 'models' | 'pool' | 'jobs' | 'sampling';

export function AdminView() {
  const [token, setToken] = useState<string>(getAdminSessionToken);
  const [draftToken, setDraftToken] = useState<string>('');
  const [subTab, setSubTab] = useState<AdminSubTab>('models');
  const [loading, setLoading] = useState<boolean>(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [modelsData, setModelsData] = useState<AdminModelsResponse | null>(null);
  const [poolData, setPoolData] = useState<PoolStatusResponse | null>(null);
  const [jobs, setJobs] = useState<GenerationJobRecord[]>([]);
  const [sampling, setSampling] = useState<SamplingAuditResponse | null>(null);

  const [aliasEdits, setAliasEdits] = useState<Record<string, string>>({});
  const [kaggleJsonInput, setKaggleJsonInput] = useState<string>('');
  const [showImportBox, setShowImportBox] = useState<boolean>(false);
  const [runProbesOnSync, setRunProbesOnSync] = useState<boolean>(false);

  const loadAll = useCallback(async (authToken: string) => {
    if (!authToken) return;
    setLoading(true);
    setError(null);
    try {
      const [m, p, j, s] = await Promise.all([
        apiClient.fetchAdminModels(authToken),
        apiClient.fetchAdminPool(authToken),
        apiClient.fetchAdminJobs(authToken),
        apiClient.fetchAdminSampling(authToken),
      ]);
      setModelsData(m);
      setPoolData(p);
      setJobs(j.jobs);
      setSampling(s);
    } catch (err) {
      if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
        setError(err.message);
      } else {
        setError(err instanceof Error ? err.message : 'Failed to load operator console.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!token) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) {
        void loadAll(token);
      }
    });
    return () => {
      active = false;
    };
  }, [token, loadAll]);

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusyAction(label);
    setError(null);
    setNotice(null);
    try {
      await fn();
      await loadAll(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Action "${label}" failed.`);
    } finally {
      setBusyAction(null);
    }
  };

  if (!token) {
    return (
      <div className="mx-auto max-w-md py-8">
        <div className="surface-card rounded-2xl p-6 sm:p-8">
          <div className="mb-4 flex items-center gap-3">
            <div className="rounded-xl bg-teal-500/12 p-2.5 text-teal-400">
              <Lock className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold text-[var(--text-primary)]">
                Operator Console
              </h1>
              <p className="text-xs text-[var(--text-muted)]">
                Authenticated by server ADMIN_TOKEN (session-only; never bundled).
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!draftToken.trim()) return;
              setAdminSessionToken(draftToken);
              setToken(draftToken.trim());
            }}
            className="space-y-4"
          >
            <div>
              <label
                htmlFor="admin-bearer-token"
                className="block text-xs font-medium text-[var(--text-secondary)]"
              >
                Admin Bearer Token
              </label>
              <div className="relative mt-1.5">
                <KeyRound className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-[var(--text-muted)]" />
                <input
                  id="admin-bearer-token"
                  type="password"
                  value={draftToken}
                  onChange={(e) => setDraftToken(e.target.value)}
                  placeholder="Enter server ADMIN_TOKEN..."
                  className="w-full rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] py-2 pr-3 pl-9 font-mono-tabular text-sm text-[var(--text-primary)] focus:border-teal-400 focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              className="w-full rounded-xl bg-teal-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-teal-400"
            >
              Authenticate Session
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header & Global Controls */}
      <section className="surface-card rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-teal-400" />
              <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)]">
                Operator &amp; Dynamic Pool Console
              </h1>
            </div>
            <p className="mt-1 text-xs text-[var(--text-secondary)]">
              Manage API &amp; Kaggle source sync, alias approvals, pool inventory, worker leases,
              budgets, and SQLite backups.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {poolData && (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void runAction('toggle-pause', async () => {
                    const nextPaused = !poolData.config.generationPaused;
                    await apiClient.updateAdminControls(token, { generationPaused: nextPaused });
                    setNotice(
                      nextPaused
                        ? 'Background generation paused (ready pool keeps serving battles).'
                        : 'Background generation resumed.',
                    );
                  })
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                  poolData.config.generationPaused
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300'
                }`}
              >
                {poolData.config.generationPaused ? (
                  <>
                    <PlayCircle className="h-3.5 w-3.5" />
                    Resume Generation
                  </>
                ) : (
                  <>
                    <PauseCircle className="h-3.5 w-3.5" />
                    Pause Generation
                  </>
                )}
              </button>
            )}

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('bootstrap', async () => {
                  const res = await apiClient.bootstrapPool(token);
                  setNotice(
                    res.enqueuedJobIds.length > 0
                      ? `Queued ${res.enqueuedJobIds.length} initial generation jobs.`
                      : `Bootstrap skipped: ${res.skippedReason ?? 'pool covered'}.`,
                  );
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            >
              Bootstrap Pool (10)
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('tick', async () => {
                  const res = await apiClient.runWorkerTick(token);
                  setNotice(
                    res.processed
                      ? `Worker processed job ${res.jobId?.slice(-8)} -> ${res.finalStatus}`
                      : 'No runnable queued jobs at this moment.',
                  );
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            >
              Run Worker Tick
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void runAction('backup', async () => {
                  const res = await apiClient.triggerBackup(token);
                  setNotice(
                    `WAL checkpoint + SQLite backup created (${Math.round(res.sizeBytes / 1024)} KiB).`,
                  );
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)]"
            >
              <DatabaseBackup className="h-3.5 w-3.5 text-teal-400" />
              Backup SQLite
            </button>

            <button
              type="button"
              onClick={() => void loadAll(token)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>

            <button
              type="button"
              onClick={() => {
                setAdminSessionToken('');
                setToken('');
              }}
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs font-medium text-rose-300"
            >
              Sign Out
            </button>
          </div>
        </div>

        {poolData && (
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-[var(--border-hairline)] pt-4 text-xs sm:grid-cols-4 lg:grid-cols-6">
            <div className="surface-elevated rounded-xl p-3">
              <div className="text-[var(--text-muted)]">Ready Pool</div>
              <div className="mt-1 font-mono-tabular text-base font-bold text-[var(--text-primary)]">
                {poolData.summary.readyVideos} / {poolData.config.targetPoolSize}
              </div>
            </div>
            <div className="surface-elevated rounded-xl p-3">
              <div className="text-[var(--text-muted)]">Eligible Models</div>
              <div className="mt-1 font-mono-tabular text-base font-bold text-[var(--text-primary)]">
                {poolData.summary.eligibleModels} ({poolData.summary.distinctReadyModels} ready)
              </div>
            </div>
            <div className="surface-elevated rounded-xl p-3">
              <div className="text-[var(--text-muted)]">Queue (Pend/Act/Fail)</div>
              <div className="mt-1 font-mono-tabular text-base font-bold text-[var(--text-primary)]">
                {poolData.summary.pendingJobs} / {poolData.summary.activeJobs} /{' '}
                <span className={poolData.summary.failedJobs > 0 ? 'text-rose-400' : ''}>
                  {poolData.summary.failedJobs}
                </span>
              </div>
            </div>
            <div className="surface-elevated rounded-xl p-3">
              <div className="text-[var(--text-muted)]">Today Jobs</div>
              <div className="mt-1 font-mono-tabular text-base font-bold text-[var(--text-primary)]">
                {poolData.summary.todayJobsCreated} / {poolData.config.dailyJobLimit}
              </div>
            </div>
            <div className="surface-elevated rounded-xl p-3">
              <div className="text-[var(--text-muted)]">Today Spend</div>
              <div className="mt-1 font-mono-tabular text-base font-bold text-[var(--text-primary)]">
                ${poolData.summary.todaySpendUsd.toFixed(3)} / ${poolData.config.dailyBudgetUsd}
              </div>
            </div>
            <div className="surface-elevated rounded-xl p-3">
              <div className="text-[var(--text-muted)]">Disk Free</div>
              <div className="mt-1 flex items-center gap-1 font-mono-tabular text-base font-bold text-[var(--text-primary)]">
                <HardDrive className="h-3.5 w-3.5 text-sky-400" />
                {poolData.summary.diskFreeBytes !== null
                  ? `${(poolData.summary.diskFreeBytes / (1024 * 1024 * 1024)).toFixed(1)} GiB`
                  : 'n/a'}
              </div>
            </div>
          </div>
        )}
      </section>

      {poolData?.summary.diskLowWarning && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/12 px-4 py-3 text-xs text-rose-200">
          <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
          Low disk space detected on media partition. Free up space or archive old renders before
          queuing new jobs.
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          {notice}
        </div>
      )}

      {error && <ErrorBanner message={error} onRetry={() => void loadAll(token)} />}
      {loading && !modelsData && <LoadingPanel label="Loading operator telemetry..." />}

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5 border-b border-[var(--border-hairline)] pb-2">
        {(
          [
            ['models', 'Sources, Aliases & Catalog'],
            ['pool', 'Pool Inventory & Exposure'],
            ['jobs', `Generation Jobs (${jobs.length})`],
            ['sampling', `Sampling Audit (${sampling?.totalRecordedDecisions ?? 0})`],
          ] as Array<[AdminSubTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              subTab === id
                ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-strong)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Tab 1: Sources & Models */}
      {subTab === 'models' && modelsData && (
        <div className="space-y-5">
          <section className="surface-card rounded-2xl p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                Configured Model Sources
              </h2>
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={runProbesOnSync}
                    onChange={(e) => setRunProbesOnSync(e.target.checked)}
                    className="accent-teal-400"
                  />
                  Run capability probes
                </label>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() => setShowImportBox((v) => !v)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)]"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Import Kaggle JSON
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void runAction('sync-sources', async () => {
                      const res = await apiClient.triggerModelSync(token, {
                        runCapabilityProbes: runProbesOnSync,
                      });
                      setNotice(
                        `Synced sources: ${res.catalogCount} catalog models, ${res.eligibleCount} eligible, ${res.pendingAliasCount} pending alias reviews.`,
                      );
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-teal-400"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Sync All Sources
                </button>
              </div>
            </div>

            {showImportBox && (
              <div className="mb-4 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4">
                <p className="mb-2 text-xs text-[var(--text-secondary)]">
                  Paste Kaggle benchmark leaderboard JSON (<code>{`{"rows": [...]}`}</code>):
                </p>
                <textarea
                  rows={4}
                  value={kaggleJsonInput}
                  onChange={(e) => setKaggleJsonInput(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-2 font-mono-tabular text-xs text-[var(--text-primary)]"
                />
                <div className="mt-2 flex justify-end">
                  <button
                    type="button"
                    disabled={!kaggleJsonInput.trim() || busyAction !== null}
                    onClick={() =>
                      void runAction('kaggle-import', async () => {
                        const res = await apiClient.importKagglePayload(token, kaggleJsonInput);
                        setKaggleJsonInput('');
                        setShowImportBox(false);
                        setNotice(
                          `Imported Kaggle snapshot: ${res.eligibleCount} eligible, ${res.pendingAliasCount} pending aliases.`,
                        );
                      })
                    }
                    className="rounded-lg bg-teal-500 px-3 py-1.5 text-xs font-semibold text-slate-950"
                  >
                    Import Snapshot
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {modelsData.sources.map((src) => (
                <div key={src.id} className="surface-elevated rounded-xl p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">{src.name}</span>
                    {src.isStale ? (
                      <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                        STALE SNAPSHOT
                      </span>
                    ) : (
                      <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                        ACTIVE
                      </span>
                    )}
                  </div>
                  <div className="mt-1 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                    {src.sourceType}
                  </div>
                  <div className="mt-2 text-[11px] text-[var(--text-secondary)]">
                    Last success:{' '}
                    {src.lastSuccessAt ? new Date(src.lastSuccessAt).toLocaleString() : 'Never'}
                  </div>
                  {src.lastError && (
                    <div className="mt-1 text-[11px] text-rose-300">{src.lastError}</div>
                  )}
                </div>
              ))}
            </div>
          </section>

          {modelsData.pendingAliases.length > 0 && (
            <section className="surface-card rounded-2xl p-5">
              <h2 className="mb-3 text-base font-semibold text-[var(--text-primary)]">
                Pending &amp; Manual Alias Review ({modelsData.pendingAliases.length})
              </h2>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                      <th className="py-2 pr-3">Source</th>
                      <th className="py-2 pr-3">External ID / Name</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Canonical Model ID</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-hairline)]">
                    {modelsData.pendingAliases.map((a) => (
                      <tr key={a.id}>
                        <td className="py-2 pr-3 text-[var(--text-secondary)]">{a.sourceName}</td>
                        <td className="py-2 pr-3">
                          <div className="font-mono-tabular text-[var(--text-primary)]">
                            {a.externalModelId}
                          </div>
                          {a.externalDisplayName && (
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {a.externalDisplayName}
                            </div>
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          <span className="rounded-full bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px]">
                            {a.reviewStatus}
                          </span>
                        </td>
                        <td className="py-2 pr-3">
                          <input
                            type="text"
                            value={aliasEdits[a.id] ?? a.canonicalModelId ?? ''}
                            onChange={(e) =>
                              setAliasEdits((prev) => ({ ...prev, [a.id]: e.target.value }))
                            }
                            placeholder="e.g. anthropic/claude-opus-4.5"
                            className="w-56 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 font-mono-tabular text-xs"
                          />
                        </td>
                        <td className="py-2 text-right">
                          <div className="inline-flex gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                void runAction(`approve-${a.id}`, async () => {
                                  const cid = (aliasEdits[a.id] ?? a.canonicalModelId ?? '').trim();
                                  await apiClient.reviewAlias(token, a.id, {
                                    canonicalModelId: cid || null,
                                    reviewStatus: 'approved',
                                  });
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-500/20 px-2 py-1 text-[11px] font-semibold text-emerald-300"
                            >
                              <Check className="h-3 w-3" />
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void runAction(`reject-${a.id}`, async () => {
                                  await apiClient.reviewAlias(token, a.id, {
                                    canonicalModelId: null,
                                    reviewStatus: 'rejected',
                                  });
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-md bg-rose-500/20 px-2 py-1 text-[11px] font-semibold text-rose-300"
                            >
                              <X className="h-3 w-3" />
                              Reject
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="surface-card rounded-2xl p-5">
            <h2 className="mb-3 text-base font-semibold text-[var(--text-primary)]">
              Canonical Model Catalog &amp; Intersection Eligibility ({modelsData.catalog.length})
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                    <th className="py-2 pr-3">Canonical ID</th>
                    <th className="py-2 pr-3">API</th>
                    <th className="py-2 pr-3">Kaggle</th>
                    <th className="py-2 pr-3">Capability</th>
                    <th className="py-2 pr-3">Eligible</th>
                    <th className="py-2 pr-3 text-right">Videos / Battles</th>
                    <th className="py-2 text-right">Controls</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {modelsData.catalog.slice(0, 80).map((m) => (
                    <tr key={m.canonicalModelId}>
                      <td className="py-2 pr-3">
                        <div className="font-medium text-[var(--text-primary)]">
                          {m.displayName}
                        </div>
                        <div className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
                          {m.canonicalModelId}
                        </div>
                      </td>
                      <td className="py-2 pr-3">{m.apiCatalogExists ? 'Yes' : 'No'}</td>
                      <td className="py-2 pr-3">{m.kaggleCandidateExists ? 'Yes' : 'No'}</td>
                      <td className="py-2 pr-3 font-mono-tabular">{m.capabilityStatus}</td>
                      <td className="py-2 pr-3">
                        {m.isEligible ? (
                          <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                            ELIGIBLE
                          </span>
                        ) : m.retiredAt ? (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300">
                            RETIRED
                          </span>
                        ) : (
                          <span className="rounded-full bg-slate-500/15 px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                            INELIGIBLE
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono-tabular">
                        {m.readyVideoCount} / {m.completedBattles}
                      </td>
                      <td className="py-2 text-right">
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(`cap-${m.canonicalModelId}`, async () => {
                                await apiClient.checkModelCapability(token, m.canonicalModelId);
                              })
                            }
                            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px]"
                          >
                            Probe
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void runAction(`excl-${m.canonicalModelId}`, async () => {
                                await apiClient.setModelExclusion(
                                  token,
                                  m.canonicalModelId,
                                  !m.isManuallyExcluded,
                                );
                              })
                            }
                            className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px]"
                          >
                            {m.isManuallyExcluded ? 'Include' : 'Exclude'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Tab 2: Pool & Exposure */}
      {subTab === 'pool' && poolData && (
        <div className="space-y-5">
          <section className="surface-card rounded-2xl p-5">
            <h2 className="mb-3 text-base font-semibold text-[var(--text-primary)]">
              Model Exposure Fairness Stats
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                    <th className="py-2 pr-3">Model</th>
                    <th className="py-2 pr-3">Eligible</th>
                    <th className="py-2 pr-3 text-right">Ready Videos</th>
                    <th className="py-2 pr-3 text-right">Pending Jobs</th>
                    <th className="py-2 pr-3 text-right">Assigned</th>
                    <th className="py-2 pr-3 text-right">Completed</th>
                    <th className="py-2 text-right">Skipped</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {poolData.exposureStats.map((row) => (
                    <tr key={row.canonicalModelId}>
                      <td className="py-2 pr-3 font-medium text-[var(--text-primary)]">
                        {row.displayName ?? row.canonicalModelId}
                      </td>
                      <td className="py-2 pr-3">{row.isEligible ? 'Yes' : 'No'}</td>
                      <td className="py-2 pr-3 text-right font-mono-tabular">
                        {row.readyVideoCount}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono-tabular">
                        {row.pendingJobCount}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono-tabular">
                        {row.assignedBattles}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono-tabular font-semibold">
                        {row.completedBattles}
                      </td>
                      <td className="py-2 text-right font-mono-tabular">{row.skippedBattles}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="surface-card rounded-2xl p-5">
            <h2 className="mb-3 text-base font-semibold text-[var(--text-primary)]">
              Video Pool Inventory ({poolData.videos.length})
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                    <th className="py-2 pr-3">Video ID</th>
                    <th className="py-2 pr-3">Model</th>
                    <th className="py-2 pr-3">Prompt / Profile</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">Assigned / Completed</th>
                    <th className="py-2 text-right">Toggle</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-hairline)]">
                  {poolData.videos.map((v) => (
                    <tr key={v.id}>
                      <td className="py-2 pr-3 font-mono-tabular text-[var(--text-muted)]">
                        {v.videoId.slice(-10)}
                      </td>
                      <td className="py-2 pr-3">{v.displayName ?? v.canonicalModelId}</td>
                      <td className="py-2 pr-3 font-mono-tabular text-[11px]">
                        {v.promptVersion} · {v.renderProfileVersion}
                      </td>
                      <td className="py-2 pr-3 font-mono-tabular">{v.status}</td>
                      <td className="py-2 pr-3 text-right font-mono-tabular">
                        {v.assignedBattleUses} / {v.completedBattleUses}
                      </td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(`elig-${v.videoId}`, async () => {
                              await apiClient.setVideoEligibility(
                                token,
                                v.videoId,
                                v.status !== 'ready',
                              );
                            })
                          }
                          className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px]"
                        >
                          {v.status === 'ready' ? 'Disable' : 'Enable'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Tab 3: Generation Jobs */}
      {subTab === 'jobs' && (
        <section className="surface-card rounded-2xl p-5">
          <h2 className="mb-3 text-base font-semibold text-[var(--text-primary)]">
            Generation &amp; Render Outbox Queue
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                  <th className="py-2 pr-3">Job</th>
                  <th className="py-2 pr-3">Model</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Attempts</th>
                  <th className="py-2 pr-3">Stage / Error</th>
                  <th className="py-2 text-right">Retry</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {jobs.map((job) => (
                  <tr key={job.id}>
                    <td className="py-2 pr-3 font-mono-tabular text-[var(--text-muted)]">
                      {job.id.slice(-10)}
                    </td>
                    <td className="py-2 pr-3 font-mono-tabular">{job.canonicalModelId}</td>
                    <td className="py-2 pr-3 font-mono-tabular">{job.status}</td>
                    <td className="py-2 pr-3 font-mono-tabular">
                      {job.attemptCount} / {job.maxAttempts}
                    </td>
                    <td className="py-2 pr-3 max-w-md truncate text-rose-300/90">
                      {job.errorStage ? `[${job.errorStage}] ` : ''}
                      {job.lastError ?? '—'}
                    </td>
                    <td className="py-2 text-right">
                      {job.status !== 'ready' && (
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(`retry-${job.id}`, async () => {
                              const res = await apiClient.retryAdminJob(token, job.id);
                              setNotice(
                                res.willReuseSource
                                  ? `Re-queued job ${job.id.slice(-8)} (reusing saved HTML source; zero LLM call).`
                                  : `Re-queued job ${job.id.slice(-8)} from generation stage.`,
                              );
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px]"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Tab 4: Sampling Audit */}
      {subTab === 'sampling' && sampling && (
        <section className="surface-card rounded-2xl p-5">
          <h2 className="mb-3 text-base font-semibold text-[var(--text-primary)]">
            Recent Sampling Decisions (Policy {sampling.policyVersion})
          </h2>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[var(--text-muted)]">
                  <th className="py-2 pr-3">Battle ID</th>
                  <th className="py-2 pr-3">Reason</th>
                  <th className="py-2 pr-3 text-right">W(A) / W(B)</th>
                  <th className="py-2 pr-3 text-right">Pair Repeats</th>
                  <th className="py-2 pr-3 text-right">Seed</th>
                  <th className="py-2 text-right">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {sampling.decisions.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 pr-3 font-mono-tabular text-[var(--text-muted)]">
                      {d.battleId.slice(-10)}
                    </td>
                    <td className="py-2 pr-3 font-mono-tabular">
                      {String(d.decision.selectionReason ?? 'balanced')}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono-tabular">
                      {d.modelAWeight.toFixed(2)} / {d.modelBWeight.toFixed(2)}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono-tabular">
                      {d.pairRepeatCount}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono-tabular">
                      {d.prngSeed ?? '—'}
                    </td>
                    <td className="py-2 text-right font-mono-tabular text-[var(--text-muted)]">
                      {new Date(d.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
