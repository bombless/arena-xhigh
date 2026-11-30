import { isRandomRouterModelId } from '../catalog/openrouter-adapter.js';

export type LlmErrorCategory =
  | 'transient_rate_limit'
  | 'transient_server'
  | 'transient_network'
  | 'permanent_auth'
  | 'permanent_invalid_model'
  | 'permanent_bad_response';

export class LlmProviderError extends Error {
  readonly category: LlmErrorCategory;
  readonly statusCode: number | null;
  readonly retryable: boolean;

  constructor(
    message: string,
    category: LlmErrorCategory,
    statusCode: number | null = null,
  ) {
    super(message);
    this.name = 'LlmProviderError';
    this.category = category;
    this.statusCode = statusCode;
    this.retryable = category.startsWith('transient_');
  }
}

export interface LlmGenerateParams {
  modelId: string;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  seed?: number | null;
  timeoutMs?: number;
}

export interface LlmTokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface LlmGenerateResult {
  rawText: string;
  requestId: string | null;
  usage: LlmTokenUsage;
  costUsd: number | null;
}

export interface LlmProviderAdapter {
  readonly providerName: string;
  generate(params: LlmGenerateParams): Promise<LlmGenerateResult>;
}

export function extractHyperframesHtml(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const fencedHtml = trimmed.match(/```html\s*([\s\S]*?)```/i);
  const candidate = fencedHtml?.[1]?.trim()
    ?? trimmed.match(/```\s*([\s\S]*?)```/)?.[1]?.trim()
    ?? trimmed;

  if (!/<(html|!doctype\s+html|body|div|svg)\b/i.test(candidate)) {
    return null;
  }
  if (candidate.length < 40) {
    return null;
  }
  return candidate;
}

export function estimateCostFromPricing(
  pricingJson: string | null | undefined,
  usage: LlmTokenUsage,
): number | null {
  if (!pricingJson) return null;
  try {
    const pricing = JSON.parse(pricingJson) as {
      prompt?: string;
      completion?: string;
      request?: string;
    };
    const promptRate = Number(pricing.prompt ?? 0);
    const completionRate = Number(pricing.completion ?? 0);
    const reqRate = Number(pricing.request ?? 0);
    if (
      !Number.isFinite(promptRate) ||
      !Number.isFinite(completionRate) ||
      !Number.isFinite(reqRate)
    ) {
      return null;
    }
    const pTokens = usage.promptTokens ?? 0;
    const cTokens = usage.completionTokens ?? 0;
    return Number((pTokens * promptRate + cTokens * completionRate + reqRate).toFixed(6));
  } catch {
    return null;
  }
}

export class OpenRouterProviderAdapter implements LlmProviderAdapter {
  readonly providerName = 'openrouter';
  private readonly apiKey: string | null;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: {
    apiKey: string | null;
    baseUrl?: string;
    fetchImpl?: typeof fetch;
  }) {
    this.apiKey = options.apiKey?.trim() || null;
    this.baseUrl = (options.baseUrl ?? 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async generate(params: LlmGenerateParams): Promise<LlmGenerateResult> {
    if (isRandomRouterModelId(params.modelId)) {
      throw new LlmProviderError(
        `Refusing to invoke non-deterministic router model ID "${params.modelId}".`,
        'permanent_invalid_model',
        400,
      );
    }

    if (!this.apiKey) {
      throw new LlmProviderError(
        'OPENROUTER_API_KEY is not configured on the server.',
        'permanent_auth',
        401,
      );
    }

    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: params.modelId,
          temperature: params.temperature ?? 0.2,
          max_tokens: params.maxTokens ?? 8192,
          ...(params.seed !== undefined && params.seed !== null ? { seed: params.seed } : {}),
          messages: [
            { role: 'system', content: params.systemPrompt },
            { role: 'user', content: params.userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(params.timeoutMs ?? 90_000),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error calling OpenRouter.';
      throw new LlmProviderError(msg, 'transient_network', null);
    }

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      const snippet = errorText.slice(0, 260).replace(/sk-or-[a-zA-Z0-9_-]+/g, '[REDACTED]');
      if (res.status === 429) {
        throw new LlmProviderError(
          `Provider rate limited (429): ${snippet}`,
          'transient_rate_limit',
          429,
        );
      }
      if (res.status >= 500) {
        throw new LlmProviderError(
          `Provider server error (${res.status}): ${snippet}`,
          'transient_server',
          res.status,
        );
      }
      if (res.status === 401 || res.status === 403) {
        throw new LlmProviderError(
          `Provider authentication error (${res.status}).`,
          'permanent_auth',
          res.status,
        );
      }
      throw new LlmProviderError(
        `Provider rejected model/request (${res.status}): ${snippet}`,
        'permanent_invalid_model',
        res.status,
      );
    }

    const json = (await res.json()) as {
      id?: string;
      choices?: Array<{ message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        cost?: number;
      };
    };

    const rawText = json.choices?.[0]?.message?.content ?? '';
    if (!rawText.trim()) {
      throw new LlmProviderError(
        'Model returned an empty completion payload.',
        'permanent_bad_response',
        200,
      );
    }

    const usage: LlmTokenUsage = {
      promptTokens: typeof json.usage?.prompt_tokens === 'number' ? json.usage.prompt_tokens : null,
      completionTokens:
        typeof json.usage?.completion_tokens === 'number' ? json.usage.completion_tokens : null,
      totalTokens: typeof json.usage?.total_tokens === 'number' ? json.usage.total_tokens : null,
    };
    const costUsd = typeof json.usage?.cost === 'number' ? json.usage.cost : null;

    return {
      rawText,
      requestId: json.id ?? null,
      usage,
      costUsd,
    };
  }
}
