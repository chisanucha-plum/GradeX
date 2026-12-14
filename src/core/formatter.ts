import type {
  AiEvaluationResult,
  Assignment,
  CommentItem,
  CommentSeparator,
  Subject,
} from './types';

/** Context required to construct an AI grading evaluation prompt. */
export interface EvaluationPromptInput {
  subject?: Subject;
  assignment?: Assignment;
  activeComments: CommentItem[];
}

const EVALUATION_RESPONSE_SCHEMA: Record<string, unknown> = {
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
};

const SEPARATOR_JOINERS: Record<CommentSeparator, (texts: string[]) => string> = {
  bullet: (texts) => (texts.length === 1 ? texts[0] : texts.map((t) => `- ${t}`).join('\n')),
  newline: (texts) => texts.join('\n'),
  comma: (texts) => texts.join(', '),
};

/**
 * Formats selected comments using the configured separator and appends an optional
 * trimmed extra note on a new line (or returns the note alone when no comments exist).
 */
export function formatCommentText(
  selectedComments: CommentItem[],
  separator: CommentSeparator,
  extraNote?: string,
): string {
  const texts = selectedComments
    .map((comment) => comment.text.trim())
    .filter((text) => text.length > 0);

  const commentBody = texts.length > 0 ? SEPARATOR_JOINERS[separator](texts) : '';
  const trimmedNote = extraNote?.trim() ?? '';

  if (commentBody && trimmedNote) {
    return `${commentBody}\n${trimmedNote}`;
  }
  return commentBody || trimmedNote;
}

function formatScoreEffect(comment: CommentItem): string {
  switch (comment.scoreMode) {
    case 'deduct':
      return `-${comment.scoreValue}`;
    case 'add':
      return `+${comment.scoreValue}`;
    case 'set':
      return `=${comment.scoreValue}`;
    case 'none':
      return '0';
  }
}

/**
 * Builds the bilingual system instruction, grounded rubric/comment lookup prompt,
 * and JSON response schema for AI submission evaluation.
 */
export function buildEvaluationPrompt(input: EvaluationPromptInput): {
  systemInstruction: string;
  userPrompt: string;
  responseSchema: Record<string, unknown>;
} {
  const { subject, assignment, activeComments } = input;

  const systemInstruction = [
    'คุณคือผู้ช่วยตรวจงานนักเรียน (You are a student assignment grading assistant).',
    'วิเคราะห์ไฟล์งานที่แนบ (รูปภาพ โค้ด/ข้อความ หรือเอกสาร PDF) เทียบกับเกณฑ์และรายการคอมเมนต์ที่กำหนดให้เท่านั้น',
    'Rules:',
    '1. In `selectedCommentIds`, select ONLY exact `id` values from the Active Comments table that clearly match observed issues or criteria in the student submission. Never invent or alter IDs.',
    '2. Write `summary` in concise Thai (1-3 sentences) summarizing what was observed in the student work.',
    '3. Provide optional `suggestedExtraNote` (a short 1-line Thai note) ONLY if there is an important observation not covered by any active comment.',
    '4. Respond strictly with valid JSON matching the schema (`selectedCommentIds`, `summary`, optional `suggestedExtraNote`).',
  ].join('\n');

  const sections: string[] = [];

  if (subject) {
    sections.push(`Subject: ${subject.name}`);
    if (subject.rubricContext?.trim()) {
      sections.push(`Subject Rubric Context:\n${subject.rubricContext.trim()}`);
    }
  }

  if (assignment) {
    sections.push(`Assignment: ${assignment.name}`);
    if (assignment.rubricContext?.trim()) {
      sections.push(`Assignment Rubric Context:\n${assignment.rubricContext.trim()}`);
    }
  }

  if (activeComments.length === 0) {
    sections.push('Active Comments: (none — return an empty array for selectedCommentIds)');
  } else {
    const commentLines = activeComments.map(
      (comment) =>
        `- id: ${JSON.stringify(comment.id)} | scope: ${comment.scope} | scoreEffect: ${formatScoreEffect(comment)} | text: ${JSON.stringify(comment.text)}`,
    );
    sections.push(`Active Comments Lookup Table:\n${commentLines.join('\n')}`);
  }

  return {
    systemInstruction,
    userPrompt: sections.join('\n\n'),
    responseSchema: structuredClone(EVALUATION_RESPONSE_SCHEMA),
  };
}

function buildExcerpt(rawText: string, maxLength = 160): string {
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }
  return `${normalized.slice(0, maxLength - 3)}...`;
}

function stripReasoning(rawText: string): string {
  return rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function unwrapCodeFence(text: string, anchoredOnly: boolean): string | null {
  const pattern = anchoredOnly
    ? /^```(?:json)?\s*([\s\S]*?)\s*```$/i
    : /```(?:json)?\s*([\s\S]*?)\s*```/i;
  const match = text.match(pattern);
  return match ? match[1].trim() : null;
}

function parseJsonWithFenceFallback(text: string): unknown {
  const anchored = unwrapCodeFence(text, true);
  if (anchored !== null) {
    return JSON.parse(anchored);
  }
  try {
    return JSON.parse(text);
  } catch (directError) {
    const embedded = unwrapCodeFence(text, false);
    if (embedded !== null) {
      return JSON.parse(embedded);
    }
    throw directError;
  }
}

/**
 * Parses and validates an AI evaluation response, stripping `<think>` blocks and
 * markdown code fences, filtering out unknown IDs, and deduplicating valid IDs.
 */
export function parseAiEvaluationResponse(
  rawText: string,
  validCommentIds: Set<string>,
): AiEvaluationResult {
  const cleaned = stripReasoning(rawText);
  const excerpt = buildExcerpt(rawText, 160);

  let parsed: unknown;
  try {
    parsed = parseJsonWithFenceFallback(cleaned);
  } catch {
    throw new Error(`AI_PARSE_ERROR: Invalid JSON response from AI (${excerpt})`);
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`AI_PARSE_ERROR: Expected JSON object from AI (${excerpt})`);
  }

  const record = parsed as Record<string, unknown>;
  if (typeof record.summary !== 'string') {
    throw new Error(`AI_PARSE_ERROR: Missing or invalid "summary" field (${excerpt})`);
  }

  const seen = new Set<string>();
  const selectedCommentIds: string[] = [];
  if (Array.isArray(record.selectedCommentIds)) {
    for (const candidate of record.selectedCommentIds) {
      if (
        typeof candidate === 'string' &&
        validCommentIds.has(candidate) &&
        !seen.has(candidate)
      ) {
        seen.add(candidate);
        selectedCommentIds.push(candidate);
      }
    }
  }

  const result: AiEvaluationResult = {
    selectedCommentIds,
    summary: record.summary.trim(),
  };

  if (typeof record.suggestedExtraNote === 'string') {
    const trimmedNote = record.suggestedExtraNote.trim();
    if (trimmedNote.length > 0) {
      result.suggestedExtraNote = trimmedNote;
    }
  }

  return result;
}
