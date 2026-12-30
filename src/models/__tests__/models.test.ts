import { describe, expect, it } from 'vitest';
import {
  AiProviderType,
  AttachmentKind,
  ClassroomFileKind,
  CommentFillMode,
  CommentScope,
  CommentSeparator,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LOCAL_BASE_URL,
  GradingLogSource,
  LocalApiFormat,
  SCHEMA_VERSION,
  ScoreMode,
  ScoringBase,
  type AiConfig,
  type AiConnectionTestResult,
  type AiEvaluationResult,
  type CaptureTabResult,
  type ClassroomStatus,
  type EvaluationAttachment,
  type FillClassroomPayload,
  type FillResult,
  type GradingBankData,
  type RuntimeEvent,
  type RuntimeRequest,
} from '..';

describe('models constants and enums', () => {
  it('pins schema version, default AI endpoints, and enum values', () => {
    expect(SCHEMA_VERSION).toBe(1);
    expect(DEFAULT_GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    expect(DEFAULT_LOCAL_BASE_URL).toBe('http://localhost:11434');
    expect(Object.values(ScoreMode)).toEqual(['deduct', 'add', 'set', 'none']);
    expect(Object.values(ScoringBase)).toEqual(['max', 'zero']);
    expect(Object.values(CommentScope)).toEqual(['global', 'subject', 'assignment']);
    expect(Object.values(CommentSeparator)).toEqual(['newline', 'bullet', 'comma']);
    expect(Object.values(CommentFillMode)).toEqual(['append', 'replace']);
    expect(Object.values(AiProviderType)).toEqual(['gemini', 'local', 'mcp']);
    expect(Object.values(LocalApiFormat)).toEqual(['openai', 'ollama']);
    expect(Object.values(AttachmentKind)).toEqual(['image', 'text', 'document']);
    expect(Object.values(GradingLogSource)).toEqual(['manual', 'ai', 'auto-loop']);
    expect(Object.values(ClassroomFileKind)).toEqual(['drive', 'gdoc', 'gsheet', 'gslide']);
  });

  it('supports core domain, AI, Classroom DOM, and runtime protocol shapes', () => {
    const bank: GradingBankData = {
      schemaVersion: SCHEMA_VERSION,
      subjects: [
        {
          id: 'sub-1',
          name: 'Python พื้นฐาน',
          defaultMaxScore: 10,
          defaultScoringBase: ScoringBase.Max,
          order: 0,
        },
      ],
      assignments: [
        {
          id: 'asn-1',
          subjectId: 'sub-1',
          name: 'Lab 1',
          order: 0,
        },
      ],
      comments: [
        {
          id: 'cmt-1',
          text: 'ส่งงานไม่ครบ',
          scope: CommentScope.Global,
          scoreMode: ScoreMode.Deduct,
          scoreValue: 2,
          order: 0,
        },
      ],
      preferences: {
        separator: CommentSeparator.Bullet,
        commentFillMode: CommentFillMode.Append,
        autoResetOnStudentChange: true,
        autoDetectMaxScore: true,
        quickScores: [10, 8, 5, 0],
        aiPanelExpanded: false,
      },
    };

    const aiConfig: AiConfig = {
      provider: AiProviderType.Gemini,
      geminiApiKey: '',
      geminiModel: DEFAULT_GEMINI_MODEL,
      localBaseUrl: DEFAULT_LOCAL_BASE_URL,
      localApiFormat: LocalApiFormat.OpenAI,
      localModel: 'qwen2.5vl',
    };

    const status: ClassroomStatus = {
      onClassroom: true,
      canFillGrade: true,
      canFillComment: true,
      detectedMaxScore: 10,
      studentKey: 'student-1',
      needsRefresh: false,
    };

    const fillPayload: FillClassroomPayload = {
      score: 8,
      commentText: 'ส่งงานไม่ครบ',
      commentFillMode: CommentFillMode.Append,
    };

    const fillResult: FillResult = {
      gradeFilled: true,
      commentFilled: true,
      gradeSkipped: false,
      commentSkipped: false,
      detectedMaxScore: 10,
      needsRefresh: false,
    };

    const captureOk: CaptureTabResult = {
      ok: true,
      dataUrl: 'data:image/png;base64,AAAA',
      mimeType: 'image/png',
    };

    const attachment: EvaluationAttachment = {
      id: 'att-1',
      name: 'main.py',
      kind: AttachmentKind.Text,
      mimeType: 'text/x-python',
      sizeBytes: 42,
      textContent: 'print("hello")',
    };

    const evalResult: AiEvaluationResult = {
      selectedCommentIds: ['cmt-1'],
      summary: 'พบจุดที่ต้องแก้ไข',
      suggestedExtraNote: 'ตรวจสอบขอบเขต loop',
    };

    const testResult: AiConnectionTestResult = {
      ok: true,
      latencyMs: 120,
    };

    const req: RuntimeRequest = { type: 'FILL_CLASSROOM', payload: fillPayload };
    const evt: RuntimeEvent = { type: 'CLASSROOM_STATE_UPDATED', status };

    expect(bank.schemaVersion).toBe(1);
    expect(aiConfig.geminiModel).toBe('gemini-3.5-flash-lite');
    expect(status.needsRefresh).toBe(false);
    expect(fillResult.gradeFilled).toBe(true);
    expect(captureOk.ok).toBe(true);
    expect(attachment.kind).toBe('text');
    expect(evalResult.selectedCommentIds).toEqual(['cmt-1']);
    expect(testResult.ok).toBe(true);
    expect(req.type).toBe('FILL_CLASSROOM');
    expect(evt.type).toBe('CLASSROOM_STATE_UPDATED');
  });
});
