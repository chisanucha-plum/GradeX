import { GoogleGenAI, type Interactions } from '@google/genai';
import { buildEvaluationPrompt, parseAiEvaluationResponse } from '../core/formatter';
import {
  DEFAULT_GEMINI_MODEL,
  type AiConfig,
  type AiConnectionTestResult,
  type AiEvaluationResult,
  type Assignment,
  type CommentItem,
  type EvaluationAttachment,
  type Subject,
} from '../core/types';

type GeminiInteractionParams =
  Interactions.InteractionCreateParams.CreateModelInteractionParamsNonStreaming;

export interface GeminiClientLike {
  interactions: {
    create(params: GeminiInteractionParams): Promise<{ output_text?: string | null }>;
  };
}

const defaultClientFactory = (apiKey: string): GeminiClientLike =>
  new GoogleGenAI({ apiKey });

function resolveModel(config: AiConfig): string {
  return config.geminiModel.trim() || DEFAULT_GEMINI_MODEL;
}

function resolveThinkingLevel(model: string): 'minimal' | 'low' {
  return model.toLowerCase().includes('flash-lite') ? 'minimal' : 'low';
}

function extractHttpStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) {
    return null;
  }
  const record = err as Record<string, unknown>;
  if (typeof record.status === 'number') {
    return record.status;
  }
  if (typeof record.statusCode === 'number') {
    return record.statusCode;
  }
  return null;
}

function formatGeminiError(err: unknown): string {
  const status = extractHttpStatus(err);
  const message = err instanceof Error ? err.message : String(err);
  const upper = message.toUpperCase();

  if (
    status === 401 ||
    status === 403 ||
    upper.includes('401') ||
    upper.includes('403') ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('PERMISSION_DENIED')
  ) {
    return 'Gemini API Key ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน (401/403) เช็กคีย์ในหน้าตั้งค่า AI';
  }

  if (
    status === 429 ||
    upper.includes('429') ||
    upper.includes('RESOURCE_EXHAUSTED') ||
    upper.includes('QUOTA')
  ) {
    return 'เรียก Gemini API เกินโควตาหรือถี่เกินไป (429) รอสักครู่แล้วลองใหม่';
  }

  if (
    err instanceof TypeError ||
    upper.includes('FAILED TO FETCH') ||
    upper.includes('NETWORK') ||
    upper.includes('ENOTFOUND') ||
    upper.includes('ECONNREFUSED')
  ) {
    return 'เชื่อมต่อ Gemini API ไม่ได้ เช็กอินเทอร์เน็ตแล้วลองใหม่';
  }

  return `เกิดข้อผิดพลาดในการเรียก Gemini API: ${message}`;
}

function attachmentToContent(attachment: EvaluationAttachment): Interactions.Content {
  if (attachment.kind === 'text') {
    return {
      type: 'text',
      text: `--- Attached File: ${attachment.name} (${attachment.mimeType}) ---\n${attachment.textContent ?? ''}`,
    };
  }
  if (attachment.kind === 'image') {
    return {
      type: 'image',
      data: attachment.base64Data ?? '',
      mime_type: attachment.mimeType,
    };
  }
  return {
    type: 'document',
    data: attachment.base64Data ?? '',
    mime_type: 'application/pdf',
  };
}

/**
 * Evaluates student attachments against the teacher's active comment bank using
 * the Gemini v1 Interactions API with `store: false` and structured JSON output.
 */
export async function evaluateWithGemini(args: {
  config: AiConfig;
  subject?: Subject;
  assignment?: Assignment;
  activeComments: CommentItem[];
  attachments: EvaluationAttachment[];
  clientFactory?: (apiKey: string) => GeminiClientLike;
}): Promise<AiEvaluationResult> {
  const apiKey = args.config.geminiApiKey.trim();
  if (!apiKey) {
    throw new Error('ใส่ Gemini API Key ในหน้าตั้งค่า AI ก่อน');
  }

  const client = (args.clientFactory ?? defaultClientFactory)(apiKey);
  const model = resolveModel(args.config);
  const { systemInstruction, userPrompt, responseSchema, idMap } = buildEvaluationPrompt({
    subject: args.subject,
    assignment: args.assignment,
    activeComments: args.activeComments,
  });

  const input: Interactions.Content[] = [
    { type: 'text', text: userPrompt },
    ...args.attachments.map(attachmentToContent),
  ];

  let interaction: { output_text?: string | null };
  try {
    interaction = await client.interactions.create({
      model,
      store: false,
      system_instruction: systemInstruction,
      input,
      generation_config: {
        thinking_level: resolveThinkingLevel(model),
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: responseSchema,
      },
    });
  } catch (err) {
    throw new Error(formatGeminiError(err));
  }

  const rawText = interaction.output_text ?? '';
  if (!rawText.trim()) {
    throw new Error('AI_PARSE_ERROR: Gemini ไม่ได้ส่งข้อความตอบกลับ');
  }

  const validIds = new Set(args.activeComments.map((comment) => comment.id));
  return parseAiEvaluationResponse(rawText, validIds, idMap);
}

/**
 * Sends a minimal `store: false` ping interaction to verify Gemini API connectivity.
 */
export async function testGeminiConnection(
  config: AiConfig,
  clientFactory?: (apiKey: string) => GeminiClientLike,
): Promise<AiConnectionTestResult> {
  const apiKey = config.geminiApiKey.trim();
  if (!apiKey) {
    return {
      ok: false,
      error: 'ใส่ Gemini API Key ก่อนทดสอบ',
    };
  }

  const client = (clientFactory ?? defaultClientFactory)(apiKey);
  const model = resolveModel(config);
  const startedAt = performance.now();

  try {
    await client.interactions.create({
      model,
      store: false,
      generation_config: {
        thinking_level: resolveThinkingLevel(model),
      },
      input: 'Reply with OK',
    });
    return {
      ok: true,
      latencyMs: Math.max(0, Math.round(performance.now() - startedAt)),
      message: `เชื่อมต่อ Gemini (${model}) สำเร็จ`,
    };
  } catch (err) {
    return {
      ok: false,
      error: formatGeminiError(err),
    };
  }
}
