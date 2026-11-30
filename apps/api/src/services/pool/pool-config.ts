import type { AppConfig } from '../../config.js';
import { getSystemSetting, setSystemSetting, type ArenaDatabase } from '../../db/connection.js';

export interface RuntimePoolConfig {
  initialPoolSize: number;
  targetPoolSize: number;
  softPoolCap: number;
  newVideosPerBattle: number;
  globalRenderConcurrency: number;
  perModelGenerationConcurrency: number;
  maxGenerationRetries: number;
  maxPendingJobs: number;
  minimumModelBattles: number;
  newcomerBonusBattles: number;
  eloExplorationScale: number;
  maxEloExplorationFactor: number;
  dailyJobLimit: number;
  dailyBudgetUsd: number;
  perModelCooldownMinutes: number;
  jobLeaseSeconds: number;
  generationPaused: boolean;
}

export function getRuntimePoolConfig(db: ArenaDatabase, config: AppConfig): RuntimePoolConfig {
  return {
    initialPoolSize: getSystemSetting(db, 'initial_pool_size', config.initialPoolSize),
    targetPoolSize: getSystemSetting(db, 'target_pool_size', config.targetPoolSize),
    softPoolCap: getSystemSetting(db, 'soft_pool_cap', config.softPoolCap),
    newVideosPerBattle: config.newVideosPerBattle,
    globalRenderConcurrency: config.globalRenderConcurrency,
    perModelGenerationConcurrency: config.perModelGenerationConcurrency,
    maxGenerationRetries: config.maxGenerationRetries,
    maxPendingJobs: config.maxPendingJobs,
    minimumModelBattles: config.minimumModelBattles,
    newcomerBonusBattles: config.newcomerBonusBattles,
    eloExplorationScale: config.eloExplorationScale,
    maxEloExplorationFactor: config.maxEloExplorationFactor,
    dailyJobLimit: getSystemSetting(db, 'daily_job_limit', config.dailyJobLimit),
    dailyBudgetUsd: getSystemSetting(db, 'daily_budget_usd', config.dailyBudgetUsd),
    perModelCooldownMinutes: config.perModelCooldownMinutes,
    jobLeaseSeconds: config.jobLeaseSeconds,
    generationPaused: getSystemSetting(db, 'generation_paused', config.generationPaused),
  };
}

export function updateRuntimePoolSettings(
  db: ArenaDatabase,
  patch: Partial<{
    generationPaused: boolean;
    dailyJobLimit: number;
    dailyBudgetUsd: number;
    initialPoolSize: number;
    targetPoolSize: number;
    softPoolCap: number;
  }>,
): void {
  const tx = db.transaction(() => {
    if (patch.generationPaused !== undefined) {
      setSystemSetting(db, 'generation_paused', patch.generationPaused);
    }
    if (patch.dailyJobLimit !== undefined) {
      setSystemSetting(db, 'daily_job_limit', patch.dailyJobLimit);
    }
    if (patch.dailyBudgetUsd !== undefined) {
      setSystemSetting(db, 'daily_budget_usd', patch.dailyBudgetUsd);
    }
    if (patch.initialPoolSize !== undefined) {
      setSystemSetting(db, 'initial_pool_size', patch.initialPoolSize);
    }
    if (patch.targetPoolSize !== undefined) {
      setSystemSetting(db, 'target_pool_size', patch.targetPoolSize);
    }
    if (patch.softPoolCap !== undefined) {
      setSystemSetting(db, 'soft_pool_cap', patch.softPoolCap);
    }
  });
  tx();
}
