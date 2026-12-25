import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_MCP_BRIDGE_URL,
  SCHEMA_VERSION,
  type AiConfig,
  type AppPreferences,
  type Assignment,
  type CommentFillMode,
  type CommentItem,
  type CommentScope,
  type CommentSeparator,
  type ContextMapping,
  type GradingBankData,
  type ScoreMode,
  type ScoringBase,
  type Subject,
} from './types';

const SCORE_MODES = new Set<ScoreMode>(['deduct', 'add', 'set', 'none']);
const SCORING_BASES = new Set<ScoringBase>(['max', 'zero']);
const COMMENT_SCOPES = new Set<CommentScope>(['global', 'subject', 'assignment']);
const COMMENT_SEPARATORS = new Set<CommentSeparator>(['newline', 'bullet', 'comma']);
const COMMENT_FILL_MODES = new Set<CommentFillMode>(['append', 'replace']);

const SEED_SUBJECT_ID = 'subj-python-basics';
const SEED_ASSIGNMENT_ID = 'assign-python-string-loop';
const SEED_MIDTERM_ASSIGNMENT_ID = 'assign-python-midterm';
const MIDTERM_RUBRIC_CONTEXT = [
  'สอบปฏิบัติกลางภาค (Python)',
  'กติกาการส่งงาน:',
  '- ข้อ 2: ต้องส่งทั้งภาพโค้ดโปรแกรมทั้งหมด และภาพผลลัพธ์ของโปรแกรม',
  '- ข้อ 4: ข้อมูลที่เหมือนกันทุกประการจะได้คะแนนเพียงครึ่งเดียว แม้ว่าจะถูกทั้งหมด',
  '- แสดงผลครบตามรูปแบบ: ชื่อพนักงาน, นามสกุล, ปีเกิด (พ.ศ./ค.ศ.), อายุ, ตำแหน่ง, ที่อยู่/ซอย/แขวง-ตำบล/เขต-อำเภอ/จังหวัด, เงินเดือน 3 เดือน, เงินเดือนรวม, โบนัส %, โอที, เงินเดือนที่ได้รับสุทธิ',
  'รายการคำนวณ:',
  '1.1 คำนวณเพื่อเปลี่ยนปีเกิดจาก ปี พ.ศ. เป็น ค.ศ. (พ.ศ. - 543)',
  '1.2 คำนวณอายุ',
  '1.3 คำนวณหาเงินเดือนรวม (เดือนที่ 1 + 2 + 3)',
  '1.4 นักเรียนกำหนดตัวเลขสำหรับโบนัส (%) เอง',
  '1.5 คำนวณเงินโบนัสตามเงื่อนไข if: ถ้าเงินเดือนรวมตั้งแต่เกณฑ์ที่นักเรียนกำหนดขึ้นไป คิดโบนัสตาม % จากเงินเดือนรวม (ข้อ 1.3)',
  '1.6 เงื่อนไขคำนวณโอที: ถ้าโอทีตั้งแต่ชั่วโมงที่นักเรียนกำหนดขึ้นไป คิดตามอัตราบาทต่อชั่วโมงที่กำหนด',
  '1.7 คำนวณเงินเดือนที่ได้รับสุทธิทั้งหมด (เงินเดือนรวม + โบนัส + โอที)',
].join('\n');
const MAX_CONTEXT_MAPPINGS = 100;
const FORBIDDEN_MAPPING_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeMappingKey(key: string): boolean {
  return key.trim().length > 0 && !FORBIDDEN_MAPPING_KEYS.has(key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function cloneSubject(subject: Subject): Subject {
  return {
    id: subject.id,
    name: subject.name,
    defaultMaxScore: subject.defaultMaxScore,
    defaultScoringBase: subject.defaultScoringBase,
    ...(subject.rubricContext !== undefined ? { rubricContext: subject.rubricContext } : {}),
    order: subject.order,
  };
}

function cloneAssignment(assignment: Assignment, subjectIdOverride?: string): Assignment {
  return {
    id: assignment.id,
    subjectId: subjectIdOverride ?? assignment.subjectId,
    name: assignment.name,
    ...(assignment.maxScore !== undefined ? { maxScore: assignment.maxScore } : {}),
    ...(assignment.scoringBase !== undefined ? { scoringBase: assignment.scoringBase } : {}),
    ...(assignment.rubricContext !== undefined ? { rubricContext: assignment.rubricContext } : {}),
    order: assignment.order,
  };
}

function cloneComment(
  comment: CommentItem,
  subjectIdOverride?: string,
  assignmentIdOverride?: string,
): CommentItem {
  const subjectId =
    comment.scope === 'global' ? undefined : (subjectIdOverride ?? comment.subjectId);
  const assignmentId =
    comment.scope === 'assignment' ? (assignmentIdOverride ?? comment.assignmentId) : undefined;

  return {
    id: comment.id,
    text: comment.text,
    scope: comment.scope,
    ...(subjectId !== undefined ? { subjectId } : {}),
    ...(assignmentId !== undefined ? { assignmentId } : {}),
    scoreMode: comment.scoreMode,
    scoreValue: comment.scoreValue,
    order: comment.order,
  };
}

function clonePreferences(
  prefs: AppPreferences,
  validSubjectIds?: Set<string>,
  validAssignmentMap?: Map<string, Assignment>,
): AppPreferences {
  let lastSelectedSubjectId = prefs.lastSelectedSubjectId;
  let lastSelectedAssignmentId = prefs.lastSelectedAssignmentId;

  if (validSubjectIds && lastSelectedSubjectId !== undefined && !validSubjectIds.has(lastSelectedSubjectId)) {
    lastSelectedSubjectId = undefined;
    lastSelectedAssignmentId = undefined;
  }

  if (validAssignmentMap && lastSelectedAssignmentId !== undefined) {
    const selectedAssignment = validAssignmentMap.get(lastSelectedAssignmentId);
    if (
      !selectedAssignment ||
      (lastSelectedSubjectId !== undefined && selectedAssignment.subjectId !== lastSelectedSubjectId)
    ) {
      lastSelectedAssignmentId = undefined;
    }
  }

  let contextMappings: Record<string, ContextMapping> | undefined;
  if (prefs.contextMappings !== undefined) {
    const cleaned: Record<string, ContextMapping> = {};
    for (const [key, entry] of Object.entries(prefs.contextMappings)) {
      if (!isSafeMappingKey(key) || !entry || typeof entry.subjectId !== 'string') {
        continue;
      }
      if (validSubjectIds && !validSubjectIds.has(entry.subjectId)) {
        continue;
      }
      let assignmentId = entry.assignmentId;
      if (validAssignmentMap && assignmentId !== undefined) {
        const asn = validAssignmentMap.get(assignmentId);
        if (!asn || asn.subjectId !== entry.subjectId) {
          assignmentId = undefined;
        }
      }
      cleaned[key] = {
        subjectId: entry.subjectId,
        ...(assignmentId !== undefined ? { assignmentId } : {}),
      };
    }
    contextMappings = cleaned;
  }

  return {
    separator: prefs.separator,
    commentFillMode: prefs.commentFillMode,
    autoResetOnStudentChange: prefs.autoResetOnStudentChange,
    autoDetectMaxScore: prefs.autoDetectMaxScore,
    quickScores: [...prefs.quickScores],
    ...(lastSelectedSubjectId !== undefined ? { lastSelectedSubjectId } : {}),
    ...(lastSelectedAssignmentId !== undefined ? { lastSelectedAssignmentId } : {}),
    ...(prefs.aiPanelExpanded !== undefined ? { aiPanelExpanded: prefs.aiPanelExpanded } : {}),
    ...(prefs.fillCommentEnabled !== undefined
      ? { fillCommentEnabled: prefs.fillCommentEnabled }
      : {}),
    ...(prefs.autoPostComment !== undefined ? { autoPostComment: prefs.autoPostComment } : {}),
    ...(prefs.autoNextStudent !== undefined ? { autoNextStudent: prefs.autoNextStudent } : {}),
    ...(prefs.skipGradedInAutoLoop !== undefined
      ? { skipGradedInAutoLoop: prefs.skipGradedInAutoLoop }
      : {}),
    ...(prefs.autoLatePenaltyEnabled !== undefined
      ? { autoLatePenaltyEnabled: prefs.autoLatePenaltyEnabled }
      : {}),
    ...(prefs.latePenaltyPoints !== undefined ? { latePenaltyPoints: prefs.latePenaltyPoints } : {}),
    ...(prefs.autoMatchContext !== undefined ? { autoMatchContext: prefs.autoMatchContext } : {}),
    ...(contextMappings !== undefined ? { contextMappings } : {}),
    ...(prefs.cursorScale !== undefined ? { cursorScale: prefs.cursorScale } : {}),
  };
}

function sanitizeGradingBank(data: GradingBankData): GradingBankData {
  const subjects = data.subjects.map(cloneSubject);
  const subjectIds = new Set(subjects.map((s) => s.id));
  const assignments = data.assignments.map((a) => cloneAssignment(a));
  const assignmentMap = new Map(assignments.map((a) => [a.id, a]));
  const comments = data.comments.map((c) => cloneComment(c));

  return {
    schemaVersion: SCHEMA_VERSION,
    subjects,
    assignments,
    comments,
    preferences: clonePreferences(data.preferences, subjectIds, assignmentMap),
  };
}

export function createSeedGradingBank(): GradingBankData {
  return {
    schemaVersion: SCHEMA_VERSION,
    subjects: [
      {
        id: SEED_SUBJECT_ID,
        name: 'Python พื้นฐาน',
        defaultMaxScore: 10,
        defaultScoringBase: 'max',
        order: 0,
      },
    ],
    assignments: [
      {
        id: SEED_ASSIGNMENT_ID,
        subjectId: SEED_SUBJECT_ID,
        name: 'Lab ตัวอย่าง - String & Loop',
        order: 0,
      },
      {
        id: SEED_MIDTERM_ASSIGNMENT_ID,
        subjectId: SEED_SUBJECT_ID,
        name: 'สอบกลางภาค',
        maxScore: 10,
        scoringBase: 'max',
        rubricContext: MIDTERM_RUBRIC_CONTEXT,
        order: 1,
      },
    ],
    comments: [
      {
        id: 'cmt-global-incomplete',
        text: 'ส่งงานไม่ครบ',
        scope: 'global',
        scoreMode: 'deduct',
        scoreValue: 2,
        order: 0,
      },
      {
        id: 'cmt-subj-no-c',
        text: 'เรียน python ไม่ใช้ภาษา c',
        scope: 'subject',
        subjectId: SEED_SUBJECT_ID,
        scoreMode: 'set',
        scoreValue: 0,
        order: 0,
      },
      {
        id: 'cmt-subj-thai-var',
        text: 'ตัวแปรไม่ใช่ภาษาไทย',
        scope: 'subject',
        subjectId: SEED_SUBJECT_ID,
        scoreMode: 'deduct',
        scoreValue: 1,
        order: 1,
      },
      {
        id: 'cmt-assign-explain-f',
        text: 'อธิบาย f',
        scope: 'assignment',
        subjectId: SEED_SUBJECT_ID,
        assignmentId: SEED_ASSIGNMENT_ID,
        scoreMode: 'none',
        scoreValue: 0,
        order: 0,
      },
      {
        id: 'cmt-assign-no-for',
        text: 'ยังไม่ใช้ for',
        scope: 'assignment',
        subjectId: SEED_SUBJECT_ID,
        assignmentId: SEED_ASSIGNMENT_ID,
        scoreMode: 'deduct',
        scoreValue: 2,
        order: 1,
      },
      {
        id: 'cmt-assign-what-replace',
        text: 'อะไรคือ .replace',
        scope: 'assignment',
        subjectId: SEED_SUBJECT_ID,
        assignmentId: SEED_ASSIGNMENT_ID,
        scoreMode: 'none',
        scoreValue: 0,
        order: 2,
      },
      ...[
        ['cmt-midterm-no-code-img', 'ไม่ส่งภาพโค้ดโปรแกรมทั้งหมด'],
        ['cmt-midterm-no-output-img', 'ไม่ส่งภาพผลลัพธ์ของโปรแกรม'],
        ['cmt-midterm-duplicate-half', 'ข้อมูลเหมือนกันทุกประการ (ได้ครึ่งคะแนน)'],
        ['cmt-midterm-format-incomplete', 'รูปแบบผลลัพธ์ไม่ครบตามโจทย์'],
        ['cmt-midterm-1-1-year', '1.1 คำนวณปีเกิด ค.ศ. ผิด'],
        ['cmt-midterm-1-2-age', '1.2 คำนวณอายุผิด'],
        ['cmt-midterm-1-3-total-salary', '1.3 คำนวณเงินเดือนรวมผิด'],
        ['cmt-midterm-1-5-bonus', '1.4-1.5 เงื่อนไข/คำนวณโบนัสผิด'],
        ['cmt-midterm-1-6-ot', '1.6 เงื่อนไข/คำนวณโอทีผิด'],
        ['cmt-midterm-1-7-net', '1.7 คำนวณเงินเดือนสุทธิผิด'],
        ['cmt-midterm-explain-f', 'อธิบาย f'],
      ].map(([id, text], order) => ({
        id,
        text,
        scope: 'assignment' as const,
        subjectId: SEED_SUBJECT_ID,
        assignmentId: SEED_MIDTERM_ASSIGNMENT_ID,
        scoreMode: 'none' as const,
        scoreValue: 0,
        order,
      })),
    ],
    preferences: {
      separator: 'bullet',
      commentFillMode: 'append',
      autoResetOnStudentChange: true,
      autoDetectMaxScore: true,
      quickScores: [10, 8, 5, 0],
      lastSelectedSubjectId: SEED_SUBJECT_ID,
      lastSelectedAssignmentId: SEED_ASSIGNMENT_ID,
      aiPanelExpanded: false,
    },
  };
}

export function createDefaultAiConfig(): AiConfig {
  return {
    provider: 'gemini',
    geminiApiKey: '',
    geminiModel: DEFAULT_GEMINI_MODEL,
    localBaseUrl: DEFAULT_LOCAL_BASE_URL,
    localApiFormat: 'openai',
    localModel: '',
    mcpBridgeUrl: DEFAULT_MCP_BRIDGE_URL,
  };
}

function validateSubject(raw: unknown, seenIds: Set<string>): { ok: true; value: Subject } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'ข้อมูลรายวิชาไม่ถูกต้อง' };
  }
  if (!isNonEmptyString(raw.id)) {
    return { ok: false, error: 'รหัสรายวิชาต้องไม่ว่าง' };
  }
  if (seenIds.has(raw.id)) {
    return { ok: false, error: `พบรหัสวิชาซ้ำ: ${raw.id}` };
  }
  if (!isNonEmptyString(raw.name)) {
    return { ok: false, error: 'ชื่อรายวิชาต้องไม่ว่าง' };
  }
  if (!isNonNegativeNumber(raw.defaultMaxScore)) {
    return { ok: false, error: 'คะแนนเต็มเริ่มต้นของรายวิชาต้องเป็นตัวเลขที่ไม่ติดลบ' };
  }
  if (!SCORING_BASES.has(raw.defaultScoringBase as ScoringBase)) {
    return { ok: false, error: 'ฐานคะแนนเริ่มต้นของรายวิชาไม่ถูกต้อง' };
  }
  if (raw.rubricContext !== undefined && typeof raw.rubricContext !== 'string') {
    return { ok: false, error: 'คำอธิบายเกณฑ์รายวิชาต้องเป็นข้อความ' };
  }
  if (!isFiniteNumber(raw.order)) {
    return { ok: false, error: 'ลำดับรายวิชาไม่ถูกต้อง' };
  }

  seenIds.add(raw.id);
  return {
    ok: true,
    value: {
      id: raw.id,
      name: raw.name,
      defaultMaxScore: raw.defaultMaxScore,
      defaultScoringBase: raw.defaultScoringBase as ScoringBase,
      ...(raw.rubricContext !== undefined ? { rubricContext: raw.rubricContext } : {}),
      order: raw.order,
    },
  };
}

