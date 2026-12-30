import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createDefaultAiConfig,
  createSeedGradingBank,
  deleteAssignmentCascade,
  deleteSubjectCascade,
  duplicateAssignment,
  mergeGradingBank,
  serializeGradingBankExport,
  validateGradingBank,
} from '../storageSchema';
import {
  createStorageClient,
  STORAGE_KEYS,
  type KeyValueArea,
} from '../storageClient';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_MCP_BRIDGE_URL,
  SCHEMA_VERSION,
  type AiConfig,
  type GradingBankData,
} from '../../models';

function createMemoryArea(initial: Record<string, unknown> = {}): KeyValueArea & {
  dump: () => Record<string, unknown>;
} {
  const store: Record<string, unknown> = { ...initial };
  return {
    async get(keys: string[]) {
      const result: Record<string, unknown> = {};
      for (const key of keys) {
        if (key in store) {
          result[key] = structuredClone(store[key]);
        }
      }
      return result;
    },
    async set(items: Record<string, unknown>) {
      for (const [key, value] of Object.entries(items)) {
        store[key] = structuredClone(value);
      }
    },
    dump() {
      return structuredClone(store);
    },
  };
}

describe('createSeedGradingBank & createDefaultAiConfig', () => {
  it('seeds all 6 exact Python/Global examples from Spec 3.3 with schemaVersion 1', () => {
    const seed = createSeedGradingBank();

    expect(seed.schemaVersion).toBe(SCHEMA_VERSION);
    expect(seed.subjects).toHaveLength(1);
    const pythonSubject = seed.subjects[0];
    expect(pythonSubject.name).toBe('Python พื้นฐาน');
    expect(pythonSubject.defaultMaxScore).toBe(10);
    expect(pythonSubject.defaultScoringBase).toBe('max');

    expect(seed.assignments).toHaveLength(2);
    const sampleLab = seed.assignments[0];
    expect(sampleLab.name).toBe('Lab ตัวอย่าง - String & Loop');
    expect(sampleLab.subjectId).toBe(pythonSubject.id);

    const midtermExam = seed.assignments[1];
    expect(midtermExam.name).toBe('สอบกลางภาค');
    expect(midtermExam.subjectId).toBe(pythonSubject.id);
    expect(midtermExam.maxScore).toBe(10);
    expect(midtermExam.rubricContext).toContain('1.1');
    expect(midtermExam.rubricContext).toContain('1.7');
    expect(midtermExam.rubricContext).toContain('ครึ่งเดียว');

    expect(seed.comments).toHaveLength(17);

    const globalComment = seed.comments.find((c) => c.scope === 'global');
    expect(globalComment).toMatchObject({
      text: 'ส่งงานไม่ครบ',
      scope: 'global',
      scoreMode: 'deduct',
      scoreValue: 2,
    });

    const subjectComments = seed.comments.filter((c) => c.scope === 'subject');
    expect(subjectComments).toHaveLength(2);
    expect(subjectComments.map((c) => ({
      text: c.text,
      subjectId: c.subjectId,
      scoreMode: c.scoreMode,
      scoreValue: c.scoreValue,
    }))).toEqual(
      expect.arrayContaining([
        {
          text: 'เรียน python ไม่ใช้ภาษา c',
          subjectId: pythonSubject.id,
          scoreMode: 'set',
          scoreValue: 0,
        },
        {
          text: 'ตัวแปรไม่ใช่ภาษาไทย',
          subjectId: pythonSubject.id,
          scoreMode: 'deduct',
          scoreValue: 1,
        },
      ]),
    );

    const sampleLabComments = seed.comments.filter(
      (c) => c.scope === 'assignment' && c.assignmentId === sampleLab.id,
    );
    expect(sampleLabComments).toHaveLength(3);
    expect(sampleLabComments.map((c) => ({
      text: c.text,
      subjectId: c.subjectId,
      assignmentId: c.assignmentId,
      scoreMode: c.scoreMode,
      scoreValue: c.scoreValue,
    }))).toEqual(
      expect.arrayContaining([
        {
          text: 'อธิบาย f',
          subjectId: pythonSubject.id,
          assignmentId: sampleLab.id,
          scoreMode: 'none',
          scoreValue: 0,
        },
        {
          text: 'ยังไม่ใช้ for',
          subjectId: pythonSubject.id,
          assignmentId: sampleLab.id,
          scoreMode: 'deduct',
          scoreValue: 2,
        },
        {
          text: 'อะไรคือ .replace',
          subjectId: pythonSubject.id,
          assignmentId: sampleLab.id,
          scoreMode: 'none',
          scoreValue: 0,
        },
      ]),
    );

    const midtermComments = seed.comments.filter(
      (c) => c.scope === 'assignment' && c.assignmentId === midtermExam.id,
    );
    expect(midtermComments).toHaveLength(11);
    expect(midtermComments.every((c) => c.scoreMode === 'none' && c.scoreValue === 0)).toBe(true);
    expect(midtermComments.map((c) => c.text)).toEqual(
      expect.arrayContaining([
        'ไม่ส่งภาพโค้ดโปรแกรมทั้งหมด',
        'ไม่ส่งภาพผลลัพธ์ของโปรแกรม',
        'ข้อมูลเหมือนกันทุกประการ (ได้ครึ่งคะแนน)',
        '1.1 คำนวณปีเกิด ค.ศ. ผิด',
        '1.7 คำนวณเงินเดือนสุทธิผิด',
        'อธิบาย f',
      ]),
    );

    expect(seed.preferences).toMatchObject({
      separator: 'bullet',
      commentFillMode: 'append',
      autoResetOnStudentChange: true,
      autoDetectMaxScore: true,
      quickScores: [10, 8, 5, 0],
    });
  });

  it('creates default AI config with Gemini defaults and empty API key', () => {
    const config = createDefaultAiConfig();
    expect(config).toEqual({
      provider: 'gemini',
      geminiApiKey: '',
      geminiModel: DEFAULT_GEMINI_MODEL,
      localBaseUrl: DEFAULT_LOCAL_BASE_URL,
      localApiFormat: 'openai',
      localModel: '',
      mcpBridgeUrl: DEFAULT_MCP_BRIDGE_URL,
    });
  });
});

