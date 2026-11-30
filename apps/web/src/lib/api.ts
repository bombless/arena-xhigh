import {
  API_PREFIX,
  type AdminModelsResponse,
  type AliasReviewStatus,
  type BattlePayload,
  type DatasetScope,
  type GenerationJobRecord,
  type HistoryResponse,
  type JobStatus,
  type LeaderboardResponse,
  type MethodologyResponse,
  type PoolNotReadyResponse,
  type PoolStatusResponse,
  type RatingsHistoryResponse,
  type SamplingAuditResponse,
  type SkipBattleResponse,
  type StatsOverviewResponse,
  type SubmitVoteResponse,
  type SystemControlsUpdate,
  type VoteChoice,
} from '@hma/shared';

function getApiBase(): string {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim();
  if (!configured) {
    return '';
  }
  return configured.replace(/\/+$/, '');
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly poolNotReady?: PoolNotReadyResponse;

  constructor(
    status: number,
    code: string,
    message: string,
    poolNotReady?: PoolNotReadyResponse,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.poolNotReady = poolNotReady;
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const url = `${getApiBase()}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  });

  if (!res.ok) {
    let code = `HTTP_${res.status}`;
    let message = `Request failed with status ${res.status}`;
    let poolNotReady: PoolNotReadyResponse | undefined;
    try {
      const payload = (await res.json()) as {
        error?: string | { code?: string; message?: string };
        message?: string;
        retryAfterSeconds?: number;
        scope?: DatasetScope;
        meta?: PoolNotReadyResponse['meta'];
      };
      if (payload?.error === 'pool_not_ready' && payload.meta) {
        code = 'pool_not_ready';
        message = payload.message ?? message;
        poolNotReady = payload as PoolNotReadyResponse;
      } else if (typeof payload?.error === 'object' && payload.error !== null) {
        if (payload.error.code) code = payload.error.code;
        if (payload.error.message) message = payload.error.message;
      }
    } catch {
      // keep default error text
    }
    throw new ApiClientError(res.status, code, message, poolNotReady);
  }

  return (await res.json()) as T;
}

export function resolveMediaUrl(videoUrl: string): string {
  if (/^https?:\/\//i.test(videoUrl)) {
    return videoUrl;
  }
  const base = getApiBase();
  if (!base) {
    return videoUrl;
  }
  return `${base}${videoUrl.startsWith('/') ? '' : '/'}${videoUrl}`;
}

export function getExportDownloadUrl(kind: 'csv' | 'json', scope: DatasetScope): string {
  const base = getApiBase();
  const suffix = kind === 'csv' ? 'votes.csv' : 'export.json';
  return `${base}${API_PREFIX}/data/${suffix}?scope=${scope}`;
}

function adminHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
  };
}

export const apiClient = {
  checkHealth(): Promise<{ ok: boolean; status: string; demoAllowed: boolean }> {
    return requestJson('/health');
  },

  createBattle(
    scope: DatasetScope,
    voterToken: string,
    idempotencyKey?: string,
  ): Promise<BattlePayload> {
    return requestJson<BattlePayload>('/api/battles', {
      method: 'POST',
      headers: {
        'x-voter-token': voterToken,
      },
      body: JSON.stringify({
        scope,
        voterToken,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      }),
    });
  },

  fetchBattleById(battleId: string): Promise<BattlePayload> {
    return requestJson<BattlePayload>(`/api/battles/${encodeURIComponent(battleId)}`);
  },

  submitVote(
    battleId: string,
    payload: { choice: VoteChoice; voterToken: string; idempotencyKey: string },
  ): Promise<SubmitVoteResponse> {
    return requestJson<SubmitVoteResponse>(`/api/battles/${encodeURIComponent(battleId)}/vote`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  skipBattle(
    battleId: string,
    payload: { voterToken: string; reason?: string },
  ): Promise<SkipBattleResponse> {
    return requestJson<SkipBattleResponse>(`/api/battles/${encodeURIComponent(battleId)}/skip`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  fetchLeaderboard(scope: DatasetScope, promptVersion?: string): Promise<LeaderboardResponse> {
    const params = new URLSearchParams({ scope });
    if (promptVersion) params.set('promptVersion', promptVersion);
    return requestJson<LeaderboardResponse>(`${API_PREFIX}/leaderboard?${params.toString()}`);
  },

  fetchStatsOverview(scope: DatasetScope): Promise<StatsOverviewResponse> {
    return requestJson<StatsOverviewResponse>(`${API_PREFIX}/stats/overview?scope=${scope}`);
  },

  fetchRatingsHistory(scope: DatasetScope): Promise<RatingsHistoryResponse> {
    return requestJson<RatingsHistoryResponse>(
      `${API_PREFIX}/stats/ratings-history?scope=${scope}`,
    );
  },

  fetchHistory(scope: DatasetScope, limit = 20, offset = 0): Promise<HistoryResponse> {
    const params = new URLSearchParams({
      scope,
      limit: String(limit),
      offset: String(offset),
    });
    return requestJson<HistoryResponse>(`${API_PREFIX}/history?${params.toString()}`);
  },

  fetchMethodology(includeDemo: boolean): Promise<MethodologyResponse> {
    return requestJson<MethodologyResponse>(
      `${API_PREFIX}/methodology?includeDemo=${includeDemo ? 'true' : 'false'}`,
    );
  },

  // Operator Admin APIs (token-gated, never embedded into static bundle)
  fetchAdminModels(token: string): Promise<AdminModelsResponse> {
    return requestJson<AdminModelsResponse>('/api/admin/models', {
      headers: adminHeaders(token),
    });
  },

  triggerModelSync(
    token: string,
    options: { runCapabilityProbes?: boolean; bootstrapPool?: boolean } = {},
  ): Promise<{ eligibleCount: number; catalogCount: number; pendingAliasCount: number }> {
    return requestJson('/api/admin/model-sync', {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify(options),
    });
  },

  importKagglePayload(
    token: string,
    payload: string,
    title?: string,
  ): Promise<{ eligibleCount: number; catalogCount: number; pendingAliasCount: number }> {
    return requestJson('/api/admin/sources/kaggle-import', {
      method: 'POST',
      headers: adminHeaders(token),
      body: JSON.stringify({ payload, title }),
    });
  },

  reviewAlias(
    token: string,
    aliasId: string,
    body: { canonicalModelId: string | null; reviewStatus: AliasReviewStatus; notes?: string },
  ): Promise<{ eligibleCount: number; pendingAliasCount: number }> {
    return requestJson(`/api/admin/aliases/${encodeURIComponent(aliasId)}`, {
      method: 'PATCH',
      headers: adminHeaders(token),
      body: JSON.stringify(body),
    });
  },

  checkModelCapability(
    token: string,
    canonicalId: string,
  ): Promise<{ check: { status: string; error: string | null } }> {
    return requestJson(`/api/admin/models/${encodeURIComponent(canonicalId)}/capability-check`, {
      method: 'POST',
      headers: adminHeaders(token),
    });
  },

  setModelExclusion(
    token: string,
    canonicalId: string,
    excluded: boolean,
  ): Promise<{ canonicalModelId: string; excluded: boolean }> {
    return requestJson(`/api/admin/models/${encodeURIComponent(canonicalId)}/exclusion`, {
      method: 'PATCH',
      headers: adminHeaders(token),
      body: JSON.stringify({ excluded }),
    });
  },

  fetchAdminPool(token: string): Promise<PoolStatusResponse> {
    return requestJson<PoolStatusResponse>('/api/admin/pool', {
      headers: adminHeaders(token),
    });
  },

  fetchAdminJobs(
    token: string,
    status?: JobStatus,
  ): Promise<{ jobs: GenerationJobRecord[] }> {
    const q = status ? `?status=${status}` : '';
    return requestJson<{ jobs: GenerationJobRecord[] }>(`/api/admin/generation-jobs${q}`, {
      headers: adminHeaders(token),
    });
  },

  retryAdminJob(
    token: string,
    jobId: string,
  ): Promise<{ jobId: string; status: string; willReuseSource: boolean }> {
    return requestJson(`/api/admin/generation-jobs/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
      headers: adminHeaders(token),
    });
  },

  bootstrapPool(token: string): Promise<{ enqueuedJobIds: string[]; skippedReason: string | null }> {
    return requestJson('/api/admin/generation-jobs/bootstrap', {
      method: 'POST',
      headers: adminHeaders(token),
    });
  },

  runWorkerTick(
    token: string,
  ): Promise<{ processed: boolean; jobId: string | null; finalStatus: string | null; error: string | null }> {
    return requestJson('/api/admin/worker/tick', {
      method: 'POST',
      headers: adminHeaders(token),
    });
  },

  fetchAdminSampling(token: string): Promise<SamplingAuditResponse> {
    return requestJson<SamplingAuditResponse>('/api/admin/sampling', {
      headers: adminHeaders(token),
    });
  },

  updateAdminControls(token: string, body: SystemControlsUpdate): Promise<PoolStatusResponse['config']> {
    return requestJson('/api/admin/controls', {
      method: 'PATCH',
      headers: adminHeaders(token),
      body: JSON.stringify(body),
    });
  },

  triggerBackup(
    token: string,
  ): Promise<{ ok: boolean; sizeBytes: number; createdAt: string }> {
    return requestJson('/api/admin/backup', {
      method: 'POST',
      headers: adminHeaders(token),
    });
  },

  setVideoEligibility(token: string, videoId: string, isEligible: boolean): Promise<unknown> {
    return requestJson(`/api/admin/videos/${encodeURIComponent(videoId)}/eligibility`, {
      method: 'PATCH',
      headers: adminHeaders(token),
      body: JSON.stringify({ isEligible }),
    });
  },
};