function validateAssignment(
  raw: unknown,
  seenIds: Set<string>,
  subjectIds: Set<string>,
): { ok: true; value: Assignment } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'ข้อมูลใบงานไม่ถูกต้อง' };
  }
  if (!isNonEmptyString(raw.id)) {
    return { ok: false, error: 'รหัสใบงานต้องไม่ว่าง' };
  }
  if (seenIds.has(raw.id)) {
    return { ok: false, error: `พบรหัสใบงานซ้ำ: ${raw.id}` };
  }
  if (!isNonEmptyString(raw.subjectId) || !subjectIds.has(raw.subjectId)) {
    return { ok: false, error: 'พบใบงานที่อ้างอิงรายวิชาที่ไม่มีอยู่' };
  }
  if (!isNonEmptyString(raw.name)) {
    return { ok: false, error: 'ชื่อใบงานต้องไม่ว่าง' };
  }
  if (raw.maxScore !== undefined && !isNonNegativeNumber(raw.maxScore)) {
    return { ok: false, error: 'คะแนนเต็มของใบงานต้องเป็นตัวเลขที่ไม่ติดลบ' };
  }
  if (raw.scoringBase !== undefined && !SCORING_BASES.has(raw.scoringBase as ScoringBase)) {
    return { ok: false, error: 'ฐานคะแนนของใบงานไม่ถูกต้อง' };
  }
  if (raw.rubricContext !== undefined && typeof raw.rubricContext !== 'string') {
    return { ok: false, error: 'คำอธิบายเกณฑ์ใบงานต้องเป็นข้อความ' };
  }
  if (!isFiniteNumber(raw.order)) {
    return { ok: false, error: 'ลำดับใบงานไม่ถูกต้อง' };
  }

  seenIds.add(raw.id);
  return {
    ok: true,
    value: {
      id: raw.id,
      subjectId: raw.subjectId,
      name: raw.name,
      ...(raw.maxScore !== undefined ? { maxScore: raw.maxScore } : {}),
      ...(raw.scoringBase !== undefined ? { scoringBase: raw.scoringBase as ScoringBase } : {}),
      ...(raw.rubricContext !== undefined ? { rubricContext: raw.rubricContext } : {}),
      order: raw.order,
    },
  };
}

