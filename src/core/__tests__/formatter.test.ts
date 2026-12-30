import { describe, expect, it } from 'vitest';
import {
  buildEvaluationPrompt,
  formatCommentText,
  parseAiEvaluationResponse,
} from '../formatter';
import type { Assignment, CommentItem, Subject } from '../../models';

function makeComment(
  id: string,
  text: string,
  overrides: Partial<CommentItem> = {},
): CommentItem {
  return {
    id,
    text,
    scope: 'global',
    scoreMode: 'deduct',
    scoreValue: 1,
    order: 0,
    ...overrides,
  };
}

describe('formatCommentText', () => {
  const c1 = makeComment('c1', 'อธิบาย f');
  const c2 = makeComment('c2', 'ยังไม่ใช้ for');

  it('formats bullet separator without dash for 1 comment and with dash lines for 2+ comments', () => {
    expect(formatCommentText([c1], 'bullet')).toBe('อธิบาย f');
    expect(formatCommentText([c1, c2], 'bullet')).toBe('- อธิบาย f\n- ยังไม่ใช้ for');
  });

  it('formats newline separator', () => {
    expect(formatCommentText([c1, c2], 'newline')).toBe('อธิบาย f\nยังไม่ใช้ for');
  });

  it('formats comma separator', () => {
    expect(formatCommentText([c1, c2], 'comma')).toBe('อธิบาย f, ยังไม่ใช้ for');
  });

  it('appends trimmed extraNote on a new line or returns it alone when no comments are selected', () => {
    expect(formatCommentText([c1, c2], 'bullet', '  ตรวจรอบสอง  ')).toBe(
      '- อธิบาย f\n- ยังไม่ใช้ for\nตรวจรอบสอง',
    );
    expect(formatCommentText([], 'bullet', '  ส่งช้า  ')).toBe('ส่งช้า');
    expect(formatCommentText([c1], 'bullet', '   ')).toBe('อธิบาย f');
    expect(formatCommentText([], 'bullet')).toBe('');
  });
});

describe('buildEvaluationPrompt', () => {
  it('builds English-only prompt with rubricContext, short numeric comment IDs, idMap, and JSON schema', () => {
    const subject: Subject = {
      id: 'sub-1',
      name: 'Python พื้นฐาน',
      defaultMaxScore: 10,
      defaultScoringBase: 'max',
      rubricContext: 'เน้นการเขียนฟังก์ชันและการตั้งชื่อตัวแปร',
      order: 0,
    };
    const assignment: Assignment = {
      id: 'asn-1',
      subjectId: 'sub-1',
      name: 'Lab 2: Loop',
      rubricContext: 'ต้องใช้ for loop คำนวณผลรวม',
      order: 0,
    };
    const activeComments: CommentItem[] = [
      makeComment('c-asn', 'ยังไม่ใช้ for', {
        scope: 'assignment',
        subjectId: 'sub-1',
        assignmentId: 'asn-1',
        scoreMode: 'deduct',
        scoreValue: 2,
      }),
      makeComment('c-sub', 'อธิบาย f', {
        scope: 'subject',
        subjectId: 'sub-1',
        scoreMode: 'add',
        scoreValue: 1,
      }),
      makeComment('c-glb', 'ส่งงานไม่ครบ', {
        scope: 'global',
        scoreMode: 'set',
        scoreValue: 0,
      }),
    ];

    const prompt = buildEvaluationPrompt({ subject, assignment, activeComments });

    expect(prompt.systemInstruction).not.toMatch(/[\u0E00-\u0E7F]/);
    expect(prompt.systemInstruction).toContain('selectedCommentIds');
    expect(prompt.systemInstruction).toContain('summary');
    expect(prompt.systemInstruction).toMatch(/English only/i);

    expect(prompt.userPrompt).toContain('Python พื้นฐาน');
    expect(prompt.userPrompt).toContain('เน้นการเขียนฟังก์ชันและการตั้งชื่อตัวแปร');
    expect(prompt.userPrompt).toContain('Lab 2: Loop');
    expect(prompt.userPrompt).toContain('ต้องใช้ for loop คำนวณผลรวม');

    expect(prompt.idMap.get('1')).toBe('c-asn');
    expect(prompt.idMap.get('2')).toBe('c-sub');
    expect(prompt.idMap.get('3')).toBe('c-glb');
    expect(prompt.userPrompt).toContain('1|-2|"ยังไม่ใช้ for"');
    expect(prompt.userPrompt).toContain('2|+1|"อธิบาย f"');
    expect(prompt.userPrompt).toContain('3|=0|"ส่งงานไม่ครบ"');
    for (const comment of activeComments) {
      expect(prompt.userPrompt).not.toContain(comment.id);
    }

    expect(prompt.responseSchema).toEqual({
      type: 'object',
      properties: {
        selectedCommentIds: {
          type: 'array',
          items: { type: 'string' },
        },
        summary: { type: 'string' },
        suggestedExtraNote: { type: 'string' },
      },
      required: ['selectedCommentIds', 'summary'],
    });
  });
});