describe('validateGradingBank', () => {
  it('accepts valid seed data', () => {
    const seed = createSeedGradingBank();
    const result = validateGradingBank(seed);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data).toEqual(seed);
    }
  });

  it('rejects non-object root values with Thai error messages', () => {
    expect(validateGradingBank(null).ok).toBe(false);
    expect(validateGradingBank('invalid').ok).toBe(false);
    expect(validateGradingBank([]).ok).toBe(false);
  });

  it('rejects missing or unsupported schemaVersion', () => {
    const seed = createSeedGradingBank();
    const withoutVersion = { ...seed } as Record<string, unknown>;
    delete withoutVersion.schemaVersion;
    expect(validateGradingBank(withoutVersion)).toMatchObject({ ok: false });

    const wrongVersion = { ...seed, schemaVersion: 2 };
    const result = validateGradingBank(wrongVersion);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain('schemaVersion');
    }
  });

  it('rejects invalid scoreMode and negative scoreValue', () => {
    const seed = createSeedGradingBank();
    const badMode = structuredClone(seed) as unknown as {
      comments: Array<Record<string, unknown>>;
    };
    badMode.comments[0].scoreMode = 'multiply';
    expect(validateGradingBank(badMode).ok).toBe(false);

    const negativeScore = structuredClone(seed);
    negativeScore.comments[0].scoreValue = -1;
    expect(validateGradingBank(negativeScore).ok).toBe(false);
  });

  it('rejects dangling foreign keys across assignments and scoped comments', () => {
    const seed = createSeedGradingBank();

    // Assignment referencing non-existent subjectId
    const badAssignment = structuredClone(seed);
    badAssignment.assignments[0].subjectId = 'non-existent-subject';
    expect(validateGradingBank(badAssignment).ok).toBe(false);

    // Subject-scoped comment missing or dangling subjectId
    const badSubjectComment = structuredClone(seed);
    const subjComment = badSubjectComment.comments.find((c) => c.scope === 'subject')!;
    subjComment.subjectId = 'missing-subject';
    expect(validateGradingBank(badSubjectComment).ok).toBe(false);

    const missingSubjectComment = structuredClone(seed);
    delete missingSubjectComment.comments.find((c) => c.scope === 'subject')!.subjectId;
    expect(validateGradingBank(missingSubjectComment).ok).toBe(false);

    // Assignment-scoped comment referencing non-existent assignmentId
    const badAssignmentComment = structuredClone(seed);
    const asnComment = badAssignmentComment.comments.find((c) => c.scope === 'assignment')!;
    asnComment.assignmentId = 'missing-assignment';
    expect(validateGradingBank(badAssignmentComment).ok).toBe(false);

    // Assignment-scoped comment whose assignment belongs to a different subject
    const crossSubjectBank = structuredClone(seed);
    crossSubjectBank.subjects.push({
      id: 'subj-other',
      name: 'Web Dev',
      defaultMaxScore: 20,
      defaultScoringBase: 'max',
      order: 1,
    });
    const crossComment = crossSubjectBank.comments.find((c) => c.scope === 'assignment')!;
    crossComment.subjectId = 'subj-other';
    expect(validateGradingBank(crossSubjectBank).ok).toBe(false);
  });

  it('rejects duplicate IDs within subjects, assignments, or comments', () => {
    const seed = createSeedGradingBank();

    const dupSubj = structuredClone(seed);
    dupSubj.subjects.push({ ...seed.subjects[0], name: 'Duplicate Subj' });
    expect(validateGradingBank(dupSubj).ok).toBe(false);

    const dupAssign = structuredClone(seed);
    dupAssign.assignments.push({ ...seed.assignments[0], name: 'Duplicate Lab' });
    expect(validateGradingBank(dupAssign).ok).toBe(false);

    const dupComment = structuredClone(seed);
    dupComment.comments.push({ ...seed.comments[0], text: 'ข้อความซ้ำ ID' });
    expect(validateGradingBank(dupComment).ok).toBe(false);
  });
});

