import { DEFAULT_POOL_CONFIG, SAMPLING_POLICY_VERSION } from './constants.js';

export interface SamplingModelCandidate {
  canonicalModelId: string;
  modelId: string;
  elo: number;
  completedBattles: number;
  assignedBattles: number;
  isNewcomer: boolean;
  videos: SamplingVideoCandidate[];
}

export interface SamplingVideoCandidate {
  videoId: string;
  poolId: string;
  videoPath: string;
  durationMs: number;
  width: number;
  height: number;
  fps: number;
  completedBattleUses: number;
  assignedBattleUses: number;
}

export interface SamplingOptions {
  targetBattles?: number;
  newcomerBonusBattles?: number;
  eloScale?: number;
  maxEloExplorationFactor?: number;
  maxModelWeight?: number;
  prngSeed?: number;
  pairCompletedCounts?: ReadonlyMap<string, number>;
  voterSeenPairKeys?: ReadonlySet<string>;
}

export interface ModelWeightBreakdown {
  coverageWeight: number;
  newcomerWeight: number;
  uncertaintyWeight: number;
  totalWeight: number;
  reason: 'coverage' | 'newcomer' | 'uncertainty' | 'balanced';
}

export interface SelectedBattlePlan {
  policyVersion: string;
  prngSeed: number;
  modelA: SamplingModelCandidate;
  modelB: SamplingModelCandidate;
  videoA: SamplingVideoCandidate;
  videoB: SamplingVideoCandidate;
  swapped: boolean;
  modelAWeight: ModelWeightBreakdown;
  modelBWeight: ModelWeightBreakdown;
  pairWeight: number;
  eloExploration: number;
  pairRepeatCount: number;
  selectionReason: string;
}

/**
 * Deterministic 32-bit PRNG (Mulberry32) so sampling decisions are reproducible when seeded.
 */
export function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeCanonicalPairKey(id1: string, id2: string): string {
  return id1 < id2 ? `${id1}::${id2}` : `${id2}::${id1}`;
}

export function computeModelSamplingWeight(
  completedBattles: number,
  isNewcomer: boolean,
  targetBattles: number = DEFAULT_POOL_CONFIG.minimumModelBattles,
  maxWeight: number = 6,
): ModelWeightBreakdown {
  const safeTarget = Math.max(1, targetBattles);
  const safeCompleted = Math.max(0, completedBattles);
  const deficit = Math.max(0, safeTarget - safeCompleted);

  const coverageWeight = 1 + Math.min(deficit, safeTarget) / safeTarget;
  const newcomerWeight = isNewcomer ? 1.5 : 1;
  const uncertaintyWeight = 1 + 1 / Math.sqrt(1 + safeCompleted);
  const rawWeight = coverageWeight * newcomerWeight * uncertaintyWeight;
  const totalWeight = Math.min(maxWeight, Math.max(0.05, rawWeight));

  let reason: ModelWeightBreakdown['reason'] = 'balanced';
  if (isNewcomer) {
    reason = 'newcomer';
  } else if (deficit > 0) {
    reason = 'coverage';
  } else if (uncertaintyWeight > 1.25) {
    reason = 'uncertainty';
  }

  return {
    coverageWeight,
    newcomerWeight,
    uncertaintyWeight,
    totalWeight,
    reason,
  };
}

export function computePairSamplingFactors(
  eloA: number,
  eloB: number,
  pairCompletedBattles: number,
  eloScale: number = DEFAULT_POOL_CONFIG.eloExplorationScale,
  maxEloExplorationFactor: number = DEFAULT_POOL_CONFIG.maxEloExplorationFactor,
): { pairWeight: number; eloExploration: number } {
  const safeRepeat = Math.max(0, pairCompletedBattles);
  const safeScale = Math.max(1, eloScale);
  const pairWeight = Math.max(0.1, 1 / Math.sqrt(1 + safeRepeat));
  const rawEloExploration = 1 + Math.exp(-Math.abs(eloA - eloB) / safeScale);
  const eloExploration = Math.min(Math.max(1, maxEloExplorationFactor), rawEloExploration);
  return { pairWeight, eloExploration };
}

function pickWeightedIndex(weights: readonly number[], rand: () => number): number {
  const total = weights.reduce((acc, w) => acc + (Number.isFinite(w) && w > 0 ? w : 0), 0);
  if (total <= 0) {
    return Math.floor(rand() * weights.length);
  }
  let threshold = rand() * total;
  for (let i = 0; i < weights.length; i++) {
    const w = weights[i]!;
    if (w <= 0) continue;
    threshold -= w;
    if (threshold <= 0) {
      return i;
    }
  }
  return weights.length - 1;
}

