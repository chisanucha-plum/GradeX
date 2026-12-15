import type { CommentItem, ScoringBase } from './types';

/** Input parameters for deterministic hybrid score calculation. */
export interface ScoreCalculationInput {
  maxScore: number;
  scoringBase: ScoringBase;
  selectedComments: CommentItem[];
  manualScoreOverride: number | null;
  extraDeduction?: number;
}

/** Result of hybrid score calculation including provenance. */
export interface ScoreCalculationResult {
  score: number;
  source: 'manual' | 'set' | 'calculated';
  appliedCommentId?: string;
}

/** Rounds a score to at most 2 decimal places, normalizing -0 to 0. */
export function roundScore(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

/** Clamps a score into [0, Math.max(0, maxScore)] and rounds to 2 decimal places. */
export function clampScore(value: number, maxScore: number): number {
  const safeMax = Number.isFinite(maxScore) ? Math.max(0, maxScore) : 0;
  if (Number.isNaN(value)) {
    return 0;
  }
  const clamped = Math.min(safeMax, Math.max(0, value));
  return roundScore(clamped);
}

/**
 * Calculates the final score using strict precedence:
 * 1. Valid finite manualScoreOverride
 * 2. Most recently selected 'set' comment
 * 3. Base ('max' or 'zero') adjusted by 'add' and 'deduct' comments
 */
export function calculateHybridScore(input: ScoreCalculationInput): ScoreCalculationResult {
  const { maxScore, scoringBase, selectedComments, manualScoreOverride, extraDeduction } = input;

  if (
    manualScoreOverride !== null &&
    !Number.isNaN(manualScoreOverride) &&
    Number.isFinite(manualScoreOverride)
  ) {
    return {
      score: clampScore(manualScoreOverride, maxScore),
      source: 'manual',
    };
  }

  for (let i = selectedComments.length - 1; i >= 0; i -= 1) {
    const comment = selectedComments[i];
    if (comment.scoreMode === 'set') {
      return {
        score: clampScore(comment.scoreValue, maxScore),
        source: 'set',
        appliedCommentId: comment.id,
      };
    }
  }

  const safeMax = Number.isFinite(maxScore) ? Math.max(0, maxScore) : 0;
  let total = scoringBase === 'max' ? safeMax : 0;

  for (const comment of selectedComments) {
    const delta = Number.isFinite(comment.scoreValue) ? comment.scoreValue : 0;
    if (comment.scoreMode === 'add') {
      total += delta;
    } else if (comment.scoreMode === 'deduct') {
      total -= delta;
    }
  }

  if (typeof extraDeduction === 'number' && Number.isFinite(extraDeduction) && extraDeduction > 0) {
    total -= extraDeduction;
  }

  return {
    score: clampScore(total, safeMax),
    source: 'calculated',
  };
}

/**
 * Parses a raw score input string into a non-negative rounded number,
 * or null when empty, incomplete ('-'), or non-numeric/non-finite.
 */
export function parseScoreInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === '-' || trimmed === '+') {
    return null;
  }

  const parsed = Number(trimmed);
  if (Number.isNaN(parsed) || !Number.isFinite(parsed)) {
    return null;
  }

  return parsed < 0 ? 0 : roundScore(parsed);
}