describe('serializeGradingBankExport', () => {
  it('outputs valid JSON and strips accidental secret or unknown properties', () => {
    const seed = createSeedGradingBank();
    const dirty = {
      ...seed,
      aiConfig: {
        provider: 'gemini',
        geminiApiKey: 'AIzaSySECRET_KEY_12345',
      },
      geminiApiKey: 'AIzaSyTOPLEVEL_SECRET',
      subjects: [
        {
          ...seed.subjects[0],
          geminiApiKey: 'LEAK_IN_SUBJECT',
        },
      ],
      preferences: {
        ...seed.preferences,
        geminiApiKey: 'LEAK_IN_PREFS',
      },
    } as unknown as GradingBankData;

    const json = serializeGradingBankExport(dirty);
    expect(json).not.toContain('AIzaSy');
    expect(json).not.toContain('geminiApiKey');
    expect(json).not.toContain('aiConfig');

    const parsed = JSON.parse(json) as unknown;
    const validated = validateGradingBank(parsed);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(validated.data).toEqual(seed);
    }
  });
});

describe('mergeGradingBank', () => {
  it('merges non-duplicate subjects, assignments, and comments while preserving existing items and preferences', () => {
    const existing = createSeedGradingBank();
    existing.preferences.separator = 'comma';
    existing.preferences.quickScores = [20, 15, 10, 0];

    const incoming: GradingBankData = {
      schemaVersion: SCHEMA_VERSION,
      subjects: [
        // Duplicate by id & name (should preserve existing subject)
        {
          ...existing.subjects[0],
          defaultMaxScore: 99,
        },
        // Duplicate by name with different id (should remap children to existing subject id)
        {
          id: 'subj-python-dup-id',
          name: 'Python พื้นฐาน',
          defaultMaxScore: 50,
          defaultScoringBase: 'zero',
          order: 0,
        },
        // Brand new subject
        {
          id: 'subj-java',
          name: 'Java OOP',
          defaultMaxScore: 20,
          defaultScoringBase: 'max',
          order: 1,
        },
      ],
      assignments: [
        // Duplicate assignment under existing subject
        {
          ...existing.assignments[0],
          name: 'Lab ตัวอย่าง - String & Loop',
        },
        // New assignment referencing the deduplicated subject ID
        {
          id: 'assign-python-dict',
          subjectId: 'subj-python-dup-id',
          name: 'Lab Dictionary',
          order: 1,
        },
        // New assignment under new subject
        {
          id: 'assign-java-class',
          subjectId: 'subj-java',
          name: 'Lab Class & Object',
          order: 0,
        },
      ],
      comments: [
        // Duplicate global comment
        {
          ...existing.comments[0],
          scoreValue: 9,
        },
        // New global comment
        {
          id: 'cmt-global-late',
          text: 'ส่งช้ากว่ากำหนด',
          scope: 'global',
          scoreMode: 'deduct',
          scoreValue: 1,
          order: 1,
        },
        // New assignment comment referencing deduplicated subject + new assignment
        {
          id: 'cmt-python-dict-missing',
          text: 'ยังไม่ใช้ .get()',
          scope: 'assignment',
          subjectId: 'subj-python-dup-id',
          assignmentId: 'assign-python-dict',
          scoreMode: 'deduct',
          scoreValue: 1,
          order: 0,
        },
        // New subject comment under Java
        {
          id: 'cmt-java-naming',
          text: 'ตั้งชื่อคลาสขึ้นต้นตัวใหญ่',
          scope: 'subject',
          subjectId: 'subj-java',
          scoreMode: 'deduct',
          scoreValue: 1,
          order: 0,
        },
      ],
      preferences: {
        separator: 'newline',
        commentFillMode: 'replace',
        autoResetOnStudentChange: false,
        autoDetectMaxScore: false,
        quickScores: [5, 0],
      },
    };

    const merged = mergeGradingBank(existing, incoming);

    // Preferences preserved from existing
    expect(merged.preferences).toEqual(existing.preferences);

    // Subjects: existing Python + new Java (no duplicate Python)
    expect(merged.subjects.map((s) => s.id)).toEqual([
      existing.subjects[0].id,
      'subj-java',
    ]);
    expect(merged.subjects[0].defaultMaxScore).toBe(10);

    // Assignments: existing Lab + Midterm + Lab Dictionary (remapped to existing Python subject) + Java Lab
    expect(merged.assignments.map((a) => a.id)).toEqual([
      ...existing.assignments.map((a) => a.id),
      'assign-python-dict',
      'assign-java-class',
    ]);
    const dictLab = merged.assignments.find((a) => a.id === 'assign-python-dict')!;
    expect(dictLab.subjectId).toBe(existing.subjects[0].id);

    // Comments: existing + 3 new, existing global comment kept at scoreValue 2
    expect(merged.comments).toHaveLength(existing.comments.length + 3);
    expect(merged.comments.find((c) => c.id === existing.comments[0].id)?.scoreValue).toBe(2);
    const dictComment = merged.comments.find((c) => c.id === 'cmt-python-dict-missing')!;
    expect(dictComment.subjectId).toBe(existing.subjects[0].id);
    expect(dictComment.assignmentId).toBe('assign-python-dict');

    // Merged bank passes full referential integrity validation
    expect(validateGradingBank(merged).ok).toBe(true);
  });

  it('resolves colliding assignment IDs across different subjects without breaking foreign keys', () => {
    const existing = createSeedGradingBank();
    const incoming: GradingBankData = {
      schemaVersion: SCHEMA_VERSION,
      subjects: [
        {
          id: 'subj-web',
          name: 'Web Programming',
          defaultMaxScore: 10,
          defaultScoringBase: 'max',
          order: 1,
        },
      ],
      assignments: [
        {
          id: existing.assignments[0].id,
          subjectId: 'subj-web',
          name: 'HTML Basics',
          order: 0,
        },
      ],
      comments: [
        {
          id: 'cmt-web-alt',
          text: 'ลืมใส่ alt ใน img',
          scope: 'assignment',
          subjectId: 'subj-web',
          assignmentId: existing.assignments[0].id,
          scoreMode: 'deduct',
          scoreValue: 1,
          order: 0,
        },
      ],
      preferences: existing.preferences,
    };

    const merged = mergeGradingBank(existing, incoming);
    expect(merged.assignments).toHaveLength(existing.assignments.length + 1);
    const webAssignment = merged.assignments.find((a) => a.subjectId === 'subj-web')!;
    expect(webAssignment.id).not.toBe(existing.assignments[0].id);
    const webComment = merged.comments.find((c) => c.id === 'cmt-web-alt')!;
    expect(webComment.assignmentId).toBe(webAssignment.id);
    expect(validateGradingBank(merged).ok).toBe(true);
  });

  it('keeps colliding subject IDs with different names separate and remaps their assignments and comments cleanly', () => {
    const existing: GradingBankData = {
      schemaVersion: SCHEMA_VERSION,
      subjects: [
        {
          id: 'subj-1',
          name: 'Python',
          defaultMaxScore: 10,
          defaultScoringBase: 'max',
          order: 0,
        },
      ],
      assignments: [
        {
          id: 'asn-1',
          subjectId: 'subj-1',
          name: 'Lab Python 1',
          order: 0,
        },
      ],
      comments: [
        {
          id: 'cmt-subj-shared',
          text: 'ใช้ snake_case',
          scope: 'subject',
          subjectId: 'subj-1',
          scoreMode: 'deduct',
          scoreValue: 1,
          order: 0,
        },
      ],
      preferences: createSeedGradingBank().preferences,
    };

    const incoming: GradingBankData = {
      schemaVersion: SCHEMA_VERSION,
      subjects: [
        {
          id: 'subj-1',
          name: 'Java',
          defaultMaxScore: 20,
          defaultScoringBase: 'max',
          order: 0,
        },
      ],
      assignments: [
        {
          id: 'asn-1',
          subjectId: 'subj-1',
          name: 'Lab Java 1',
          order: 0,
        },
      ],
      comments: [
        {
          id: 'cmt-subj-shared',
          text: 'ตั้งชื่อคลาส PascalCase',
          scope: 'subject',
          subjectId: 'subj-1',
          scoreMode: 'deduct',
          scoreValue: 1,
          order: 0,
        },
        {
          id: 'cmt-asn-java',
          text: 'ลืมปิด Scanner',
          scope: 'assignment',
          subjectId: 'subj-1',
          assignmentId: 'asn-1',
          scoreMode: 'deduct',
          scoreValue: 2,
          order: 0,
        },
      ],
      preferences: createSeedGradingBank().preferences,
    };

    const merged = mergeGradingBank(existing, incoming);

    expect(merged.subjects).toHaveLength(2);
    const pythonSub = merged.subjects.find((s) => s.name === 'Python')!;
    const javaSub = merged.subjects.find((s) => s.name === 'Java')!;
    expect(pythonSub.id).toBe('subj-1');
    expect(javaSub.id).not.toBe('subj-1');

    expect(merged.assignments).toHaveLength(2);
    const javaAsn = merged.assignments.find((a) => a.name === 'Lab Java 1')!;
    expect(javaAsn.subjectId).toBe(javaSub.id);
    expect(javaAsn.id).not.toBe('asn-1');

    const javaSubComment = merged.comments.find((c) => c.text === 'ตั้งชื่อคลาส PascalCase')!;
    expect(javaSubComment.subjectId).toBe(javaSub.id);
    expect(javaSubComment.id).not.toBe('cmt-subj-shared');

    const javaAsnComment = merged.comments.find((c) => c.text === 'ลืมปิด Scanner')!;
    expect(javaAsnComment.subjectId).toBe(javaSub.id);
    expect(javaAsnComment.assignmentId).toBe(javaAsn.id);

    expect(validateGradingBank(merged).ok).toBe(true);
  });

  it('keeps distinct comments when IDs collide while deduplicating identical text/scope comments', () => {
    const existing = createSeedGradingBank();
    const existingGlobalId = existing.comments.find((c) => c.scope === 'global')!.id;

    const incoming: GradingBankData = {
      schemaVersion: SCHEMA_VERSION,
      subjects: [],
      assignments: [],
      comments: [
        // Colliding ID AND identical text/scope -> deduplicated (skipped)
        {
          id: existingGlobalId,
          text: 'ส่งงานไม่ครบ',
          scope: 'global',
          scoreMode: 'deduct',
          scoreValue: 5,
          order: 0,
        },
        // Colliding ID with DIFFERENT text -> survives with fresh unique ID
        {
          id: 'cmt-1',
          text: 'ไฟล์เปิดไม่ได้',
          scope: 'global',
          scoreMode: 'deduct',
          scoreValue: 2,
          order: 1,
        },
      ],
      preferences: existing.preferences,
    };

    // Also place a pre-existing comment with id 'cmt-1' and different text
    existing.comments.push({
      id: 'cmt-1',
      text: 'ชื่อไฟล์ไม่ตรงตามที่กำหนด',
      scope: 'global',
      scoreMode: 'deduct',
      scoreValue: 1,
      order: 1,
    });

    const merged = mergeGradingBank(existing, incoming);

    const matchingIncomplete = merged.comments.filter((c) => c.text === 'ส่งงานไม่ครบ');
    expect(matchingIncomplete).toHaveLength(1);
    expect(matchingIncomplete[0].scoreValue).toBe(2);

    const existingCmt1 = merged.comments.find((c) => c.text === 'ชื่อไฟล์ไม่ตรงตามที่กำหนด')!;
    const incomingDistinct = merged.comments.find((c) => c.text === 'ไฟล์เปิดไม่ได้')!;
    expect(existingCmt1.id).toBe('cmt-1');
    expect(incomingDistinct).toBeDefined();
    expect(incomingDistinct.id).not.toBe('cmt-1');

    expect(validateGradingBank(merged).ok).toBe(true);
  });

  it('validates and preserves autoLatePenaltyEnabled and latePenaltyPoints and rejects negative latePenaltyPoints', () => {
    const base = createSeedGradingBank();
    const withLate = {
      ...base,
      preferences: {
        ...base.preferences,
        autoLatePenaltyEnabled: true,
        latePenaltyPoints: 1.5,
      },
    };
    const valid = validateGradingBank(withLate);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.data.preferences.autoLatePenaltyEnabled).toBe(true);
      expect(valid.data.preferences.latePenaltyPoints).toBe(1.5);
    }

    const invalid = validateGradingBank({
      ...base,
      preferences: {
        ...base.preferences,
        latePenaltyPoints: -1,
      },
    });
    expect(invalid.ok).toBe(false);
  });

  it('validates autoMatchContext & contextMappings and prunes stale mappings on cascade deletes', () => {
    const base = createSeedGradingBank();
    const subjId = base.subjects[0].id;
    const asnId = base.assignments[0].id;
    const withMappings: GradingBankData = {
      ...base,
      preferences: {
        ...base.preferences,
        autoMatchContext: true,
        contextMappings: {
          'course:คอมพิวเตอร์ประยุกต์ 2': { subjectId: subjId },
          'pair:คอมพิวเตอร์ประยุกต์ 2::lab 1': {
            subjectId: subjId,
            assignmentId: asnId,
          },
        },
      },
    };

    const valid = validateGradingBank(withMappings);
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.data.preferences.autoMatchContext).toBe(true);
      expect(valid.data.preferences.contextMappings?.['pair:คอมพิวเตอร์ประยุกต์ 2::lab 1']).toEqual({
        subjectId: subjId,
        assignmentId: asnId,
      });
    }

    // Assignment cascade delete strips assignmentId from mapping while keeping subjectId
    const afterAsnDelete = deleteAssignmentCascade(withMappings, asnId);
    expect(afterAsnDelete.preferences.contextMappings?.['pair:คอมพิวเตอร์ประยุกต์ 2::lab 1']).toEqual({
      subjectId: subjId,
    });

    // Subject cascade delete removes mappings pointing to deleted subject
    const afterSubjDelete = deleteSubjectCascade(withMappings, subjId);
    expect(afterSubjDelete.preferences.contextMappings).toEqual({});

    // Rejects malformed contextMappings entry
    const bad = validateGradingBank({
      ...base,
      preferences: {
        ...base.preferences,
        contextMappings: { 'course:x': { subjectId: 123 } },
      },
    });
    expect(bad.ok).toBe(false);
  });

  it('mergeGradingBank merges and remaps incoming contextMappings while keeping existing keys', () => {
    const existing = createSeedGradingBank();
    const existingSubjId = existing.subjects[0].id;
    existing.preferences.contextMappings = {
      'course:shared': { subjectId: existingSubjId },
    };

    const incoming: GradingBankData = {
      schemaVersion: 1,
      subjects: [
        {
          id: existingSubjId, // collides with existing ID but DIFFERENT name -> remapped to unique ID
          name: 'Database 101',
          defaultMaxScore: 20,
          defaultScoringBase: 'max',
          order: 0,
        },
      ],
      assignments: [
        {
          id: 'asn-sql-1',
          subjectId: existingSubjId,
          name: 'SQL Join',
          order: 0,
        },
      ],
      comments: [],
      preferences: {
        ...existing.preferences,
        contextMappings: {
          'course:shared': { subjectId: existingSubjId }, // existing wins
          'pair:database 101::sql join': {
            subjectId: existingSubjId,
            assignmentId: 'asn-sql-1',
          },
        },
      },
    };

    const merged = mergeGradingBank(existing, incoming);
    const dbSubject = merged.subjects.find((s) => s.name === 'Database 101')!;
    const sqlAsn = merged.assignments.find((a) => a.name === 'SQL Join')!;

    expect(merged.preferences.contextMappings?.['course:shared']).toEqual({
      subjectId: existingSubjId,
    });
    expect(merged.preferences.contextMappings?.['pair:database 101::sql join']).toEqual({
      subjectId: dbSubject.id,
      assignmentId: sqlAsn.id,
    });
  });

  it('validates and preserves autoNextStudent preference and rejects non-boolean values', () => {
    const base = createSeedGradingBank();
    const withNext: GradingBankData = {
      ...base,
      preferences: { ...base.preferences, autoNextStudent: true },
    };
    const exported = serializeGradingBankExport(withNext);
    const parsed = validateGradingBank(JSON.parse(exported));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.preferences.autoNextStudent).toBe(true);
    }

    const bad = validateGradingBank({
      ...base,
      preferences: { ...base.preferences, autoNextStudent: 'yes' },
    });
    expect(bad.ok).toBe(false);
  });

  it('validates and preserves fillCommentEnabled preference and rejects non-boolean values', () => {
    const base = createSeedGradingBank();
    const examMode: GradingBankData = {
      ...base,
      preferences: { ...base.preferences, fillCommentEnabled: false },
    };
    const exported = serializeGradingBankExport(examMode);
    const parsed = validateGradingBank(JSON.parse(exported));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.preferences.fillCommentEnabled).toBe(false);
    }

    const bad = validateGradingBank({
      ...base,
      preferences: { ...base.preferences, fillCommentEnabled: 0 },
    });
    expect(bad.ok).toBe(false);
  });

  it('ships a valid Merge-ready templates/midterm-exam.json that attaches สอบกลางภาค without duplicating existing subject or losing comments', () => {
    const templatePath = path.resolve(process.cwd(), 'templates', 'midterm-exam.json');
    const raw = JSON.parse(fs.readFileSync(templatePath, 'utf8'));
    const validated = validateGradingBank(raw);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    // Simulate an existing teacher bank before midterm existed (with a custom comment)
    const oldBank: GradingBankData = {
      schemaVersion: SCHEMA_VERSION,
      subjects: [
        {
          id: 'subj-existing-py',
          name: 'Python พื้นฐาน',
          defaultMaxScore: 10,
          defaultScoringBase: 'max',
          order: 0,
        },
      ],
      assignments: [
        {
          id: 'asn-existing-if',
          subjectId: 'subj-existing-py',
          name: 'คำสั่ง if',
          order: 0,
        },
      ],
      comments: [
        {
          id: 'cmt-custom-else',
          text: 'ยังไม่มี else',
          scope: 'assignment',
          subjectId: 'subj-existing-py',
          assignmentId: 'asn-existing-if',
          scoreMode: 'deduct',
          scoreValue: 2,
          order: 0,
        },
      ],
      preferences: createSeedGradingBank().preferences,
    };

    const merged = mergeGradingBank(oldBank, validated.data);
    expect(merged.subjects).toHaveLength(1);
    expect(merged.assignments.map((a) => a.name)).toEqual(['คำสั่ง if', 'สอบกลางภาค']);
    expect(merged.comments.some((c) => c.text === 'ยังไม่มี else')).toBe(true);
    const midterm = merged.assignments.find((a) => a.name === 'สอบกลางภาค')!;
    const midtermComments = merged.comments.filter((c) => c.assignmentId === midterm.id);
    expect(midtermComments).toHaveLength(11);
    expect(validateGradingBank(merged).ok).toBe(true);
  });
});

