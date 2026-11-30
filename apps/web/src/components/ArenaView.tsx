import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  EyeOff,
  FlaskConical,
  Hourglass,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Scale,
  SkipForward,
  Sparkles,
  ThumbsDown,
} from 'lucide-react';
import type {
  BattlePayload,
  BattleVideoSlot,
  DatasetScope,
  PoolNotReadyResponse,
  SubmitVoteResponse,
  VoteChoice,
} from '@hma/shared';
import { apiClient, ApiClientError, resolveMediaUrl } from '../lib/api';
import {
  clearSavedBattleId,
  createBattleRequestKey,
  createIdempotencyKey,
  getSavedBattleId,
  setSavedBattleId,
} from '../lib/voter';
import { ErrorBanner, LoadingPanel } from './StatusViews';

interface ArenaViewProps {
  scope: DatasetScope;
  voterToken: string;
  onSwitchScope: (scope: DatasetScope) => void;
  onVoteRecorded: () => void;
  isOffline: boolean;
}

interface VideoSlotProps {
  side: 'A' | 'B';
  video: BattleVideoSlot;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  loop: boolean;
  playbackRate: number;
  revealedModel?: {
    displayName: string;
    provider: string;
    delta: number;
    ratingAfter: number;
  } | null;
  isWinner?: boolean;
  onEnded?: () => void;
  onTimeUpdate?: () => void;
  onLoadedMetadata?: () => void;
}

