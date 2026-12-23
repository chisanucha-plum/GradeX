import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GEMINI_MODEL,
  type AiConfig,
  type Assignment,
  type CommentItem,
  type EvaluationAttachment,
  type Subject,
} from '../../core/types';
import {
  evaluateWithGemini,
  testGeminiConnection,
  type GeminiClientLike,
} from '../geminiProvider';

function makeConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'gemini',
    geminiApiKey: 'test-gemini-key',
    geminiModel: DEFAULT_GEMINI_MODEL,
    localBaseUrl: 'http://localhost:11434',
    localApiFormat: 'openai',
    localModel: 'qwen2.5vl',
    ...overrides,
  };
}

const sampleSubject: Subject = {
  id: 'sub-1',
  name: 'Python พื้นฐาน',
  defaultMaxScore: 10,
  defaultScoringBase: 'max',
  rubricContext: 'ใช้ Python 3 เท่านั้น',
  order: 0,
};

const sampleAssignment: Assignment = {
  id: 'asn-1',
  subjectId: 'sub-1',
  name: 'Lab 1: Loop',
  rubricContext: 'ต้องใช้ for loop',
  order: 0,
};

const activeComments: CommentItem[] = [
  {
    id: 'c-1',
    text: 'ยังไม่ใช้ for',
    scope: 'assignment',
    subjectId: 'sub-1',
    assignmentId: 'asn-1',
    scoreMode: 'deduct',
    scoreValue: 2,
    order: 0,
  },
  {
    id: 'c-2',
    text: 'อธิบาย f',
    scope: 'assignment',
    subjectId: 'sub-1',
    assignmentId: 'asn-1',
    scoreMode: 'none',
    scoreValue: 0,
    order: 1,
  },
];

