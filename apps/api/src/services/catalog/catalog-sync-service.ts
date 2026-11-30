import type { CapabilityStatus, SourceType } from '@hma/shared';
import type { AppConfig } from '../../config.js';
import {
  ensureDefaultModelSources,
  initializeModelRatingRow,
  recordAdminAudit,
  type ArenaDatabase,
} from '../../db/connection.js';
import { createUlid, nowIso } from '../../utils/id.js';
import { ModelAliasRegistry } from './alias-registry.js';
import { CapabilityChecker } from './capability-checker.js';
import { KaggleLeaderboardAdapter } from './kaggle-adapter.js';
import { ApiCatalogAdapter, isRandomRouterModelId, isTextCapableModel } from './openrouter-adapter.js';
import type { ModelSourceAdapter, SourceModelObservation, StoredModelSource } from './types.js';

export interface EligibilityComponents {
  apiCatalogModelExists: boolean;
  kaggleCandidateExists: boolean;
  aliasMappingApproved: boolean;
  codeGenerationCapability: CapabilityStatus;
  manuallyExcluded: boolean;
}

export function evaluateEligibility(components: EligibilityComponents): boolean {
  return (
    components.apiCatalogModelExists &&
    components.kaggleCandidateExists &&
    components.aliasMappingApproved &&
    components.codeGenerationCapability === 'passed' &&
    !components.manuallyExcluded
  );
}

export interface SyncRunSummary {
  syncRunId: string;
  sourceId: string;
  sourceName: string;
  status: 'succeeded' | 'stale_fallback';
  recordCount: number;
  error: string | null;
}

export interface ModelSyncResult {
  runs: SyncRunSummary[];
  eligibleCount: number;
  catalogCount: number;
  pendingAliasCount: number;
}

export class CatalogSyncService {
  private readonly adapters: Map<SourceType, ModelSourceAdapter>;

  constructor(
    private readonly db: ArenaDatabase,
    private readonly config: AppConfig,
    adapters?: Partial<Record<SourceType, ModelSourceAdapter>>,
  ) {
    this.adapters = new Map<SourceType, ModelSourceAdapter>([
      [
        'openrouter_catalog',
        adapters?.openrouter_catalog ??
          new ApiCatalogAdapter({ defaultBaseUrl: config.openrouterBaseUrl }),
      ],
      [
        'kaggle_benchmark',
        adapters?.kaggle_benchmark ?? new KaggleLeaderboardAdapter({ apiToken: config.kaggleApiToken }),
      ],
    ]);
    if (adapters?.manual_import) {
      this.adapters.set('manual_import', adapters.manual_import);
    }
  }

