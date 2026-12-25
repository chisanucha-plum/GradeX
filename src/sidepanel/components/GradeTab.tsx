import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ATTACHMENT_LIMITS,
  dataUrlToImageAttachment,
  readFileToAttachment,
} from '../../ai/fileReader';
import { reportBridgeEvent } from '../../ai/mcpProvider';
import { formatCommentText } from '../../core/formatter';
import { buildLogGroupKey, createGradingLogEntry } from '../../core/gradingLog';
import { calculateHybridScore, parseScoreInput } from '../../core/scoring';
import {
  DEFAULT_CURSOR_SCALE,
  type AiConfig,
  type AiEvaluationResult,
  type Assignment,
  type CaptureTabResult,
  type ClassroomStatus,
  type CommentItem,
  type CommentScope,
  type EvaluationAttachment,
  type FetchClassroomFilesResult,
  type FillClassroomPayload,
  type GradingBankData,
  type GradingLogEntry,
  type GradingLogSource,
  type ScoreMode,
  type Subject,
} from '../../core/types';
import type { ApplyOutcome } from '../chromeBridge';
import { AiAssistBar, isAiConfigured } from './AiAssistBar';
import { HistoryDrawer } from './HistoryDrawer';
import { ChevronIcon, formatScorePill } from './uiHelpers';

export interface QuickAddCommentInput {
  text: string;
  scope: CommentScope;
  subjectId?: string;
  assignmentId?: string;
  scoreMode: ScoreMode;
  scoreValue: number;
}

export interface GradeTabProps {
  bank: GradingBankData;
  aiConfig: AiConfig;
  classroomStatus: ClassroomStatus;
  resetSignal: number;
  onSelectSubject: (subjectId: string) => void;
  onSelectAssignment: (assignmentId: string | undefined) => void;
  onToggleAiExpanded?: (expanded: boolean) => void;
  onToggleFillCommentEnabled?: (enabled: boolean) => void;
  onToggleAutoPostComment?: (enabled: boolean) => void;
  onToggleAutoNextStudent?: (enabled: boolean) => void;
  onQuickAddComment: (input: QuickAddCommentInput) => CommentItem | Promise<CommentItem>;
  onApplyToClassroom: (payload: FillClassroomPayload) => Promise<ApplyOutcome>;
  onCopyText: (text: string) => Promise<boolean> | boolean;
  onCaptureTab: () => Promise<CaptureTabResult>;
  onFetchClassroomFiles?: () => Promise<FetchClassroomFilesResult>;
  onSetAgentCursor?: (active?: boolean, label?: string, scale?: number) => void;
  gradingLogs?: GradingLogEntry[];
  onRecordGradingLog?: (entry: GradingLogEntry) => void;
  onClearGradingLogGroup?: (groupKey: string) => Promise<void> | void;
  onNavigateClassroomUrl?: (url: string) => Promise<boolean> | boolean;
  onDownloadFile?: (filename: string, content: string, mimeType: string) => void;
  autoLoopSettleMs?: number;
  onEvaluateAi: (args: {
    subject?: Subject;
    assignment?: Assignment;
    activeComments: CommentItem[];
    attachments: EvaluationAttachment[];
    signal?: AbortSignal;
  }) => Promise<AiEvaluationResult>;
  onOpenAiSettings: () => void;
}

interface ActionNotice {
  notice: string;
  tone: ApplyOutcome['tone'];
}

function getStatusPillInfo(status: ClassroomStatus): { label: string; tone: 'ready' | 'fallback' } {
  if (status.needsRefresh) {
    return { label: 'รีเฟรชหน้า Classroom', tone: 'fallback' };
  }
  if (status.onClassroom && (status.canFillGrade || status.canFillComment)) {
    return { label: 'พร้อมกรอก (Classroom)', tone: 'ready' };
  }
  if (status.onClassroom) {
    return { label: 'ไม่พบช่องกรอก (ใช้โหมด Copy)', tone: 'fallback' };
  }
  return { label: 'ไม่ได้อยู่หน้า Classroom (ใช้โหมด Copy)', tone: 'fallback' };
}

interface CommentGroupSectionProps {
  testId: string;
  title: string;
  comments: CommentItem[];
  expanded: boolean;
  onToggleExpand: () => void;
  selectedIdSet: Set<string>;
  aiSuggestedIds: Set<string>;
  onToggleComment: (commentId: string) => void;
  emptyText: string;
}