describe('evaluateWithGemini', () => {
  it('calls client.interactions.create with store: false, response_format, and mapped text/image/document inputs', async () => {
    const createMock = vi.fn().mockResolvedValue({
      output_text: JSON.stringify({
        selectedCommentIds: ['1'],
        summary: 'Uses while instead of for loop.',
        suggestedExtraNote: 'Review range()',
      }),
    });
    const fakeClient: GeminiClientLike = {
      interactions: { create: createMock },
    };
    const factory = vi.fn(() => fakeClient);

    const attachments: EvaluationAttachment[] = [
      {
        id: 'att-text',
        name: 'main.py',
        kind: 'text',
        mimeType: 'text/x-python',
        sizeBytes: 32,
        textContent: 'i = 0\nwhile i < 3:\n  i += 1',
      },
      {
        id: 'att-img',
        name: 'output.png',
        kind: 'image',
        mimeType: 'image/png',
        sizeBytes: 120,
        base64Data: 'iVBORw0KGgo=',
      },
      {
        id: 'att-pdf',
        name: 'report.pdf',
        kind: 'document',
        mimeType: 'application/pdf',
        sizeBytes: 450,
        base64Data: 'JVBERi0xLjQ=',
      },
    ];

    const result = await evaluateWithGemini({
      config: makeConfig({ geminiModel: 'gemini-helium' }),
      subject: sampleSubject,
      assignment: sampleAssignment,
      activeComments,
      attachments,
      clientFactory: factory,
    });

    expect(factory).toHaveBeenCalledWith('test-gemini-key');
    expect(createMock).toHaveBeenCalledTimes(1);

    const params = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(params.model).toBe('gemini-helium');
    expect(params.store).toBe(false);
    expect(params.generation_config).toEqual({ thinking_level: 'low' });
    expect(typeof params.system_instruction).toBe('string');
    expect(params.system_instruction as string).not.toMatch(/[\u0E00-\u0E7F]/);
    expect(params.response_format).toEqual({
      type: 'text',
      mime_type: 'application/json',
      schema: expect.objectContaining({
        type: 'object',
        required: ['selectedCommentIds', 'summary'],
      }),
    });

    const input = params.input as Array<Record<string, unknown>>;
    expect(Array.isArray(input)).toBe(true);
    expect(input[0]).toEqual({
      type: 'text',
      text: expect.stringContaining('Python พื้นฐาน'),
    });
    expect(input[1]).toEqual({
      type: 'text',
      text: expect.stringContaining('main.py'),
    });
    expect((input[1] as { text: string }).text).toContain('while i < 3:');
    expect(input[2]).toEqual({
      type: 'image',
      data: 'iVBORw0KGgo=',
      mime_type: 'image/png',
    });
    expect(input[3]).toEqual({
      type: 'document',
      data: 'JVBERi0xLjQ=',
      mime_type: 'application/pdf',
    });

    expect(result).toEqual({
      selectedCommentIds: ['c-1'],
      summary: 'Uses while instead of for loop.',
      suggestedExtraNote: 'Review range()',
    });
  });

  it('uses minimal thinking_level for flash-lite and maps short numeric IDs while stripping hallucinated IDs', async () => {
    const createMock = vi.fn().mockResolvedValue({
      output_text: JSON.stringify({
        selectedCommentIds: ['2', '99', '1', '2'],
        summary: 'Two issues found.',
      }),
    });
    const fakeClient: GeminiClientLike = {
      interactions: { create: createMock },
    };

    const result = await evaluateWithGemini({
      config: makeConfig(),
      activeComments,
      attachments: [],
      clientFactory: () => fakeClient,
    });

    expect(createMock.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        model: 'gemini-3.5-flash-lite',
        generation_config: { thinking_level: 'minimal' },
      }),
    );
    expect(result.selectedCommentIds).toEqual(['c-2', 'c-1']);
  });

  it('maps empty API key, HTTP 401/403, 429, and network errors into concise Thai error messages', async () => {
    await expect(
      evaluateWithGemini({
        config: makeConfig({ geminiApiKey: '   ' }),
        activeComments,
        attachments: [],
      }),
    ).rejects.toThrow(/API Key/);

    const err401 = Object.assign(new Error('Unauthorized'), { status: 401 });
    await expect(
      evaluateWithGemini({
        config: makeConfig(),
        activeComments,
        attachments: [],
        clientFactory: () => ({
          interactions: { create: vi.fn().mockRejectedValue(err401) },
        }),
      }),
    ).rejects.toThrow(/API Key ไม่ถูกต้อง|401|403/);

    const err403 = Object.assign(new Error('Forbidden'), { status: 403 });
    await expect(
      evaluateWithGemini({
        config: makeConfig(),
        activeComments,
        attachments: [],
        clientFactory: () => ({
          interactions: { create: vi.fn().mockRejectedValue(err403) },
        }),
      }),
    ).rejects.toThrow(/API Key ไม่ถูกต้อง|401|403/);

    const err429 = Object.assign(new Error('Too Many Requests'), { status: 429 });
    await expect(
      evaluateWithGemini({
        config: makeConfig(),
        activeComments,
        attachments: [],
        clientFactory: () => ({
          interactions: { create: vi.fn().mockRejectedValue(err429) },
        }),
      }),
    ).rejects.toThrow(/โควต้า|429/);

    await expect(
      evaluateWithGemini({
        config: makeConfig(),
        activeComments,
        attachments: [],
        clientFactory: () => ({
          interactions: { create: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) },
        }),
      }),
    ).rejects.toThrow(/อินเทอร์เน็ต|เชื่อมต่อ/);
  });
});

describe('testGeminiConnection', () => {
  it('sends a minimal store: false ping and returns { ok: true, latencyMs }', async () => {
    const createMock = vi.fn().mockResolvedValue({ output_text: 'OK' });
    const res = await testGeminiConnection(makeConfig({ geminiModel: '' }), () => ({
      interactions: { create: createMock },
    }));

    expect(createMock).toHaveBeenCalledWith(
      expect.objectContaining({
        model: DEFAULT_GEMINI_MODEL,
        store: false,
        generation_config: { thinking_level: 'minimal' },
      }),
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(typeof res.latencyMs).toBe('number');
      expect(res.latencyMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('returns { ok: false, error } with Thai error on missing key or 401 failure', async () => {
    const missingKeyRes = await testGeminiConnection(makeConfig({ geminiApiKey: '' }));
    expect(missingKeyRes.ok).toBe(false);
    if (!missingKeyRes.ok) {
      expect(missingKeyRes.error).toMatch(/API Key/);
    }

    const err401 = Object.assign(new Error('API key invalid'), { status: 401 });
    const failedRes = await testGeminiConnection(makeConfig(), () => ({
      interactions: { create: vi.fn().mockRejectedValue(err401) },
    }));
    expect(failedRes.ok).toBe(false);
    if (!failedRes.ok) {
      expect(failedRes.error).toMatch(/API Key ไม่ถูกต้อง|401/);
    }
  });
});