  /**
   * Runs enabled model source adapters, stores immutable snapshots (preserving last
   * successful snapshots with stale flag on failure), resolves aliases, and recomputes
   * intersection eligibility + historical eligibility snapshots.
   */
  async syncAllSources(options: {
    sourceIds?: string[];
    runCapabilityProbes?: boolean;
    capabilityChecker?: CapabilityChecker;
  } = {}): Promise<ModelSyncResult> {
    ensureDefaultModelSources(this.db, this.config);

    const sources = this.db
      .prepare<
        [],
        {
          id: string;
          source_type: SourceType;
          name: string;
          config_json: string;
          enabled: number;
        }
      >('SELECT id, source_type, name, config_json, enabled FROM model_sources WHERE enabled = 1')
      .all()
      .filter((s) => !options.sourceIds || options.sourceIds.includes(s.id))
      .map(
        (s): StoredModelSource => ({
          id: s.id,
          sourceType: s.source_type,
          name: s.name,
          config: JSON.parse(s.config_json) as Record<string, unknown>,
          enabled: s.enabled === 1,
        }),
      );

    // Order API catalog sources first so canonical IDs exist before Kaggle alias resolution
    sources.sort((a, b) => {
      if (a.sourceType === 'openrouter_catalog' && b.sourceType !== 'openrouter_catalog') return -1;
      if (a.sourceType !== 'openrouter_catalog' && b.sourceType === 'openrouter_catalog') return 1;
      return a.name.localeCompare(b.name);
    });

    const runs: SyncRunSummary[] = [];

    for (const source of sources) {
      const adapter = this.adapters.get(source.sourceType);
      if (!adapter) continue;

      const syncRunId = createUlid();
      const startedAt = nowIso();
      this.db
        .prepare(
          `INSERT INTO model_sync_runs (id, source_id, started_at, status, record_count)
           VALUES (?, ?, ?, 'running', 0)`,
        )
        .run(syncRunId, source.id, startedAt);

      try {
        const fetched = await adapter.fetchSnapshot(source);
        const completedAt = nowIso();

        const persistTx = this.db.transaction(() => {
          const insertSnap = this.db.prepare(
            `INSERT INTO source_model_snapshots (
              id, sync_run_id, source_id, external_model_id, display_name, raw_json, observed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          );
          for (const obs of fetched.observations) {
            insertSnap.run(
              createUlid(),
              syncRunId,
              source.id,
              obs.externalModelId,
              obs.displayName,
              JSON.stringify(obs.raw),
              completedAt,
            );
          }

          this.db
            .prepare(
              `UPDATE model_sync_runs
               SET completed_at = ?, status = 'succeeded', snapshot_hash = ?,
                   raw_title = ?, source_url = ?, record_count = ?, error_summary = NULL
               WHERE id = ?`,
            )
            .run(
              completedAt,
              fetched.snapshotHash,
              fetched.rawTitle,
              fetched.sourceUrl,
              fetched.observations.length,
              syncRunId,
            );

          this.db
            .prepare(
              `UPDATE model_sources
               SET last_sync_at = ?, last_success_at = ?, is_stale = 0, last_error = NULL, updated_at = ?
               WHERE id = ?`,
            )
            .run(completedAt, completedAt, completedAt, source.id);
        });
        persistTx();

        runs.push({
          syncRunId,
          sourceId: source.id,
          sourceName: source.name,
          status: 'succeeded',
          recordCount: fetched.observations.length,
          error: null,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Source fetch failed';
        const completedAt = nowIso();

        const failTx = this.db.transaction(() => {
          this.db
            .prepare(
              `UPDATE model_sync_runs
               SET completed_at = ?, status = 'stale_fallback', error_summary = ?
               WHERE id = ?`,
            )
            .run(completedAt, msg, syncRunId);

          // Keep previous successful snapshots intact and mark source stale (§3.1)
          this.db
            .prepare(
              `UPDATE model_sources
               SET last_sync_at = ?, is_stale = 1, last_error = ?, updated_at = ?
               WHERE id = ?`,
            )
            .run(completedAt, msg, completedAt, source.id);
        });
        failTx();

        runs.push({
          syncRunId,
          sourceId: source.id,
          sourceName: source.name,
          status: 'stale_fallback',
          recordCount: 0,
          error: msg,
        });
      }
    }

    const latestRunId = runs[runs.length - 1]?.syncRunId ?? null;
    let summary = this.recomputeEligibilityFromLatestSnapshots(latestRunId);

    if (options.runCapabilityProbes && options.capabilityChecker) {
      const candidatesForProbe = this.db
        .prepare<[], { canonical_model_id: string }>(
          `SELECT mc.canonical_model_id
           FROM model_catalog mc
           WHERE mc.is_manually_excluded = 0
             AND mc.capability_status IN ('unchecked', 'temporarily_unavailable')
             AND mc.api_model_id IS NOT NULL`,
        )
        .all();

      for (const item of candidatesForProbe) {
        await options.capabilityChecker.checkModelCapability(item.canonical_model_id);
      }
      summary = this.recomputeEligibilityFromLatestSnapshots(latestRunId);
    }

    recordAdminAudit(this.db, 'model_sync', 'model_sources', null, {
      runs: runs.map((r) => ({ sourceId: r.sourceId, status: r.status, count: r.recordCount })),
    });

    return {
      ...summary,
      runs,
    };
  }

  /**
   * Imports a manual/offline Kaggle candidate payload into source_model_snapshots and recomputes eligibility.
   */
  importKaggleSnapshot(
    sourceId: string,
    observations: SourceModelObservation[],
    rawTitle = 'Manual Kaggle Import',
    snapshotHash = 'manual',
  ): ModelSyncResult {
    const now = nowIso();
    const syncRunId = createUlid();

    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO model_sync_runs (
            id, source_id, started_at, completed_at, status, snapshot_hash, raw_title, record_count
          ) VALUES (?, ?, ?, ?, 'succeeded', ?, ?, ?)`,
        )
        .run(syncRunId, sourceId, now, now, snapshotHash, rawTitle, observations.length);

      const insertSnap = this.db.prepare(
        `INSERT INTO source_model_snapshots (
          id, sync_run_id, source_id, external_model_id, display_name, raw_json, observed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const obs of observations) {
        insertSnap.run(
          createUlid(),
          syncRunId,
          sourceId,
          obs.externalModelId,
          obs.displayName,
          JSON.stringify(obs.raw),
          now,
        );
      }

      this.db
        .prepare(
          `UPDATE model_sources
           SET last_sync_at = ?, last_success_at = ?, is_stale = 0, last_error = NULL, updated_at = ?
           WHERE id = ?`,
        )
        .run(now, now, now, sourceId);
    });
    tx();

    recordAdminAudit(this.db, 'kaggle_snapshot_import', 'model_sources', sourceId, {
      syncRunId,
      recordCount: observations.length,
    });

    return this.recomputeEligibilityFromLatestSnapshots(syncRunId);
  }

  /**
   * Recomputes alias resolutions, catalog entries, and intersection eligibility using
   * the latest successful snapshot per enabled source (preserving stale snapshots on failure).
   */
  recomputeEligibilityFromLatestSnapshots(syncRunId: string | null = null): ModelSyncResult {
    const registry = new ModelAliasRegistry(this.db);

    const tx = this.db.transaction((): ModelSyncResult => {
      const enabledSources = this.db
        .prepare<[], { id: string; source_type: SourceType; name: string }>(
          'SELECT id, source_type, name FROM model_sources WHERE enabled = 1',
        )
        .all();

      const latestSnapshotsBySource = new Map<
        string,
        {
          sourceType: SourceType;
          rows: Array<{ external_model_id: string; display_name: string; raw_json: string }>;
        }
      >();

      for (const src of enabledSources) {
        const lastSuccessRun = this.db
          .prepare<[string], { id: string }>(
            `SELECT id FROM model_sync_runs
             WHERE source_id = ? AND status = 'succeeded'
             ORDER BY started_at DESC, id DESC LIMIT 1`,
          )
          .get(src.id);

        if (!lastSuccessRun) continue;
        const rows = this.db
          .prepare<[string], { external_model_id: string; display_name: string; raw_json: string }>(
            `SELECT external_model_id, display_name, raw_json
             FROM source_model_snapshots
             WHERE sync_run_id = ?`,
          )
          .all(lastSuccessRun.id);

        latestSnapshotsBySource.set(src.id, { sourceType: src.source_type, rows });
      }

      // Collect API catalog entries first
      const apiModels = new Map<
        string,
        {
          externalId: string;
          displayName: string;
          provider: string;
          apiModelId: string;
          inputModalities: string[];
          outputModalities: string[];
          contextLength: number | null;
          pricing: Record<string, unknown> | null;
          isRouter: boolean;
          textCapable: boolean;
          rawJson: string;
        }
      >();

      for (const [sourceId, snap] of latestSnapshotsBySource.entries()) {
        if (snap.sourceType !== 'openrouter_catalog') continue;
        for (const row of snap.rows) {
          const raw = JSON.parse(row.raw_json) as Record<string, unknown>;
          const arch = (raw.architecture ?? {}) as {
            input_modalities?: string[];
            output_modalities?: string[];
            modality?: string;
          };
          const endpoints = Array.isArray(raw.endpoints) ? (raw.endpoints as string[]) : undefined;
          const isRouter = isRandomRouterModelId(row.external_model_id, row.display_name);
          const textCapable = isTextCapableModel({
            outputModalities: arch.output_modalities,
            modality: arch.modality,
            endpoints,
          });
          const resolved = registry.resolveAndRecord({
            sourceId,
            sourceType: snap.sourceType,
            externalModelId: row.external_model_id,
            displayName: row.display_name,
            knownCanonicalIds: new Set(apiModels.keys()),
          });
          const canonicalId = resolved.canonicalModelId ?? row.external_model_id;
          if (resolved.reviewStatus === 'rejected') continue;

          apiModels.set(canonicalId, {
            externalId: row.external_model_id,
            displayName: row.display_name,
            provider: 'openrouter',
            apiModelId: row.external_model_id,
            inputModalities: arch.input_modalities ?? ['text'],
            outputModalities: arch.output_modalities ?? ['text'],
            contextLength: typeof raw.context_length === 'number' ? raw.context_length : null,
            pricing:
              typeof raw.pricing === 'object' && raw.pricing !== null
                ? (raw.pricing as Record<string, unknown>)
                : null,
            isRouter,
            textCapable,
            rawJson: row.raw_json,
          });
        }
      }

      // Include any previously known approved canonical IDs from model_catalog
      const knownCanonicalIds = new Set<string>(apiModels.keys());
      const existingCatalogRows = this.db
        .prepare<
          [],
          {
            canonical_model_id: string;
            display_name: string;
            provider: string;
            api_model_id: string | null;
            entrant_config_id: string | null;
            capability_status: CapabilityStatus;
            capability_error: string | null;
            is_manually_excluded: number;
            is_eligible: number;
            retired_at: string | null;
            first_eligible_at: string | null;
          }
        >(
          `SELECT canonical_model_id, display_name, provider, api_model_id, entrant_config_id,
                  capability_status, capability_error, is_manually_excluded, is_eligible,
                  retired_at, first_eligible_at
           FROM model_catalog`,
        )
        .all();

      for (const c of existingCatalogRows) {
        knownCanonicalIds.add(c.canonical_model_id);
      }

      // Resolve Kaggle candidate observations against known canonical IDs
      const approvedKaggleCanonicals = new Map<
        string,
        { entrantConfigId: string | null; displayName: string }
      >();

      for (const [sourceId, snap] of latestSnapshotsBySource.entries()) {
        if (snap.sourceType !== 'kaggle_benchmark') continue;
        for (const row of snap.rows) {
          const raw = JSON.parse(row.raw_json) as Record<string, unknown>;
          const entrantConfigId =
            typeof raw.normalizedConfigSlug === 'string' && raw.normalizedConfigSlug
              ? raw.normalizedConfigSlug
              : null;

          const resolved = registry.resolveAndRecord({
            sourceId,
            sourceType: snap.sourceType,
            externalModelId: row.external_model_id,
            displayName: row.display_name,
            knownCanonicalIds,
          });

          if (resolved.reviewStatus === 'approved' && resolved.canonicalModelId) {
            approvedKaggleCanonicals.set(resolved.canonicalModelId, {
              entrantConfigId,
              displayName: row.display_name,
            });
          }
        }
      }

      // Check approved manual aliases for API models too
      const approvedAliasCanonicals = new Set<string>(
        this.db
          .prepare<[], { canonical_model_id: string }>(
            `SELECT DISTINCT canonical_model_id
             FROM model_aliases
             WHERE review_status = 'approved' AND canonical_model_id IS NOT NULL`,
          )
          .all()
          .map((r) => r.canonical_model_id),
      );

      const now = nowIso();
      const allCanonicals = new Set<string>([
        ...apiModels.keys(),
        ...approvedKaggleCanonicals.keys(),
        ...existingCatalogRows.map((c) => c.canonical_model_id),
      ]);

      const existingMap = new Map(existingCatalogRows.map((c) => [c.canonical_model_id, c]));
      let eligibleCount = 0;

      for (const canonicalId of allCanonicals) {
        const apiEntry = apiModels.get(canonicalId);
        const kaggleEntry = approvedKaggleCanonicals.get(canonicalId);
        const prev = existingMap.get(canonicalId);

        const displayName = apiEntry?.displayName ?? kaggleEntry?.displayName ?? prev?.display_name ?? canonicalId;
        const provider = apiEntry?.provider ?? prev?.provider ?? 'openrouter';
        const apiModelId = apiEntry?.apiModelId ?? prev?.api_model_id ?? null;
        const entrantConfigId = kaggleEntry?.entrantConfigId ?? prev?.entrant_config_id ?? null;

        let capabilityStatus: CapabilityStatus = prev?.capability_status ?? 'unchecked';
        let capabilityError = prev?.capability_error ?? null;

        if (apiEntry && (apiEntry.isRouter || !apiEntry.textCapable)) {
          capabilityStatus = 'failed';
          capabilityError = apiEntry.isRouter
            ? 'Random router aliases are not eligible.'
            : 'Non-text output modality is unsuitable for HyperFrames code generation.';
        }

        const manuallyExcluded = prev?.is_manually_excluded === 1;
        const apiCatalogModelExists = Boolean(apiEntry && !apiEntry.isRouter && apiEntry.textCapable);
        const kaggleCandidateExists = Boolean(kaggleEntry);
        const aliasMappingApproved = approvedAliasCanonicals.has(canonicalId) || Boolean(apiEntry);

        const components: EligibilityComponents = {
          apiCatalogModelExists,
          kaggleCandidateExists,
          aliasMappingApproved,
          codeGenerationCapability: capabilityStatus,
          manuallyExcluded,
        };

        const isEligible = evaluateEligibility(components);
        if (isEligible) eligibleCount += 1;

        const firstEligibleAt = prev?.first_eligible_at ?? (isEligible ? now : null);
        // If previously eligible and now ineligible -> mark retired_at (preserving all historical videos/votes/Elo)
        let retiredAt = prev?.retired_at ?? null;
        if (!isEligible && prev?.is_eligible === 1) {
          retiredAt = now;
        } else if (isEligible) {
          retiredAt = null;
        }

        this.db
          .prepare(
            `INSERT INTO model_catalog (
              canonical_model_id, display_name, provider, api_model_id, entrant_config_id,
              input_modalities_json, output_modalities_json, context_length, pricing_json,
              capability_status, capability_error, is_manually_excluded, is_eligible,
              retired_at, first_eligible_at, raw_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(canonical_model_id) DO UPDATE SET
              display_name = excluded.display_name,
              provider = excluded.provider,
              api_model_id = excluded.api_model_id,
              entrant_config_id = COALESCE(excluded.entrant_config_id, model_catalog.entrant_config_id),
              input_modalities_json = excluded.input_modalities_json,
              output_modalities_json = excluded.output_modalities_json,
              context_length = excluded.context_length,
              pricing_json = excluded.pricing_json,
              capability_status = excluded.capability_status,
              capability_error = excluded.capability_error,
              is_eligible = excluded.is_eligible,
              retired_at = excluded.retired_at,
              first_eligible_at = COALESCE(model_catalog.first_eligible_at, excluded.first_eligible_at),
              raw_json = excluded.raw_json,
              updated_at = excluded.updated_at`,
          )
          .run(
            canonicalId,
            displayName,
            provider,
            apiModelId,
            entrantConfigId,
            JSON.stringify(apiEntry?.inputModalities ?? ['text']),
            JSON.stringify(apiEntry?.outputModalities ?? ['text']),
            apiEntry?.contextLength ?? null,
            apiEntry?.pricing ? JSON.stringify(apiEntry.pricing) : null,
            capabilityStatus,
            capabilityError,
            manuallyExcluded ? 1 : 0,
            isEligible ? 1 : 0,
            retiredAt,
            firstEligibleAt,
            apiEntry?.rawJson ?? '{}',
            now,
            now,
          );

        this.db
          .prepare(
            `INSERT INTO model_eligibility_snapshots (
              id, sync_run_id, canonical_model_id, is_eligible, reason_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(createUlid(), syncRunId, canonicalId, isEligible ? 1 : 0, JSON.stringify(components), now);

        // Keep official `models` + `model_ratings` + `model_exposure_stats` synced without deleting retired history!
        if (isEligible) {
          this.ensureModelEntrantRow({
            canonicalModelId: canonicalId,
            displayName,
            provider,
            apiModelId: apiModelId ?? canonicalId,
            entrantConfigId,
          });
        } else if (retiredAt) {
          this.db
            .prepare(
              `UPDATE models
               SET retired_at = COALESCE(retired_at, ?)
               WHERE canonical_model_id = ? AND is_demo = 0`,
            )
            .run(retiredAt, canonicalId);
        }
      }

      const pendingAliasCount = this.db
        .prepare<[], { cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM model_aliases WHERE review_status = 'pending'`,
        )
        .get()!.cnt;

      return {
        runs: [],
        eligibleCount,
        catalogCount: allCanonicals.size,
        pendingAliasCount,
      };
    });

    return tx();
  }

  ensureModelEntrantRow(params: {
    canonicalModelId: string;
    displayName: string;
    provider: string;
    apiModelId: string;
    entrantConfigId: string | null;
  }): string {
    const existing = this.db
      .prepare<[string], { id: string }>(
        'SELECT id FROM models WHERE canonical_model_id = ? AND is_demo = 0 LIMIT 1',
      )
      .get(params.canonicalModelId);

    const now = nowIso();
    let modelId: string;

    if (existing) {
      modelId = existing.id;
      this.db
        .prepare(
          `UPDATE models
           SET display_name = ?, retired_at = NULL, is_active = 1,
               entrant_config_id = COALESCE(?, entrant_config_id)
           WHERE id = ?`,
        )
        .run(params.displayName, params.entrantConfigId, modelId);
    } else {
      modelId = createUlid();
      this.db
        .prepare(
          `INSERT INTO models (
            id, provider, provider_model_id, display_name, model_version,
            canonical_model_id, entrant_config_id, is_active, is_demo, created_at
          ) VALUES (?, ?, ?, ?, NULL, ?, ?, 1, 0, ?)`,
        )
        .run(
          modelId,
          params.provider,
          params.apiModelId,
          params.displayName,
          params.canonicalModelId,
          params.entrantConfigId,
          now,
        );
      initializeModelRatingRow(this.db, modelId, this.config.eloInitialRating, false);
    }

    this.db
      .prepare(
        `INSERT OR IGNORE INTO model_exposure_stats (
          canonical_model_id, assigned_battles, completed_battles, skipped_battles,
          abandoned_battles, recent_completed_battles, ready_video_count, pending_job_count,
          last_battle_at, updated_at
        ) VALUES (?, 0, 0, 0, 0, 0, 0, 0, NULL, ?)`,
      )
      .run(params.canonicalModelId, now);

    return modelId;
  }
}