describe('deleteSubjectCascade & deleteAssignmentCascade', () => {
  it('deleteSubjectCascade removes subject, its assignments, its scoped comments, and clears matching selection prefs', () => {
    const base = createSeedGradingBank();
    const extraBank: GradingBankData = {
      ...base,
      subjects: [
        ...base.subjects,
        {
          id: 'subj-sql',
          name: 'SQL Database',
          defaultMaxScore: 10,
          defaultScoringBase: 'max',
          order: 1,
        },
      ],
      assignments: [
        ...base.assignments,
        {
          id: 'assign-sql-1',
          subjectId: 'subj-sql',
          name: 'SELECT Basics',
          order: 0,
        },
      ],
      comments: [
        ...base.comments,
        {
          id: 'cmt-sql-join',
          text: 'ลืมเงื่อนไข JOIN',
          scope: 'assignment',
          subjectId: 'subj-sql',
          assignmentId: 'assign-sql-1',
          scoreMode: 'deduct',
          scoreValue: 2,
          order: 0,
        },
      ],
      preferences: {
        ...base.preferences,
        lastSelectedSubjectId: base.subjects[0].id,
        lastSelectedAssignmentId: base.assignments[0].id,
      },
    };

    const after = deleteSubjectCascade(extraBank, base.subjects[0].id);

    expect(after.subjects.map((s) => s.id)).toEqual(['subj-sql']);
    expect(after.assignments.map((a) => a.id)).toEqual(['assign-sql-1']);
    expect(after.comments.map((c) => c.text)).toEqual(['ส่งงานไม่ครบ', 'ลืมเงื่อนไข JOIN']);
    expect(after.preferences.lastSelectedSubjectId).toBeUndefined();
    expect(after.preferences.lastSelectedAssignmentId).toBeUndefined();
    expect(validateGradingBank(after).ok).toBe(true);
  });

  it('deleteAssignmentCascade removes assignment, its assignment-scoped comments, and clears matching assignment pref', () => {
    const base = createSeedGradingBank();
    const pythonSubjectId = base.subjects[0].id;
    const sampleLabId = base.assignments[0].id;

    const bank: GradingBankData = {
      ...base,
      preferences: {
        ...base.preferences,
        lastSelectedSubjectId: pythonSubjectId,
        lastSelectedAssignmentId: sampleLabId,
      },
    };

    const after = deleteAssignmentCascade(bank, sampleLabId);

    expect(after.subjects).toHaveLength(1);
    expect(after.assignments.some((a) => a.id === sampleLabId)).toBe(false);
    expect(after.assignments).toHaveLength(base.assignments.length - 1);
    expect(after.comments.some((c) => c.assignmentId === sampleLabId)).toBe(false);
    expect(after.preferences.lastSelectedSubjectId).toBe(pythonSubjectId);
    expect(after.preferences.lastSelectedAssignmentId).toBeUndefined();
    expect(validateGradingBank(after).ok).toBe(true);
  });

  it('duplicateAssignment clones rubric, maxScore, scoringBase, and assignment comments with unique copy names', () => {
    const base = createSeedGradingBank();
    const source = base.assignments[0];
    const sourceComments = base.comments.filter(
      (c) => c.scope === 'assignment' && c.assignmentId === source.id,
    );

    const first = duplicateAssignment(base, source.id);
    expect(first).not.toBeNull();
    expect(first!.created.name).toBe(`${source.name} (สำเนา)`);
    expect(first!.created.id).not.toBe(source.id);
    expect(first!.created.maxScore).toBe(source.maxScore);
    expect(first!.created.scoringBase).toBe(source.scoringBase);
    expect(first!.created.rubricContext).toBe(source.rubricContext);

    const clonedComments = first!.bank.comments.filter(
      (c) => c.scope === 'assignment' && c.assignmentId === first!.created.id,
    );
    expect(clonedComments).toHaveLength(sourceComments.length);
    expect(clonedComments.map((c) => [c.text, c.scoreMode, c.scoreValue])).toEqual(
      sourceComments.map((c) => [c.text, c.scoreMode, c.scoreValue]),
    );
    expect(validateGradingBank(first!.bank).ok).toBe(true);

    const second = duplicateAssignment(first!.bank, first!.created.id);
    expect(second?.created.name).toBe(`${source.name} (สำเนา 2)`);
    expect(validateGradingBank(second!.bank).ok).toBe(true);
  });
});