describe('parseAiEvaluationResponse', () => {
  const validIds = new Set(['c1', 'c2', 'c3']);

  it('parses valid raw JSON, deduplicates IDs preserving order, and strips hallucinated IDs', () => {
    const raw = JSON.stringify({
      selectedCommentIds: ['c2', 'hallucinated', 'c1', 'c2', 'other-bad'],
      summary: 'นักเรียนเขียนโค้ดถูกต้องส่วนใหญ่ แต่ยังขาดการใช้ loop',
      suggestedExtraNote: '  ควรเพิ่ม test case ขอบเขต  ',
    });

    expect(parseAiEvaluationResponse(raw, validIds)).toEqual({
      selectedCommentIds: ['c2', 'c1'],
      summary: 'นักเรียนเขียนโค้ดถูกต้องส่วนใหญ่ แต่ยังขาดการใช้ loop',
      suggestedExtraNote: 'ควรเพิ่ม test case ขอบเขต',
    });
  });

  it('maps short numeric string/integer IDs via idMap back to real comment IDs and deduplicates', () => {
    const idMap = new Map([
      ['1', 'c1'],
      ['2', 'c2'],
      ['3', 'c3'],
    ]);
    const raw = JSON.stringify({
      selectedCommentIds: ['2', 1, '99', 'c1', '2'],
      summary: 'Missing for loop and explanation.',
    });

    expect(parseAiEvaluationResponse(raw, validIds, idMap)).toEqual({
      selectedCommentIds: ['c2', 'c1'],
      summary: 'Missing for loop and explanation.',
    });
  });

  it('omits suggestedExtraNote when missing or whitespace-only', () => {
    const raw = JSON.stringify({
      selectedCommentIds: ['c1'],
      summary: 'งานเรียบร้อยดี',
      suggestedExtraNote: '   ',
    });

    const parsed = parseAiEvaluationResponse(raw, validIds);
    expect(parsed).toEqual({
      selectedCommentIds: ['c1'],
      summary: 'งานเรียบร้อยดี',
    });
    expect('suggestedExtraNote' in parsed).toBe(false);
  });

  it('parses JSON wrapped in markdown code fences', () => {
    const raw = [
      '```json',
      '{',
      '  "selectedCommentIds": ["c3", "bad-id"],',
      '  "summary": "ตรวจพบจุดที่ต้องปรับปรุง"',
      '}',
      '```',
    ].join('\n');

    expect(parseAiEvaluationResponse(raw, validIds)).toEqual({
      selectedCommentIds: ['c3'],
      summary: 'ตรวจพบจุดที่ต้องปรับปรุง',
    });
  });

  it('strips <think>...</think> blocks before parsing JSON', () => {
    const raw = `<think>กำลังวิเคราะห์โค้ดของนักเรียน...\nลองพิจารณา c1 และ c2</think>\n\`\`\`json\n{"selectedCommentIds":["c1","c1"],"summary":"ขาดการอธิบายฟังก์ชัน"}\n\`\`\``;

    expect(parseAiEvaluationResponse(raw, validIds)).toEqual({
      selectedCommentIds: ['c1'],
      summary: 'ขาดการอธิบายฟังก์ชัน',
    });
  });

  it('throws an explicit Error with a short excerpt (<= 160 chars) for unparseable non-JSON or missing summary', () => {
    const longBadText = `ไม่สามารถประเมินได้ ${'x'.repeat(300)}`;
    let caught: Error | null = null;
    try {
      parseAiEvaluationResponse(longBadText, validIds);
    } catch (err) {
      caught = err as Error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toContain('ไม่สามารถประเมินได้');
    expect(caught!.message.length).toBeLessThan(240);

    expect(() =>
      parseAiEvaluationResponse('{"selectedCommentIds":["c1"]}', validIds),
    ).toThrow(/summary/i);
  });
});
