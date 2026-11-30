import { z } from 'zod';
import { sha256Text } from '../../utils/crypto.js';
import type {
  ModelSourceAdapter,
  SourceFetchResult,
  SourceModelObservation,
  StoredModelSource,
} from './types.js';

const KaggleLeaderboardRowSchema = z
  .object({
    modelVersionName: z.string().optional(),
    model_version_name: z.string().optional(),
    modelVersionSlug: z.string().optional(),
    model_version_slug: z.string().optional(),
    modelVersionConfigName: z.string().optional(),
    modelVersionConfigNameNullable: z.string().nullable().optional(),
    model_version_config_name: z.string().optional(),
    modelVersionConfigSlug: z.string().optional(),
    modelVersionConfigSlugNullable: z.string().nullable().optional(),
    model_version_config_slug: z.string().optional(),
    candidateClass: z.string().optional(),
    candidate_class: z.string().optional(),
    taskResults: z.array(z.unknown()).optional(),
    task_results: z.array(z.unknown()).optional(),
  })
  .passthrough();

const KaggleLeaderboardResponseSchema = z.object({
  rows: z.array(KaggleLeaderboardRowSchema),
});

export function parseKaggleLeaderboardPayload(
  rawJsonText: string,
): SourceModelObservation[] {
  const parsed = KaggleLeaderboardResponseSchema.parse(JSON.parse(rawJsonText));
  const observations: SourceModelObservation[] = [];

  for (const row of parsed.rows) {
    const versionName = (row.modelVersionName ?? row.model_version_name ?? '').trim();
    const versionSlug = (row.modelVersionSlug ?? row.model_version_slug ?? '').trim();
    const configName = (
      row.modelVersionConfigNameNullable ??
      row.modelVersionConfigName ??
      row.model_version_config_name ??
      ''
    ).trim();
    const configSlug = (
      row.modelVersionConfigSlugNullable ??
      row.modelVersionConfigSlug ??
      row.model_version_config_slug ??
      ''
    ).trim();
    const candidateClass = row.candidateClass ?? row.candidate_class ?? 'modelVersion';

    const hasConfig =
      configSlug.length > 0 &&
      /config/i.test(candidateClass);

    const externalModelId = hasConfig ? configSlug : versionSlug || configSlug || versionName;
    const displayName = hasConfig && configName ? configName : versionName || externalModelId;

    if (!externalModelId) continue;

    observations.push({
      externalModelId,
      displayName,
      entrantConfigId: hasConfig ? configSlug : null,
      raw: {
        ...row,
        normalizedVersionSlug: versionSlug || null,
        normalizedVersionName: versionName || null,
        normalizedConfigSlug: hasConfig ? configSlug : null,
        normalizedConfigName: hasConfig ? configName : null,
      },
    });
  }

  return observations;
}

export class KaggleLeaderboardAdapter implements ModelSourceAdapter {
  readonly sourceType = 'kaggle_benchmark' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly apiToken: string | null;

  constructor(options: { fetchImpl?: typeof fetch; apiToken?: string | null } = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.apiToken = options.apiToken ?? null;
  }

  async fetchSnapshot(source: StoredModelSource): Promise<SourceFetchResult> {
    if (typeof source.config.inlinePayload === 'object' && source.config.inlinePayload !== null) {
      const rawText = JSON.stringify(source.config.inlinePayload);
      return {
        sourceUrl: null,
        rawTitle: source.name,
        snapshotHash: sha256Text(rawText),
        observations: parseKaggleLeaderboardPayload(rawText),
      };
    }

    const ownerSlug =
      typeof source.config.ownerSlug === 'string' ? source.config.ownerSlug.trim() : '';
    const benchmarkSlug =
      typeof source.config.benchmarkSlug === 'string' ? source.config.benchmarkSlug.trim() : '';
    const customUrl = typeof source.config.url === 'string' ? source.config.url.trim() : '';

    const url =
      customUrl ||
      (ownerSlug && benchmarkSlug
        ? `https://www.kaggle.com/api/v1/benchmarks/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(benchmarkSlug)}/leaderboard`
        : '');

    if (!url) {
      throw new Error(`Kaggle source "${source.name}" is missing ownerSlug/benchmarkSlug or url.`);
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (this.apiToken) {
      headers.Authorization = `Bearer ${this.apiToken}`;
    }

    const res = await this.fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      throw new Error(`Kaggle leaderboard fetch failed (${res.status}) for ${url}`);
    }

    const rawText = await res.text();
    const observations = parseKaggleLeaderboardPayload(rawText);

    return {
      sourceUrl: url,
      rawTitle: source.name,
      snapshotHash: sha256Text(rawText),
      observations,
    };
  }
}
