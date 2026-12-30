import { describe, expect, it } from 'vitest';
import {
  calculateHybridScore,
  clampScore,
  parseScoreInput,
  roundScore,
} from '../scoring';
import type { CommentItem } from '../../models';

function makeComment(
  id: string,
  scoreMode: CommentItem['scoreMode'],
  scoreValue: number,
  text = id,
): CommentItem {
  return {
    id,
    text,
    scope: 'global',
    scoreMode,
    scoreValue,
    order: 0,
  };
}

describe('roundScore & clampScore', () => {
  it('rounds floating-point arithmetic artifacts to 2 decimal places', () => {
    expect(roundScore(10 - 0.1 - 0.2)).toBe(9.7);
    expect(roundScore(8.345)).toBe(8.35);
    expect(roundScore(-0.001)).toBe(0);
  });

  it('clamps scores into [0, Math.max(0, maxScore)]', () => {
    expect(clampScore(-3, 10)).toBe(0);
    expect(clampScore(12, 10)).toBe(10);
    expect(clampScore(9.700000000000001, 10)).toBe(9.7);
    expect(clampScore(5, -2)).toBe(0);
  });
});

describe('calculateHybridScore', () => {
  it('calculates deductions from max base', () => {
    const result = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [
        makeComment('c1', 'deduct', 2),
        makeComment('c2', 'deduct', 1),
      ],
      manualScoreOverride: null,
    });

    expect(result).toEqual({ score: 7, source: 'calculated' });
  });

  it('calculates additions from zero base', () => {
    const result = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'zero',
      selectedComments: [
        makeComment('c1', 'add', 5),
        makeComment('c2', 'add', 3),
      ],
      manualScoreOverride: null,
    });

    expect(result).toEqual({ score: 8, source: 'calculated' });
  });

  it('handles mixed add, deduct, and none from max base and clamps at maxScore', () => {
    const result = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [
        makeComment('c1', 'add', 2),
        makeComment('c2', 'deduct', 1.5),
        makeComment('c3', 'none', 99),
      ],
      manualScoreOverride: null,
    });

    expect(result).toEqual({ score: 10, source: 'calculated' });
  });

  it('handles stacked decimal deductions without floating-point drift (10 - 0.1 - 0.2 === 9.7)', () => {
    const result = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [
        makeComment('c1', 'deduct', 0.1),
        makeComment('c2', 'deduct', 0.2),
      ],
      manualScoreOverride: null,
    });

    expect(result).toEqual({ score: 9.7, source: 'calculated' });
  });

  it('gives set comments precedence over add/deduct and uses the most recently selected set comment clamped to [0, maxScore]', () => {
    const result = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [
        makeComment('c1', 'deduct', 2),
        makeComment('c2', 'set', 0),
        makeComment('c3', 'add', 5),
        makeComment('c4', 'set', 14),
      ],
      manualScoreOverride: null,
    });

    expect(result).toEqual({
      score: 10,
      source: 'set',
      appliedCommentId: 'c4',
    });

    const singleSet = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [
        makeComment('c1', 'deduct', 2),
        makeComment('c2', 'set', 0),
        makeComment('c3', 'add', 4),
      ],
      manualScoreOverride: null,
    });

    expect(singleSet).toEqual({
      score: 0,
      source: 'set',
      appliedCommentId: 'c2',
    });
  });

  it('gives manualScoreOverride top precedence over set and calculated', () => {
    const result = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [
        makeComment('c1', 'set', 0),
        makeComment('c2', 'deduct', 3),
      ],
      manualScoreOverride: 8.5,
    });

    expect(result).toEqual({ score: 8.5, source: 'manual' });
  });

  it('ignores NaN and non-finite manualScoreOverride values and falls through cleanly', () => {
    const nanResult = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [makeComment('c1', 'deduct', 2)],
      manualScoreOverride: Number.NaN,
    });
    expect(nanResult).toEqual({ score: 8, source: 'calculated' });

    const infResult = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [makeComment('c1', 'set', 4)],
      manualScoreOverride: Number.POSITIVE_INFINITY,
    });
    expect(infResult).toEqual({
      score: 4,
      source: 'set',
      appliedCommentId: 'c1',
    });
  });

  it('clamps calculated scores below 0 to 0 and above maxScore to maxScore', () => {
    const belowZero = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [makeComment('c1', 'deduct', 15)],
      manualScoreOverride: null,
    });
    expect(belowZero).toEqual({ score: 0, source: 'calculated' });

    const aboveMax = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'zero',
      selectedComments: [makeComment('c1', 'add', 12)],
      manualScoreOverride: null,
    });
    expect(aboveMax).toEqual({ score: 10, source: 'calculated' });
  });
});

describe('parseScoreInput', () => {
  it('returns null for empty, dash, non-numeric, or non-finite input', () => {
    expect(parseScoreInput('')).toBeNull();
    expect(parseScoreInput('   ')).toBeNull();
    expect(parseScoreInput('-')).toBeNull();
    expect(parseScoreInput('abc')).toBeNull();
    expect(parseScoreInput('8.5abc')).toBeNull();
    expect(parseScoreInput('NaN')).toBeNull();
    expect(parseScoreInput('Infinity')).toBeNull();
  });

  it('parses valid finite numbers rounded to 2 decimal places and clamps negatives to 0', () => {
    expect(parseScoreInput('8.5')).toBe(8.5);
    expect(parseScoreInput(' 8.567 ')).toBe(8.57);
    expect(parseScoreInput('-2')).toBe(0);
    expect(parseScoreInput('0')).toBe(0);
  });
});

describe('calculateHybridScore extraDeduction (Done late penalty)', () => {
  it('subtracts extraDeduction alongside comment deductions and clamps to 0', () => {
    const result = calculateHybridScore({
      maxScore: 5,
      scoringBase: 'max',
      selectedComments: [makeComment('c1', 'deduct', 2)],
      manualScoreOverride: null,
      extraDeduction: 1,
    });
    expect(result).toEqual({ score: 2, source: 'calculated' });

    const clamped = calculateHybridScore({
      maxScore: 5,
      scoringBase: 'max',
      selectedComments: [makeComment('c1', 'deduct', 5)],
      manualScoreOverride: null,
      extraDeduction: 1,
    });
    expect(clamped).toEqual({ score: 0, source: 'calculated' });
  });

  it('respects manualScoreOverride and set (=x) precedence over extraDeduction', () => {
    const setRes = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [makeComment('c1', 'set', 0)],
      manualScoreOverride: null,
      extraDeduction: 1,
    });
    expect(setRes).toEqual({ score: 0, source: 'set', appliedCommentId: 'c1' });

    const manualRes = calculateHybridScore({
      maxScore: 10,
      scoringBase: 'max',
      selectedComments: [],
      manualScoreOverride: 9,
      extraDeduction: 1,
    });
    expect(manualRes).toEqual({ score: 9, source: 'manual' });
  });
});
