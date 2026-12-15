import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MCP_BRIDGE_URL,
  type AiConfig,
  type CommentItem,
  type EvaluationAttachment,
} from '../../core/types';
import { evaluateSubmission, testAiConnection } from '../evaluator';
import { evaluateWithMcpBridge, testMcpBridgeConnection } from '../mcpProvider';

function makeConfig(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    provider: 'mcp',
    geminiApiKey: '',
    geminiModel: 'gemini-4-hydrogen',
    localBaseUrl: 'http://localhost:11434',
    localApiFormat: 'openai',
    localModel: '',
    mcpBridgeUrl: DEFAULT_MCP_BRIDGE_URL,
    ...overrides,
  };
}

const activeComments: CommentItem[] = [
  {
    id: 'c-1',
    text: 'อธิบาย f',
    scope: 'assignment',
    subjectId: 'sub-1',
    assignmentId: 'asn-1',
    scoreMode: 'none',
    scoreValue: 0,
    order: 0,
  },
  {
    id: 'c-2',
    text: '1.1 คำนวณปีเกิด ค.ศ. ผิด',
    scope: 'assignment',
    subjectId: 'sub-1',
    assignmentId: 'asn-1',
    scoreMode: 'deduct',
    scoreValue: 1,
    order: 1,
  },
];

const sampleAttachments: EvaluationAttachment[] = [
  {
    id: 'att-1',
    name: 'screen.png',
    kind: 'image',
    mimeType: 'image/png',
    sizeBytes: 64,
    base64Data: 'AAAA',
  },
];

describe('testMcpBridgeConnection', () => {
  it('calls GET /health and returns ok with latencyMs on 200', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, pendingCount: 0, latestJobId: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await testMcpBridgeConnection(
      makeConfig({ mcpBridgeUrl: 'http://127.0.0.1:18765/' }),
      fetchMock as unknown as typeof fetch,
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.latencyMs).toBeGreaterThanOrEqual(0);
      expect(res.message).toContain('Antigravity MCP');
    }
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:18765/health', { method: 'GET' });
  });

  it('returns clear Thai error when bridge is unreachable or returns non-200', async () => {
    const resNet = await testMcpBridgeConnection(
      makeConfig(),
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch,
    );
    expect(resNet.ok).toBe(false);
    if (!resNet.ok) {
      expect(resNet.error).toContain('Antigravity');
    }

    const res500 = await testMcpBridgeConnection(
      makeConfig(),
      vi.fn().mockResolvedValue(new Response('Error', { status: 500 })) as unknown as typeof fetch,
    );
    expect(res500.ok).toBe(false);
    if (!res500.ok) {
      expect(res500.error).toContain('500');
    }
  });
});

describe('evaluateWithMcpBridge', () => {
  it('posts submission, polls pending -> done, filters unknown IDs, and returns result', async () => {
    let pollCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'http://127.0.0.1:18765/submissions' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as {
          activeComments: CommentItem[];
          attachments: EvaluationAttachment[];
        };
        expect(body.activeComments).toHaveLength(2);
        expect(body.attachments).toHaveLength(1);
        return new Response(JSON.stringify({ jobId: 'job-42' }), { status: 201 });
      }
      if (url === 'http://127.0.0.1:18765/submissions/job-42' && init?.method === 'GET') {
        pollCalls += 1;
        if (pollCalls === 1) {
          return new Response(JSON.stringify({ status: 'pending' }), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            status: 'done',
            result: {
              selectedCommentIds: ['c-2', 'ghost-id', 'c-2'],
              summary: 'คำนวณ ค.ศ. ผิดสูตร',
              suggestedExtraNote: 'ตรวจบรรทัด 4 เพิ่ม',
            },
          }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    });

    const result = await evaluateWithMcpBridge({
      config: makeConfig(),
      activeComments,
      attachments: sampleAttachments,
      fetchFn: fetchMock as unknown as typeof fetch,
      pollIntervalMs: 5,
      timeoutMs: 2000,
    });

    expect(pollCalls).toBe(2);
    expect(result).toEqual({
      selectedCommentIds: ['c-2'],
      summary: 'คำนวณ ค.ศ. ผิดสูตร',
      suggestedExtraNote: 'ตรวจบรรทัด 4 เพิ่ม',
    });
  });

  it('sends DELETE /submissions/:jobId and rejects with AbortError when aborted mid-poll', async () => {
    const controller = new AbortController();
    const deletedUrls: string[] = [];

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/submissions') && init?.method === 'POST') {
        return new Response(JSON.stringify({ jobId: 'job-abort' }), { status: 201 });
      }
      if (url.endsWith('/submissions/job-abort') && init?.method === 'GET') {
        setTimeout(() => controller.abort(), 5);
        return new Response(JSON.stringify({ status: 'pending' }), { status: 200 });
      }
      if (url.endsWith('/submissions/job-abort') && init?.method === 'DELETE') {
        deletedUrls.push(url);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    await expect(
      evaluateWithMcpBridge({
        config: makeConfig(),
        activeComments,
        attachments: sampleAttachments,
        signal: controller.signal,
        fetchFn: fetchMock as unknown as typeof fetch,
        pollIntervalMs: 500,
        timeoutMs: 5000,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(deletedUrls).toEqual(['http://127.0.0.1:18765/submissions/job-abort']);
  });

  it('rejects cleanly when attachments are empty or server returns HTTP error', async () => {
    const fetchMock = vi.fn();
    await expect(
      evaluateWithMcpBridge({
        config: makeConfig(),
        activeComments,
        attachments: [],
        fetchFn: fetchMock as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/แนบไฟล์|แคปหน้าจอ/);
    expect(fetchMock).not.toHaveBeenCalled();

    await expect(
      evaluateWithMcpBridge({
        config: makeConfig(),
        activeComments,
        attachments: sampleAttachments,
        fetchFn: vi.fn().mockResolvedValue(new Response('Bad request', { status: 400 })) as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/400/);
  });
});

describe('evaluator dispatch for mcp provider', () => {
  it('routes evaluateSubmission and testAiConnection to MCP bridge when provider is mcp', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith('/health')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (target.endsWith('/submissions') && init?.method === 'POST') {
        return new Response(JSON.stringify({ jobId: 'job-ev' }), { status: 201 });
      }
      if (target.endsWith('/submissions/job-ev') && init?.method === 'GET') {
        return new Response(
          JSON.stringify({
            status: 'done',
            result: { selectedCommentIds: ['c-1'], summary: 'ใช้ f-string' },
          }),
          { status: 200 },
        );
      }
      return new Response('Not found', { status: 404 });
    }) as unknown as typeof fetch;

    try {
      const conn = await testAiConnection(makeConfig());
      expect(conn.ok).toBe(true);

      const res = await evaluateSubmission({
        config: makeConfig(),
        activeComments,
        attachments: sampleAttachments,
      });
      expect(res).toEqual({
        selectedCommentIds: ['c-1'],
        summary: 'ใช้ f-string',
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
