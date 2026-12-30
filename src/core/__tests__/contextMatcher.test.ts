import { describe, expect, it } from 'vitest';
import {
  buildContextKeys,
  normalizeAssignmentTitle,
  normalizeCourseTitle,
  resolveContextMatch,
  upsertContextMapping,
} from '../contextMatcher';
import { createSeedGradingBank } from '../storageSchema';
import type { GradingBankData } from '../../models';

function makeMultiSubjectBank(): GradingBankData {
  const seed = createSeedGradingBank();
  const pythonId = seed.subjects[0].id;
  return {
    ...seed,
    subjects: [
      ...seed.subjects,
      {
        id: 'subj-prog',
        name: 'การเขียนโปรแกรมคอมพิวเตอร์ 2',
        defaultMaxScore: 10,
        defaultScoringBase: 'max',
        order: 1,
      },
    ],
    assignments: [
      ...seed.assignments,
      {
        id: 'asn-if',
        subjectId: pythonId,
        name: 'คำสั่ง if',
        maxScore: 5,
        scoringBase: 'max',
        order: 1,
      },
      {
        id: 'asn-prog-if',
        subjectId: 'subj-prog',
        name: 'คำสั่ง if',
        maxScore: 10,
        scoringBase: 'max',
        order: 0,
      },
    ],
  };
}

describe('normalizeCourseTitle & buildContextKeys', () => {
  it('strips Thai/English room prefixes and trailing academic terms so parallel rooms share one key', () => {
    expect(normalizeCourseTitle('ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569')).toBe('คอมพิวเตอร์ประยุกต์ 2');
    expect(normalizeCourseTitle('ม. 4/11 คอมพิวเตอร์ประยุกต์ 2 - 2/2569')).toBe('คอมพิวเตอร์ประยุกต์ 2');
    expect(normalizeCourseTitle('ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 - 2/2569')).toBe(
      'การเขียนโปรแกรมคอมพิวเตอร์ 2',
    );
    expect(normalizeCourseTitle('Room 3 Python 101 - 1/2026')).toBe('python 101');
  });

  it('keeps room-only course titles non-empty and trims assignment titles cleanly', () => {
    expect(normalizeCourseTitle('ม.4/5')).toBe('ม.4/5');
    expect(normalizeAssignmentTitle('  งานในคาบเรียน  คำสั่ง if  ')).toBe('งานในคาบเรียน คำสั่ง if');
  });

  it('builds consistent courseKey and pairKey across parallel rooms of the same course', () => {
    const room5 = buildContextKeys('ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569', 'งานในคาบเรียน คำสั่ง if');
    const room11 = buildContextKeys('ม.4/11 คอมพิวเตอร์ประยุกต์ 2 - 2/2569', 'งานในคาบเรียน คำสั่ง if');
    const room12 = buildContextKeys('ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 - 2/2569', 'งานในคาบเรียน คำสั่ง if');

    expect(room5.courseKey).toBe('course:คอมพิวเตอร์ประยุกต์ 2');
    expect(room5.pairKey).toBe('pair:คอมพิวเตอร์ประยุกต์ 2::งานในคาบเรียน คำสั่ง if');
    expect(room11).toEqual(room5);
    expect(room12.pairKey).not.toBe(room5.pairKey);
  });
});

