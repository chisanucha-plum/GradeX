import type {
  AiConfig,
  AiConnectionTestResult,
  AiEvaluationResult,
  Assignment,
  CommentItem,
  EvaluationAttachment,
  Subject,
} from '../core/types';
import { evaluateWithGemini, testGeminiConnection } from './geminiProvider';
import { evaluateWithLocalAi, testLocalAiConnection } from './localProvider';

/**
 * Evaluates student work attachments using the currently configured AI provider (`gemini` or `local`).
 */
export function evaluateSubmission(args: {
  config: AiConfig;
  subject?: Subject;
  assignment?: Assignment;
  activeComments: CommentItem[];
  attachments: EvaluationAttachment[];
}): Promise<AiEvaluationResult> {
  if (args.config.provider === 'local') {
    return evaluateWithLocalAi(args);
  }
  return evaluateWithGemini(args);
}

/**
 * Tests connectivity for the currently configured AI provider (`gemini` or `local`).
 */
export function testAiConnection(config: AiConfig): Promise<AiConnectionTestResult> {
  if (config.provider === 'local') {
    return testLocalAiConnection(config);
  }
  return testGeminiConnection(config);
}