function validateComment(
  raw: unknown,
  seenIds: Set<string>,
  subjectIds: Set<string>,
  assignmentMap: Map<string, Assignment>,
): { ok: true; value: CommentItem } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'ข้อมูลคอมเมนต์ไม่ถูกต้อง' };
  }
  if (!isNonEmptyString(raw.id)) {
    return { ok: false, error: 'รหัสคอมเมนต์ต้องไม่ว่าง' };
  }
  if (seenIds.has(raw.id)) {
    return { ok: false, error: `พบรหัสคอมเมนต์ซ้ำ: ${raw.id}` };
  }
  if (!isNonEmptyString(raw.text)) {
    return { ok: false, error: 'ข้อความคอมเมนต์ต้องไม่ว่าง' };
  }
  if (!COMMENT_SCOPES.has(raw.scope as CommentScope)) {
    return { ok: false, error: 'ขอบเขตคอมเมนต์ไม่ถูกต้อง' };
  }
  if (!SCORE_MODES.has(raw.scoreMode as ScoreMode)) {
    return { ok: false, error: 'รูปแบบการคิดคะแนนของคอมเมนต์ไม่ถูกต้อง' };
  }
  if (!isNonNegativeNumber(raw.scoreValue)) {
    return { ok: false, error: 'ค่าคะแนนของคอมเมนต์ต้องเป็นตัวเลขที่ไม่ติดลบ' };
  }
  if (!isFiniteNumber(raw.order)) {
    return { ok: false, error: 'ลำดับคอมเมนต์ไม่ถูกต้อง' };
  }

  const scope = raw.scope as CommentScope;
  let subjectId: string | undefined;
  let assignmentId: string | undefined;

  if (scope === 'subject' || scope === 'assignment') {
    if (!isNonEmptyString(raw.subjectId) || !subjectIds.has(raw.subjectId)) {
      return { ok: false, error: 'พบคอมเมนต์ที่อ้างอิงรายวิชาที่ไม่มีอยู่' };
    }
    subjectId = raw.subjectId;
  }

  if (scope === 'assignment') {
    if (!isNonEmptyString(raw.assignmentId)) {
      return { ok: false, error: 'คอมเมนต์ระดับใบงานต้องระบุรหัสใบงาน' };
    }
    const assignment = assignmentMap.get(raw.assignmentId);
    if (!assignment) {
      return { ok: false, error: 'พบคอมเมนต์ที่อ้างอิงใบงานที่ไม่มีอยู่' };
    }
    if (assignment.subjectId !== subjectId) {
      return { ok: false, error: 'พบคอมเมนต์ที่อ้างอิงใบงานไม่ตรงกับรายวิชา' };
    }
    assignmentId = raw.assignmentId;
  }

  seenIds.add(raw.id);
  return {
    ok: true,
    value: {
      id: raw.id,
      text: raw.text,
      scope,
      ...(subjectId !== undefined ? { subjectId } : {}),
      ...(assignmentId !== undefined ? { assignmentId } : {}),
      scoreMode: raw.scoreMode as ScoreMode,
      scoreValue: raw.scoreValue,
      order: raw.order,
    },
  };
}