export function pickLeastUsedVideo(
  videos: readonly SamplingVideoCandidate[],
  rand: () => number,
): SamplingVideoCandidate {
  if (videos.length === 0) {
    throw new Error('Cannot select a video from an empty candidate list.');
  }
  let minCompleted = Infinity;
  let minAssigned = Infinity;
  for (const v of videos) {
    if (
      v.completedBattleUses < minCompleted ||
      (v.completedBattleUses === minCompleted && v.assignedBattleUses < minAssigned)
    ) {
      minCompleted = v.completedBattleUses;
      minAssigned = v.assignedBattleUses;
    }
  }
  const tied = videos.filter(
    (v) => v.completedBattleUses === minCompleted && v.assignedBattleUses === minAssigned,
  );
  const idx = Math.min(tied.length - 1, Math.floor(rand() * tied.length));
  return tied[idx]!;
}

/**
 * Selects two distinct eligible models and one video per model using coverage,
 * newcomer, uncertainty, pair-dedup, and bounded Elo exploration factors.
 */
export function selectBattlePair(
  candidates: readonly SamplingModelCandidate[],
  options: SamplingOptions = {},
): SelectedBattlePlan {
  const eligible = candidates.filter((c) => c.videos.length > 0);
  if (eligible.length < 2) {
    throw new Error('At least two distinct models with ready videos are required.');
  }

  const prngSeed = options.prngSeed ?? ((Math.random() * 0xffffffff) >>> 0);
  const rand = createSeededRng(prngSeed);
  const targetBattles = options.targetBattles ?? DEFAULT_POOL_CONFIG.minimumModelBattles;
  const newcomerThreshold = options.newcomerBonusBattles ?? DEFAULT_POOL_CONFIG.newcomerBonusBattles;
  const eloScale = options.eloScale ?? DEFAULT_POOL_CONFIG.eloExplorationScale;
  const maxEloExploration =
    options.maxEloExplorationFactor ?? DEFAULT_POOL_CONFIG.maxEloExplorationFactor;
  const maxModelWeight = options.maxModelWeight ?? 6;
  const pairCounts = options.pairCompletedCounts ?? new Map<string, number>();
  const voterSeen = options.voterSeenPairKeys ?? new Set<string>();

  const breakdowns = new Map<string, ModelWeightBreakdown>();
  for (const m of eligible) {
    const newcomerFlag = m.isNewcomer || m.completedBattles < newcomerThreshold;
    breakdowns.set(
      m.canonicalModelId,
      computeModelSamplingWeight(m.completedBattles, newcomerFlag, targetBattles, maxModelWeight),
    );
  }

  const weightsA = eligible.map((m) => breakdowns.get(m.canonicalModelId)!.totalWeight);
  const idxA = pickWeightedIndex(weightsA, rand);
  const firstModel = eligible[idxA]!;
  const firstBreakdown = breakdowns.get(firstModel.canonicalModelId)!;

  const bPool = eligible.filter((m) => m.canonicalModelId !== firstModel.canonicalModelId);
  const bEvaluations = bPool.map((mB) => {
    const bBreakdown = breakdowns.get(mB.canonicalModelId)!;
    const pairKey = makeCanonicalPairKey(firstModel.canonicalModelId, mB.canonicalModelId);
    const pairRepeatCount = pairCounts.get(pairKey) ?? 0;
    const { pairWeight, eloExploration } = computePairSamplingFactors(
      firstModel.elo,
      mB.elo,
      pairRepeatCount,
      eloScale,
      maxEloExploration,
    );
    const seenDiscount = voterSeen.has(pairKey) ? 0.35 : 1;
    const combinedWeight = Math.max(
      0.01,
      bBreakdown.totalWeight * pairWeight * eloExploration * seenDiscount,
    );
    return {
      model: mB,
      breakdown: bBreakdown,
      pairRepeatCount,
      pairWeight,
      eloExploration,
      combinedWeight,
    };
  });

  const idxB = pickWeightedIndex(
    bEvaluations.map((e) => e.combinedWeight),
    rand,
  );
  const secondEval = bEvaluations[idxB]!;

  // Pick least-used ready video per selected model
  const firstVideo = pickLeastUsedVideo(firstModel.videos, rand);
  const secondVideo = pickLeastUsedVideo(secondEval.model.videos, rand);

  // Randomize left/right A/B display placement
  const swapped = rand() < 0.5;
  const modelA = swapped ? secondEval.model : firstModel;
  const modelB = swapped ? firstModel : secondEval.model;
  const videoA = swapped ? secondVideo : firstVideo;
  const videoB = swapped ? firstVideo : secondVideo;
  const modelAWeight = swapped ? secondEval.breakdown : firstBreakdown;
  const modelBWeight = swapped ? firstBreakdown : secondEval.breakdown;

  const reasons = new Set<string>([modelAWeight.reason, modelBWeight.reason]);
  if (secondEval.eloExploration > 1.25) {
    reasons.add('exploration');
  }

  return {
    policyVersion: SAMPLING_POLICY_VERSION,
    prngSeed,
    modelA,
    modelB,
    videoA,
    videoB,
    swapped,
    modelAWeight,
    modelBWeight,
    pairWeight: secondEval.pairWeight,
    eloExploration: secondEval.eloExploration,
    pairRepeatCount: secondEval.pairRepeatCount,
    selectionReason: [...reasons].join('+'),
  };
}
