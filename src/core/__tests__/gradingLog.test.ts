import { describe, expect, it } from 'vitest';
import { createStorageClient, STORAGE_KEYS, type KeyValueArea } from '../storageClient';
import {
  buildLogCsvFilename,
  buildLogGroupKey,
  clearGradingLogGroup,
  computeReviewFlags,
  createGradingLogEntry,
  formatLogsAsCsv,
  formatLogsAsTsv,
  MAX_LOG_ENTRIES,
  sanitizeGradingLogs,
  summarizeGradingLogs,
  upsertGradingLog,
} from '../gradingLog';

describe('gradingLog domain logic', () => {
  it('computes needsReview strictly for fill failure or score <= 0 / below half', () => {
    expect(computeReviewFlags({ score: 10, maxScore: 10, fillOk: true })).toEqual({
      needsReview: false,
      reviewReasons: [],
    });
    expect(computeReviewFlags({ score: 8, maxScore: 10, fillOk: true })).toEqual({
      needsReview: false,
      reviewReasons: [],
    });
    expect(computeReviewFlags({ score: 5, maxScore: 10, fillOk: true })).toEqual({
      needsReview: false,
      reviewReasons: [],
    });
    expect(computeReviewFlags({ score: 4.5, maxScore: 10, fillOk: true })).toEqual({
      needsReview: true,
      reviewReasons: ['คะแนนต่ำกว่าครึ่ง'],
    });
    expect(computeReviewFlags({ score: 0, maxScore: 10, fillOk: true })).toEqual({
      needsReview: true,
      reviewReasons: ['ได้ 0 คะแนน'],
    });
    expect(computeReviewFlags({ score: 10, maxScore: 10, fillOk: false })).toEqual({
      needsReview: true,
      reviewReasons: ['กรอก/โพสต์ไม่สำเร็จ'],
    });
    expect(computeReviewFlags({ score: 0, maxScore: 10, fillOk: false })).toEqual({
      needsReview: true,
      reviewReasons: ['กรอก/โพสต์ไม่สำเร็จ', 'ได้ 0 คะแนน'],
    });
  });

  it('deduplicates re-graded students in place, keeps offline entries distinct, and prunes oldest past maxEntries', () => {
    const aiEntry = createGradingLogEntry({
      courseLabel: 'ม.4/3 คอมพิวเตอร์',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 'stu-1',
      studentName: 'Atipat Aissara',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-1',
      score: 9,
      maxScore: 10,
      deductions: ['1.6 โอที (-1)'],
      aiSummary: 'สูตร OT ลบ 2 ชม.',
      source: 'ai',
      fillOk: true,
      isLate: false,
      updatedAt: 1000,
    });

    const manualEntry = createGradingLogEntry({
      courseLabel: 'ม.4/3 คอมพิวเตอร์',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 'stu-1',
      studentName: 'Atipat Aissara',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-1',
      score: 10,
      maxScore: 10,
      deductions: [],
      aiSummary: 'สูตร OT ลบ 2 ชม.',
      source: 'manual',
      fillOk: true,
      isLate: false,
      updatedAt: 2000,
    });

    let logs = upsertGradingLog([], aiEntry);
    logs = upsertGradingLog(logs, manualEntry);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      score: 10,
      source: 'manual',
      aiSummary: 'สูตร OT ลบ 2 ชม.',
      updatedAt: 2000,
    });

    // Offline entries (studentKey: null) remain distinct by timestamp
    const off1 = createGradingLogEntry({
      courseLabel: 'Python พื้นฐาน',
      assignmentLabel: 'Lab 1',
      studentKey: null,
      studentName: 'นักเรียน (ไม่ระบุชื่อ)',
      studentUrl: null,
      score: 8,
      maxScore: 10,
      deductions: ['ยังไม่ใช้ for (-2)'],
      source: 'manual',
      fillOk: false,
      fillNotice: 'ไม่ได้อยู่หน้า Classroom',
      isLate: false,
      updatedAt: 3000,
    });
    const off2 = createGradingLogEntry({
      courseLabel: 'Python พื้นฐาน',
      assignmentLabel: 'Lab 1',
      studentKey: null,
      studentName: 'นักเรียน (ไม่ระบุชื่อ)',
      studentUrl: null,
      score: 9,
      maxScore: 10,
      deductions: [],
      source: 'manual',
      fillOk: true,
      isLate: false,
      updatedAt: 4000,
    });

    logs = upsertGradingLog(logs, off1, 3);
    logs = upsertGradingLog(logs, off2, 3);
    expect(logs).toHaveLength(3);

    // Adding a 4th entry with maxEntries=3 prunes the oldest (updatedAt=2000)
    const newest = createGradingLogEntry({
      courseLabel: 'ม.4/5 คอมพิวเตอร์',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 'stu-2',
      studentName: 'Patcharada',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C2/A2/stu-2',
      score: 10,
      maxScore: 10,
      deductions: [],
      source: 'auto-loop',
      fillOk: true,
      isLate: false,
      updatedAt: 5000,
    });
    logs = upsertGradingLog(logs, newest, 3);
    expect(logs).toHaveLength(3);
    expect(logs.map((e) => e.updatedAt)).toEqual([5000, 4000, 3000]);
    expect(MAX_LOG_ENTRIES).toBe(1000);
  });

  it('clears only the targeted group and summarizes counts accurately', () => {
    const g1 = buildLogGroupKey('ม.4/3', 'สอบกลางภาค');
    const eFull = createGradingLogEntry({
      courseLabel: 'ม.4/3',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 's1',
      studentName: 'A',
      studentUrl: null,
      score: 10,
      maxScore: 10,
      deductions: [],
      source: 'auto-loop',
      fillOk: true,
      isLate: false,
      updatedAt: 1000,
    });
    const eDeduct = createGradingLogEntry({
      courseLabel: 'ม.4/3',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 's2',
      studentName: 'B',
      studentUrl: null,
      score: 8,
      maxScore: 10,
      deductions: ['ส่งช้า (-2)'],
      source: 'manual',
      fillOk: true,
      isLate: true,
      updatedAt: 2000,
    });
    const eReview = createGradingLogEntry({
      courseLabel: 'ม.4/3',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 's3',
      studentName: 'C',
      studentUrl: null,
      score: 3,
      maxScore: 10,
      deductions: ['ไม่ส่งภาพโค้ด (-5)', 'ส่งช้า (-2)'],
      source: 'ai',
      fillOk: true,
      isLate: true,
      updatedAt: 3000,
    });
    const eOtherRoom = createGradingLogEntry({
      courseLabel: 'ม.4/5',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 's4',
      studentName: 'D',
      studentUrl: null,
      score: 10,
      maxScore: 10,
      deductions: [],
      source: 'manual',
      fillOk: true,
      isLate: false,
      updatedAt: 4000,
    });

    const all = [eFull, eDeduct, eReview, eOtherRoom];
    expect(summarizeGradingLogs([eFull, eDeduct, eReview])).toEqual({
      total: 3,
      full: 1,
      deducted: 1,
      needsReview: 1,
    });

    const remaining = clearGradingLogGroup(all, g1);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].studentName).toBe('D');
  });

  it('sanitizes corrupted storage data safely without throwing', () => {
    expect(sanitizeGradingLogs(null)).toEqual([]);
    expect(sanitizeGradingLogs({ bad: true })).toEqual([]);
    const valid = createGradingLogEntry({
      courseLabel: 'ม.4/3',
      assignmentLabel: 'สอบ',
      studentKey: 's1',
      studentName: 'Valid Student',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/1/2/s1',
      score: 9,
      maxScore: 10,
      deductions: ['หัก -1'],
      source: 'manual',
      fillOk: true,
      isLate: false,
      updatedAt: 1700000000000,
    });
    const cleaned = sanitizeGradingLogs([
      null,
      42,
      { id: 'broken' },
      { ...valid, studentUrl: 'javascript:alert(1)' },
    ]);
    expect(cleaned).toHaveLength(1);
    expect(cleaned[0].studentName).toBe('Valid Student');
    expect(cleaned[0].studentUrl).toBeNull();
  });

  it('exports TSV and UTF-8 BOM CSV with 7 columns, RFC-4180 escaping, and formula neutralization', () => {
    const entry = createGradingLogEntry({
      courseLabel: 'ม.4/3',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 's1',
      studentName: '=HYPERLINK("evil")',
      studentUrl: null,
      score: 8,
      maxScore: 10,
      deductions: ['-1 โอที', 'หมายเหตุ, "พิเศษ"'],
      aiSummary: '+SUM(A1)\nบรรทัดสอง\tแท็บ',
      source: 'auto-loop',
      fillOk: true,
      isLate: false,
      updatedAt: new Date(2026, 11, 17, 14, 5).getTime(),
    });

    const tsv = formatLogsAsTsv([entry]);
    const tsvLines = tsv.split('\n');
    expect(tsvLines[0]).toBe('ชื่อนักเรียน\tคะแนน\tเต็ม\tสถานะ\tรายการหัก\tสรุปจาก AI\tเวลา');
    const tsvCols = tsvLines[1].split('\t');
    expect(tsvCols).toHaveLength(7);
    expect(tsvCols[0]).toBe("'=HYPERLINK(\"evil\")");
    expect(tsvCols[1]).toBe('8');
    expect(tsvCols[2]).toBe('10');
    expect(tsvCols[3]).toBe('หักคะแนน');
    expect(tsvCols[4]).toBe("'-1 โอที, หมายเหตุ, \"พิเศษ\"");
    expect(tsvCols[5]).toBe("'+SUM(A1) บรรทัดสอง แท็บ");
    expect(tsvCols[6]).toBe('2026-12-17 14:05');

    const csv = formatLogsAsCsv([entry]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const csvLines = csv.slice(1).split('\r\n');
    expect(csvLines[0]).toBe('ชื่อนักเรียน,คะแนน,เต็ม,สถานะ,รายการหัก,สรุปจาก AI,เวลา');
    expect(csvLines[1]).toContain('"\'=HYPERLINK(""evil"")"');
    expect(csvLines[1]).toContain(',8,10,หักคะแนน,');
    expect(csvLines[1]).toContain('"\'+SUM(A1)');

    expect(buildLogCsvFilename('ม.4/3', 'สอบกลางภาค', new Date(2026, 11, 17))).toMatch(
      /^gradex-log-.*2026-12-17\.csv$/,
    );
  });
});