function validatePreferences(
  raw: unknown,
  subjectIds: Set<string>,
  assignmentMap: Map<string, Assignment>,
): { ok: true; value: AppPreferences } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'ข้อมูลการตั้งค่าไม่ถูกต้อง' };
  }
  if (!COMMENT_SEPARATORS.has(raw.separator as CommentSeparator)) {
    return { ok: false, error: 'รูปแบบตัวคั่นคอมเมนต์ไม่ถูกต้อง' };
  }
  if (!COMMENT_FILL_MODES.has(raw.commentFillMode as CommentFillMode)) {
    return { ok: false, error: 'โหมดการกรอกคอมเมนต์ไม่ถูกต้อง' };
  }
  if (typeof raw.autoResetOnStudentChange !== 'boolean') {
    return { ok: false, error: 'ค่า autoResetOnStudentChange ต้องเป็น boolean' };
  }
  if (typeof raw.autoDetectMaxScore !== 'boolean') {
    return { ok: false, error: 'ค่า autoDetectMaxScore ต้องเป็น boolean' };
  }
  if (!Array.isArray(raw.quickScores) || !raw.quickScores.every(isNonNegativeNumber)) {
    return { ok: false, error: 'ปุ่มลัดคะแนนต้องเป็นรายการตัวเลขที่ไม่ติดลบ' };
  }
  if (raw.lastSelectedSubjectId !== undefined && typeof raw.lastSelectedSubjectId !== 'string') {
    return { ok: false, error: 'lastSelectedSubjectId ต้องเป็นข้อความ' };
  }
  if (raw.lastSelectedAssignmentId !== undefined && typeof raw.lastSelectedAssignmentId !== 'string') {
    return { ok: false, error: 'lastSelectedAssignmentId ต้องเป็นข้อความ' };
  }
  if (raw.aiPanelExpanded !== undefined && typeof raw.aiPanelExpanded !== 'boolean') {
    return { ok: false, error: 'aiPanelExpanded ต้องเป็น boolean' };
  }
  if (raw.fillCommentEnabled !== undefined && typeof raw.fillCommentEnabled !== 'boolean') {
    return { ok: false, error: 'fillCommentEnabled ต้องเป็น boolean' };
  }
  if (raw.autoPostComment !== undefined && typeof raw.autoPostComment !== 'boolean') {
    return { ok: false, error: 'autoPostComment ต้องเป็น boolean' };
  }
  if (raw.autoNextStudent !== undefined && typeof raw.autoNextStudent !== 'boolean') {
    return { ok: false, error: 'autoNextStudent ต้องเป็น boolean' };
  }
  if (raw.skipGradedInAutoLoop !== undefined && typeof raw.skipGradedInAutoLoop !== 'boolean') {
    return { ok: false, error: 'skipGradedInAutoLoop ต้องเป็น boolean' };
  }
  if (raw.autoLatePenaltyEnabled !== undefined && typeof raw.autoLatePenaltyEnabled !== 'boolean') {
    return { ok: false, error: 'autoLatePenaltyEnabled ต้องเป็น boolean' };
  }
  if (raw.latePenaltyPoints !== undefined && !isNonNegativeNumber(raw.latePenaltyPoints)) {
    return { ok: false, error: 'คะแนนที่หักเมื่อส่งช้าต้องเป็นตัวเลขที่ไม่ติดลบ' };
  }
  if (raw.autoMatchContext !== undefined && typeof raw.autoMatchContext !== 'boolean') {
    return { ok: false, error: 'autoMatchContext ต้องเป็น boolean' };
  }
  if (
    raw.cursorScale !== undefined &&
    (!isFiniteNumber(raw.cursorScale) || raw.cursorScale < 0.75 || raw.cursorScale > 2.5)
  ) {
    return { ok: false, error: 'ขนาดเคอร์เซอร์ต้องอยู่ระหว่าง 0.75 ถึง 2.5' };
  }

  let validatedMappings: Record<string, ContextMapping> | undefined;
  if (raw.contextMappings !== undefined) {
    if (!isPlainObject(raw.contextMappings)) {
      return { ok: false, error: 'contextMappings ต้องเป็นอ็อบเจกต์' };
    }
    validatedMappings = {};
    for (const [key, entry] of Object.entries(raw.contextMappings)) {
      if (FORBIDDEN_MAPPING_KEYS.has(key)) continue;
      if (!isPlainObject(entry) || !isNonEmptyString(entry.subjectId)) {
        return { ok: false, error: `รายการ contextMappings "${key}" ไม่ถูกต้อง` };
      }
      if (entry.assignmentId !== undefined && !isNonEmptyString(entry.assignmentId)) {
        return { ok: false, error: `assignmentId ใน contextMappings "${key}" ไม่ถูกต้อง` };
      }
      validatedMappings[key] = {
        subjectId: entry.subjectId,
        ...(entry.assignmentId !== undefined ? { assignmentId: entry.assignmentId } : {}),
      };
    }
  }

  const prefs: AppPreferences = {
    separator: raw.separator as CommentSeparator,
    commentFillMode: raw.commentFillMode as CommentFillMode,
    autoResetOnStudentChange: raw.autoResetOnStudentChange,
    autoDetectMaxScore: raw.autoDetectMaxScore,
    quickScores: [...raw.quickScores],
    ...(raw.lastSelectedSubjectId !== undefined ? { lastSelectedSubjectId: raw.lastSelectedSubjectId } : {}),
    ...(raw.lastSelectedAssignmentId !== undefined
      ? { lastSelectedAssignmentId: raw.lastSelectedAssignmentId }
      : {}),
    ...(raw.aiPanelExpanded !== undefined ? { aiPanelExpanded: raw.aiPanelExpanded } : {}),
    ...(raw.fillCommentEnabled !== undefined
      ? { fillCommentEnabled: raw.fillCommentEnabled }
      : {}),
    ...(raw.autoPostComment !== undefined ? { autoPostComment: raw.autoPostComment } : {}),
    ...(raw.autoNextStudent !== undefined ? { autoNextStudent: raw.autoNextStudent } : {}),
    ...(raw.skipGradedInAutoLoop !== undefined
      ? { skipGradedInAutoLoop: raw.skipGradedInAutoLoop }
      : {}),
    ...(raw.autoLatePenaltyEnabled !== undefined
      ? { autoLatePenaltyEnabled: raw.autoLatePenaltyEnabled }
      : {}),
    ...(raw.latePenaltyPoints !== undefined ? { latePenaltyPoints: raw.latePenaltyPoints } : {}),
    ...(raw.autoMatchContext !== undefined ? { autoMatchContext: raw.autoMatchContext } : {}),
    ...(validatedMappings !== undefined ? { contextMappings: validatedMappings } : {}),
    ...(raw.cursorScale !== undefined ? { cursorScale: raw.cursorScale } : {}),
  };

  return {
    ok: true,
    value: clonePreferences(prefs, subjectIds, assignmentMap),
  };
}

