/**
 * Core domain, persistence, AI, Classroom DOM, and runtime messaging types.
 */

export const SCHEMA_VERSION = 1 as const;
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_LOCAL_BASE_URL = 'http://localhost:11434';
export const DEFAULT_MCP_BRIDGE_URL = 'http://127.0.0.1:18765';
export const DEFAULT_CURSOR_SCALE = 1.25;

export type ScoreMode = 'deduct' | 'add' | 'set' | 'none';
export type ScoringBase = 'max' | 'zero';
export type CommentScope = 'global' | 'subject' | 'assignment';
export type CommentSeparator = 'newline' | 'bullet' | 'comma';
export type CommentFillMode = 'append' | 'replace';

export interface CommentItem {
  id: string;
  text: string;
  scope: CommentScope;
  /** Required when scope is 'subject' or 'assignment'. */
  subjectId?: string;
  /** Required when scope is 'assignment'. */
  assignmentId?: string;
  scoreMode: ScoreMode;
  /** Non-negative score magnitude; ignored when scoreMode is 'none'. */
  scoreValue: number;
  order: number;
}

export interface Subject {
  id: string;
  name: string;
  defaultMaxScore: number;
  defaultScoringBase: ScoringBase;
  rubricContext?: string;
  order: number;
}

export interface Assignment {
  id: string;
  subjectId: string;
  name: string;
  maxScore?: number;
  scoringBase?: ScoringBase;
  rubricContext?: string;
  order: number;
}

export interface ContextMapping {
  subjectId: string;
  assignmentId?: string;
}

export interface AppPreferences {
  separator: CommentSeparator;
  commentFillMode: CommentFillMode;
  autoResetOnStudentChange: boolean;
  autoDetectMaxScore: boolean;
  quickScores: number[];
  lastSelectedSubjectId?: string;
  lastSelectedAssignmentId?: string;
  aiPanelExpanded?: boolean;
  fillCommentEnabled?: boolean;
  autoPostComment?: boolean;
  autoNextStudent?: boolean;
  skipGradedInAutoLoop?: boolean;
  autoLatePenaltyEnabled?: boolean;
  latePenaltyPoints?: number;
  autoMatchContext?: boolean;
  contextMappings?: Record<string, ContextMapping>;
  cursorScale?: number;
}

export interface GradingBankData {
  schemaVersion: typeof SCHEMA_VERSION;
  subjects: Subject[];
  assignments: Assignment[];
  comments: CommentItem[];
  preferences: AppPreferences;
}

export type AiProviderType = 'gemini' | 'local' | 'mcp';
export type LocalApiFormat = 'openai' | 'ollama';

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
  kind: 'image' | 'text' | 'document';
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

export interface ClassroomStatus {
  onClassroom: boolean;
  canFillGrade: boolean;
  canFillComment: boolean;
  detectedMaxScore: number | null;
  existingGrade?: number | null;
  studentKey: string | null;
  studentName?: string | null;
  studentUrl?: string | null;
  courseTitle?: string | null;
  assignmentTitle?: string | null;
  isLateSubmission?: boolean;
  needsRefresh?: boolean;
}

export function createOfflineClassroomStatus(needsRefresh = false): ClassroomStatus {
  return {
    onClassroom: needsRefresh,
    canFillGrade: false,
    canFillComment: false,
    detectedMaxScore: null,
    studentKey: null,
    ...(needsRefresh ? { needsRefresh: true } : {}),
  };
}

export type GradingLogSource = 'manual' | 'ai' | 'auto-loop';

export interface GradingLogEntry {
  id: string;
  groupKey: string;
  courseLabel: string;
  assignmentLabel: string;
  studentKey: string | null;
  studentName: string;
  studentUrl: string | null;
  score: number | null;
  maxScore: number;
  deductions: string[];
  aiSummary?: string;
  source: GradingLogSource;
  fillOk: boolean;
  fillNotice?: string;
  isLate: boolean;
  needsReview: boolean;
  reviewReasons: string[];
  updatedAt: number;
}

export interface FillClassroomPayload {
  score: number | null;
  commentText: string;
  commentFillMode: CommentFillMode;
  autoPostComment?: boolean;
  autoNextStudent?: boolean;
  skipOnly?: boolean;
}

export interface FillResult {
  gradeFilled: boolean;
  commentFilled: boolean;
  commentPosted?: boolean;
  movedToNextStudent?: boolean;
  gradeSkipped: boolean;
  commentSkipped: boolean;
  detectedMaxScore: number | null;
  reason?: string;
  needsRefresh?: boolean;
}

export type CaptureTabResult =
  | { ok: true; dataUrl: string; mimeType: string }
  | { ok: false; error: string };

export type ClassroomFileKind = 'drive' | 'gdoc' | 'gsheet' | 'gslide';

export interface ClassroomFileRef {
  driveId: string;
  kind: ClassroomFileKind;
  name?: string;
  authuser?: string;
}

export type FetchClassroomFilesResult =
  | { ok: true; attachments: EvaluationAttachment[]; source: 'drive' | 'capture' }
  | { ok: false; error: string };

export type RuntimeRequest =
  | { type: 'CAPTURE_ACTIVE_TAB' }
  | { type: 'GET_CLASSROOM_STATUS' }
  | { type: 'PING_STATUS' }
  | { type: 'EXTRACT_CLASSROOM_FILES' }
  | { type: 'FETCH_CLASSROOM_FILES' }
  | { type: 'SET_AGENT_CURSOR'; active?: boolean; label?: string; scale?: number }
  | { type: 'NAVIGATE_CLASSROOM_URL'; url: string }
  | { type: 'FILL_CLASSROOM'; payload: FillClassroomPayload };

export type RuntimeEvent = {
  type: 'CLASSROOM_STATE_UPDATED';
  status: ClassroomStatus;
};
