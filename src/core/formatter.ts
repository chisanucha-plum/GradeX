import type {
  AiEvaluationResult,
  Assignment,
  CommentItem,
  CommentSeparator,
  Subject,
} from '../models';

interface EvaluationPromptInput {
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

export function buildEvaluationPrompt(input: EvaluationPromptInput): {
  systemInstruction: string;
  userPrompt: string;
  responseSchema: Record<string, unknown>;
  idMap: Map<string, string>;
} {
  const { subject, assignment, activeComments } = input;

  const systemInstruction = [
    'Grade the attached student submission against the rubric and comment table.',
    'Rules:',
    '1. `selectedCommentIds`: return ONLY matching short IDs (e.g. "1", "2") from the table. Never invent IDs.',
    '2. `summary`: concise English only (max 15 words, no Thai).',
    '3. `suggestedExtraNote`: optional short English note (<=10 words, no Thai) ONLY for critical unlisted issues; omit if none.',
    '4. Output strictly valid JSON matching the schema.',
  ].join('\n');

  const sections: string[] = [];

  if (subject) {
    sections.push(`Subject: ${subject.name}`);
    if (subject.rubricContext?.trim()) {
      sections.push(`Subject Rubric:\n${subject.rubricContext.trim()}`);
    }
  }

  if (assignment) {
    sections.push(`Assignment: ${assignment.name}`);
    if (assignment.rubricContext?.trim()) {
      sections.push(`Assignment Rubric:\n${assignment.rubricContext.trim()}`);
    }
  }

  const idMap = new Map<string, string>();
  if (activeComments.length === 0) {
    sections.push('Comments: none (return [])');
  } else {
    const commentLines = activeComments.map((comment, index) => {
      const shortId = String(index + 1);
      idMap.set(shortId, comment.id);
      return `${shortId}|${formatScoreEffect(comment)}|${JSON.stringify(comment.text)}`;
    });
    sections.push(`Comments (id|effect|text):\n${commentLines.join('\n')}`);
  }

  return {
    systemInstruction,
    userPrompt: sections.join('\n\n'),
    responseSchema: structuredClone(EVALUATION_RESPONSE_SCHEMA),
    idMap,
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
 * markdown code fences, resolving short numeric ID aliases via `idMap`, filtering
 * out unknown IDs, and deduplicating valid IDs.
 */
export function parseAiEvaluationResponse(
  rawText: string,
  validCommentIds: Set<string>,
  idMap?: ReadonlyMap<string, string>,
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
      const key =
        typeof candidate === 'string'
          ? candidate.trim()
          : typeof candidate === 'number' && Number.isInteger(candidate)
            ? String(candidate)
            : null;
      if (!key) continue;
      const resolvedId = idMap?.get(key) ?? key;
      if (validCommentIds.has(resolvedId) && !seen.has(resolvedId)) {
        seen.add(resolvedId);
        selectedCommentIds.push(resolvedId);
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
