import type { EvaluationAttachment } from './ai';
import type { ClassroomFileKind, CommentFillMode } from './enums';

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
