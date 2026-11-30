import type { CapabilityStatus } from '@hma/shared';
import type { ArenaDatabase } from '../../db/connection.js';
import { nowIso } from '../../utils/id.js';
import {
  extractHyperframesHtml,
  LlmProviderError,
  type LlmProviderAdapter,
} from '../pipeline/llm-provider.js';
import { isRandomRouterModelId, isTextCapableModel } from './openrouter-adapter.js';

export interface CapabilityCheckOutcome {
  canonicalModelId: string;
  status: CapabilityStatus;
  error: string | null;
}

const LIGHTWEIGHT_PROBE_SYSTEM =
  'Return only a minimal valid HTML5 snippet in a ```html code block with a <div id="root" data-duration="1"></div>.';
const LIGHTWEIGHT_PROBE_USER =
  'Output a minimal HyperFrames HTML5 snippet (<div id="root" data-duration="1">ok</div>) inside ```html.';

export class CapabilityChecker {
  constructor(
    private readonly db: ArenaDatabase,
    private readonly provider: LlmProviderAdapter,
  ) {}

  /**
   * Deterministic modality/router pre-screen without spending API tokens.
   * Returns 'failed' for image/embedding/router entries, or null if live probe is needed.
   */
  prescreenFromMetadata(row: {
    apiModelId: string | null;
    displayName: string;
    outputModalitiesJson: string;
  }): { status: CapabilityStatus; error: string } | null {
    if (!row.apiModelId) {
      return { status: 'failed', error: 'No explicit API model ID mapped.' };
    }
    if (isRandomRouterModelId(row.apiModelId, row.displayName)) {
      return { status: 'failed', error: 'Random router aliases are ineligible.' };
    }

    let outputModalities: string[];
    try {
      outputModalities = JSON.parse(row.outputModalitiesJson) as string[];
    } catch {
      outputModalities = [];
    }

    if (!isTextCapableModel({ outputModalities })) {
      return {
        status: 'failed',
        error: `Unsupported output modalities for code generation: ${outputModalities.join(', ')}`,
      };
    }

    return null;
  }

  async checkModelCapability(canonicalModelId: string): Promise<CapabilityCheckOutcome> {
    const row = this.db
      .prepare<
        [string],
        {
          canonical_model_id: string;
          display_name: string;
          api_model_id: string | null;
          output_modalities_json: string;
        }
      >(
        `SELECT canonical_model_id, display_name, api_model_id, output_modalities_json
         FROM model_catalog
         WHERE canonical_model_id = ?`,
      )
      .get(canonicalModelId);

    if (!row) {
      throw new Error(`Catalog model "${canonicalModelId}" not found.`);
    }

    const prescreen = this.prescreenFromMetadata({
      apiModelId: row.api_model_id,
      displayName: row.display_name,
      outputModalitiesJson: row.output_modalities_json,
    });

    if (prescreen) {
      this.saveCapabilityOutcome(canonicalModelId, prescreen.status, prescreen.error);
      return { canonicalModelId, status: prescreen.status, error: prescreen.error };
    }

    try {
      const result = await this.provider.generate({
        modelId: row.api_model_id!,
        systemPrompt: LIGHTWEIGHT_PROBE_SYSTEM,
        userPrompt: LIGHTWEIGHT_PROBE_USER,
        temperature: 0,
        maxTokens: 160,
        timeoutMs: 25_000,
      });

      const html = extractHyperframesHtml(result.rawText);
      if (!html) {
        const error = 'Capability probe returned non-HTML output.';
        this.saveCapabilityOutcome(canonicalModelId, 'failed', error);
        return { canonicalModelId, status: 'failed', error };
      }

      this.saveCapabilityOutcome(canonicalModelId, 'passed', null);
      return { canonicalModelId, status: 'passed', error: null };
    } catch (err) {
      if (err instanceof LlmProviderError) {
        // Rate limits / server blips must NOT permanently disqualify a model
        const status: CapabilityStatus = err.retryable
          ? 'temporarily_unavailable'
          : err.category === 'permanent_auth'
            ? 'temporarily_unavailable'
            : 'failed';
        this.saveCapabilityOutcome(canonicalModelId, status, err.message);
        return { canonicalModelId, status, error: err.message };
      }
      const msg = err instanceof Error ? err.message : 'Capability probe failed.';
      this.saveCapabilityOutcome(canonicalModelId, 'temporarily_unavailable', msg);
      return { canonicalModelId, status: 'temporarily_unavailable', error: msg };
    }
  }

  saveCapabilityOutcome(
    canonicalModelId: string,
    status: CapabilityStatus,
    error: string | null,
  ): void {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE model_catalog
         SET capability_status = ?,
             capability_checked_at = ?,
             capability_error = ?,
             updated_at = ?
         WHERE canonical_model_id = ?`,
      )
      .run(status, now, error, now, canonicalModelId);
  }
}
