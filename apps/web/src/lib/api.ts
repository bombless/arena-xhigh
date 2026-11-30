import {
  API_PREFIX,
  type DatasetScope,
  type HistoryResponse,
  type LeaderboardResponse,
  type MethodologyResponse,
  type NextBattleResponse,
  type RatingsHistoryResponse,
  type SkipBattleResponse,
  type StatsOverviewResponse,
  type SubmitVoteResponse,
  type VoteChoice,
} from '@hma/shared';

function getApiBase(): string {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim();
  if (!configured) {
    return '';
  }
  // In local Vite dev mode, if configured points to localhost:3001 and we're on same host,
  // allow direct base URL or empty string seamlessly.
  return configured.replace(/\/+$/, '');
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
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
    try {
      const payload = (await res.json()) as {
        error?: { code?: string; message?: string };
      };
      if (payload?.error?.code) code = payload.error.code;
      if (payload?.error?.message) message = payload.error.message;
    } catch {
      // keep default error text
    }
    throw new ApiClientError(res.status, code, message);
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

export const apiClient = {
  checkHealth(): Promise<{ ok: boolean; status: string; demoAllowed: boolean }> {
    return requestJson('/health');
  },

  fetchNextBattle(scope: DatasetScope, voterToken: string): Promise<NextBattleResponse> {
    const params = new URLSearchParams({ scope });
    return requestJson<NextBattleResponse>(`${API_PREFIX}/battles/next?${params.toString()}`, {
      headers: {
        'x-voter-token': voterToken,
      },
    });
  },

  submitVote(
    battleId: string,
    payload: { choice: VoteChoice; voterToken: string; idempotencyKey: string },
  ): Promise<SubmitVoteResponse> {
    return requestJson<SubmitVoteResponse>(`${API_PREFIX}/battles/${battleId}/vote`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  skipBattle(
    battleId: string,
    payload: { voterToken: string; reason?: string },
  ): Promise<SkipBattleResponse> {
    return requestJson<SkipBattleResponse>(`${API_PREFIX}/battles/${battleId}/skip`, {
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
};
