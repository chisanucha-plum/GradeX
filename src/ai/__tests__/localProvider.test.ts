import { describe, expect, it, vi } from 'vitest';
import type { AiConfig, CommentItem, EvaluationAttachment } from '../../core/types';
import { evaluateWithLocalAi, testLocalAiConnection } from '../localProvider';

function makeConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'local',
    geminiApiKey: '',
    geminiModel: 'gemini-4-hydrogen',
    localBaseUrl: 'http://localhost:11434',
    localApiFormat: 'openai',
    localModel: 'qwen2.5vl',
    ...overrides,
  };
}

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
    text: 'ตัวแปรไม่ใช่ภาษาไทย',
    scope: 'subject',
    subjectId: 'sub-1',
    scoreMode: 'deduct',
    scoreValue: 1,
    order: 1,
  },
];

describe('evaluateWithLocalAi', () => {
  it('OpenAI-compatible mode posts to /v1/chat/completions, avoids double /v1/v1, sends image_url, and parses <think> + fenced JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '<think>ตรวจสอบโค้ดและรูปภาพ...</think>\n```json\n{"selectedCommentIds":["c-1","ghost-id","c-1"],"summary":"ยังไม่ใช้คำสั่ง for ตามโจทย์"}\n```',
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const attachments: EvaluationAttachment[] = [
      {
        id: 'att-py',
        name: 'lab.py',
        kind: 'text',
        mimeType: 'text/x-python',
        sizeBytes: 20,
        textContent: 'print("hello")',
      },
      {
        id: 'att-img',
        name: 'screen.png',
        kind: 'image',
        mimeType: 'image/png',
        sizeBytes: 100,
        base64Data: 'AAAA',
      },
    ];

    const result = await evaluateWithLocalAi({
      config: makeConfig({
        localApiFormat: 'openai',
        localBaseUrl: 'http://localhost:11434/v1/',
      }),
      activeComments,
      attachments,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    expect(init.method).toBe('POST');

    const body = JSON.parse(String(init.body)) as {
      model: string;
      response_format: { type: string };
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.model).toBe('qwen2.5vl');
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[1].role).toBe('user');
    expect(body.messages[1].content).toEqual([
      {
        type: 'text',
        text: expect.stringContaining('lab.py'),
      },
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,AAAA' },
      },
    ]);

    expect(result).toEqual({
      selectedCommentIds: ['c-1'],
      summary: 'ยังไม่ใช้คำสั่ง for ตามโจทย์',
    });
  });

  it('Ollama native mode posts to /api/chat with format: json, stream: false, images: [base64], and strips /v1 if present', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              selectedCommentIds: ['c-2'],
              summary: 'พบการใช้ชื่อตัวแปรไม่เหมาะสม',
            }),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const attachments: EvaluationAttachment[] = [
      {
        id: 'att-img',
        name: 'code.jpg',
        kind: 'image',
        mimeType: 'image/jpeg',
        sizeBytes: 80,
        base64Data: '/9j/4A==',
      },
    ];

    const result = await evaluateWithLocalAi({
      config: makeConfig({
        localApiFormat: 'ollama',
        localBaseUrl: 'http://localhost:11434/v1',
        localModel: 'gemma3',
      }),
      activeComments,
      attachments,
      fetchFn: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:11434/api/chat');

    const body = JSON.parse(String(init.body)) as {
      model: string;
      format: string;
      stream: boolean;
      messages: Array<{ role: string; content: string; images?: string[] }>;
    };
    expect(body.model).toBe('gemma3');
    expect(body.format).toBe('json');
    expect(body.stream).toBe(false);
    expect(body.messages[1].images).toEqual(['/9j/4A==']);

    expect(result).toEqual({
      selectedCommentIds: ['c-2'],
      summary: 'พบการใช้ชื่อตัวแปรไม่เหมาะสม',
    });
  });

  it('fails fast BEFORE calling fetchFn when any PDF document attachment is present', async () => {
    const fetchMock = vi.fn();
    const pdfAttachment: EvaluationAttachment = {
      id: 'att-pdf',
      name: 'homework.pdf',
      kind: 'document',
      mimeType: 'application/pdf',
      sizeBytes: 1024,
      base64Data: 'JVBERi0=',
    };

    let caught: Error | null = null;
    try {
      await evaluateWithLocalAi({
        config: makeConfig(),
        activeComments,
        attachments: [pdfAttachment],
        fetchFn: fetchMock as unknown as typeof fetch,
      });
    } catch (err) {
      caught = err as Error;
    }

    expect(fetchMock).not.toHaveBeenCalled();
    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toContain('แคปหน้าจอแท็บนี้');
    expect(caught?.message).toContain('Gemini API');
  });

  it('maps TypeError (network refused) and HTTP 403 to Thai guidance mentioning OLLAMA_ORIGINS=*', async () => {
    await expect(
      evaluateWithLocalAi({
        config: makeConfig(),
        activeComments,
        attachments: [],
        fetchFn: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/OLLAMA_ORIGINS=\*/);

    await expect(
      evaluateWithLocalAi({
        config: makeConfig(),
        activeComments,
        attachments: [],
        fetchFn: vi
          .fn()
          .mockResolvedValue(new Response('Forbidden', { status: 403 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/OLLAMA_ORIGINS=\*/);
  });
});

describe('testLocalAiConnection', () => {
  it('tests OpenAI and Ollama endpoints and returns { ok: true, latencyMs } on 200', async () => {
    const openaiFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 }),
    );
    const res1 = await testLocalAiConnection(
      makeConfig({ localApiFormat: 'openai', localBaseUrl: 'http://localhost:11434/' }),
      openaiFetch as unknown as typeof fetch,
    );
    expect(res1.ok).toBe(true);
    expect(openaiFetch.mock.calls[0][0]).toBe('http://localhost:11434/v1/chat/completions');

    const ollamaFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: { content: 'OK' } }), { status: 200 }),
    );
    const res2 = await testLocalAiConnection(
      makeConfig({ localApiFormat: 'ollama', localBaseUrl: 'http://localhost:11434' }),
      ollamaFetch as unknown as typeof fetch,
    );
    expect(res2.ok).toBe(true);
    expect(ollamaFetch.mock.calls[0][0]).toBe('http://localhost:11434/api/chat');
  });

  it('returns { ok: false, error } with OLLAMA_ORIGINS=* on 403 or TypeError', async () => {
    const res403 = await testLocalAiConnection(
      makeConfig(),
      vi.fn().mockResolvedValue(new Response('Forbidden', { status: 403 })) as unknown as typeof fetch,
    );
    expect(res403.ok).toBe(false);
    if (!res403.ok) {
      expect(res403.error).toContain('OLLAMA_ORIGINS=*');
    }

    const resNet = await testLocalAiConnection(
      makeConfig(),
      vi.fn().mockRejectedValue(new TypeError('NetworkError')) as unknown as typeof fetch,
    );
    expect(resNet.ok).toBe(false);
    if (!resNet.ok) {
      expect(resNet.error).toContain('OLLAMA_ORIGINS=*');
    }
  });
});
