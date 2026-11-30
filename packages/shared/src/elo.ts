import { DEFAULT_ELO_INITIAL_RATING, DEFAULT_ELO_K_FACTOR, type VoteChoice } from './constants.js';

export interface EloUpdateResult {
  changed: boolean;
  scoreA: number | null;
  scoreB: number | null;
  expectedA: number;
  expectedB: number;
  ratingBeforeA: number;
  ratingBeforeB: number;
  ratingAfterA: number;
  ratingAfterB: number;
  deltaA: number;
  deltaB: number;
}

/**
 * Standard Elo expected score for player A against player B.
 */
export function calculateExpectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

/**
 * Computes Elo rating deltas for a single vote outcome.
 * Note: `BOTH_BAD` never updates Elo ratings (`changed = false`, deltas = 0).
 */
export function calculateEloUpdate(
  ratingA: number,
  ratingB: number,
  choice: VoteChoice,
  kFactor: number = DEFAULT_ELO_K_FACTOR,
): EloUpdateResult {
  const expectedA = calculateExpectedScore(ratingA, ratingB);
  const expectedB = 1 - expectedA;

  if (choice === 'BOTH_BAD') {
    return {
      changed: false,
      scoreA: null,
      scoreB: null,
      expectedA,
      expectedB,
      ratingBeforeA: ratingA,
      ratingBeforeB: ratingB,
      ratingAfterA: ratingA,
      ratingAfterB: ratingB,
      deltaA: 0,
      deltaB: 0,
    };
  }

  let scoreA: number;
  let scoreB: number;
  if (choice === 'A_WIN') {
    scoreA = 1;
    scoreB = 0;
  } else if (choice === 'B_WIN') {
    scoreA = 0;
    scoreB = 1;
  } else {
    // TIE
    scoreA = 0.5;
    scoreB = 0.5;
  }

  const deltaA = kFactor * (scoreA - expectedA);
  const deltaB = kFactor * (scoreB - expectedB);

  return {
    changed: true,
    scoreA,
    scoreB,
    expectedA,
    expectedB,
    ratingBeforeA: ratingA,
    ratingBeforeB: ratingB,
    ratingAfterA: ratingA + deltaA,
    ratingAfterB: ratingB + deltaB,
    deltaA,
    deltaB,
  };
}

/**
 * Win rate excluding ties and both-bad outcomes: wins / (wins + losses).
 * Returns null when there are no decisive wins or losses.
 */
export function computeWinRate(wins: number, losses: number): number | null {
  const totalDecisive = wins + losses;
  if (totalDecisive <= 0) {
    return null;
  }
  return wins / totalDecisive;
}

/**
 * Score rate including half-point credit for ties: (wins + 0.5 * ties) / (wins + losses + ties).
 * Excludes BOTH_BAD from denominator. Returns null when scoredMatches === 0.
 */
export function computeScoreRate(wins: number, losses: number, ties: number): number | null {
  const scoredMatches = wins + losses + ties;
  if (scoredMatches <= 0) {
    return null;
  }
  return (wins + 0.5 * ties) / scoredMatches;
}

export interface ReplayVoteInput {
  voteId: string;
  modelAId: string;
  modelBId: string;
  choice: VoteChoice;
  createdAt: string;
}

export interface ReplayModelRatingState {
  modelId: string;
  rating: number;
  wins: number;
  losses: number;
  ties: number;
  bothBadCount: number;
  scoredMatches: number;
  lastBattleAt: string | null;
}

export interface ReplayRatingEvent {
  voteId: string;
  modelId: string;
  ratingBefore: number;
  ratingAfter: number;
  delta: number;
  createdAt: string;
}

export interface ReplayResult {
  ratings: Map<string, ReplayModelRatingState>;
  events: ReplayRatingEvent[];
}

/**
 * Deterministically replays ordered votes into current model ratings and rating events.
 */
export function replayEloRatings(
  modelIds: readonly string[],
  orderedVotes: readonly ReplayVoteInput[],
  initialRating: number = DEFAULT_ELO_INITIAL_RATING,
  kFactor: number = DEFAULT_ELO_K_FACTOR,
): ReplayResult {
  const ratings = new Map<string, ReplayModelRatingState>();
  const ensureModel = (modelId: string): ReplayModelRatingState => {
    let state = ratings.get(modelId);
    if (!state) {
      state = {
        modelId,
        rating: initialRating,
        wins: 0,
        losses: 0,
        ties: 0,
        bothBadCount: 0,
        scoredMatches: 0,
        lastBattleAt: null,
      };
      ratings.set(modelId, state);
    }
    return state;
  };

  for (const modelId of modelIds) {
    ensureModel(modelId);
  }

  const events: ReplayRatingEvent[] = [];

  for (const vote of orderedVotes) {
    const stateA = ensureModel(vote.modelAId);
    const stateB = ensureModel(vote.modelBId);

    stateA.lastBattleAt = vote.createdAt;
    stateB.lastBattleAt = vote.createdAt;

    if (vote.choice === 'BOTH_BAD') {
      stateA.bothBadCount += 1;
      stateB.bothBadCount += 1;
      continue;
    }

    const update = calculateEloUpdate(stateA.rating, stateB.rating, vote.choice, kFactor);

    stateA.rating = update.ratingAfterA;
    stateB.rating = update.ratingAfterB;
    stateA.scoredMatches += 1;
    stateB.scoredMatches += 1;

    if (vote.choice === 'A_WIN') {
      stateA.wins += 1;
      stateB.losses += 1;
    } else if (vote.choice === 'B_WIN') {
      stateA.losses += 1;
      stateB.wins += 1;
    } else {
      stateA.ties += 1;
      stateB.ties += 1;
    }

    events.push(
      {
        voteId: vote.voteId,
        modelId: vote.modelAId,
        ratingBefore: update.ratingBeforeA,
        ratingAfter: update.ratingAfterA,
        delta: update.deltaA,
        createdAt: vote.createdAt,
      },
      {
        voteId: vote.voteId,
        modelId: vote.modelBId,
        ratingBefore: update.ratingBeforeB,
        ratingAfter: update.ratingAfterB,
        delta: update.deltaB,
        createdAt: vote.createdAt,
      },
    );
  }

  return { ratings, events };
}
