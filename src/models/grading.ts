import type {
  CommentFillMode,
  CommentScope,
  CommentSeparator,
  GradingLogSource,
  ScoreMode,
  ScoringBase,
} from './enums';

export const SCHEMA_VERSION = 1 as const;
export const DEFAULT_CURSOR_SCALE = 1.25;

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
