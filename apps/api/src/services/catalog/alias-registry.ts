import type { AliasMatchMethod, AliasReviewStatus } from '@hma/shared';
import type { ArenaDatabase } from '../../db/connection.js';
import { createUlid, nowIso } from '../../utils/id.js';

export interface AliasResolution {
  canonicalModelId: string | null;
  matchMethod: AliasMatchMethod;
  reviewStatus: AliasReviewStatus;
  notes: string | null;
}

/**
 * Deterministic safe normalization for exact matching without fuzzy guessing.
 * Preserves semantic version numbers and reasoning config suffixes.
 */
export function safeNormalizeModelToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, '-');
}

function stripProviderPrefix(value: string): string {
  const idx = value.indexOf('/');
  return idx >= 0 ? value.slice(idx + 1) : value;
}

export class ModelAliasRegistry {
  constructor(private readonly db: ArenaDatabase) {}

  /**
   * Resolves a source observation using strict priority:
   * 1. Approved (or explicitly rejected) manual mapping
   * 2. Exact stable ID match against known canonical IDs
   * 3. Safe normalized exact match (only if unambiguous; never fuzzy similarity)
   * 4. Pending human review
   */
  resolveAndRecord(params: {
    sourceId: string;
    sourceType: string;
    externalModelId: string;
    displayName: string;
    knownCanonicalIds: ReadonlySet<string>;
  }): AliasResolution {
    const existing = this.db
      .prepare<
        [string, string],
        {
          id: string;
          canonical_model_id: string | null;
          match_method: AliasMatchMethod;
          review_status: AliasReviewStatus;
          notes: string | null;
        }
      >(
        `SELECT id, canonical_model_id, match_method, review_status, notes
         FROM model_aliases
         WHERE source_id = ? AND external_model_id = ?`,
      )
      .get(params.sourceId, params.externalModelId);

    // 1. Respect manual overrides or already-approved/rejected reviews
    if (existing && (existing.match_method === 'manual' || existing.review_status !== 'pending')) {
      return {
        canonicalModelId: existing.canonical_model_id,
        matchMethod: existing.match_method,
        reviewStatus: existing.review_status,
        notes: existing.notes,
      };
    }

    const now = nowIso();
    let resolution: AliasResolution;

    if (params.sourceType === 'openrouter_catalog') {
      // OpenRouter provider/model IDs serve as stable canonical IDs unless overridden manually
      resolution = {
        canonicalModelId: params.externalModelId,
        matchMethod: 'exact',
        reviewStatus: 'approved',
        notes: 'Canonical ID derived directly from explicit API catalog model ID.',
      };
    } else if (params.knownCanonicalIds.has(params.externalModelId)) {
      // 2. Exact stable ID match
      resolution = {
        canonicalModelId: params.externalModelId,
        matchMethod: 'exact',
        reviewStatus: 'approved',
        notes: 'Exact canonical model ID match.',
      };
    } else {
      // 3. Safe normalized exact match (unambiguous suffix or case normalization only)
      const normExternal = safeNormalizeModelToken(params.externalModelId);
      const exactNormMatches = [...params.knownCanonicalIds].filter(
        (cid) => safeNormalizeModelToken(cid) === normExternal,
      );

      if (exactNormMatches.length === 1) {
        resolution = {
          canonicalModelId: exactNormMatches[0]!,
          matchMethod: 'normalized',
          reviewStatus: 'approved',
          notes: 'Unambiguous case/whitespace normalized exact match.',
        };
      } else {
        const suffixNorm = safeNormalizeModelToken(stripProviderPrefix(params.externalModelId));
        const suffixMatches = [...params.knownCanonicalIds].filter(
          (cid) => safeNormalizeModelToken(stripProviderPrefix(cid)) === suffixNorm,
        );
        if (suffixMatches.length === 1) {
          resolution = {
            canonicalModelId: suffixMatches[0]!,
            matchMethod: 'normalized',
            reviewStatus: 'approved',
            notes: 'Unambiguous provider-stripped exact slug match.',
          };
        } else {
          // 4. Uncertain -> pending human review; never guess!
          resolution = {
            canonicalModelId: null,
            matchMethod: 'manual',
            reviewStatus: 'pending',
            notes:
              suffixMatches.length > 1
                ? `Ambiguous normalized matches (${suffixMatches.join(', ')}); manual review required.`
                : 'No exact canonical match in API catalog; manual review required.',
          };
        }
      }
    }

    if (existing) {
      this.db
        .prepare(
          `UPDATE model_aliases
           SET external_display_name = ?,
               canonical_model_id = ?,
               match_method = ?,
               review_status = ?,
               notes = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          params.displayName,
          resolution.canonicalModelId,
          resolution.matchMethod,
          resolution.reviewStatus,
          resolution.notes,
          now,
          existing.id,
        );
    } else {
      this.db
        .prepare(
          `INSERT INTO model_aliases (
            id, source_id, external_model_id, external_display_name, canonical_model_id,
            match_method, review_status, notes, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          createUlid(),
          params.sourceId,
          params.externalModelId,
          params.displayName,
          resolution.canonicalModelId,
          resolution.matchMethod,
          resolution.reviewStatus,
          resolution.notes,
          now,
          now,
        );
    }

    return resolution;
  }

  reviewAlias(
    aliasId: string,
    update: {
      canonicalModelId?: string | null;
      reviewStatus: AliasReviewStatus;
      matchMethod?: AliasMatchMethod;
      notes?: string | null;
    },
  ): void {
    const existing = this.db
      .prepare<[string], { id: string; canonical_model_id: string | null }>(
        'SELECT id, canonical_model_id FROM model_aliases WHERE id = ?',
      )
      .get(aliasId);
    if (!existing) {
      throw new Error(`Alias "${aliasId}" not found.`);
    }

    const nextCanonical =
      update.canonicalModelId !== undefined
        ? update.canonicalModelId
        : existing.canonical_model_id;

    if (update.reviewStatus === 'approved' && !nextCanonical) {
      throw new Error('canonicalModelId is required when approving an alias.');
    }

    this.db
      .prepare(
        `UPDATE model_aliases
         SET canonical_model_id = ?,
             review_status = ?,
             match_method = ?,
             notes = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextCanonical,
        update.reviewStatus,
        update.matchMethod ?? 'manual',
        update.notes ?? null,
        nowIso(),
        aliasId,
      );
  }
}