function CommentGroupSection({
  testId,
  title,
  comments,
  expanded,
  onToggleExpand,
  selectedIdSet,
  aiSuggestedIds,
  onToggleComment,
  emptyText,
}: CommentGroupSectionProps) {
  return (
    <section className="comment-group" data-testid={testId}>
      <button
        type="button"
        className="comment-group-toggle"
        aria-expanded={expanded}
        onClick={onToggleExpand}
      >
        <span>{title}</span>
        <span className="disclosure-label">
          <span className="tabular-num">{comments.length}</span>
          <ChevronIcon direction={expanded ? 'up' : 'down'} />
        </span>
      </button>

      {expanded ? (
        comments.length === 0 ? (
          <p className="empty-hint">{emptyText}</p>
        ) : (
          <div className="comment-group-list">
            {comments.map((comment) => {
              const isSelected = selectedIdSet.has(comment.id);
              const isAiSuggested = aiSuggestedIds.has(comment.id);
              const pill = formatScorePill(comment);

              return (
                <label
                  key={comment.id}
                  className={`comment-row${isSelected ? ' comment-row--selected' : ''}`}
                >
                  <span className="comment-row-main">
                    <input
                      type="checkbox"
                      className="comment-checkbox"
                      checked={isSelected}
                      onChange={() => onToggleComment(comment.id)}
                    />
                    <span className="comment-text">{comment.text}</span>
                  </span>
                  <span className="comment-row-badges">
                    {isAiSuggested ? <span className="ai-badge">AI</span> : null}
                    <span className={pill.className} title={pill.title}>
                      {pill.label}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        )
      ) : null}
    </section>
  );
}

export function GradeTab({
  bank,
  aiConfig,
  classroomStatus,
  resetSignal,
  onSelectSubject,
  onSelectAssignment,
  onToggleAiExpanded,
  onToggleFillCommentEnabled,
  onToggleAutoPostComment,
  onToggleAutoNextStudent,
  onQuickAddComment,
  onApplyToClassroom,
  onCopyText,
  onCaptureTab,
  onFetchClassroomFiles,
  onSetAgentCursor,
  gradingLogs = [],
  onRecordGradingLog,
  onClearGradingLogGroup,
  onNavigateClassroomUrl,
  onDownloadFile,
  autoLoopSettleMs = 350,
  onEvaluateAi,
  onOpenAiSettings,
}: GradeTabProps) {
  const sortedSubjects = useMemo(
    () => [...bank.subjects].sort((a, b) => a.order - b.order),
    [bank.subjects],
  );

  const activeSubject = useMemo(
    () =>
      sortedSubjects.find((s) => s.id === bank.preferences.lastSelectedSubjectId) ??
      sortedSubjects[0],
    [sortedSubjects, bank.preferences.lastSelectedSubjectId],
  );

  const subjectAssignments = useMemo(
    () =>
      activeSubject
        ? [...bank.assignments]
            .filter((a) => a.subjectId === activeSubject.id)
            .sort((a, b) => a.order - b.order)
        : [],
    [bank.assignments, activeSubject],
  );

  const activeAssignment = useMemo(
    () =>
      subjectAssignments.find((a) => a.id === bank.preferences.lastSelectedAssignmentId),
    [subjectAssignments, bank.preferences.lastSelectedAssignmentId],
  );

  const [pendingCreatedComments, setPendingCreatedComments] = useState<CommentItem[]>([]);
  useEffect(() => {
    if (pendingCreatedComments.length === 0) return;
    const bankIdSet = new Set(bank.comments.map((c) => c.id));
    if (pendingCreatedComments.some((c) => bankIdSet.has(c.id))) {
      setPendingCreatedComments((prev) => prev.filter((c) => !bankIdSet.has(c.id)));
    }
  }, [bank.comments, pendingCreatedComments]);

  const mergedComments = useMemo(() => {
    const bankIdSet = new Set(bank.comments.map((c) => c.id));
    const extras = pendingCreatedComments.filter((c) => !bankIdSet.has(c.id));
    return [...bank.comments, ...extras];
  }, [bank.comments, pendingCreatedComments]);

  const assignmentComments = useMemo(
    () =>
      activeAssignment && activeSubject
        ? mergedComments
            .filter(
              (c) =>
                c.scope === 'assignment' &&
                c.subjectId === activeSubject.id &&
                c.assignmentId === activeAssignment.id,
            )
            .sort((a, b) => a.order - b.order)
        : [],
    [mergedComments, activeSubject, activeAssignment],
  );

  const subjectComments = useMemo(
    () =>
      activeSubject
        ? mergedComments
            .filter((c) => c.scope === 'subject' && c.subjectId === activeSubject.id)
            .sort((a, b) => a.order - b.order)
        : [],
    [mergedComments, activeSubject],
  );

  const globalComments = useMemo(
    () =>
      mergedComments
        .filter((c) => c.scope === 'global')
        .sort((a, b) => a.order - b.order),
    [mergedComments],
  );

  const activeComments = useMemo(
    () => [...assignmentComments, ...subjectComments, ...globalComments],
    [assignmentComments, subjectComments, globalComments],
  );

  const activeCommentsById = useMemo(
    () => new Map(activeComments.map((c) => [c.id, c])),
    [activeComments],
  );

  const [aiExpanded, setAiExpanded] = useState<boolean>(
    Boolean(bank.preferences.aiPanelExpanded),
  );
  const prevAiPanelExpandedRef = useRef(bank.preferences.aiPanelExpanded);
  useEffect(() => {
    if (
      bank.preferences.aiPanelExpanded !== undefined &&
      bank.preferences.aiPanelExpanded !== prevAiPanelExpandedRef.current
    ) {
      prevAiPanelExpandedRef.current = bank.preferences.aiPanelExpanded;
      setAiExpanded(bank.preferences.aiPanelExpanded);
    }
  }, [bank.preferences.aiPanelExpanded]);

  const [selectedCommentIds, setSelectedCommentIds] = useState<string[]>([]);
  const [aiSuggestedIds, setAiSuggestedIds] = useState<Set<string>>(() => new Set());
  const [manualScoreOverride, setManualScoreOverride] = useState<number | null>(null);
  const [scoreDraft, setScoreDraft] = useState<string | null>(null);

  const [hasManualMaxScore, setHasManualMaxScore] = useState(false);
  const [manualMaxScoreValue, setManualMaxScoreValue] = useState<number | null>(null);
  const [maxScoreDraft, setMaxScoreDraft] = useState<string | null>(null);

  const [extraNote, setExtraNote] = useState('');
  const [isPreviewCustom, setIsPreviewCustom] = useState(false);
  const [customPreviewText, setCustomPreviewText] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [groupExpanded, setGroupExpanded] = useState<Record<CommentScope, boolean>>({
    assignment: true,
    subject: true,
    global: true,
  });

  // Inline quick-add state
  const [showQuickAdd, setShowQuickAdd] = useState(false);
  const [quickAddText, setQuickAddText] = useState('');
  const [quickAddScope, setQuickAddScope] = useState<CommentScope>('assignment');
  const [quickAddScoreMode, setQuickAddScoreMode] = useState<ScoreMode>('deduct');
  const [quickAddScoreValue, setQuickAddScoreValue] = useState('1');
  const [quickAddError, setQuickAddError] = useState<string | null>(null);
  const [isSavingQuickAdd, setIsSavingQuickAdd] = useState(false);

  // AI evaluation & attachment state
  const [attachments, setAttachments] = useState<EvaluationAttachment[]>([]);
  const attachmentsRef = useRef<EvaluationAttachment[]>(attachments);
  attachmentsRef.current = attachments;

  const [isCapturing, setIsCapturing] = useState(false);
  const [isFetchingFiles, setIsFetchingFiles] = useState(false);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [aiResult, setAiResult] = useState<AiEvaluationResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const [isApplying, setIsApplying] = useState(false);
  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null);
  const [latePenaltyOverride, setLatePenaltyOverride] = useState<boolean | null>(null);
  const [isAutoLoopRunning, setIsAutoLoopRunning] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  const requestEpochRef = useRef(0);
  const evalAbortRef = useRef<AbortController | null>(null);
  const autoLoopRef = useRef(false);
  const loopRunIdRef = useRef(0);
  const waitingForNextFromKeyRef = useRef<string | null>(null);
  const gradedKeysRef = useRef<Set<string>>(new Set());
  const loopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loopTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const classroomStatusRef = useRef(classroomStatus);
  classroomStatusRef.current = classroomStatus;
  const runAutoLoopStepRef = useRef<() => void>(() => {});
  const prevResetSignalRef = useRef(resetSignal);
  const contextKey = `${activeSubject?.id ?? ''}::${activeAssignment?.id ?? ''}`;
  const prevContextKeyRef = useRef(contextKey);

  const clearLoopTimers = () => {
    if (loopTimerRef.current !== null) {
      clearTimeout(loopTimerRef.current);
      loopTimerRef.current = null;
    }
    if (loopTimeoutRef.current !== null) {
      clearTimeout(loopTimeoutRef.current);
      loopTimeoutRef.current = null;
    }
  };

  const stopAutoLoop = (notice?: ActionNotice, reason = 'manual') => {
    console.warn('[GradeX] stopAutoLoop:', reason, notice?.notice ?? '', classroomStatusRef.current.studentKey);
    reportBridgeEvent(aiConfig, {
      reason,
      notice: notice?.notice,
      tone: notice?.tone,
      studentKey: classroomStatusRef.current.studentKey,
    });
    autoLoopRef.current = false;
    loopRunIdRef.current += 1;
    requestEpochRef.current += 1;
    waitingForNextFromKeyRef.current = null;
    clearLoopTimers();
    evalAbortRef.current?.abort();
    evalAbortRef.current = null;
    setIsAutoLoopRunning(false);
    setIsFetchingFiles(false);
    setIsEvaluating(false);
    setIsApplying(false);
    if (notice) {
      setActionNotice(notice);
    }
  };

  const cursorScale = bank.preferences.cursorScale ?? DEFAULT_CURSOR_SCALE;
  const prevEvaluatingRef = useRef(false);
  useEffect(() => {
    if (isEvaluating === prevEvaluatingRef.current) return;
    prevEvaluatingRef.current = isEvaluating;
    onSetAgentCursor?.(isEvaluating, 'กำลังตรวจงาน...', cursorScale);
  }, [isEvaluating, cursorScale, onSetAgentCursor]);

  useEffect(
    () => () => {
      autoLoopRef.current = false;
      clearLoopTimers();
      evalAbortRef.current?.abort();
      evalAbortRef.current = null;
      onSetAgentCursor?.(false);
    },
    [],
  );

  const advanceEpochAndResetTransientState = () => {
    requestEpochRef.current += 1;
    evalAbortRef.current?.abort();
    evalAbortRef.current = null;
    setIsCapturing(false);
    setIsFetchingFiles(false);
    setIsEvaluating(false);
    setIsApplying(false);
    setIsSavingQuickAdd(false);
    setQuickAddError(null);
    setAiResult(null);
    setAiError(null);
    setActionNotice(null);
    setHasManualMaxScore(false);
    setManualMaxScoreValue(null);
    setMaxScoreDraft(null);
  };

  const resetStudentState = () => {
    advanceEpochAndResetTransientState();
    setSelectedCommentIds([]);
    setAiSuggestedIds(new Set());
    setManualScoreOverride(null);
    setScoreDraft(null);
    setLatePenaltyOverride(null);
    setExtraNote('');
    setIsPreviewCustom(false);
    setCustomPreviewText('');
    attachmentsRef.current = [];
    setAttachments([]);
    setAttachmentError(null);
  };

  useEffect(() => {
    if (resetSignal !== prevResetSignalRef.current) {
      prevResetSignalRef.current = resetSignal;
      // Auto-loop resets explicitly in scheduleNextLoopStudent; skip external resets so transient flickers don't abort it.
      if (!autoLoopRef.current) {
        resetStudentState();
      }
    }
  }, [resetSignal]);

  useEffect(() => {
    if (contextKey !== prevContextKeyRef.current) {
      prevContextKeyRef.current = contextKey;
      if (autoLoopRef.current) stopAutoLoop(undefined, 'context-change');
      advanceEpochAndResetTransientState();
      setSelectedCommentIds((prev) => prev.filter((id) => activeCommentsById.has(id)));
      setAiSuggestedIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          if (activeCommentsById.has(id)) {
            next.add(id);
          }
        }
        return next;
      });
    }
  }, [contextKey, activeCommentsById]);

  const defaultMaxScore =
    activeAssignment?.maxScore ?? activeSubject?.defaultMaxScore ?? 10;
  const scoringBase =
    activeAssignment?.scoringBase ?? activeSubject?.defaultScoringBase ?? 'max';

  const effectiveMaxScore = useMemo(() => {
    if (hasManualMaxScore && manualMaxScoreValue !== null) {
      return manualMaxScoreValue;
    }
    if (
      bank.preferences.autoDetectMaxScore &&
      classroomStatus.detectedMaxScore !== null &&
      classroomStatus.detectedMaxScore > 0
    ) {
      return classroomStatus.detectedMaxScore;
    }
    return defaultMaxScore;
  }, [
    hasManualMaxScore,
    manualMaxScoreValue,
    bank.preferences.autoDetectMaxScore,
    classroomStatus.detectedMaxScore,
    defaultMaxScore,
  ]);

  const selectedComments = useMemo(
    () =>
      selectedCommentIds
        .map((id) => activeCommentsById.get(id))
        .filter((comment): comment is CommentItem => Boolean(comment)),
    [selectedCommentIds, activeCommentsById],
  );

  const latePenaltyPoints = bank.preferences.latePenaltyPoints ?? 1;
  const autoLatePenaltyEnabled = bank.preferences.autoLatePenaltyEnabled ?? true;
  const isLatePenaltyApplied = Boolean(
    classroomStatus.isLateSubmission &&
      latePenaltyPoints > 0 &&
      (latePenaltyOverride ?? autoLatePenaltyEnabled),
  );

  const scoreResult = useMemo(
    () =>
      calculateHybridScore({
        maxScore: effectiveMaxScore,
        scoringBase,
        selectedComments,
        manualScoreOverride,
        extraDeduction: isLatePenaltyApplied ? latePenaltyPoints : 0,
      }),
    [
      effectiveMaxScore,
      scoringBase,
      selectedComments,
      manualScoreOverride,
      isLatePenaltyApplied,
      latePenaltyPoints,
    ],
  );

  const formattedPreviewText = useMemo(
    () => formatCommentText(selectedComments, bank.preferences.separator, extraNote),
    [selectedComments, bank.preferences.separator, extraNote],
  );

  const previewText = isPreviewCustom ? customPreviewText : formattedPreviewText;
  const displayedScore = scoreDraft ?? String(scoreResult.score);
  const displayedMaxScore = maxScoreDraft ?? String(effectiveMaxScore);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filterBySearch = (items: CommentItem[]): CommentItem[] => {
    if (!normalizedQuery) return items;
    return items.filter((item) => item.text.toLowerCase().includes(normalizedQuery));
  };

  const filteredAssignmentComments = useMemo(
    () => filterBySearch(assignmentComments),
    [assignmentComments, normalizedQuery],
  );
  const filteredSubjectComments = useMemo(
    () => filterBySearch(subjectComments),
    [subjectComments, normalizedQuery],
  );
  const filteredGlobalComments = useMemo(
    () => filterBySearch(globalComments),
    [globalComments, normalizedQuery],
  );

  const selectedIdSet = useMemo(() => new Set(selectedCommentIds), [selectedCommentIds]);
  const statusPill = getStatusPillInfo(classroomStatus);

  const effectiveQuickAddScope: CommentScope =
    quickAddScope === 'assignment' && !activeAssignment
      ? activeSubject
        ? 'subject'
        : 'global'
      : quickAddScope === 'subject' && !activeSubject
        ? 'global'
        : quickAddScope;

  const handleToggleComment = (commentId: string) => {
    setSelectedCommentIds((prev) =>
      prev.includes(commentId) ? prev.filter((id) => id !== commentId) : [...prev, commentId],
    );
  };

  const handleScoreChange = (raw: string) => {
    setScoreDraft(raw);
    if (raw.trim() === '') {
      setManualScoreOverride(null);
      return;
    }
    const parsed = parseScoreInput(raw);
    if (parsed !== null) {
      setManualScoreOverride(parsed);
    }
  };

  const handleQuickScore = (value: number) => {
    setManualScoreOverride(value);
    setScoreDraft(null);
  };

  const handleResetManualScore = () => {
    setManualScoreOverride(null);
    setScoreDraft(null);
  };

  const handleMaxScoreChange = (raw: string) => {
    setHasManualMaxScore(true);
    setMaxScoreDraft(raw);
    const parsed = parseScoreInput(raw);
    if (parsed !== null) {
      setManualMaxScoreValue(parsed);
    }
  };

  const handleOpenQuickAdd = () => {
    if (!showQuickAdd) {
      setQuickAddScope(
        activeAssignment ? 'assignment' : activeSubject ? 'subject' : 'global',
      );
      setQuickAddError(null);
    }
    setShowQuickAdd((prev) => !prev);
  };

  const handleSubmitQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickAddText.trim();
    if (!trimmed) {
      setQuickAddError('ใส่ข้อความคอมเมนต์ก่อน');
      return;
    }

    const parsedScore =
      quickAddScoreMode === 'none' ? 0 : (parseScoreInput(quickAddScoreValue) ?? 0);

    const epoch = requestEpochRef.current;
    setIsSavingQuickAdd(true);
    setQuickAddError(null);
    try {
      const created = await onQuickAddComment({
        text: trimmed,
        scope: effectiveQuickAddScope,
        subjectId: effectiveQuickAddScope !== 'global' ? activeSubject?.id : undefined,
        assignmentId:
          effectiveQuickAddScope === 'assignment' ? activeAssignment?.id : undefined,
        scoreMode: quickAddScoreMode,
        scoreValue: parsedScore,
      });

      if (epoch !== requestEpochRef.current) {
        return;
      }

      setPendingCreatedComments((prev) =>
        prev.some((c) => c.id === created.id) ? prev : [...prev, created],
      );
      setSelectedCommentIds((prev) =>
        prev.includes(created.id) ? prev : [...prev, created.id],
      );
      setQuickAddText('');
      setQuickAddScoreValue('1');
      setShowQuickAdd(false);
    } catch (err) {
      if (epoch !== requestEpochRef.current) {
        return;
      }
      setQuickAddError(err instanceof Error ? err.message : 'ไม่สามารถบันทึกคอมเมนต์ได้');
    } finally {
      if (epoch === requestEpochRef.current) {
        setIsSavingQuickAdd(false);
      }
    }
  };

  const appendAttachmentsWithCap = (items: EvaluationAttachment[]) => {
    if (items.length === 0) return;
    const available = Math.max(0, ATTACHMENT_LIMITS.MAX_COUNT - attachmentsRef.current.length);
    const toAdd = items.slice(0, available);
    if (toAdd.length > 0) {
      attachmentsRef.current = [...attachmentsRef.current, ...toAdd];
      setAttachments((prev) => {
        if (prev.length >= ATTACHMENT_LIMITS.MAX_COUNT) {
          attachmentsRef.current = prev;
          return prev;
        }
        const room = Math.max(0, ATTACHMENT_LIMITS.MAX_COUNT - prev.length);
        const next = [...prev, ...toAdd.slice(0, room)];
        attachmentsRef.current = next;
        return next;
      });
    }
    if (toAdd.length < items.length) {
      setAttachmentError(`แนบไฟล์ได้สูงสุด ${ATTACHMENT_LIMITS.MAX_COUNT} ไฟล์ต่อครั้ง`);
    }
  };

  const handleAddFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const epoch = requestEpochRef.current;
    setAttachmentError(null);

    const added: EvaluationAttachment[] = [];
    for (const file of files) {
      try {
        const currentCount = attachmentsRef.current.length + added.length;
        const att = await readFileToAttachment(file, currentCount);
        if (epoch !== requestEpochRef.current) return;
        added.push(att);
      } catch (err) {
        if (epoch !== requestEpochRef.current) return;
        setAttachmentError(err instanceof Error ? err.message : 'ไม่สามารถแนบไฟล์ได้');
        break;
      }
    }

    if (added.length > 0 && epoch === requestEpochRef.current) {
      appendAttachmentsWithCap(added);
    }
  };

  const handlePasteImage = async (file: File) => {
    const epoch = requestEpochRef.current;
    setAttachmentError(null);
    try {
      const att = await readFileToAttachment(file, attachmentsRef.current.length);
      if (epoch !== requestEpochRef.current) return;
      const normalized = att.name ? att : { ...att, name: 'pasted-image.png' };
      appendAttachmentsWithCap([normalized]);
    } catch (err) {
      if (epoch !== requestEpochRef.current) return;
      setAttachmentError(err instanceof Error ? err.message : 'ไม่สามารถวางรูปภาพได้');
    }
  };

  const handleCaptureTab = async () => {
    const epoch = requestEpochRef.current;
    setIsCapturing(true);
    setAttachmentError(null);
    try {
      const result = await onCaptureTab();
      if (epoch !== requestEpochRef.current) return;
      if (!result.ok) {
        setAttachmentError(result.error);
        return;
      }
      const att = dataUrlToImageAttachment(
        result.dataUrl,
        undefined,
        attachmentsRef.current.length,
      );
      appendAttachmentsWithCap([att]);
    } catch (err) {
      if (epoch !== requestEpochRef.current) return;
      setAttachmentError(err instanceof Error ? err.message : 'ไม่สามารถแคปหน้าจอได้');
    } finally {
      if (epoch === requestEpochRef.current) {
        setIsCapturing(false);
      }
    }
  };

  const handleRemoveAttachment = (id: string) => {
    attachmentsRef.current = attachmentsRef.current.filter((att) => att.id !== id);
    setAttachments((prev) => {
      const next = prev.filter((att) => att.id !== id);
      attachmentsRef.current = next;
      return next;
    });
    setAttachmentError(null);
  };

  const canAutoFetch = Boolean(classroomStatus.onClassroom && onFetchClassroomFiles);

  const scheduleNextLoopStudent = (nextKey: string, runId: number) => {
    waitingForNextFromKeyRef.current = null;
    clearLoopTimers();
    if (!autoLoopRef.current || runId !== loopRunIdRef.current) return;
    if (gradedKeysRef.current.has(nextKey)) {
      stopAutoLoop({ notice: 'ตรวจครบวนกลับคนเดิมแล้ว หยุดอัตโนมัติ', tone: 'success' }, 'already-graded');
      return;
    }
    resetStudentState();
    loopTimerRef.current = setTimeout(() => {
      loopTimerRef.current = null;
      if (!autoLoopRef.current || runId !== loopRunIdRef.current) return;
      runAutoLoopStepRef.current();
    }, autoLoopSettleMs);
  };

  useEffect(() => {
    if (!autoLoopRef.current || waitingForNextFromKeyRef.current === null) return;
    const currentKey = classroomStatus.studentKey;
    if (!currentKey || currentKey === waitingForNextFromKeyRef.current) return;
    scheduleNextLoopStudent(currentKey, loopRunIdRef.current);
  }, [classroomStatus.studentKey]);

  const awaitNextLoopStudent = (startedStudentKey: string | null, runId: number) => {
    const latestKey = classroomStatusRef.current.studentKey;
    if (latestKey && latestKey !== startedStudentKey) {
      scheduleNextLoopStudent(latestKey, runId);
      return;
    }
    waitingForNextFromKeyRef.current = startedStudentKey ?? '__unknown__';
    // shortcut: 8s wait for Classroom SPA student transition; stops loop cleanly if stuck.
    loopTimeoutRef.current = setTimeout(() => {
      if (autoLoopRef.current && runId === loopRunIdRef.current) {
        stopAutoLoop(
          { notice: 'หน้าเว็บไม่เปลี่ยนไปคนถัดไป หยุดตรวจต่อเนื่อง', tone: 'warning' },
          'next-student-timeout',
        );
      }
    }, 8000);
  };

  const runEvaluation = async (autoAdvance: boolean) => {
    if (!isAiConfigured(aiConfig) || isEvaluating || isFetchingFiles) {
      return;
    }

    const epoch = requestEpochRef.current;
    const runId = loopRunIdRef.current;
    const startedStatus = classroomStatusRef.current;
    const startedStudentKey = startedStatus.studentKey;
    const startedManualScoreOverride = autoAdvance ? null : manualScoreOverride;

    const skipGradedEnabled = bank.preferences.skipGradedInAutoLoop ?? true;
    if (
      autoAdvance &&
      skipGradedEnabled &&
      startedStatus.existingGrade !== null &&
      startedStatus.existingGrade !== undefined
    ) {
      if (startedStudentKey) {
        gradedKeysRef.current.add(startedStudentKey);
      }
      setIsApplying(true);
      try {
        const outcome = await onApplyToClassroom({
          score: null,
          commentText: '',
          commentFillMode: bank.preferences.commentFillMode,
          autoPostComment: false,
          autoNextStudent: true,
          skipOnly: true,
        });
        if (!autoLoopRef.current || runId !== loopRunIdRef.current) {
          return;
        }
        setIsApplying(false);
        const nameLabel = startedStatus.studentName?.trim();
        const skipNotice =
          outcome.result.movedToNextStudent === true
            ? nameLabel
              ? `ข้าม ${nameLabel} (มีคะแนน ${startedStatus.existingGrade} แล้ว)`
              : outcome.notice
            : outcome.result.movedToNextStudent === false
              ? 'ตรวจต่อเนื่องครบทุกคนแล้ว'
              : outcome.notice;
        setActionNotice({ notice: skipNotice, tone: outcome.tone });

        if (outcome.result.movedToNextStudent !== true) {
          stopAutoLoop(
            { notice: skipNotice, tone: outcome.tone },
            outcome.result.movedToNextStudent === false ? 'no-next-student' : 'skip-failed',
          );
          return;
        }

        awaitNextLoopStudent(startedStudentKey, runId);
      } catch (skipErr) {
        if (!autoLoopRef.current || runId !== loopRunIdRef.current) return;
        setIsApplying(false);
        stopAutoLoop(
          {
            notice: skipErr instanceof Error ? skipErr.message : 'ไม่สามารถข้ามไปคนถัดไปได้',
            tone: 'error',
          },
          'skip-error',
        );
      }
      return;
    }

    let evalAttachments = attachmentsRef.current;

    if (evalAttachments.length === 0) {
      if (!canAutoFetch || !onFetchClassroomFiles) {
        if (autoAdvance) stopAutoLoop(undefined, 'cannot-auto-fetch');
        return;
      }
      setIsFetchingFiles(true);
      setAttachmentError(null);
      setAiError(null);
      try {
        const fetched = await onFetchClassroomFiles();
        if (epoch !== requestEpochRef.current) {
          if (autoAdvance && autoLoopRef.current && runId === loopRunIdRef.current) {
            stopAutoLoop(undefined, 'epoch-stale-fetch');
          }
          return;
        }
        setIsFetchingFiles(false);
        if (!fetched.ok || fetched.attachments.length === 0) {
          const msg = fetched.ok ? 'ไม่พบไฟล์งานบนหน้า Classroom' : fetched.error;
          setAttachmentError(msg);
          if (autoAdvance) stopAutoLoop({ notice: msg, tone: 'error' }, fetched.ok ? 'no-files' : 'fetch-error');
          return;
        }
        appendAttachmentsWithCap(fetched.attachments);
        evalAttachments = fetched.attachments.slice(0, ATTACHMENT_LIMITS.MAX_COUNT);
      } catch (err) {
        if (epoch !== requestEpochRef.current) {
          if (autoAdvance && autoLoopRef.current && runId === loopRunIdRef.current) {
            stopAutoLoop(undefined, 'epoch-stale-fetch-catch');
          }
          return;
        }
        setIsFetchingFiles(false);
        const msg = err instanceof Error ? err.message : 'ไม่สามารถดึงไฟล์จากหน้า Classroom ได้';
        setAttachmentError(msg);
        if (autoAdvance) stopAutoLoop({ notice: msg, tone: 'error' }, 'fetch-exception');
        return;
      }
    }

    evalAbortRef.current?.abort();
    const controller = new AbortController();
    evalAbortRef.current = controller;
    setIsEvaluating(true);
    setAiError(null);

    try {
      const result = await onEvaluateAi({
        subject: activeSubject,
        assignment: activeAssignment,
        activeComments,
        attachments: evalAttachments,
        signal: controller.signal,
      });

      if (epoch !== requestEpochRef.current) {
        if (autoAdvance && autoLoopRef.current && runId === loopRunIdRef.current) {
          stopAutoLoop(undefined, 'epoch-stale-eval');
        }
        return;
      }

      const validSuggestedIds = result.selectedCommentIds.filter((id) =>
        activeCommentsById.has(id),
      );
      const mergedSelectedIds = [...selectedCommentIds];
      for (const id of validSuggestedIds) {
        if (!mergedSelectedIds.includes(id)) {
          mergedSelectedIds.push(id);
        }
      }

      setAiResult({
        ...result,
        selectedCommentIds: validSuggestedIds,
      });
      setAiSuggestedIds(new Set(validSuggestedIds));
      setSelectedCommentIds(mergedSelectedIds);
      setIsEvaluating(false);

      const nextSelectedComments = mergedSelectedIds
        .map((id) => activeCommentsById.get(id))
        .filter((comment): comment is CommentItem => Boolean(comment));
      const nextScore = calculateHybridScore({
        maxScore: effectiveMaxScore,
        scoringBase,
        selectedComments: nextSelectedComments,
        manualScoreOverride: startedManualScoreOverride,
        extraDeduction: isLatePenaltyApplied ? latePenaltyPoints : 0,
      });

      if (!autoAdvance || !autoLoopRef.current || runId !== loopRunIdRef.current) {
        recordLogEntry({
          statusSnapshot: startedStatus,
          score: nextScore.score,
          comments: nextSelectedComments,
          aiSummary: result.summary,
          source: 'ai',
          fillOk: true,
        });
        return;
      }

      if (startedStudentKey) {
        gradedKeysRef.current.add(startedStudentKey);
      }

      const nextCommentText = fillCommentEnabled
        ? formatCommentText(nextSelectedComments, bank.preferences.separator, extraNote)
        : '';
      const requestedAutoPost = fillCommentEnabled && Boolean(bank.preferences.autoPostComment);

      setIsApplying(true);
      try {
        const outcome = await onApplyToClassroom({
          score: nextScore.score,
          commentText: nextCommentText,
          commentFillMode: bank.preferences.commentFillMode,
          autoPostComment: requestedAutoPost,
          autoNextStudent: true,
        });
        const fillOk =
          outcome.result.gradeFilled &&
          (!requestedAutoPost || Boolean(outcome.result.commentPosted));
        recordLogEntry({
          statusSnapshot: startedStatus,
          score: nextScore.score,
          comments: nextSelectedComments,
          aiSummary: result.summary,
          source: 'auto-loop',
          fillOk,
          fillNotice: fillOk ? undefined : outcome.notice,
        });
        if (!autoLoopRef.current || runId !== loopRunIdRef.current) {
          return;
        }
        setIsApplying(false);
        setActionNotice({ notice: outcome.notice, tone: outcome.tone });

        if (!outcome.result.gradeFilled || outcome.result.movedToNextStudent !== true) {
          stopAutoLoop(
            {
              notice:
                outcome.result.gradeFilled && outcome.result.movedToNextStudent === false
                  ? 'ตรวจต่อเนื่องครบทุกคนแล้ว'
                  : outcome.notice,
              tone: outcome.tone,
            },
            outcome.result.gradeFilled ? 'no-next-student' : 'grade-not-filled',
          );
          return;
        }

        awaitNextLoopStudent(startedStudentKey, runId);
      } catch (applyErr) {
        if (!autoLoopRef.current || runId !== loopRunIdRef.current) return;
        setIsApplying(false);
        stopAutoLoop(
          {
            notice: applyErr instanceof Error ? applyErr.message : 'ไม่สามารถกรอกลง Classroom ได้',
            tone: 'error',
          },
          'apply-error',
        );
      }
    } catch (err) {
      if (epoch !== requestEpochRef.current) {
        if (autoAdvance && autoLoopRef.current && runId === loopRunIdRef.current) {
          stopAutoLoop(undefined, 'epoch-stale-eval-catch');
        }
        return;
      }
      const msg = err instanceof Error ? err.message : 'ไม่สามารถประเมินงานด้วย AI ได้';
      setAiError(msg);
      setIsEvaluating(false);
      if (autoAdvance && autoLoopRef.current && runId === loopRunIdRef.current) {
        stopAutoLoop({ notice: msg, tone: 'error' }, 'eval-error');
      }
    } finally {
      if (evalAbortRef.current === controller) {
        evalAbortRef.current = null;
      }
    }
  };

  runAutoLoopStepRef.current = () => {
    void runEvaluation(true);
  };

  const handleEvaluate = () => {
    if (bank.preferences.autoNextStudent && canAutoFetch) {
      if (fillCommentEnabled && !bank.preferences.autoPostComment) {
        setActionNotice({
          notice: 'ตรวจต่อเนื่องต้องปิด "กรอกคอมเมนต์" หรือเปิด "โพสต์ทันที" ก่อน',
          tone: 'warning',
        });
        return;
      }
      gradedKeysRef.current = new Set();
      waitingForNextFromKeyRef.current = null;
      loopRunIdRef.current += 1;
      autoLoopRef.current = true;
      setIsAutoLoopRunning(true);
      setActionNotice(null);
      return runEvaluation(true);
    }
    return runEvaluation(false);
  };

  const handleStopAutoLoop = () => {
    stopAutoLoop({ notice: 'หยุดตรวจต่อเนื่องแล้ว', tone: 'warning' }, 'user-stop');
  };

  const handleUseSuggestedNote = (note: string) => {
    const trimmed = note.trim();
    if (!trimmed) return;
    setExtraNote((prev) => {
      if (!prev.trim()) return trimmed;
      if (prev.includes(trimmed)) return prev;
      return `${prev.trim()} ${trimmed}`;
    });
  };

  const fillCommentEnabled = bank.preferences.fillCommentEnabled !== false;

  const formatDeductionLabels = (comments: CommentItem[]): string[] => {
    const items = comments.map((c) => {
      if (c.scoreMode === 'deduct') return `${c.text} (-${c.scoreValue})`;
      if (c.scoreMode === 'add') return `${c.text} (+${c.scoreValue})`;
      if (c.scoreMode === 'set') return `${c.text} (=${c.scoreValue})`;
      return c.text;
    });
    if (isLatePenaltyApplied && latePenaltyPoints > 0) {
      items.push(`ส่งช้า (-${latePenaltyPoints})`);
    }
    return items;
  };

  const recordLogEntry = (args: {
    statusSnapshot: ClassroomStatus;
    score: number | null;
    comments: CommentItem[];
    aiSummary?: string;
    source: GradingLogSource;
    fillOk: boolean;
    fillNotice?: string;
  }) => {
    if (!onRecordGradingLog) return;
    const courseLabel =
      args.statusSnapshot.courseTitle?.trim() || activeSubject?.name || 'ไม่ระบุห้อง';
    const assignmentLabel =
      args.statusSnapshot.assignmentTitle?.trim() || activeAssignment?.name || 'ไม่ระบุใบงาน';
    const fallbackName = args.statusSnapshot.studentKey?.split('|')[1]?.trim() || '';
    const studentName =
      args.statusSnapshot.studentName?.trim() || fallbackName || 'นักเรียน (ไม่ระบุชื่อ)';
    onRecordGradingLog(
      createGradingLogEntry({
        courseLabel,
        assignmentLabel,
        studentKey: args.statusSnapshot.studentKey,
        studentName,
        studentUrl: args.statusSnapshot.studentUrl ?? null,
        score: args.score,
        maxScore: effectiveMaxScore,
        deductions: formatDeductionLabels(args.comments),
        aiSummary: args.aiSummary,
        source: args.source,
        fillOk: args.fillOk,
        fillNotice: args.fillNotice,
        isLate: Boolean(args.statusSnapshot.isLateSubmission),
      }),
    );
  };

  const activeGroupKey = useMemo(() => {
    const course = classroomStatus.courseTitle?.trim() || activeSubject?.name || 'ไม่ระบุห้อง';
    const assignment =
      classroomStatus.assignmentTitle?.trim() || activeAssignment?.name || 'ไม่ระบุใบงาน';
    return buildLogGroupKey(course, assignment);
  }, [classroomStatus.courseTitle, classroomStatus.assignmentTitle, activeSubject?.name, activeAssignment?.name]);

  const activeGroupLogStats = useMemo(() => {
    let count = 0;
    let review = 0;
    for (const entry of gradingLogs) {
      if (entry.groupKey === activeGroupKey) {
        count += 1;
        if (entry.needsReview) review += 1;
      }
    }
    return { count, review };
  }, [gradingLogs, activeGroupKey]);

  const handleApplyToClassroom = async () => {
    if (isApplying) return;
    const epoch = requestEpochRef.current;
    const startedStatus = classroomStatusRef.current;
    const appliedScore = scoreResult.score;
    const appliedComments = selectedComments;
    const appliedSummary = aiResult?.summary;
    const requestedAutoPost = fillCommentEnabled && Boolean(bank.preferences.autoPostComment);
    setIsApplying(true);
    try {
      const outcome = await onApplyToClassroom({
        score: appliedScore,
        commentText: fillCommentEnabled ? previewText : '',
        commentFillMode: bank.preferences.commentFillMode,
        autoPostComment: requestedAutoPost,
        autoNextStudent: Boolean(bank.preferences.autoNextStudent),
      });
      const fillOk =
        outcome.result.gradeFilled &&
        (!requestedAutoPost || Boolean(outcome.result.commentPosted));
      recordLogEntry({
        statusSnapshot: startedStatus,
        score: appliedScore,
        comments: appliedComments,
        aiSummary: appliedSummary,
        source: 'manual',
        fillOk,
        fillNotice: fillOk ? undefined : outcome.notice,
      });
      if (epoch !== requestEpochRef.current) return;
      setActionNotice({ notice: outcome.notice, tone: outcome.tone });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ไม่สามารถกรอกลง Classroom ได้';
      recordLogEntry({
        statusSnapshot: startedStatus,
        score: appliedScore,
        comments: appliedComments,
        aiSummary: appliedSummary,
        source: 'manual',
        fillOk: false,
        fillNotice: msg,
      });
      if (epoch !== requestEpochRef.current) return;
      setActionNotice({
        notice: msg,
        tone: 'error',
      });
    } finally {
      if (epoch === requestEpochRef.current) {
        setIsApplying(false);
      }
    }
  };

  const handleCopy = async () => {
    try {
      const copied = await onCopyText(previewText);
      setActionNotice(
        copied
          ? { notice: 'คัดลอกข้อความลงคลิปบอร์ดแล้ว', tone: 'success' }
          : { notice: 'ไม่สามารถคัดลอกข้อความลงคลิปบอร์ดได้', tone: 'error' },
      );
    } catch {
      setActionNotice({ notice: 'ไม่สามารถคัดลอกข้อความลงคลิปบอร์ดได้', tone: 'error' });
    }
  };

  const handleToggleAiPanel = (next: boolean) => {
    setAiExpanded(next);
    onToggleAiExpanded?.(next);
  };

  return (
    <div className="grade-tab">
      <div className="grade-scroll-body">
        <section className="card context-header">
          <div className="context-selects">
            <div>
              <label htmlFor="grade-subject-select" className="field-label">
                รายวิชา
              </label>
              <select
                id="grade-subject-select"
                className="select"
                value={activeSubject?.id ?? ''}
                onChange={(e) => onSelectSubject(e.target.value)}
                disabled={sortedSubjects.length === 0}
              >
                {sortedSubjects.length === 0 ? (
                  <option value="">ยังไม่มีรายวิชา</option>
                ) : (
                  sortedSubjects.map((subject) => (
                    <option key={subject.id} value={subject.id}>
                      {subject.name}
                    </option>
                  ))
                )}
              </select>
            </div>

            <div>
              <label htmlFor="grade-assignment-select" className="field-label">
                ใบงาน
              </label>
              <select
                id="grade-assignment-select"
                className="select"
                value={activeAssignment?.id ?? ''}
                onChange={(e) =>
                  onSelectAssignment(e.target.value === '' ? undefined : e.target.value)
                }
                disabled={!activeSubject}
              >
                <option value="">ไม่ระบุใบงาน</option>
                {subjectAssignments.map((assignment) => (
                  <option key={assignment.id} value={assignment.id}>
                    {assignment.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="status-row">
            <div className="status-pills">
              <span className={`status-pill status-pill--${statusPill.tone}`}>
                {statusPill.label}
              </span>
              {classroomStatus.onClassroom &&
              classroomStatus.existingGrade !== null &&
              classroomStatus.existingGrade !== undefined ? (
                <span
                  className="graded-pill tabular-num"
                  data-testid="existing-grade-pill"
                  title="นักเรียนคนนี้มีคะแนนใน Classroom อยู่แล้ว"
                >
                  {`ตรวจแล้ว ${classroomStatus.existingGrade}/${effectiveMaxScore}`}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className={`history-trigger-btn tabular-num${activeGroupLogStats.review > 0 ? ' history-trigger-btn--alert' : ''}`}
              onClick={() => setHistoryOpen(true)}
            >
              {activeGroupLogStats.count === 0
                ? 'ประวัติ'
                : activeGroupLogStats.review > 0
                  ? `ประวัติ (${activeGroupLogStats.count} · เช็ก ${activeGroupLogStats.review})`
                  : `ประวัติ (${activeGroupLogStats.count})`}
            </button>
          </div>

          {classroomStatus.isLateSubmission ? (
            <div className="late-banner" data-testid="late-banner" role="status">
              <span className="late-banner-text">
                {latePenaltyPoints <= 0
                  ? 'ส่งช้า (Done late)'
                  : isLatePenaltyApplied
                    ? `ส่งช้า (Done late) • หัก -${latePenaltyPoints} คะแนน`
                    : latePenaltyOverride === false
                      ? 'ส่งช้า (Done late) • ยกเว้นแล้ว'
                      : 'ส่งช้า (Done late) • ยังไม่หักคะแนน'}
              </span>
              {latePenaltyPoints > 0 ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm late-banner-btn"
                  onClick={() => setLatePenaltyOverride(!isLatePenaltyApplied)}
                >
                  {isLatePenaltyApplied
                    ? 'ยกเว้นส่งช้า'
                    : latePenaltyOverride === false
                      ? `หัก -${latePenaltyPoints} กลับ`
                      : `หัก -${latePenaltyPoints}`}
                </button>
              ) : null}
            </div>
          ) : null}
        </section>

        <AiAssistBar
          aiConfig={aiConfig}
          expanded={aiExpanded}
          onToggleExpanded={handleToggleAiPanel}
          attachments={attachments}
          canAutoFetch={canAutoFetch}
          isCapturing={isCapturing}
          isFetchingFiles={isFetchingFiles}
          isEvaluating={isEvaluating}
          isAutoLoopRunning={isAutoLoopRunning}
          aiResult={aiResult}
          aiError={aiError}
          attachmentError={attachmentError}
          onCaptureTab={handleCaptureTab}
          onAddFiles={handleAddFiles}
          onPasteImage={handlePasteImage}
          onRemoveAttachment={handleRemoveAttachment}
          onEvaluate={handleEvaluate}
          onStopAutoLoop={handleStopAutoLoop}
          onUseSuggestedNote={handleUseSuggestedNote}
          onOpenAiSettings={onOpenAiSettings}
        />

        <div className="comment-toolbar">
          <input
            type="search"
            className="input"
            placeholder="ค้นหาคอมเมนต์..."
            aria-label="ค้นหาคอมเมนต์"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            aria-expanded={showQuickAdd}
            onClick={handleOpenQuickAdd}
          >
            + เพิ่มด่วน
          </button>
        </div>

        {showQuickAdd ? (
          <form className="quick-add-card" onSubmit={(e) => void handleSubmitQuickAdd(e)}>
            <div>
              <label htmlFor="quick-add-text" className="field-label">
                ข้อความคอมเมนต์ใหม่
              </label>
              <input
                id="quick-add-text"
                type="text"
                className="input"
                placeholder="เช่น ลืมปิดวงเล็บ"
                value={quickAddText}
                onChange={(e) => setQuickAddText(e.target.value)}
              />
            </div>

            <div className="quick-add-grid">
              <div>
                <label htmlFor="quick-add-scope" className="field-label">
                  ขอบเขตคอมเมนต์
                </label>
                <select
                  id="quick-add-scope"
                  className="select"
                  value={effectiveQuickAddScope}
                  onChange={(e) => setQuickAddScope(e.target.value as CommentScope)}
                >
                  {activeAssignment ? <option value="assignment">ใบงานนี้</option> : null}
                  {activeSubject ? <option value="subject">รายวิชานี้</option> : null}
                  <option value="global">ส่วนกลาง</option>
                </select>
              </div>

              <div>
                <label htmlFor="quick-add-mode" className="field-label">
                  ผลต่อคะแนน
                </label>
                <select
                  id="quick-add-mode"
                  className="select"
                  value={quickAddScoreMode}
                  onChange={(e) => setQuickAddScoreMode(e.target.value as ScoreMode)}
                >
                  <option value="deduct">หัก (-)</option>
                  <option value="add">เพิ่ม (+)</option>
                  <option value="set">กำหนด (=)</option>
                  <option value="none">ไม่คิดคะแนน</option>
                </select>
              </div>

              <div>
                <label htmlFor="quick-add-value" className="field-label">
                  จำนวนคะแนน
                </label>
                <input
                  id="quick-add-value"
                  type="number"
                  min={0}
                  step="any"
                  inputMode="decimal"
                  className="input"
                  disabled={quickAddScoreMode === 'none'}
                  value={quickAddScoreMode === 'none' ? '0' : quickAddScoreValue}
                  onChange={(e) => setQuickAddScoreValue(e.target.value)}
                />
              </div>
            </div>

            {quickAddError ? (
              <div className="notice-banner notice-banner--error" role="alert">
                {quickAddError}
              </div>
            ) : null}

            <div className="quick-add-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowQuickAdd(false)}
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={isSavingQuickAdd}
              >
                {isSavingQuickAdd ? 'กำลังบันทึก...' : 'บันทึกและเลือก'}
              </button>
            </div>
          </form>
        ) : null}

        <div className="comment-groups">
          {activeAssignment ? (
            <CommentGroupSection
              testId="comment-group-assignment"
              title="ใบงานนี้"
              comments={filteredAssignmentComments}
              expanded={groupExpanded.assignment}
              onToggleExpand={() =>
                setGroupExpanded((prev) => ({ ...prev, assignment: !prev.assignment }))
              }
              selectedIdSet={selectedIdSet}
              aiSuggestedIds={aiSuggestedIds}
              onToggleComment={handleToggleComment}
              emptyText={
                normalizedQuery
                  ? 'ไม่พบคอมเมนต์ในใบงานนี้ที่ตรงกับคำค้น'
                  : 'ยังไม่มีคอมเมนต์เฉพาะใบงานนี้'
              }
            />
          ) : null}

          {activeSubject ? (
            <CommentGroupSection
              testId="comment-group-subject"
              title="รายวิชานี้"
              comments={filteredSubjectComments}
              expanded={groupExpanded.subject}
              onToggleExpand={() =>
                setGroupExpanded((prev) => ({ ...prev, subject: !prev.subject }))
              }
              selectedIdSet={selectedIdSet}
              aiSuggestedIds={aiSuggestedIds}
              onToggleComment={handleToggleComment}
              emptyText={
                normalizedQuery
                  ? 'ไม่พบคอมเมนต์ในรายวิชานี้ที่ตรงกับคำค้น'
                  : 'ยังไม่มีคอมเมนต์เฉพาะรายวิชานี้'
              }
            />
          ) : null}

          <CommentGroupSection
            testId="comment-group-global"
            title="ส่วนกลาง"
            comments={filteredGlobalComments}
            expanded={groupExpanded.global}
            onToggleExpand={() =>
              setGroupExpanded((prev) => ({ ...prev, global: !prev.global }))
            }
            selectedIdSet={selectedIdSet}
            aiSuggestedIds={aiSuggestedIds}
            onToggleComment={handleToggleComment}
            emptyText={
              normalizedQuery
                ? 'ไม่พบคอมเมนต์ส่วนกลางที่ตรงกับคำค้น'
                : 'ยังไม่มีคอมเมนต์ส่วนกลาง'
            }
          />
        </div>
      </div>

      <footer className="dock-footer">
        <div className="score-bar">
          <div className="score-inputs">
            {(() => {
              const scoreVal = scoreResult.score;
              const ratio =
                scoreVal !== null && effectiveMaxScore > 0
                  ? Math.max(0, Math.min(1, scoreVal / effectiveMaxScore))
                  : 0;
              const meterTone =
                scoreVal === null
                  ? 'neutral'
                  : scoreVal <= 0
                    ? 'zero'
                    : effectiveMaxScore > 0 && scoreVal >= effectiveMaxScore
                      ? 'full'
                      : effectiveMaxScore > 0 && scoreVal < effectiveMaxScore / 2
                        ? 'low'
                        : 'normal';
              return (
                <div className={`score-field score-field--${meterTone}`}>
                  <label htmlFor="grade-score-input" className="score-field-label">
                    คะแนน
                  </label>
                  <input
                    id="grade-score-input"
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    className="score-input"
                    value={displayedScore}
                    onChange={(e) => handleScoreChange(e.target.value)}
                    onBlur={() => setScoreDraft(null)}
                  />
                  <span className="score-slash" aria-hidden="true">
                    /
                  </span>
                  <input
                    id="grade-max-score-input"
                    aria-label="คะแนนเต็ม"
                    type="number"
                    min={0}
                    step="any"
                    inputMode="decimal"
                    className="max-score-input"
                    value={displayedMaxScore}
                    onChange={(e) => handleMaxScoreChange(e.target.value)}
                    onBlur={() => setMaxScoreDraft(null)}
                  />
                  <span className="score-meter-track" aria-hidden="true">
                    <span
                      className={`score-meter-fill score-meter-fill--${meterTone}`}
                      style={{ width: `${Math.round(ratio * 100)}%` }}
                    />
                  </span>
                </div>
              );
            })()}
            {manualScoreOverride !== null ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm score-reset-btn"
                onClick={handleResetManualScore}
              >
                คำนวณใหม่
              </button>
            ) : null}
          </div>

          <div className="quick-score-row" role="group" aria-label="ปุ่มลัดคะแนน">
            {bank.preferences.quickScores.map((q, index) => {
              const isSelected = scoreResult.score !== null && Math.abs(scoreResult.score - q) < 0.001;
              return (
                <button
                  key={`${q}-${index}`}
                  type="button"
                  className={`quick-score-btn${isSelected ? ' quick-score-btn--active' : ''}`}
                  aria-pressed={isSelected}
                  title={`ตั้งคะแนน ${q}`}
                  onClick={() => handleQuickScore(q)}
                >
                  {q}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <label htmlFor="grade-extra-note" className="field-label">
            หมายเหตุเพิ่มเติม (เฉพาะคนนี้)
          </label>
          <input
            id="grade-extra-note"
            type="text"
            className="input"
            placeholder="พิมพ์ข้อความสั้นๆ เพิ่มเฉพาะนักเรียนคนนี้..."
            value={extraNote}
            onChange={(e) => setExtraNote(e.target.value)}
          />
        </div>

        <div>
          <div className="preview-header">
            <label htmlFor="grade-comment-preview" className="field-label">
              {fillCommentEnabled
                ? 'ข้อความคอมเมนต์ที่จะกรอก'
                : 'ข้อความคอมเมนต์ (ปิดส่งคอมเมนต์ กรอกเฉพาะคะแนน)'}
            </label>
            {isPreviewCustom ? (
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  setIsPreviewCustom(false);
                  setCustomPreviewText('');
                }}
              >
                ซิงก์จากรายการที่เลือก
              </button>
            ) : null}
          </div>
          <textarea
            id="grade-comment-preview"
            rows={fillCommentEnabled ? 3 : 1}
            className={`textarea${fillCommentEnabled ? '' : ' textarea--muted'}`}
            placeholder="เลือกคอมเมนต์ด้านบน หรือพิมพ์ข้อความที่ต้องการ..."
            value={previewText}
            onChange={(e) => {
              setIsPreviewCustom(true);
              setCustomPreviewText(e.target.value);
            }}
          />
        </div>

        {actionNotice ? (
          <div
            className={`notice-banner notice-banner--${actionNotice.tone}`}
            data-testid="action-notice"
            role={actionNotice.tone === 'error' ? 'alert' : 'status'}
          >
            {actionNotice.notice}
          </div>
        ) : null}

        <div className="dock-toggles">
          <label
            className="switch-row switch-row--compact"
            title="เอาออกเพื่อกรอกเฉพาะคะแนนโดยไม่ส่งคอมเมนต์ (เหมาะสำหรับสอบ)"
          >
            <input
              type="checkbox"
              checked={fillCommentEnabled}
              onChange={(e) => onToggleFillCommentEnabled?.(e.target.checked)}
            />
            <span>กรอกคอมเมนต์</span>
          </label>
          <label
            className={`switch-row switch-row--compact${fillCommentEnabled ? '' : ' switch-row--disabled'}`}
            title="กด Post คอมเมนต์อัตโนมัติ (ไม่กด Return)"
          >
            <input
              type="checkbox"
              disabled={!fillCommentEnabled}
              checked={fillCommentEnabled && Boolean(bank.preferences.autoPostComment)}
              onChange={(e) => onToggleAutoPostComment?.(e.target.checked)}
            />
            <span>โพสต์ทันที</span>
          </label>
          <label
            className="switch-row switch-row--compact"
            title="กรอกเสร็จแล้วกดไปนักเรียนคนถัดไปอัตโนมัติ (ไม่กด Return)"
          >
            <input
              type="checkbox"
              checked={Boolean(bank.preferences.autoNextStudent)}
              onChange={(e) => onToggleAutoNextStudent?.(e.target.checked)}
            />
            <span>ไปคนถัดไปอัตโนมัติ</span>
          </label>
        </div>

        <div className="dock-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={isApplying}
            onClick={() => void handleApplyToClassroom()}
          >
            {isApplying ? 'กำลังส่ง...' : 'Done'}
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!previewText.trim()}
            onClick={() => void handleCopy()}
          >
            Copy
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => {
              if (autoLoopRef.current) stopAutoLoop(undefined, 'manual-reset');
              resetStudentState();
            }}
          >
            ล้างค่า
          </button>
        </div>
      </footer>

      <HistoryDrawer
        open={historyOpen}
        entries={gradingLogs}
        activeGroupKey={activeGroupKey}
        onClose={() => setHistoryOpen(false)}
        onOpenStudentUrl={(url) =>
          onNavigateClassroomUrl ? onNavigateClassroomUrl(url) : false
        }
        onCopyText={onCopyText}
        onDownloadFile={onDownloadFile}
        onClearGroup={(groupKey) => onClearGradingLogGroup?.(groupKey)}
      />
    </div>
  );
}