describe('storageClient gradingLogs isolation', () => {
  function makeMemoryArea(initial: Record<string, unknown> = {}): {
    area: KeyValueArea;
    store: Record<string, unknown>;
  } {
    const store: Record<string, unknown> = { ...initial };
    const area: KeyValueArea = {
      async get(keys) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (k in store) out[k] = store[k];
        }
        return out;
      },
      async set(items) {
        Object.assign(store, items);
      },
    };
    return { area, store };
  }

  it('returns [] on empty or corrupted gradingLogs and saves under isolated key without touching gradingBank or aiConfig', async () => {
    const { area: emptyArea } = makeMemoryArea();
    const emptyClient = createStorageClient(emptyArea);
    expect(await emptyClient.loadGradingLogs()).toEqual([]);

    const { area: corruptArea } = makeMemoryArea({ gradingLogs: { broken: true } });
    const corruptClient = createStorageClient(corruptArea);
    expect(await corruptClient.loadGradingLogs()).toEqual([]);

    const { area, store } = makeMemoryArea({
      [STORAGE_KEYS.GRADING_BANK]: { sentinel: 'bank' },
      [STORAGE_KEYS.AI_CONFIG]: { geminiApiKey: 'secret-key' },
    });
    const client = createStorageClient(area);
    const entry = createGradingLogEntry({
      courseLabel: 'ม.4/3',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 'stu-1',
      studentName: 'Atipat',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-1',
      score: 9,
      maxScore: 10,
      deductions: ['1.6 โอที (-1)'],
      source: 'auto-loop',
      fillOk: true,
      isLate: false,
      updatedAt: 1700000000000,
    });

    await client.saveGradingLogs([entry]);
    expect(STORAGE_KEYS.GRADING_LOGS).toBe('gradingLogs');
    expect(store[STORAGE_KEYS.GRADING_BANK]).toEqual({ sentinel: 'bank' });
    expect(store[STORAGE_KEYS.AI_CONFIG]).toEqual({ geminiApiKey: 'secret-key' });
    expect(await client.loadGradingLogs()).toEqual([entry]);
  });
});
