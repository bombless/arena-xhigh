import { describe, expect, it } from 'vitest';
import {
  calculateEloUpdate,
  calculateExpectedScore,
  computeScoreRate,
  computeWinRate,
  replayEloRatings,
} from '@hma/shared';

describe('Elo rating calculations', () => {
  it('computes expected scores symmetrically', () => {
    expect(calculateExpectedScore(1000, 1000)).toBeCloseTo(0.5, 6);

    const ea = calculateExpectedScore(1200, 1000);
    const eb = calculateExpectedScore(1000, 1200);
    expect(ea + eb).toBeCloseTo(1, 10);
    expect(ea).toBeGreaterThan(0.75);

    const e400 = calculateExpectedScore(1400, 1000);
    expect(e400).toBeCloseTo(10 / 11, 6);
  });

  it('updates ratings symmetrically on A_WIN and B_WIN', () => {
    const winA = calculateEloUpdate(1000, 1000, 'A_WIN', 32);
    expect(winA.changed).toBe(true);
    expect(winA.deltaA).toBeCloseTo(16, 6);
    expect(winA.deltaB).toBeCloseTo(-16, 6);
    expect(winA.ratingAfterA).toBeCloseTo(1016, 6);
    expect(winA.ratingAfterB).toBeCloseTo(984, 6);

    const winB = calculateEloUpdate(1000, 1000, 'B_WIN', 32);
    expect(winB.changed).toBe(true);
    expect(winB.deltaA).toBeCloseTo(-16, 6);
    expect(winB.deltaB).toBeCloseTo(16, 6);
  });

  it('treats TIE as 0.5 vs 0.5 and rewards underdog against higher-rated opponent', () => {
    const equalTie = calculateEloUpdate(1000, 1000, 'TIE', 32);
    expect(equalTie.changed).toBe(true);
    expect(equalTie.deltaA).toBeCloseTo(0, 6);
    expect(equalTie.deltaB).toBeCloseTo(0, 6);

    const upsetTie = calculateEloUpdate(1200, 1000, 'TIE', 32);
    expect(upsetTie.changed).toBe(true);
    expect(upsetTie.deltaA).toBeLessThan(0);
    expect(upsetTie.deltaB).toBeGreaterThan(0);
    expect(upsetTie.deltaA + upsetTie.deltaB).toBeCloseTo(0, 10);
  });

  it('never updates Elo ratings for BOTH_BAD', () => {
    const res = calculateEloUpdate(1120, 960, 'BOTH_BAD', 32);
    expect(res.changed).toBe(false);
    expect(res.scoreA).toBeNull();
    expect(res.scoreB).toBeNull();
    expect(res.deltaA).toBe(0);
    expect(res.deltaB).toBe(0);
    expect(res.ratingAfterA).toBe(1120);
    expect(res.ratingAfterB).toBe(960);
  });

  it('computes winRate (excluding ties) and scoreRate (including 0.5 ties) cleanly', () => {
    expect(computeWinRate(0, 0)).toBeNull();
    expect(computeWinRate(3, 1)).toBeCloseTo(0.75, 6);
    expect(computeScoreRate(0, 0, 0)).toBeNull();
    expect(computeScoreRate(3, 1, 2)).toBeCloseTo(4 / 6, 6);
  });

  it('replays historical votes deterministically and keeps BOTH_BAD out of rating_events', () => {
    const replay = replayEloRatings(
      ['m1', 'm2', 'm3'],
      [
        {
          voteId: 'v1',
          modelAId: 'm1',
          modelBId: 'm2',
          choice: 'A_WIN',
          createdAt: '2026-01-01T00:00:01.000Z',
        },
        {
          voteId: 'v2',
          modelAId: 'm1',
          modelBId: 'm2',
          choice: 'BOTH_BAD',
          createdAt: '2026-01-01T00:00:02.000Z',
        },
        {
          voteId: 'v3',
          modelAId: 'm2',
          modelBId: 'm3',
          choice: 'TIE',
          createdAt: '2026-01-01T00:00:03.000Z',
        },
      ],
      1000,
      32,
    );

    expect(replay.events).toHaveLength(4); // v1 (2 events) + v3 (2 events); v2 skipped
    const m1 = replay.ratings.get('m1')!;
    const m2 = replay.ratings.get('m2')!;
    const m3 = replay.ratings.get('m3')!;

    expect(m1.rating).toBeCloseTo(1016, 6);
    expect(m1.wins).toBe(1);
    expect(m1.bothBadCount).toBe(1);
    expect(m1.scoredMatches).toBe(1);

    expect(m2.losses).toBe(1);
    expect(m2.ties).toBe(1);
    expect(m2.bothBadCount).toBe(1);
    expect(m2.scoredMatches).toBe(2);
    expect(m2.rating).toBeGreaterThan(984);
    expect(m3.rating).toBeLessThan(1000);
  });
});