/**
 * Validates unknown JSON input against GradingBankData schema and referential integrity.
 */
export function validateGradingBank(
  raw: unknown,
): { ok: true; data: GradingBankData } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'ข้อมูลไม่ถูกต้อง: รูปแบบต้องเป็นอ็อบเจกต์ JSON' };
  }
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    return { ok: false, error: 'ไม่รองรับ schemaVersion (ต้องเป็นเวอร์ชัน 1)' };
  }
  if (!Array.isArray(raw.subjects)) {
    return { ok: false, error: 'ข้อมูลไม่ถูกต้อง: subjects ต้องเป็นรายการ' };
  }
  if (!Array.isArray(raw.assignments)) {
    return { ok: false, error: 'ข้อมูลไม่ถูกต้อง: assignments ต้องเป็นรายการ' };
  }
  if (!Array.isArray(raw.comments)) {
    return { ok: false, error: 'ข้อมูลไม่ถูกต้อง: comments ต้องเป็นรายการ' };
  }

  const subjectIds = new Set<string>();
  const subjects: Subject[] = [];
  for (const item of raw.subjects) {
    const res = validateSubject(item, subjectIds);
    if (!res.ok) return res;
    subjects.push(res.value);
  }

  const assignmentIds = new Set<string>();
  const assignments: Assignment[] = [];
  const assignmentMap = new Map<string, Assignment>();
  for (const item of raw.assignments) {
    const res = validateAssignment(item, assignmentIds, subjectIds);
    if (!res.ok) return res;
    assignments.push(res.value);
    assignmentMap.set(res.value.id, res.value);
  }

  const commentIds = new Set<string>();
  const comments: CommentItem[] = [];
  for (const item of raw.comments) {
    const res = validateComment(item, commentIds, subjectIds, assignmentMap);
    if (!res.ok) return res;
    comments.push(res.value);
  }

  const prefsRes = validatePreferences(raw.preferences, subjectIds, assignmentMap);
  if (!prefsRes.ok) return prefsRes;

  return {
    ok: true,
    data: {
      schemaVersion: SCHEMA_VERSION,
      subjects,
      assignments,
      comments,
      preferences: prefsRes.value,
    },
  };
}