describe('upsertContextMapping & resolveContextMatch', () => {
  it('remembers course+assignment mapping and matches across parallel rooms without collisions', () => {
    const base = makeMultiSubjectBank();
    const pythonId = base.subjects[0].id;
    const mapped = upsertContextMapping(
      base.preferences.contextMappings,
      'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      'งานในคาบเรียน คำสั่ง if',
      { subjectId: pythonId, assignmentId: 'asn-if' },
    );

    const bank: GradingBankData = {
      ...base,
      preferences: { ...base.preferences, contextMappings: mapped },
    };

    // Room 4/11 of the same course + same assignment matches remembered mapping
    const room11Match = resolveContextMatch(
      bank,
      'ม.4/11 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      'งานในคาบเรียน คำสั่ง if',
    );
    expect(room11Match).toEqual({
      subjectId: pythonId,
      assignmentId: 'asn-if',
      source: 'remembered',
    });

    // Room 4/12 of a DIFFERENT course with same assignment title matches its own subject/assignment by name
    const room12Match = resolveContextMatch(
      bank,
      'ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 - 2/2569',
      'งานในคาบเรียน คำสั่ง if',
    );
    expect(room12Match).toEqual({
      subjectId: 'subj-prog',
      assignmentId: 'asn-prog-if',
      source: 'name',
    });
  });

  it('falls back to remembered course subject and matches a brand-new assignment by name', () => {
    const base = makeMultiSubjectBank();
    const pythonId = base.subjects[0].id;
    const mapped = upsertContextMapping(
      undefined,
      'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      'งานก่อนหน้า',
      { subjectId: pythonId },
    );
    const bank: GradingBankData = {
      ...base,
      preferences: { ...base.preferences, contextMappings: mapped },
    };

    const match = resolveContextMatch(
      bank,
      'ม.4/8 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      'งานในคาบเรียน คำสั่ง if',
    );
    expect(match).toEqual({
      subjectId: pythonId,
      assignmentId: 'asn-if',
      source: 'remembered',
    });
  });

  it('ignores stale mappings referencing deleted subjects or assignments and caps stored mappings', () => {
    const base = makeMultiSubjectBank();
    const staleMap = upsertContextMapping(
      undefined,
      'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      'งานในคาบเรียน คำสั่ง if',
      { subjectId: 'subj-deleted', assignmentId: 'asn-deleted' },
    );
    const bank: GradingBankData = {
      ...base,
      preferences: { ...base.preferences, contextMappings: staleMap },
    };
    expect(
      resolveContextMatch(bank, 'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569', 'งานในคาบเรียน คำสั่ง if'),
    ).toBeNull();

    // Cap at 100 entries
    let many: Record<string, { subjectId: string; assignmentId?: string }> = {};
    for (let i = 0; i < 120; i += 1) {
      many = upsertContextMapping(many, `Course ${i}`, `Task ${i}`, { subjectId: 'subj-python' });
    }
    expect(Object.keys(many).length).toBeLessThanOrEqual(100);
  });

  it('does not let subject-only upsertContextMapping or assignment-less pairKey block assignment name matching', () => {
    const base = makeMultiSubjectBank();
    const pythonId = base.subjects[0].id;

    // Teacher selects subject first (no assignment yet) on a Classroom assignment page
    const afterSubjectPick = upsertContextMapping(
      undefined,
      'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
      'งานในคาบเรียน คำสั่ง if',
      { subjectId: pythonId },
    );

    const bank: GradingBankData = {
      ...base,
      preferences: { ...base.preferences, contextMappings: afterSubjectPick },
    };

    // Returning to that assignment (or parallel room) must still match 'asn-if' by name
    expect(
      resolveContextMatch(bank, 'ม.4/6 คอมพิวเตอร์ประยุกต์ 2 - 2/2569', 'งานในคาบเรียน คำสั่ง if'),
    ).toEqual({
      subjectId: pythonId,
      assignmentId: 'asn-if',
      source: 'remembered',
    });

    // Even if a pre-existing pairKey lost its assignmentId, resolveContextMatch still name-matches assignment
    const bankWithPrunedPair: GradingBankData = {
      ...base,
      preferences: {
        ...base.preferences,
        contextMappings: {
          'pair:คอมพิวเตอร์ประยุกต์ 2::งานในคาบเรียน คำสั่ง if': { subjectId: pythonId },
        },
      },
    };
    expect(
      resolveContextMatch(
        bankWithPrunedPair,
        'ม.4/6 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
        'งานในคาบเรียน คำสั่ง if',
      ),
    ).toEqual({
      subjectId: pythonId,
      assignmentId: 'asn-if',
      source: 'remembered',
    });
  });
});