function VideoSlotCard({
  side,
  video,
  videoRef,
  loop,
  playbackRate,
  revealedModel,
  isWinner,
  onEnded,
  onTimeUpdate,
  onLoadedMetadata,
}: VideoSlotProps) {
  const [buffering, setBuffering] = useState(true);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const src = resolveMediaUrl(video.videoUrl);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, videoRef]);

  const sideColor = side === 'A' ? 'var(--accent-a)' : 'var(--accent-b)';
  const sideSoft = side === 'A' ? 'var(--accent-a-soft)' : 'var(--accent-b-soft)';

  return (
    <div
      className={`surface-card overflow-hidden rounded-2xl transition-all duration-200 ${
        isWinner ? 'ring-2 ring-offset-2 ring-offset-[var(--bg-canvas)]' : ''
      }`}
      style={isWinner ? ({ '--tw-ring-color': sideColor } as React.CSSProperties) : undefined}
    >
      {/* Card Header */}
      <div className="flex items-center justify-between border-b border-[var(--border-hairline)] px-4 py-3">
        <div className="flex items-center gap-2.5">
          <span
            className="inline-flex h-7 min-w-[2.25rem] items-center justify-center rounded-lg px-2.5 font-mono-tabular text-xs font-bold tracking-wider"
            style={{ backgroundColor: sideSoft, color: sideColor }}
          >
            MODEL {side}
          </span>
          {revealedModel ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-[var(--text-primary)]">
                {revealedModel.displayName}
              </span>
              <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                {revealedModel.provider}
              </span>
              <span
                className={`font-mono-tabular text-xs font-semibold ${
                  revealedModel.delta > 0
                    ? 'text-emerald-400'
                    : revealedModel.delta < 0
                      ? 'text-rose-400'
                      : 'text-[var(--text-muted)]'
                }`}
              >
                {revealedModel.delta >= 0
                  ? `+${revealedModel.delta.toFixed(1)}`
                  : revealedModel.delta.toFixed(1)}
                {' · '}
                {revealedModel.ratingAfter.toFixed(0)} Elo
              </span>
            </div>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <EyeOff className="h-3.5 w-3.5" />
              Identity hidden until vote
            </span>
          )}
        </div>

        <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">
          {video.width}×{video.height} · {video.fps}fps · {(video.durationMs / 1000).toFixed(1)}s
        </span>
      </div>

      {/* Video Player Surface */}
      <div className="relative aspect-video w-full bg-black">
        <video
          ref={videoRef}
          key={src}
          src={src}
          controls
          playsInline
          preload="auto"
          muted
          loop={loop}
          onCanPlay={() => setBuffering(false)}
          onWaiting={() => setBuffering(true)}
          onPlaying={() => setBuffering(false)}
          onLoadedMetadata={() => {
            setBuffering(false);
            if (videoRef.current) {
              videoRef.current.playbackRate = playbackRate;
            }
            onLoadedMetadata?.();
          }}
          onTimeUpdate={onTimeUpdate}
          onEnded={onEnded}
          onError={() => {
            setBuffering(false);
            setMediaError('Video stream could not be loaded.');
          }}
          className="h-full w-full object-contain"
        />

        {buffering && !mediaError && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/35 backdrop-blur-[1px]">
            <div className="rounded-lg border border-white/15 bg-black/75 px-3 py-1.5 text-xs font-medium text-slate-200">
              Buffering video {side}...
            </div>
          </div>
        )}

        {mediaError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/90 p-4 text-center">
            <p className="text-sm font-medium text-rose-300">{mediaError}</p>
            <button
              type="button"
              onClick={() => {
                setMediaError(null);
                setBuffering(true);
                videoRef.current?.load();
              }}
              className="rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20"
            >
              Reload Stream
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function PoolNotReadyPanel({
  payload,
  scope,
  countdown,
  onRetry,
  onSwitchScope,
}: {
  payload: PoolNotReadyResponse;
  scope: DatasetScope;
  countdown: number;
  onRetry: () => void;
  onSwitchScope: (scope: DatasetScope) => void;
}) {
  const pct = Math.min(
    100,
    Math.round((payload.meta.readyVideos / Math.max(1, payload.meta.requiredVideos)) * 100),
  );

  return (
    <div className="surface-card rounded-2xl p-6 sm:p-10">
      <div className="mx-auto max-w-2xl text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl border border-teal-500/30 bg-teal-500/12 text-teal-400">
          <Hourglass className="h-6 w-6" />
        </div>

        <h2 className="text-lg font-semibold tracking-tight text-[var(--text-primary)] sm:text-xl">
          {scope === 'real'
            ? 'Initial Model Render Pool Is Warming Up'
            : 'Demo Sandbox Pool Not Seeded Yet'}
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-[var(--text-secondary)]">
          {payload.message} Harmonic Mean Arena waits until verified cross-model renders are ready
          and never substitutes fake clips for real model outputs.
        </p>

        <div className="mt-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-elevated)] p-4 text-left">
          <div className="flex items-center justify-between text-xs font-medium">
            <span className="text-[var(--text-secondary)]">Ready Video Pool Progress</span>
            <span className="font-mono-tabular text-[var(--text-primary)]">
              {payload.meta.readyVideos} / {payload.meta.requiredVideos} ready ·{' '}
              {payload.meta.distinctReadyModels} distinct models
            </span>
          </div>
          <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
            <div
              className="h-full rounded-full bg-teal-400 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <span>
              Queued / rendering jobs:{' '}
              <span className="font-mono-tabular text-[var(--text-secondary)]">
                {payload.meta.pendingJobs}
              </span>
            </span>
            <span className="inline-flex items-center gap-1 font-mono-tabular">
              <Clock className="h-3 w-3" />
              Auto-rechecking in {countdown}s
            </span>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex items-center gap-2 rounded-xl bg-teal-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-teal-400"
          >
            <RefreshCw className="h-4 w-4" />
            Check Pool Now
          </button>

          {scope === 'real' && payload.meta.demoAvailable && (
            <button
              type="button"
              onClick={() => onSwitchScope('demo')}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/15 px-4 py-2.5 text-sm font-medium text-amber-300 transition hover:bg-amber-500/25"
            >
              <FlaskConical className="h-4 w-4" />
              Preview Demo Sandbox ({payload.meta.totalDemoVotes} demo votes)
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export function ArenaView({
  scope,
  voterToken,
  onSwitchScope,
  onVoteRecorded,
  isOffline,
}: ArenaViewProps) {
  const [battle, setBattle] = useState<BattlePayload | null>(null);
  const [poolNotReady, setPoolNotReady] = useState<PoolNotReadyResponse | null>(null);
  const [countdown, setCountdown] = useState<number>(15);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [voteResult, setVoteResult] = useState<SubmitVoteResponse | null>(null);
  const [voteIdempotencyKey, setVoteIdempotencyKey] = useState<string>('');
  const [rubricOpen, setRubricOpen] = useState(false);

  // Synchronized playback state
  const videoARef = useRef<HTMLVideoElement | null>(null);
  const videoBRef = useRef<HTMLVideoElement | null>(null);
  const [isPlayingBoth, setIsPlayingBoth] = useState(false);
  const [loop, setLoop] = useState(true);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [progressRatio, setProgressRatio] = useState(0);

  const loadBattle = useCallback(
    async (forceCreateNew: boolean) => {
      setLoading(true);
      setFetchError(null);
      setActionError(null);
      setPoolNotReady(null);
      setIsPlayingBoth(false);
      setProgressRatio(0);

      try {
        if (!forceCreateNew) {
          const savedId = getSavedBattleId(scope);
          if (savedId) {
            try {
              const restored = await apiClient.fetchBattleById(savedId);
              if (restored.isDemo === (scope === 'demo') && restored.status !== 'skipped') {
                setBattle(restored);
                setVoteResult(restored.vote ?? null);
                setVoteIdempotencyKey('');
                setLoading(false);
                return;
              }
            } catch {
              clearSavedBattleId(scope);
            }
          }
        } else {
          clearSavedBattleId(scope);
        }

        const created = await apiClient.createBattle(
          scope,
          voterToken,
          createBattleRequestKey(),
        );
        setSavedBattleId(scope, created.battleId);
        setBattle(created);
        setVoteResult(created.vote ?? null);
        setVoteIdempotencyKey('');
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'pool_not_ready' && err.poolNotReady) {
          setBattle(null);
          setPoolNotReady(err.poolNotReady);
          setCountdown(err.poolNotReady.retryAfterSeconds || 15);
        } else {
          const msg =
            err instanceof ApiClientError
              ? err.message
              : 'Could not connect to the Arena API server.';
          setFetchError(msg);
        }
      } finally {
        setLoading(false);
      }
    },
    [scope, voterToken],
  );

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) {
        void loadBattle(false);
      }
    });
    return () => {
      active = false;
    };
  }, [loadBattle]);

  useEffect(() => {
    if (!poolNotReady) return;
    const timer = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          void loadBattle(true);
          return poolNotReady.retryAfterSeconds || 15;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [poolNotReady, loadBattle]);

  const loadNextBattle = useCallback(() => {
    void loadBattle(true);
  }, [loadBattle]);

  const togglePlayBoth = useCallback(async () => {
    const a = videoARef.current;
    const b = videoBRef.current;
    if (!a && !b) return;

    const currentlyPlaying = Boolean((a && !a.paused && !a.ended) || (b && !b.paused && !b.ended));

    if (currentlyPlaying) {
      a?.pause();
      b?.pause();
      setIsPlayingBoth(false);
      return;
    }

    try {
      if (a && b) {
        const syncTarget = Math.min(a.currentTime || 0, b.currentTime || 0);
        if (Math.abs(a.currentTime - b.currentTime) > 0.2) {
          a.currentTime = syncTarget;
          b.currentTime = syncTarget;
        }
      }
      await Promise.all([a?.play().catch(() => undefined), b?.play().catch(() => undefined)]);
      setIsPlayingBoth(true);
    } catch {
      setIsPlayingBoth(false);
    }
  }, []);

  const restartBoth = useCallback(async () => {
    const a = videoARef.current;
    const b = videoBRef.current;
    if (a) a.currentTime = 0;
    if (b) b.currentTime = 0;
    setProgressRatio(0);
    await Promise.all([a?.play().catch(() => undefined), b?.play().catch(() => undefined)]);
    setIsPlayingBoth(true);
  }, []);

  const handleScrub = (ratio: number) => {
    const clamped = Math.max(0, Math.min(1, ratio));
    setProgressRatio(clamped);
    for (const el of [videoARef.current, videoBRef.current]) {
      if (el && Number.isFinite(el.duration) && el.duration > 0) {
        el.currentTime = clamped * el.duration;
      }
    }
  };

  const handleVote = useCallback(
    async (choice: VoteChoice) => {
      if (!battle || submitting || voteResult) return;
      setSubmitting(true);
      setActionError(null);
      const key = voteIdempotencyKey || createIdempotencyKey(battle.battleId);
      if (!voteIdempotencyKey) {
        setVoteIdempotencyKey(key);
      }
      try {
        const res = await apiClient.submitVote(battle.battleId, {
          choice,
          voterToken,
          idempotencyKey: key,
        });
        setVoteResult(res);
        onVoteRecorded();
      } catch (err) {
        const msg =
          err instanceof ApiClientError
            ? err.message
            : 'Vote submission failed. Your vote was not recorded.';
        setActionError(msg);
      } finally {
        setSubmitting(false);
      }
    },
    [battle, onVoteRecorded, submitting, voteIdempotencyKey, voteResult, voterToken],
  );

  const handleSkip = useCallback(async () => {
    if (!battle || submitting || voteResult) return;
    setSubmitting(true);
    setActionError(null);
    try {
      await apiClient.skipBattle(battle.battleId, { voterToken });
      loadNextBattle();
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to skip this matchup.';
      setActionError(msg);
    } finally {
      setSubmitting(false);
    }
  }, [battle, loadNextBattle, submitting, voteResult, voterToken]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space') {
        if (battle) {
          e.preventDefault();
          void togglePlayBoth();
        }
        return;
      }

      if (e.key === 'r' || e.key === 'R') {
        if (battle) {
          e.preventDefault();
          void restartBoth();
        }
        return;
      }

      if (voteResult) {
        if (e.key === 'n' || e.key === 'N' || e.key === 'Enter') {
          e.preventDefault();
          loadNextBattle();
        }
        return;
      }

      if (!battle || submitting) return;

      if (e.key === '1') {
        e.preventDefault();
        void handleVote('A_WIN');
      } else if (e.key === '2') {
        e.preventDefault();
        void handleVote('B_WIN');
      } else if (e.key === '3') {
        e.preventDefault();
        void handleVote('TIE');
      } else if (e.key === '4') {
        e.preventDefault();
        void handleVote('BOTH_BAD');
      } else if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        void handleSkip();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    battle,
    handleSkip,
    handleVote,
    loadNextBattle,
    restartBoth,
    submitting,
    togglePlayBoth,
    voteResult,
  ]);

  const error = actionError ?? fetchError;
  const cumulativeVotes = battle
    ? scope === 'demo'
      ? battle.meta.totalDemoVotes
      : battle.meta.totalOfficialVotes
    : poolNotReady
      ? scope === 'demo'
        ? poolNotReady.meta.totalDemoVotes
        : poolNotReady.meta.totalOfficialVotes
      : 0;

  return (
    <div className="space-y-5">
      <section className="surface-card rounded-2xl p-5 sm:p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-xs font-medium text-[var(--text-secondary)]">
                Prompt {battle?.promptVersion ?? 'v1.0.0'}
              </span>
              <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-xs text-[var(--text-muted)]">
                H(a, b) = 2ab / (a + b)
              </span>
              <span className="rounded-md border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono-tabular text-xs text-[var(--text-muted)]">
                {cumulativeVotes} {scope === 'demo' ? 'demo' : 'official'} votes
              </span>
            </div>
            <h1 className="text-xl font-semibold tracking-tight text-[var(--text-primary)] sm:text-2xl">
              {battle?.promptTitle ?? 'Geometric Explanation of the Harmonic Mean'}
            </h1>
            <p className="max-w-3xl text-sm leading-relaxed text-[var(--text-secondary)]">
              Watch both anonymous HyperFrames animations carefully and judge which video more
              accurately, clearly, and intuitively explains why{' '}
              <span className="font-mono-tabular text-[var(--text-primary)]">
                H(a, b) = 2ab / (a + b)
              </span>{' '}
              arises geometrically.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setRubricOpen((prev) => !prev)}
            className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          >
            Evaluation Criteria
            {rubricOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>

        {rubricOpen && (
          <div className="mt-4 grid grid-cols-1 gap-3 border-t border-[var(--border-hairline)] pt-4 text-xs text-[var(--text-secondary)] sm:grid-cols-2 lg:grid-cols-4">
            <div className="surface-elevated rounded-xl p-3">
              <div className="font-semibold text-[var(--text-primary)]">
                1. Mathematical Accuracy
              </div>
              <p className="mt-1 leading-relaxed">
                Are variables a &gt; 0, b &gt; 0, labels, and final formula 2ab/(a+b) strictly
                correct?
              </p>
            </div>
            <div className="surface-elevated rounded-xl p-3">
              <div className="font-semibold text-[var(--text-primary)]">
                2. Geometric Faithfulness
              </div>
              <p className="mt-1 leading-relaxed">
                Do drawn segment lengths and proportions genuinely match the labeled values?
              </p>
            </div>
            <div className="surface-elevated rounded-xl p-3">
              <div className="font-semibold text-[var(--text-primary)]">3. Stepwise Insight</div>
              <p className="mt-1 leading-relaxed">
                Does motion connect the geometric construction to the algebraic derivation rather
                than only displaying text?
              </p>
            </div>
            <div className="surface-elevated rounded-xl p-3">
              <div className="font-semibold text-[var(--text-primary)]">4. Pacing & Legibility</div>
              <p className="mt-1 leading-relaxed">
                Are text overlaps avoided, equations readable, and transitions clean across 15s?
              </p>
            </div>
          </div>
        )}
      </section>

      {error && (
        <ErrorBanner
          isOffline={isOffline}
          message={error}
          onRetry={() => void loadBattle(false)}
        />
      )}

      {loading && <LoadingPanel label="Loading blind matchup from verified video pool..." />}

      {!loading && !fetchError && poolNotReady && (
        <PoolNotReadyPanel
          payload={poolNotReady}
          scope={scope}
          countdown={countdown}
          onRetry={() => void loadBattle(true)}
          onSwitchScope={onSwitchScope}
        />
      )}

      {!loading && battle && (
        <>
          <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void togglePlayBoth()}
                className="inline-flex items-center gap-2 rounded-lg bg-teal-500/15 px-3 py-1.5 text-xs font-semibold text-teal-300 transition hover:bg-teal-500/25 focus:outline-none focus:ring-2 focus:ring-teal-400/50"
              >
                {isPlayingBoth ? (
                  <Pause className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {isPlayingBoth ? 'Pause Both' : 'Play Both'}
                <kbd className="hidden rounded border border-current/25 px-1 text-[10px] sm:inline">
                  Space
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => void restartBoth()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Sync Restart
                <kbd className="hidden rounded border border-[var(--border-hairline)] px-1 text-[10px] sm:inline">
                  R
                </kbd>
              </button>

              <button
                type="button"
                onClick={() => setLoop((v) => !v)}
                aria-pressed={loop}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                  loop
                    ? 'border-teal-500/40 bg-teal-500/10 text-teal-300'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-elevated)] text-[var(--text-muted)]'
                }`}
              >
                <Repeat className="h-3.5 w-3.5" />
                Loop
              </button>
            </div>

            <div className="flex flex-1 items-center gap-3 sm:max-w-xs">
              <span className="font-mono-tabular text-[11px] text-[var(--text-muted)]">Sync</span>
              <input
                type="range"
                aria-label="Synchronized video scrubber"
                min={0}
                max={1000}
                value={Math.round(progressRatio * 1000)}
                onChange={(e) => handleScrub(Number(e.target.value) / 1000)}
                className="h-1.5 w-full cursor-pointer accent-teal-400"
              />
              <select
                aria-label="Playback speed"
                value={playbackRate}
                onChange={(e) => setPlaybackRate(Number(e.target.value))}
                className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-2 py-1 font-mono-tabular text-xs text-[var(--text-secondary)]"
              >
                <option value={0.75}>0.75x</option>
                <option value={1}>1.0x</option>
                <option value={1.25}>1.25x</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <VideoSlotCard
              key={battle.videos.A.videoUrl}
              side="A"
              video={battle.videos.A}
              videoRef={videoARef}
              loop={loop}
              playbackRate={playbackRate}
              isWinner={voteResult?.choice === 'A_WIN'}
              revealedModel={
                voteResult?.reveal
                  ? {
                      displayName: voteResult.reveal.modelA.displayName,
                      provider: voteResult.reveal.modelA.provider,
                      delta: voteResult.reveal.deltaA,
                      ratingAfter: voteResult.reveal.ratingAfterA,
                    }
                  : null
              }
              onTimeUpdate={() => {
                const el = videoARef.current;
                if (el && Number.isFinite(el.duration) && el.duration > 0) {
                  setProgressRatio(el.currentTime / el.duration);
                }
              }}
              onEnded={() => {
                if (!loop) setIsPlayingBoth(false);
              }}
            />

            <VideoSlotCard
              key={battle.videos.B.videoUrl}
              side="B"
              video={battle.videos.B}
              videoRef={videoBRef}
              loop={loop}
              playbackRate={playbackRate}
              isWinner={voteResult?.choice === 'B_WIN'}
              revealedModel={
                voteResult?.reveal
                  ? {
                      displayName: voteResult.reveal.modelB.displayName,
                      provider: voteResult.reveal.modelB.provider,
                      delta: voteResult.reveal.deltaB,
                      ratingAfter: voteResult.reveal.ratingAfterB,
                    }
                  : null
              }
              onEnded={() => {
                if (!loop) setIsPlayingBoth(false);
              }}
            />
          </div>

          {voteResult ? (
            <section
              aria-live="polite"
              className="surface-card rounded-2xl border-emerald-500/35 bg-emerald-500/8 p-5 sm:p-6"
            >
              <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <div className="rounded-xl bg-emerald-500/15 p-2.5 text-emerald-400">
                    <CheckCircle2 className="h-5 w-5" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-[var(--text-primary)]">
                        Vote Recorded ({voteResult.choice.replace('_', ' ')})
                      </h3>
                      {voteResult.isDemo && (
                        <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                          Demo Sandbox
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-[var(--text-secondary)]">
                      {voteResult.eloUpdated
                        ? 'Model Elo ratings and exposure statistics have been updated atomically in SQLite.'
                        : 'Recorded as Both Bad — counted in exposure and quality stats without updating Elo tie ratings.'}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={loadNextBattle}
                  className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-teal-500 px-5 py-3 text-sm font-semibold text-slate-950 transition hover:bg-teal-400 focus:outline-none focus:ring-2 focus:ring-teal-300"
                >
                  Next Battle
                  <ArrowRight className="h-4 w-4" />
                  <kbd className="rounded bg-black/15 px-1.5 py-0.5 font-mono-tabular text-[11px]">
                    N
                  </kbd>
                </button>
              </div>
            </section>
          ) : (
            <section className="surface-card rounded-2xl p-4 sm:p-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleVote('A_WIN')}
                  className="group flex items-center justify-between rounded-xl border border-teal-500/35 bg-teal-500/10 px-4 py-3.5 text-left transition hover:border-teal-400 hover:bg-teal-500/18 focus:outline-none focus:ring-2 focus:ring-teal-400/50 disabled:opacity-50"
                >
                  <div>
                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                      Model A is Better
                    </div>
                    <div className="mt-0.5 text-xs text-teal-300/90">Left / Top animation</div>
                  </div>
                  <kbd className="rounded-md border border-teal-400/30 bg-teal-500/15 px-2 py-0.5 font-mono-tabular text-xs font-semibold text-teal-300">
                    1
                  </kbd>
                </button>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleVote('B_WIN')}
                  className="group flex items-center justify-between rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3.5 text-left transition hover:border-amber-400 hover:bg-amber-500/18 focus:outline-none focus:ring-2 focus:ring-amber-400/50 disabled:opacity-50"
                >
                  <div>
                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                      Model B is Better
                    </div>
                    <div className="mt-0.5 text-xs text-amber-300/90">Right / Bottom animation</div>
                  </div>
                  <kbd className="rounded-md border border-amber-400/30 bg-amber-500/15 px-2 py-0.5 font-mono-tabular text-xs font-semibold text-amber-300">
                    2
                  </kbd>
                </button>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleVote('TIE')}
                  className="group flex items-center justify-between rounded-xl border border-indigo-500/35 bg-indigo-500/10 px-4 py-3.5 text-left transition hover:border-indigo-400 hover:bg-indigo-500/18 focus:outline-none focus:ring-2 focus:ring-indigo-400/50 disabled:opacity-50"
                >
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                      <Scale className="h-4 w-4 text-indigo-400" />
                      Tie (Both Good)
                    </div>
                    <div className="mt-0.5 text-xs text-indigo-300/90">Equal quality (0.5 Elo)</div>
                  </div>
                  <kbd className="rounded-md border border-indigo-400/30 bg-indigo-500/15 px-2 py-0.5 font-mono-tabular text-xs font-semibold text-indigo-300">
                    3
                  </kbd>
                </button>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleVote('BOTH_BAD')}
                  className="group flex items-center justify-between rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3.5 text-left transition hover:border-rose-400 hover:bg-rose-500/18 focus:outline-none focus:ring-2 focus:ring-rose-400/50 disabled:opacity-50"
                >
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)]">
                      <ThumbsDown className="h-4 w-4 text-rose-400" />
                      Both Bad
                    </div>
                    <div className="mt-0.5 text-xs text-rose-300/90">
                      Tracked, no Elo tie update
                    </div>
                  </div>
                  <kbd className="rounded-md border border-rose-400/30 bg-rose-500/15 px-2 py-0.5 font-mono-tabular text-xs font-semibold text-rose-300">
                    4
                  </kbd>
                </button>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-hairline)] pt-3 text-xs text-[var(--text-muted)]">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-3.5 w-3.5 text-teal-400" />
                  <span>
                    Battle ID:{' '}
                    <span className="font-mono-tabular">{battle.battleId.slice(-10)}</span> · Sides
                    A &amp; B are randomized and preserved on page reload.
                  </span>
                </div>

                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleSkip()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  Skip This Matchup
                  <kbd className="rounded border border-[var(--border-hairline)] px-1 text-[10px]">
                    S
                  </kbd>
                </button>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