/**
 * Serializes GradingBankData to pretty JSON using an explicit field whitelist so secrets
 * such as geminiApiKey or aiConfig can never leak into exports.
 */
export function serializeGradingBankExport(data: GradingBankData): string {
  return JSON.stringify(sanitizeGradingBank(data), null, 2);
}

function ensureUniqueId(baseId: string, usedIds: Set<string>): string {
  if (!usedIds.has(baseId)) {
    return baseId;
  }
  let suffix = 2;
  while (usedIds.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}-${suffix}`;
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

function commentSignature(comment: CommentItem): string {
  return [
    comment.scope,
    comment.subjectId ?? '',
    comment.assignmentId ?? '',
    comment.text.trim(),
  ].join('\0');
}

/**
 * Merges non-duplicate subjects, assignments, and comments from `incoming` into `existing`
 * while preserving existing items, existing preferences, unique IDs, and valid foreign keys.
 */
export function mergeGradingBank(
  existing: GradingBankData,
  incoming: GradingBankData,
): GradingBankData {
  const base = sanitizeGradingBank(existing);
  const subjects = [...base.subjects];
  const subjectIds = new Set(subjects.map((s) => s.id));
  const subjectByName = new Map(subjects.map((s) => [normalizeKey(s.name), s.id]));
  const subjectIdRemap = new Map<string, string>();

  for (const incSub of incoming.subjects) {
    const existingNameMatchId = subjectByName.get(normalizeKey(incSub.name));
    if (existingNameMatchId !== undefined) {
      subjectIdRemap.set(incSub.id, existingNameMatchId);
      continue;
    }

    const nextId = ensureUniqueId(incSub.id, subjectIds);
    const cloned = cloneSubject({ ...incSub, id: nextId });
    subjects.push(cloned);
    subjectIds.add(cloned.id);
    subjectByName.set(normalizeKey(cloned.name), cloned.id);
    subjectIdRemap.set(incSub.id, cloned.id);
  }

  const assignments = [...base.assignments];
  const assignmentMap = new Map(assignments.map((a) => [a.id, a]));
  const usedAssignmentIds = new Set(assignmentMap.keys());
  const assignmentByKey = new Map(
    assignments.map((a) => [`${a.subjectId}\0${normalizeKey(a.name)}`, a.id]),
  );
  const assignmentIdRemap = new Map<string, string>();

  for (const incAsn of incoming.assignments) {
    const resolvedSubjectId = subjectIdRemap.get(incAsn.subjectId) ?? incAsn.subjectId;
    if (!subjectIds.has(resolvedSubjectId)) {
      continue;
    }

    const asnKey = `${resolvedSubjectId}\0${normalizeKey(incAsn.name)}`;
    const existingNameMatchId = assignmentByKey.get(asnKey);
    if (existingNameMatchId !== undefined) {
      assignmentIdRemap.set(incAsn.id, existingNameMatchId);
      continue;
    }

    const nextId = ensureUniqueId(incAsn.id, usedAssignmentIds);
    const cloned = cloneAssignment({ ...incAsn, id: nextId }, resolvedSubjectId);
    assignments.push(cloned);
    usedAssignmentIds.add(cloned.id);
    assignmentMap.set(cloned.id, cloned);
    assignmentByKey.set(asnKey, cloned.id);
    assignmentIdRemap.set(incAsn.id, cloned.id);
  }

  const comments = [...base.comments];
  const commentIds = new Set(comments.map((c) => c.id));
  const commentSignatures = new Set(comments.map(commentSignature));

  for (const incCmt of incoming.comments) {
    const resolvedSubjectId =
      incCmt.scope === 'global'
        ? undefined
        : incCmt.subjectId !== undefined
          ? (subjectIdRemap.get(incCmt.subjectId) ?? incCmt.subjectId)
          : undefined;
    const resolvedAssignmentId =
      incCmt.scope === 'assignment' && incCmt.assignmentId !== undefined
        ? (assignmentIdRemap.get(incCmt.assignmentId) ?? incCmt.assignmentId)
        : undefined;

    if (incCmt.scope === 'subject') {
      if (!resolvedSubjectId || !subjectIds.has(resolvedSubjectId)) {
        continue;
      }
    } else if (incCmt.scope === 'assignment') {
      if (!resolvedSubjectId || !subjectIds.has(resolvedSubjectId) || !resolvedAssignmentId) {
        continue;
      }
      const targetAssignment = assignmentMap.get(resolvedAssignmentId);
      if (!targetAssignment || targetAssignment.subjectId !== resolvedSubjectId) {
        continue;
      }
    }

    const remapped = cloneComment(incCmt, resolvedSubjectId, resolvedAssignmentId);
    const sig = commentSignature(remapped);
    if (commentSignatures.has(sig)) {
      continue;
    }

    const nextId = ensureUniqueId(remapped.id, commentIds);
    const finalComment = nextId === remapped.id ? remapped : { ...remapped, id: nextId };
    comments.push(finalComment);
    commentIds.add(finalComment.id);
    commentSignatures.add(sig);
  }

  let mergedPreferences = base.preferences;
  if (base.preferences.contextMappings !== undefined || incoming.preferences.contextMappings !== undefined) {
    const mergedMappings: Record<string, ContextMapping> = {
      ...(base.preferences.contextMappings ?? {}),
    };
    let count = Object.keys(mergedMappings).length;
    for (const [key, entry] of Object.entries(incoming.preferences.contextMappings ?? {})) {
      if (count >= MAX_CONTEXT_MAPPINGS) {
        break;
      }
      if (
        !isSafeMappingKey(key) ||
        Object.prototype.hasOwnProperty.call(mergedMappings, key) ||
        !entry ||
        typeof entry.subjectId !== 'string'
      ) {
        continue;
      }
      const resolvedSubjectId = subjectIdRemap.get(entry.subjectId) ?? entry.subjectId;
      if (!subjectIds.has(resolvedSubjectId)) {
        continue;
      }
      let resolvedAssignmentId: string | undefined;
      if (entry.assignmentId !== undefined) {
        const candidateAsnId = assignmentIdRemap.get(entry.assignmentId) ?? entry.assignmentId;
        const targetAssignment = assignmentMap.get(candidateAsnId);
        if (targetAssignment && targetAssignment.subjectId === resolvedSubjectId) {
          resolvedAssignmentId = candidateAsnId;
        }
      }
      mergedMappings[key] = {
        subjectId: resolvedSubjectId,
        ...(resolvedAssignmentId !== undefined ? { assignmentId: resolvedAssignmentId } : {}),
      };
      count += 1;
    }
    mergedPreferences = {
      ...base.preferences,
      contextMappings: mergedMappings,
    };
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    subjects,
    assignments,
    comments,
    preferences: clonePreferences(mergedPreferences, subjectIds, assignmentMap),
  };
}

/**
 * Deletes a subject along with all its assignments, scoped comments, and stale selection prefs.
 */
export function deleteSubjectCascade(
  data: GradingBankData,
  subjectId: string,
): GradingBankData {
  const deletedAssignmentIds = new Set(
    data.assignments.filter((a) => a.subjectId === subjectId).map((a) => a.id),
  );

  const subjects = data.subjects.filter((s) => s.id !== subjectId).map(cloneSubject);
  const assignments = data.assignments
    .filter((a) => a.subjectId !== subjectId)
    .map((a) => cloneAssignment(a));
  const comments = data.comments
    .filter((c) => {
      if (c.scope === 'global') return true;
      if (c.subjectId === subjectId) return false;
      if (c.scope === 'assignment' && c.assignmentId && deletedAssignmentIds.has(c.assignmentId)) {
        return false;
      }
      return true;
    })
    .map((c) => cloneComment(c));

  const subjectIds = new Set(subjects.map((s) => s.id));
  const assignmentMap = new Map(assignments.map((a) => [a.id, a]));

  return {
    schemaVersion: SCHEMA_VERSION,
    subjects,
    assignments,
    comments,
    preferences: clonePreferences(data.preferences, subjectIds, assignmentMap),
  };
}

/**
 * Deletes an assignment along with all assignment-scoped comments and stale assignment selection.
 */
export function deleteAssignmentCascade(
  data: GradingBankData,
  assignmentId: string,
): GradingBankData {
  const subjects = data.subjects.map(cloneSubject);
  const assignments = data.assignments
    .filter((a) => a.id !== assignmentId)
    .map((a) => cloneAssignment(a));
  const comments = data.comments
    .filter((c) => !(c.scope === 'assignment' && c.assignmentId === assignmentId))
    .map((c) => cloneComment(c));

  const subjectIds = new Set(subjects.map((s) => s.id));
  const assignmentMap = new Map(assignments.map((a) => [a.id, a]));

  return {
    schemaVersion: SCHEMA_VERSION,
    subjects,
    assignments,
    comments,
    preferences: clonePreferences(data.preferences, subjectIds, assignmentMap),
  };
}

/**
 * Duplicates an assignment (maxScore, scoringBase, rubricContext) along with all
 * its assignment-scoped comments and score rules under fresh IDs.
 */
export function duplicateAssignment(
  data: GradingBankData,
  assignmentId: string,
): { bank: GradingBankData; created: Assignment } | null {
  const source = data.assignments.find((a) => a.id === assignmentId);
  if (!source) {
    return null;
  }

  const subjects = data.subjects.map(cloneSubject);
  const assignments = data.assignments.map((a) => cloneAssignment(a));
  const comments = data.comments.map((c) => cloneComment(c));

  const usedAssignmentIds = new Set(assignments.map((a) => a.id));
  const nextAssignmentId = ensureUniqueId(`${source.id}-copy`, usedAssignmentIds);

  const sameSubjectAssignments = assignments.filter((a) => a.subjectId === source.subjectId);
  const existingNames = new Set(sameSubjectAssignments.map((a) => normalizeKey(a.name)));
  const baseName = source.name.replace(/\s*\(สำเนา(?:\s+\d+)?\)\s*$/, '').trim() || source.name;
  let copyName = `${baseName} (สำเนา)`;
  let copyNum = 2;
  while (existingNames.has(normalizeKey(copyName))) {
    copyName = `${baseName} (สำเนา ${copyNum})`;
    copyNum += 1;
  }

  const nextOrder =
    sameSubjectAssignments.length > 0
      ? Math.max(...sameSubjectAssignments.map((a) => a.order)) + 1
      : 0;

  const created: Assignment = {
    id: nextAssignmentId,
    subjectId: source.subjectId,
    name: copyName,
    ...(source.maxScore !== undefined ? { maxScore: source.maxScore } : {}),
    ...(source.scoringBase !== undefined ? { scoringBase: source.scoringBase } : {}),
    ...(source.rubricContext !== undefined ? { rubricContext: source.rubricContext } : {}),
    order: nextOrder,
  };
  assignments.push(created);

  const usedCommentIds = new Set(comments.map((c) => c.id));
  const sourceComments = data.comments
    .filter(
      (c) =>
        c.scope === 'assignment' &&
        c.subjectId === source.subjectId &&
        c.assignmentId === source.id,
    )
    .sort((a, b) => a.order - b.order);

  for (const comment of sourceComments) {
    const nextCommentId = ensureUniqueId(`${comment.id}-copy`, usedCommentIds);
    usedCommentIds.add(nextCommentId);
    comments.push({
      ...cloneComment(comment, source.subjectId, nextAssignmentId),
      id: nextCommentId,
    });
  }

  const subjectIds = new Set(subjects.map((s) => s.id));
  const assignmentMap = new Map(assignments.map((a) => [a.id, a]));

  return {
    bank: {
      schemaVersion: SCHEMA_VERSION,
      subjects,
      assignments,
      comments,
      preferences: clonePreferences(data.preferences, subjectIds, assignmentMap),
    },
    created,
  };
}
