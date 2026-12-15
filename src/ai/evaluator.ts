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
import { evaluateWithMcpBridge, testMcpBridgeConnection } from './mcpProvider';

export function evaluateSubmission(args: {
  config: AiConfig;
  subject?: Subject;
  assignment?: Assignment;
  activeComments: CommentItem[];
  attachments: EvaluationAttachment[];
  signal?: AbortSignal;
}): Promise<AiEvaluationResult> {
  if (args.config.provider === 'mcp') {
    return evaluateWithMcpBridge(args);
  }
  if (args.config.provider === 'local') {
    return evaluateWithLocalAi(args);
  }
  return evaluateWithGemini(args);
}

export function testAiConnection(config: AiConfig): Promise<AiConnectionTestResult> {
  if (config.provider === 'mcp') {
    return testMcpBridgeConnection(config);
  }
  if (config.provider === 'local') {
    return testLocalAiConnection(config);
  }
  return testGeminiConnection(config);
}
