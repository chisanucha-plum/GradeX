import { buildEvaluationPrompt, parseAiEvaluationResponse } from '../core/formatter';
import {
  DEFAULT_LOCAL_BASE_URL,
  type AiConfig,
  type AiConnectionTestResult,
  type AiEvaluationResult,
  type Assignment,
  type CommentItem,
  type EvaluationAttachment,
  type LocalApiFormat,
  type Subject,
} from '../core/types';

function buildLocalEndpoint(baseUrl: string, format: LocalApiFormat): string {
  const trimmed = (baseUrl.trim() || DEFAULT_LOCAL_BASE_URL).replace(/\/+$/, '');
  const root = trimmed.replace(/\/v1$/i, '');
  return format === 'openai' ? `${root}/v1/chat/completions` : `${root}/api/chat`;
}

function assertNoPdfAttachments(attachments: EvaluationAttachment[]): void {
  const hasPdf = attachments.some(
    (attachment) =>
      attachment.kind === 'document' || attachment.mimeType.toLowerCase() === 'application/pdf',
  );
  if (hasPdf) {
    throw new Error(
      "Local AI ยังไม่อ่านไฟล์ PDF โดยตรง ให้เปิด PDF บน Classroom แล้วกด 'แคปหน้าจอแท็บนี้' หรือสลับไปใช้ Gemini API",
    );
  }
}

function buildTextAndImagePayload(
  userPrompt: string,
  attachments: EvaluationAttachment[],
): { fullUserText: string; imageAttachments: EvaluationAttachment[] } {
  const textBlocks = attachments
    .filter((attachment) => attachment.kind === 'text')
    .map(
      (attachment) =>
        `--- Attached File: ${attachment.name} (${attachment.mimeType}) ---\n${attachment.textContent ?? ''}`,
    );

  const fullUserText =
    textBlocks.length > 0 ? `${userPrompt}\n\n${textBlocks.join('\n\n')}` : userPrompt;
  const imageAttachments = attachments.filter((attachment) => attachment.kind === 'image');

  return { fullUserText, imageAttachments };
}

function buildRequestBody(args: {
  format: LocalApiFormat;
  model: string;
  systemInstruction?: string;
  userText: string;
  images: EvaluationAttachment[];
  jsonMode: boolean;
}): Record<string, unknown> {
  const { format, model, systemInstruction, userText, images, jsonMode } = args;

  if (format === 'openai') {
    const userContent =
      images.length > 0
        ? [
            { type: 'text', text: userText },
            ...images.map((image) => ({
              type: 'image_url',
              image_url: { url: `data:${image.mimeType};base64,${image.base64Data ?? ''}` },
            })),
          ]
        : userText;

    const messages: Array<{ role: string; content: unknown }> = [];
    if (systemInstruction) {
      messages.push({ role: 'system', content: systemInstruction });
    }
    messages.push({ role: 'user', content: userContent });

    return {
      model,
      messages,
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
    };
  }

  const messages: Array<{ role: string; content: string; images?: string[] }> = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }
  messages.push({
    role: 'user',
    content: userText,
    ...(images.length > 0
      ? { images: images.map((image) => image.base64Data ?? '') }
      : {}),
  });

  return {
    model,
    messages,
    stream: false,
    ...(jsonMode ? { format: 'json' } : {}),
  };
}

function formatHttpError(status: number, model: string): string {
  if (status === 403) {
    return 'Local AI ปฏิเสธการเชื่อมต่อ (403/CORS) ถ้าใช้ Ollama ให้ตั้งค่า OLLAMA_ORIGINS=* แล้วรีสตาร์ท Ollama';
  }
  if (status === 404) {
    return `ไม่พบโมเดล "${model}" หรือ URL บน Local AI (404) เช็ก Base URL, รูปแบบ API และชื่อโมเดลอีกครั้ง`;
  }
  return `Local AI ตอบกลับผิดพลาด (HTTP ${status})`;
}

function formatFetchFailure(err: unknown): string {
  if (err instanceof TypeError) {
    return 'เชื่อมต่อ Local AI ไม่ได้ (อาจยังไม่เปิดเซิร์ฟเวอร์หรือติด CORS) ถ้าใช้ Ollama ให้ตั้งค่า OLLAMA_ORIGINS=* แล้วรีสตาร์ท Ollama';
  }
  return err instanceof Error ? err.message : String(err);
}

