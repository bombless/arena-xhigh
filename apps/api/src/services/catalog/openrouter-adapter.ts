import { z } from 'zod';
import { sha256Text } from '../../utils/crypto.js';
import type {
  ModelSourceAdapter,
  SourceFetchResult,
  SourceModelObservation,
  StoredModelSource,
} from './types.js';

const OpenRouterModelSchema = z.object({
  id: z.string().min(1),
  canonical_slug: z.string().optional(),
  name: z.string().optional(),
  context_length: z.number().nullable().optional(),
  expiration_date: z.string().nullable().optional(),
  architecture: z
    .object({
      modality: z.string().optional(),
      input_modalities: z.array(z.string()).optional(),
      output_modalities: z.array(z.string()).optional(),
    })
    .optional(),
  pricing: z
    .object({
      prompt: z.string().optional(),
      completion: z.string().optional(),
      request: z.string().optional(),
    })
    .optional(),
  endpoints: z.array(z.string()).optional(),
});

const OpenRouterCatalogSchema = z.object({
  data: z.array(OpenRouterModelSchema),
});

export function isRandomRouterModelId(modelId: string, displayName = ''): boolean {
  const lowerId = modelId.toLowerCase();
  const lowerName = displayName.toLowerCase();
  if (lowerId.startsWith('openrouter/')) {
    return true;
  }
  if (/(^|[/:_-])(auto|free|router|fusion|bodybuilder)([/:_-]|$)/.test(lowerId)) {
    return true;
  }
  if (/\b(auto router|free models router|router)\b/.test(lowerName)) {
    return true;
  }
  return false;
}

export function isTextCapableModel(obs: {
  outputModalities?: string[];
  modality?: string;
  endpoints?: string[];
}): boolean {
  const outputs = obs.outputModalities ?? [];
  if (outputs.length > 0 && !outputs.includes('text')) {
    return false;
  }
  if (obs.modality && !obs.modality.includes('->text')) {
    return false;
  }
  if (
    obs.endpoints &&
    obs.endpoints.length > 0 &&
    !obs.endpoints.some((e) => e.includes('chat/completions') || e.includes('messages'))
  ) {
    return false;
  }
  return true;
}

export class ApiCatalogAdapter implements ModelSourceAdapter {
  readonly sourceType = 'openrouter_catalog' as const;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultBaseUrl: string;

  constructor(options: { fetchImpl?: typeof fetch; defaultBaseUrl?: string } = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.defaultBaseUrl = (options.defaultBaseUrl ?? 'https://openrouter.ai/api/v1').replace(
      /\/+$/,
      '',
    );
  }

  async fetchSnapshot(source: StoredModelSource): Promise<SourceFetchResult> {
    const baseUrl =
      typeof source.config.baseUrl === 'string' && source.config.baseUrl.trim()
        ? source.config.baseUrl.replace(/\/+$/, '')
        : this.defaultBaseUrl;

    const url = `${baseUrl}/models`;
    const res = await this.fetchImpl(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });

    if (!res.ok) {
      throw new Error(`OpenRouter catalog fetch failed with HTTP ${res.status}`);
    }

    const rawText = await res.text();
    const parsed = OpenRouterCatalogSchema.parse(JSON.parse(rawText));

    const observations: SourceModelObservation[] = parsed.data.map((m) => {
      const displayName = m.name?.trim() || m.id;
      const routerAlias = isRandomRouterModelId(m.id, displayName);
      const textCapable = isTextCapableModel({
        outputModalities: m.architecture?.output_modalities,
        modality: m.architecture?.modality,
        endpoints: m.endpoints,
      });
      const providerPrefix = m.id.includes('/') ? m.id.split('/')[0]! : 'openrouter';

      return {
        externalModelId: m.id,
        displayName,
        provider: 'openrouter',
        apiModelId: m.id,
        inputModalities: m.architecture?.input_modalities ?? ['text'],
        outputModalities: m.architecture?.output_modalities ?? ['text'],
        contextLength: m.context_length ?? null,
        pricing: m.pricing ?? null,
        isRouterAlias: routerAlias,
        isCallable: !routerAlias && textCapable && !m.expiration_date,
        raw: {
          ...m,
          upstreamProvider: providerPrefix,
          routerAlias,
          textCapable,
        },
      };
    });

    return {
      sourceUrl: url,
      rawTitle: source.name,
      snapshotHash: sha256Text(rawText),
      observations,
    };
  }
}
