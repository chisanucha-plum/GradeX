import {
  DEFAULT_MCP_BRIDGE_URL,
  type AiConfig,
  type AiConnectionTestResult,
  type AiEvaluationResult,
  type Assignment,
  type CommentItem,
  type EvaluationAttachment,
  type Subject,
} from '../core/types';

const DEFAULT_POLL_INTERVAL_MS = 250;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

function normalizeBridgeUrl(raw?: string): string {
  return (raw?.trim() || DEFAULT_MCP_BRIDGE_URL).replace(/\/+$/, '');
}

function createAbortError(): Error {
  const err = new Error('ยกเลิกการรอผลจาก Antigravity แล้ว');
  err.name = 'AbortError';
  return err;
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) || (err instanceof Error && err.name === 'AbortError');
}

function formatBridgeNetworkError(err: unknown): string {
  if (err instanceof TypeError) {
    return 'เชื่อมต่อ Antigravity MCP ไม่ได้ เปิด Antigravity แล้วโหลด MCP Server (classroom-grader) ใหม่';
  }
  return err instanceof Error ? err.message : String(err);
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function normalizeBridgeResult(
  raw: unknown,
  validIds: Set<string>,
): AiEvaluationResult {
  const rec = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const rawIds = Array.isArray(rec.selectedCommentIds) ? rec.selectedCommentIds : [];
  const selectedCommentIds: string[] = [];
  for (const id of rawIds) {
    if (typeof id === 'string' && validIds.has(id) && !selectedCommentIds.includes(id)) {
      selectedCommentIds.push(id);
    }
  }
  const summary =
    typeof rec.summary === 'string' && rec.summary.trim().length > 0
      ? rec.summary.trim()
      : 'ประเมินโดย Antigravity MCP เรียบร้อย';
  const extraNote =
    typeof rec.suggestedExtraNote === 'string' ? rec.suggestedExtraNote.trim() : '';

  return {
    selectedCommentIds,
    summary,
    ...(extraNote ? { suggestedExtraNote: extraNote } : {}),
  };
}

export async function testMcpBridgeConnection(
  config: AiConfig,
  fetchFn?: typeof fetch,
): Promise<AiConnectionTestResult> {
  const fetchImpl = fetchFn ?? fetch;
  const baseUrl = normalizeBridgeUrl(config.mcpBridgeUrl);
  const startedAt = performance.now();

  try {
    const response = await fetchImpl(`${baseUrl}/health`, { method: 'GET' });
    if (!response.ok) {
      return {
        ok: false,
        error: `Antigravity MCP Bridge ตอบกลับผิดพลาด (HTTP ${response.status})`,
      };
    }
    const data = (await response.json()) as { ok?: boolean };
    if (!data?.ok) {
      return {
        ok: false,
        error: 'Antigravity MCP Bridge ตอบกลับไม่ถูกต้อง',
      };
    }
    return {
      ok: true,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
      message: 'เชื่อมต่อ Antigravity MCP Bridge สำเร็จ',
    };
  } catch (err) {
    return {
      ok: false,
      error: formatBridgeNetworkError(err),
    };
  }
}

async function fetchBridge(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
  onAbort?: () => void,
): Promise<Response> {
  try {
    return await fetchImpl(url, { ...init, signal });
  } catch (err) {
    if (isAbortError(err, signal)) {
      onAbort?.();
      throw createAbortError();
    }
    throw new Error(formatBridgeNetworkError(err));
  }
}

export async function evaluateWithMcpBridge(args: {
  config: AiConfig;
  subject?: Subject;
  assignment?: Assignment;
  activeComments: CommentItem[];
  attachments: EvaluationAttachment[];
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  pollIntervalMs?: number;
  timeoutMs?: number;
}): Promise<AiEvaluationResult> {
  if (args.attachments.length === 0) {
    throw new Error('แคปหน้าจอหรือแนบไฟล์งานอย่างน้อย 1 ไฟล์ก่อนส่งให้ Antigravity');
  }
  if (args.signal?.aborted) {
    throw createAbortError();
  }

  const fetchImpl = args.fetchFn ?? fetch;
  const baseUrl = normalizeBridgeUrl(args.config.mcpBridgeUrl);
  const pollIntervalMs = args.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const postResponse = await fetchBridge(
    fetchImpl,
    `${baseUrl}/submissions`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subject: args.subject ?? null,
        assignment: args.assignment ?? null,
        activeComments: args.activeComments,
        attachments: args.attachments,
      }),
    },
    args.signal,
  );

  if (!postResponse.ok) {
    throw new Error(`Antigravity MCP Bridge ปฏิเสธคำขอ (HTTP ${postResponse.status})`);
  }

  let jobId = '';
  try {
    const created = (await postResponse.json()) as { jobId?: unknown };
    jobId = typeof created?.jobId === 'string' ? created.jobId : '';
  } catch {
    jobId = '';
  }
  if (!jobId) {
    throw new Error('Antigravity MCP Bridge ไม่ได้ส่งรหัสงานกลับมา');
  }

  const jobUrl = `${baseUrl}/submissions/${encodeURIComponent(jobId)}`;
  let cancelSent = false;
  const cancelRemoteJob = () => {
    if (cancelSent) return;
    cancelSent = true;
    void fetchImpl(jobUrl, { method: 'DELETE' }).catch(() => {
      // Best-effort cleanup when user cancels or times out.
    });
  };

  args.signal?.addEventListener('abort', cancelRemoteJob, { once: true });

  const validIds = new Set(args.activeComments.map((comment) => comment.id));
  const deadline = Date.now() + timeoutMs;

  try {
    while (Date.now() <= deadline) {
      if (args.signal?.aborted) {
        cancelRemoteJob();
        throw createAbortError();
      }

      const pollResponse = await fetchBridge(
        fetchImpl,
        jobUrl,
        { method: 'GET' },
        args.signal,
        cancelRemoteJob,
      );

      if (pollResponse.status === 404) {
        throw new Error('งานนี้หมดอายุหรือถูกลบจาก Antigravity MCP Bridge แล้ว');
      }
      if (!pollResponse.ok) {
        throw new Error(`Antigravity MCP Bridge ตอบกลับผิดพลาด (HTTP ${pollResponse.status})`);
      }

      const payload = (await pollResponse.json()) as { status?: string; result?: unknown };
      if (payload.status === 'done' && payload.result) {
        return normalizeBridgeResult(payload.result, validIds);
      }
      if (payload.status === 'cancelled') {
        throw createAbortError();
      }

      await sleepAbortable(pollIntervalMs, args.signal);
    }

    cancelRemoteJob();
    throw new Error('หมดเวลารอผลจาก Antigravity พิมพ์ "ตรวจ" ในแชตแล้วลองใหม่');
  } finally {
    args.signal?.removeEventListener('abort', cancelRemoteJob);
  }
}

export function reportBridgeEvent(
  config: AiConfig,
  event: { reason: string; notice?: string; tone?: string; studentKey?: string | null },
  fetchFn?: typeof fetch,
): void {
  if (config.provider !== 'mcp') return;
  const fetchImpl = fetchFn ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetchImpl) return;
  const baseUrl = normalizeBridgeUrl(config.mcpBridgeUrl);
  void Promise.resolve(
    fetchImpl(`${baseUrl}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    }),
  ).catch(() => {});
}