function extractMessageText(data: unknown, format: LocalApiFormat): string {
  if (typeof data !== 'object' || data === null) {
    return '';
  }
  const record = data as Record<string, unknown>;

  if (format === 'ollama') {
    const message = record.message as Record<string, unknown> | undefined;
    return typeof message?.content === 'string' ? message.content : '';
  }

  const choices = Array.isArray(record.choices) ? record.choices : [];
  const first = choices[0] as Record<string, unknown> | undefined;
  const message = first?.message as Record<string, unknown> | undefined;
  if (typeof message?.content === 'string') {
    return message.content;
  }
  if (Array.isArray(message?.content)) {
    return message.content
      .map((part) =>
        typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
          ? (part as { text: string }).text
          : '',
      )
      .join('\n');
  }
  return '';
}

async function postLocalChat(
  endpoint: string,
  body: Record<string, unknown>,
  model: string,
  fetchFn: typeof fetch,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(formatFetchFailure(err));
  }

  if (!response.ok) {
    throw new Error(formatHttpError(response.status, model));
  }

  try {
    return await response.json();
  } catch {
    throw new Error('Local AI ตอบกลับไม่ใช่ JSON เช็ก Base URL และพอร์ตอีกครั้ง');
  }
}

/**
 * Evaluates student attachments against the active comment bank via a Local AI server
 * (OpenAI-compatible `/v1/chat/completions` or Ollama native `/api/chat`).
 */
export async function evaluateWithLocalAi(args: {
  config: AiConfig;
  subject?: Subject;
  assignment?: Assignment;
  activeComments: CommentItem[];
  attachments: EvaluationAttachment[];
  fetchFn?: typeof fetch;
}): Promise<AiEvaluationResult> {
  assertNoPdfAttachments(args.attachments);

  const model = args.config.localModel.trim();
  if (!model) {
    throw new Error('ใส่ชื่อโมเดล Local AI ในหน้าตั้งค่า AI ก่อน');
  }

  const fetchImpl = args.fetchFn ?? fetch;
  const format = args.config.localApiFormat;
  const endpoint = buildLocalEndpoint(args.config.localBaseUrl, format);
  const { systemInstruction, userPrompt, idMap } = buildEvaluationPrompt({
    subject: args.subject,
    assignment: args.assignment,
    activeComments: args.activeComments,
  });
  const { fullUserText, imageAttachments } = buildTextAndImagePayload(userPrompt, args.attachments);

  const requestBody = buildRequestBody({
    format,
    model,
    systemInstruction,
    userText: fullUserText,
    images: imageAttachments,
    jsonMode: true,
  });

  const data = await postLocalChat(endpoint, requestBody, model, fetchImpl);
  const rawContent = extractMessageText(data, format);
  if (!rawContent.trim()) {
    throw new Error('AI_PARSE_ERROR: Local AI ไม่ได้ส่งข้อความตอบกลับ');
  }

  const validIds = new Set(args.activeComments.map((comment) => comment.id));
  return parseAiEvaluationResponse(rawContent, validIds, idMap);
}

/**
 * Tests connectivity to the configured Local AI server with a minimal chat ping.
 */
export async function testLocalAiConnection(
  config: AiConfig,
  fetchFn?: typeof fetch,
): Promise<AiConnectionTestResult> {
  const model = config.localModel.trim();
  if (!model) {
    return {
      ok: false,
      error: 'ใส่ชื่อโมเดล Local AI ก่อนทดสอบ',
    };
  }

  const fetchImpl = fetchFn ?? fetch;
  const format = config.localApiFormat;
  const endpoint = buildLocalEndpoint(config.localBaseUrl, format);
  const requestBody = buildRequestBody({
    format,
    model,
    userText: 'Reply with OK',
    images: [],
    jsonMode: false,
  });

  const startedAt = performance.now();
  try {
    await postLocalChat(endpoint, requestBody, model, fetchImpl);
    return {
      ok: true,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
      message: `เชื่อมต่อ Local AI (${model}) สำเร็จ`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
