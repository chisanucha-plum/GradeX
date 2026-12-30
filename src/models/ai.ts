import type { AiProviderType, AttachmentKind, LocalApiFormat } from './enums';

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_LOCAL_BASE_URL = 'http://localhost:11434';
export const DEFAULT_MCP_BRIDGE_URL = 'http://127.0.0.1:18765';

export interface AiConfig {
  provider: AiProviderType;
  geminiApiKey: string;
  geminiModel: string;
  localBaseUrl: string;
  localApiFormat: LocalApiFormat;
  localModel: string;
  mcpBridgeUrl?: string;
}

export interface EvaluationAttachment {
  id: string;
  name: string;
  kind: AttachmentKind;
  mimeType: string;
  sizeBytes: number;
  /** Base64 payload without data-URL prefix for image and document (PDF) attachments. */
  base64Data?: string;
  /** UTF-8 decoded source text for code/text attachments. */
  textContent?: string;
}

export interface AiEvaluationResult {
  selectedCommentIds: string[];
  summary: string;
  suggestedExtraNote?: string;
}

export type AiConnectionTestResult =
  | { ok: true; latencyMs: number; message?: string }
  | { ok: false; error: string };
