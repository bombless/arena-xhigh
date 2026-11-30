import { describe, expect, it } from 'vitest';
import {
  computeModelSamplingWeight,
  computePairSamplingFactors,
  makeCanonicalPairKey,
  selectBattlePair,
  type SamplingModelCandidate,
} from '@hma/shared';

function makeCandidate(
  canonicalModelId: string,
  opts: { elo?: number; completedBattles?: number; videoCount?: number } = {},
): SamplingModelCandidate {
  const videoCount = opts.videoCount ?? 2;
  return {
    canonicalModelId,
    modelId: `m_${canonicalModelId}`,
    elo: opts.elo ?? 1000,
    completedBattles: opts.completedBattles ?? 0,
    assignedBattles: opts.completedBattles ?? 0,
    isNewcomer: (opts.completedBattles ?? 0) < 5,
    videos: Array.from({ length: videoCount }, (_, idx) => ({
      videoId: `${canonicalModelId}_v${idx}`,
      poolId: `vp_${canonicalModelId}_v${idx}`,
      videoPath: `${canonicalModelId}_v${idx}.mp4`,
      durationMs: 15000,
      width: 1920,
      height: 1080,
      fps: 30,
      completedBattleUses: 0,
      assignedBattleUses: 0,
    })),
  };
}

describe('Dynamic pool weighted sampling & simulation', () => {
  it('gives higher early weight to under-exposed/newcomer models and decreases weight without hitting zero after target', () => {
    const lowExposure = computeModelSamplingWeight(0, true, 5);
    const partialExposure = computeModelSamplingWeight(3, true, 5);
    const atTarget = computeModelSamplingWeight(5, false, 5);
    const highExposure = computeModelSamplingWeight(100, false, 5);

    expect(lowExposure.totalWeight).toBeGreaterThan(partialExposure.totalWeight);
    expect(partialExposure.totalWeight).toBeGreaterThan(atTarget.totalWeight);
    expect(atTarget.totalWeight).toBeGreaterThan(highExposure.totalWeight);
    expect(highExposure.totalWeight).toBeGreaterThan(1.0);
  });

  it('penalizes repeated model pairs monotonically', () => {
    const fresh = computePairSamplingFactors(1000, 1000, 0);
    const seenOnce = computePairSamplingFactors(1000, 1000, 1);
    const seenTen = computePairSamplingFactors(1000, 1000, 10);

    expect(fresh.pairWeight).toBe(1);
    expect(seenOnce.pairWeight).toBeLessThan(fresh.pairWeight);
    expect(seenTen.pairWeight).toBeLessThan(seenOnce.pairWeight);
    expect(fresh.eloExploration).toBeLessThanOrEqual(1.5);
  });

  it('is strictly reproducible when given the same PRNG seed', () => {
    const candidates = [
      makeCandidate('model-a', { elo: 1020, completedBattles: 2 }),
      makeCandidate('model-b', { elo: 1000, completedBattles: 4 }),
      makeCandidate('model-c', { elo: 980, completedBattles: 1 }),
    ];

    const p1 = selectBattlePair(candidates, { prngSeed: 424242 });
    const p2 = selectBattlePair(candidates, { prngSeed: 424242 });

    expect(p1.modelA.canonicalModelId).toBe(p2.modelA.canonicalModelId);
    expect(p1.modelB.canonicalModelId).toBe(p2.modelB.canonicalModelId);
    expect(p1.videoA.videoId).toBe(p2.videoA.videoId);
    expect(p1.videoB.videoId).toBe(p2.videoB.videoId);
    expect(p1.swapped).toBe(p2.swapped);
  });

  it('gives a newly added low-exposure model strong early selection share over veteran models and balances A/B sides & video uses', () => {
    // 3 veteran models (30 battles each) + 1 newcomer (0 battles)
    const models = [
      makeCandidate('veteran-1', { completedBattles: 30, videoCount: 4 }),
      makeCandidate('veteran-2', { completedBattles: 30, videoCount: 4 }),
      makeCandidate('veteran-3', { completedBattles: 30, videoCount: 1 }),
      makeCandidate('newcomer-4', { completedBattles: 0, videoCount: 1 }),
    ];

    const pairCounts = new Map<string, number>();
    let newcomerEarlyHits = 0;
    let sideAOfNewcomer = 0;
    let sideBOfNewcomer = 0;

    // Simulate first 40 battles
    for (let step = 0; step < 40; step++) {
      const plan = selectBattlePair(models, {
        targetBattles: 5,
        prngSeed: 1000 + step * 7919,
        pairCompletedCounts: pairCounts,
      });

      expect(plan.modelA.canonicalModelId).not.toBe(plan.modelB.canonicalModelId);

      plan.modelA.completedBattles += 1;
      plan.modelB.completedBattles += 1;
      plan.modelA.isNewcomer = plan.modelA.completedBattles < 5;
      plan.modelB.isNewcomer = plan.modelB.completedBattles < 5;
      plan.videoA.completedBattleUses += 1;
      plan.videoB.completedBattleUses += 1;

      const pairKey = makeCanonicalPairKey(
        plan.modelA.canonicalModelId,
        plan.modelB.canonicalModelId,
      );
      pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);

      if (step < 15) {
        if (
          plan.modelA.canonicalModelId === 'newcomer-4' ||
          plan.modelB.canonicalModelId === 'newcomer-4'
        ) {
          newcomerEarlyHits += 1;
        }
      }
      if (plan.modelA.canonicalModelId === 'newcomer-4') sideAOfNewcomer += 1;
      if (plan.modelB.canonicalModelId === 'newcomer-4') sideBOfNewcomer += 1;
    }

    // Even with 1 video vs 4 videos, newcomer should get frequent early draws (>= 7 of first 15)
    expect(newcomerEarlyHits).toBeGreaterThanOrEqual(7);
    expect(models[3]!.completedBattles).toBeGreaterThanOrEqual(10);

    // Within veteran-1 (4 videos), video uses stay tightly balanced (max - min <= 1)
    const v1Uses = models[0]!.videos.map((v) => v.completedBattleUses);
    expect(Math.max(...v1Uses) - Math.min(...v1Uses)).toBeLessThanOrEqual(1);

    // A/B side assignments should appear on both sides across 400 independent trials
    let countSideA = 0;
    let countSideB = 0;
    const balancedModels = [makeCandidate('alpha'), makeCandidate('beta')];
    for (let i = 0; i < 400; i++) {
      const p = selectBattlePair(balancedModels, { prngSeed: 90000 + i * 13 });
      if (p.modelA.canonicalModelId === 'alpha') countSideA += 1;
      else countSideB += 1;
    }
    expect(countSideA).toBeGreaterThan(150);
    expect(countSideB).toBeGreaterThan(150);
    expect(sideAOfNewcomer + sideBOfNewcomer).toBe(models[3]!.completedBattles);
  });
});