describe('createStorageClient', () => {
  it('seeds gradingBank automatically when empty and stores gradingBank & aiConfig under distinct keys', async () => {
    const area = createMemoryArea();
    const client = createStorageClient(area);

    const loadedBank = await client.loadGradingBank();
    expect(loadedBank).toEqual(createSeedGradingBank());

    const dumpAfterSeed = area.dump();
    expect(dumpAfterSeed[STORAGE_KEYS.GRADING_BANK]).toEqual(loadedBank);
    expect(dumpAfterSeed[STORAGE_KEYS.AI_CONFIG]).toBeUndefined();

    const defaultAi = await client.loadAiConfig();
    expect(defaultAi).toEqual(createDefaultAiConfig());

    const customAi: AiConfig = {
      provider: 'local',
      geminiApiKey: 'secret-key-should-stay-isolated',
      geminiModel: DEFAULT_GEMINI_MODEL,
      localBaseUrl: 'http://localhost:11434',
      localApiFormat: 'ollama',
      localModel: 'qwen2.5vl',
      mcpBridgeUrl: DEFAULT_MCP_BRIDGE_URL,
    };
    await client.saveAiConfig(customAi);

    const updatedBank = deleteAssignmentCascade(loadedBank, loadedBank.assignments[0].id);
    await client.saveGradingBank(updatedBank);

    const reloadedAi = await client.loadAiConfig();
    const reloadedBank = await client.loadGradingBank();
    expect(reloadedAi).toEqual(customAi);
    expect(reloadedBank).toEqual(updatedBank);

    // Ensure gradingBank storage entry does not contain aiConfig secrets
    const rawDump = JSON.stringify(area.dump()[STORAGE_KEYS.GRADING_BANK]);
    expect(rawDump).not.toContain('secret-key-should-stay-isolated');
  });

  it('falls back to seed data if stored gradingBank is corrupted and rejects invalid saves', async () => {
    const area = createMemoryArea({
      [STORAGE_KEYS.GRADING_BANK]: { schemaVersion: 999, broken: true },
    });
    const client = createStorageClient(area);

    const loaded = await client.loadGradingBank();
    expect(loaded).toEqual(createSeedGradingBank());

    await expect(
      client.saveGradingBank({ schemaVersion: 2 } as unknown as GradingBankData),
    ).rejects.toThrow();
  });

  it('persists mcp provider and mcpBridgeUrl in aiConfig without leaking into gradingBank export', async () => {
    const area = createMemoryArea();
    const client = createStorageClient(area);
    const mcpConfig: AiConfig = {
      ...createDefaultAiConfig(),
      provider: 'mcp',
      mcpBridgeUrl: 'http://127.0.0.1:19999',
    };
    await client.saveAiConfig(mcpConfig);
    expect(await client.loadAiConfig()).toEqual(mcpConfig);

    await client.saveAiConfig({ ...mcpConfig, mcpBridgeUrl: '   ' });
    expect((await client.loadAiConfig()).mcpBridgeUrl).toBe(DEFAULT_MCP_BRIDGE_URL);

    const bank = await client.loadGradingBank();
    const exported = serializeGradingBankExport(bank);
    expect(exported).not.toContain('mcpBridgeUrl');
    expect(exported).not.toContain('19999');
  });
});
