import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  createSeedGradingBank,
  deleteAssignmentCascade,
  deleteSubjectCascade,
  duplicateAssignment,
  mergeGradingBank,
  serializeGradingBankExport,
  validateGradingBank,
} from '../../core/storageSchema';
import {
  DEFAULT_CURSOR_SCALE,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_MCP_BRIDGE_URL,
  type AiConfig,
  type AiConnectionTestResult,
  type AiProviderType,
  type Assignment,
  type CommentFillMode,
  type CommentItem,
  type CommentScope,
  type CommentSeparator,
  type GradingBankData,
  type LocalApiFormat,
  type ScoreMode,
  type ScoringBase,
  type Subject,
} from '../../core/types';
import { ChevronIcon, formatScorePill, triggerBrowserFileDownload } from './uiHelpers';

export type ManageSubView = 'bank' | 'ai' | 'general';
type BankUpdater = GradingBankData | ((current: GradingBankData) => GradingBankData);

interface ManageTabProps {
  bank: GradingBankData;
  aiConfig: AiConfig;
  subView?: ManageSubView;
  onSubViewChange?: (view: ManageSubView) => void;
  onUpdateBank: (updater: BankUpdater) => void | Promise<void>;
  onUpdateAiConfig: (nextConfig: AiConfig) => void | Promise<void>;
  onTestAiConnection: (config: AiConfig) => Promise<AiConnectionTestResult>;
  onDownloadJson?: (filename: string, content: string) => void;
}

type CommentScopeFilter = 'all' | CommentScope;
type ImportMode = 'merge' | 'replace';

const GEMINI_MODEL_PRESETS = [
  DEFAULT_GEMINI_MODEL,
  'gemini-helium',
  'gemini-4-neon',
] as const;

const SCOPE_LABELS: Record<CommentScope, string> = {
  global: 'ส่วนกลาง',
  subject: 'รายวิชา',
  assignment: 'ใบงาน',
};

let idCounter = 0;

function createUniqueId(prefix: string, existingIds: Iterable<string>): string {
  const used = new Set(existingIds);
  let candidate = '';
  do {
    idCounter += 1;
    candidate = `${prefix}-${Date.now().toString(36)}-${idCounter}`;
  } while (used.has(candidate));
  return candidate;
}

function parseNonNegativeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return num;
}

function parseQuickScoresInput(raw: string): number[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => Number(part))
    .filter((num) => Number.isFinite(num) && num >= 0);
}

function reorderInBucket<T extends { id: string; order: number }>(
  allItems: T[],
  bucketMatcher: (item: T) => boolean,
  targetId: string,
  direction: -1 | 1,
): T[] {
  const bucket = allItems.filter(bucketMatcher).sort((a, b) => a.order - b.order);
  const index = bucket.findIndex((item) => item.id === targetId);
  const swapIndex = index + direction;
  if (index < 0 || swapIndex < 0 || swapIndex >= bucket.length) {
    return allItems;
  }
  const reordered = [...bucket];
  [reordered[index], reordered[swapIndex]] = [reordered[swapIndex], reordered[index]];
  const nextOrderById = new Map(reordered.map((item, idx) => [item.id, idx]));
  return allItems.map((item) =>
    nextOrderById.has(item.id) ? { ...item, order: nextOrderById.get(item.id)! } : item,
  );
}

function isSameCommentBucket(a: CommentItem, b: CommentItem): boolean {
  if (a.scope !== b.scope) return false;
  if (a.scope === 'global') return true;
  if (a.scope === 'subject') return a.subjectId === b.subjectId;
  return a.subjectId === b.subjectId && a.assignmentId === b.assignmentId;
}

function nextOrderInList(items: Array<{ order: number }>): number {
  if (items.length === 0) return 0;
  return Math.max(...items.map((item) => item.order)) + 1;
}

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์ที่เลือกได้'));
    reader.readAsText(file, 'utf-8');
  });
}

function buildExportFilename(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `classroom-grading-bank-${year}-${month}-${day}.json`;
}

function triggerBrowserJsonDownload(filename: string, content: string): void {
  triggerBrowserFileDownload(filename, content, 'application/json;charset=utf-8');
}

function areAiConfigsEqual(a: AiConfig, b: AiConfig): boolean {
  return (
    a.provider === b.provider &&
    a.geminiApiKey === b.geminiApiKey &&
    a.geminiModel === b.geminiModel &&
    a.localBaseUrl === b.localBaseUrl &&
    a.localApiFormat === b.localApiFormat &&
    a.localModel === b.localModel &&
    (a.mcpBridgeUrl ?? '') === (b.mcpBridgeUrl ?? '')
  );
}

function arraysEqual(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((val, idx) => val === b[idx]);
}

interface BankManagerSectionProps {
  bank: GradingBankData;
  onUpdateBank: (updater: BankUpdater) => void | Promise<void>;
}

function BankManagerSection({ bank, onUpdateBank }: BankManagerSectionProps) {
  const sortedSubjects = useMemo(
    () => [...bank.subjects].sort((a, b) => a.order - b.order),
    [bank.subjects],
  );

  const [selectedSubjectId, setSelectedSubjectId] = useState<string | undefined>(
    () => bank.preferences.lastSelectedSubjectId ?? sortedSubjects[0]?.id,
  );

  const activeSubject = useMemo(
    () => sortedSubjects.find((s) => s.id === selectedSubjectId) ?? sortedSubjects[0],
    [sortedSubjects, selectedSubjectId],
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

  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string | undefined>(
    () => bank.preferences.lastSelectedAssignmentId ?? subjectAssignments[0]?.id,
  );

  const activeAssignment = useMemo(
    () => subjectAssignments.find((a) => a.id === selectedAssignmentId) ?? subjectAssignments[0],
    [subjectAssignments, selectedAssignmentId],
  );

  useEffect(() => {
    if (activeSubject?.id !== selectedSubjectId) {
      setSelectedSubjectId(activeSubject?.id);
    }
  }, [activeSubject?.id, selectedSubjectId]);

  useEffect(() => {
    if (activeAssignment?.id !== selectedAssignmentId) {
      setSelectedAssignmentId(activeAssignment?.id);
    }
  }, [activeAssignment?.id, selectedAssignmentId]);

  const [bankError, setBankError] = useState<string | null>(null);
  const [confirmDeleteSubjectId, setConfirmDeleteSubjectId] = useState<string | null>(null);

  const applyBankMutation = async (
    buildNext: (current: GradingBankData) => GradingBankData,
    onSuccess?: () => void,
  ): Promise<void> => {
    try {
      await onUpdateBank(buildNext);
      setBankError(null);
      onSuccess?.();
    } catch (err) {
      setBankError(err instanceof Error ? err.message : 'ไม่สามารถบันทึกข้อมูลได้');
    }
  };

  // Subject Add / Edit state
  const [showAddSubject, setShowAddSubject] = useState(false);
  const [newSubName, setNewSubName] = useState('');
  const [newSubMax, setNewSubMax] = useState('10');
  const [newSubBase, setNewSubBase] = useState<ScoringBase>('max');
  const [newSubRubric, setNewSubRubric] = useState('');

  const [editingSubjectId, setEditingSubjectId] = useState<string | null>(null);
  const [editSubName, setEditSubName] = useState('');
  const [editSubMax, setEditSubMax] = useState('10');
  const [editSubBase, setEditSubBase] = useState<ScoringBase>('max');
  const [editSubRubric, setEditSubRubric] = useState('');

  // Assignment Add / Edit state
  const [showAddAssignment, setShowAddAssignment] = useState(false);
  const [newAsnName, setNewAsnName] = useState('');
  const [newAsnMax, setNewAsnMax] = useState('');
  const [newAsnBase, setNewAsnBase] = useState<'' | ScoringBase>('');
  const [newAsnRubric, setNewAsnRubric] = useState('');

  const [editingAssignmentId, setEditingAssignmentId] = useState<string | null>(null);
  const [editAsnName, setEditAsnName] = useState('');
  const [editAsnMax, setEditAsnMax] = useState('');
  const [editAsnBase, setEditAsnBase] = useState<'' | ScoringBase>('');
  const [editAsnRubric, setEditAsnRubric] = useState('');

  // Comment Filter & Add / Edit state
  const [scopeFilter, setScopeFilter] = useState<CommentScopeFilter>('all');
  const [showAddComment, setShowAddComment] = useState(false);
  const [newCmtText, setNewCmtText] = useState('');
  const [newCmtScope, setNewCmtScope] = useState<CommentScope>('assignment');
  const [newCmtMode, setNewCmtMode] = useState<ScoreMode>('deduct');
  const [newCmtValue, setNewCmtValue] = useState('1');

  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editCmtText, setEditCmtText] = useState('');
  const [editCmtScope, setEditCmtScope] = useState<CommentScope>('global');
  const [editCmtMode, setEditCmtMode] = useState<ScoreMode>('deduct');
  const [editCmtValue, setEditCmtValue] = useState('0');

  const globalComments = useMemo(
    () => bank.comments.filter((c) => c.scope === 'global').sort((a, b) => a.order - b.order),
    [bank.comments],
  );
  const subjectComments = useMemo(
    () =>
      activeSubject
        ? bank.comments
            .filter((c) => c.scope === 'subject' && c.subjectId === activeSubject.id)
            .sort((a, b) => a.order - b.order)
        : [],
    [bank.comments, activeSubject],
  );
  const assignmentComments = useMemo(
    () =>
      activeAssignment
        ? bank.comments
            .filter((c) => c.scope === 'assignment' && c.assignmentId === activeAssignment.id)
            .sort((a, b) => a.order - b.order)
        : [],
    [bank.comments, activeAssignment],
  );

  const visibleComments = useMemo(() => {
    if (scopeFilter === 'global') return globalComments;
    if (scopeFilter === 'subject') return subjectComments;
    if (scopeFilter === 'assignment') return assignmentComments;
    return [...assignmentComments, ...subjectComments, ...globalComments];
  }, [scopeFilter, globalComments, subjectComments, assignmentComments]);

  const effectiveNewCommentScope: CommentScope =
    newCmtScope === 'assignment' && !activeAssignment
      ? activeSubject
        ? 'subject'
        : 'global'
      : newCmtScope === 'subject' && !activeSubject
        ? 'global'
        : newCmtScope;

  const handleAddSubject = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newSubName.trim();
    const max = parseNonNegativeNumber(newSubMax);
    if (!name) {
      setBankError('กรุณากรอกชื่อรายวิชา');
      return;
    }
    if (max === null) {
      setBankError('คะแนนเต็มเริ่มต้นต้องเป็นตัวเลขที่ไม่ติดลบ');
      return;
    }

    const rubric = newSubRubric.trim();
    let createdSubjectId = '';

    void applyBankMutation(
      (curr) => {
        const nextSubject: Subject = {
          id: createUniqueId(
            'subj',
            curr.subjects.map((s) => s.id),
          ),
          name,
          defaultMaxScore: max,
          defaultScoringBase: newSubBase,
          ...(rubric ? { rubricContext: rubric } : {}),
          order: nextOrderInList(curr.subjects),
        };
        createdSubjectId = nextSubject.id;
        return {
          ...curr,
          subjects: [...curr.subjects, nextSubject],
        };
      },
      () => {
        if (createdSubjectId) {
          setSelectedSubjectId(createdSubjectId);
        }
        setSelectedAssignmentId(undefined);
        setNewSubName('');
        setNewSubMax('10');
        setNewSubBase('max');
        setNewSubRubric('');
        setShowAddSubject(false);
      },
    );
  };

  const startEditSubject = (subject: Subject) => {
    setConfirmDeleteSubjectId(null);
    setEditingSubjectId(subject.id);
    setEditSubName(subject.name);
    setEditSubMax(String(subject.defaultMaxScore));
    setEditSubBase(subject.defaultScoringBase);
    setEditSubRubric(subject.rubricContext ?? '');
    setBankError(null);
  };

  const handleSaveSubjectEdit = (e: React.FormEvent, subjectId: string) => {
    e.preventDefault();
    const name = editSubName.trim();
    const max = parseNonNegativeNumber(editSubMax);
    if (!name) {
      setBankError('กรุณากรอกชื่อรายวิชา');
      return;
    }
    if (max === null) {
      setBankError('คะแนนเต็มเริ่มต้นต้องเป็นตัวเลขที่ไม่ติดลบ');
      return;
    }
    const rubric = editSubRubric.trim();
    void applyBankMutation(
      (curr) => ({
        ...curr,
        subjects: curr.subjects.map((sub) => {
          if (sub.id !== subjectId) return sub;
          return {
            id: sub.id,
            name,
            defaultMaxScore: max,
            defaultScoringBase: editSubBase,
            order: sub.order,
            ...(rubric ? { rubricContext: rubric } : {}),
          };
        }),
      }),
      () => {
        setEditingSubjectId(null);
      },
    );
  };

  const handleConfirmDeleteSubject = (subjectId: string) => {
    void applyBankMutation(
      (curr) => deleteSubjectCascade(curr, subjectId),
      () => {
        setConfirmDeleteSubjectId((prev) => (prev === subjectId ? null : prev));
        if (editingSubjectId === subjectId) {
          setEditingSubjectId(null);
        }
      },
    );
  };

  const handleAddAssignment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSubject) return;
    const name = newAsnName.trim();
    if (!name) {
      setBankError('กรุณากรอกชื่อใบงาน');
      return;
    }
    const maxParsed = newAsnMax.trim() ? parseNonNegativeNumber(newAsnMax) : undefined;
    if (newAsnMax.trim() && maxParsed === null) {
      setBankError('คะแนนเต็มของใบงานต้องเป็นตัวเลขที่ไม่ติดลบ');
      return;
    }

    const rubric = newAsnRubric.trim();
    const subjectId = activeSubject.id;
    let createdAssignmentId = '';

    void applyBankMutation(
      (curr) => {
        const currentSubjectAssignments = curr.assignments.filter(
          (a) => a.subjectId === subjectId,
        );
        const nextAssignment: Assignment = {
          id: createUniqueId(
            'assign',
            curr.assignments.map((a) => a.id),
          ),
          subjectId,
          name,
          ...(maxParsed !== undefined && maxParsed !== null ? { maxScore: maxParsed } : {}),
          ...(newAsnBase ? { scoringBase: newAsnBase } : {}),
          ...(rubric ? { rubricContext: rubric } : {}),
          order: nextOrderInList(currentSubjectAssignments),
        };
        createdAssignmentId = nextAssignment.id;
        return {
          ...curr,
          assignments: [...curr.assignments, nextAssignment],
        };
      },
      () => {
        if (createdAssignmentId) {
          setSelectedAssignmentId(createdAssignmentId);
        }
        setNewAsnName('');
        setNewAsnMax('');
        setNewAsnBase('');
        setNewAsnRubric('');
        setShowAddAssignment(false);
      },
    );
  };

  const startEditAssignment = (assignment: Assignment) => {
    setEditingAssignmentId(assignment.id);
    setEditAsnName(assignment.name);
    setEditAsnMax(assignment.maxScore !== undefined ? String(assignment.maxScore) : '');
    setEditAsnBase(assignment.scoringBase ?? '');
    setEditAsnRubric(assignment.rubricContext ?? '');
    setBankError(null);
  };

  const handleSaveAssignmentEdit = (e: React.FormEvent, assignmentId: string) => {
    e.preventDefault();
    const name = editAsnName.trim();
    if (!name) {
      setBankError('กรุณากรอกชื่อใบงาน');
      return;
    }
    const maxParsed = editAsnMax.trim() ? parseNonNegativeNumber(editAsnMax) : undefined;
    if (editAsnMax.trim() && maxParsed === null) {
      setBankError('คะแนนเต็มของใบงานต้องเป็นตัวเลขที่ไม่ติดลบ');
      return;
    }
    const rubric = editAsnRubric.trim();
    void applyBankMutation(
      (curr) => ({
        ...curr,
        assignments: curr.assignments.map((asn) => {
          if (asn.id !== assignmentId) return asn;
          return {
            id: asn.id,
            subjectId: asn.subjectId,
            name,
            order: asn.order,
            ...(maxParsed !== undefined && maxParsed !== null ? { maxScore: maxParsed } : {}),
            ...(editAsnBase ? { scoringBase: editAsnBase } : {}),
            ...(rubric ? { rubricContext: rubric } : {}),
          };
        }),
      }),
      () => {
        setEditingAssignmentId(null);
      },
    );
  };

  const handleDuplicateAssignment = (assignmentId: string) => {
    let createdCopy: Assignment | null = null;
    void applyBankMutation(
      (curr) => {
        const res = duplicateAssignment(curr, assignmentId);
        if (!res) return curr;
        createdCopy = res.created;
        return res.bank;
      },
      () => {
        if (createdCopy) {
          setSelectedAssignmentId(createdCopy.id);
          startEditAssignment(createdCopy);
        }
      },
    );
  };

  const handleDeleteAssignment = (assignmentId: string) => {
    void applyBankMutation(
      (curr) => deleteAssignmentCascade(curr, assignmentId),
      () => {
        if (editingAssignmentId === assignmentId) {
          setEditingAssignmentId(null);
        }
      },
    );
  };

  const handleAddComment = (e: React.FormEvent) => {
    e.preventDefault();
    const text = newCmtText.trim();
    if (!text) {
      setBankError('กรุณากรอกข้อความคอมเมนต์');
      return;
    }
    const val = newCmtMode === 'none' ? 0 : parseNonNegativeNumber(newCmtValue);
    if (val === null) {
      setBankError('จำนวนคะแนนของคอมเมนต์ต้องเป็นตัวเลขที่ไม่ติดลบ');
      return;
    }

    const scope = effectiveNewCommentScope;
    const subjectId = scope === 'global' ? undefined : activeSubject?.id;
    const assignmentId = scope === 'assignment' ? activeAssignment?.id : undefined;
    const scoreMode = newCmtMode;

    void applyBankMutation(
      (curr) => {
        const bucket = curr.comments.filter((c) => {
          if (c.scope !== scope) return false;
          if (scope === 'global') return true;
          if (scope === 'subject') return c.subjectId === subjectId;
          return c.subjectId === subjectId && c.assignmentId === assignmentId;
        });

        const nextComment: CommentItem = {
          id: createUniqueId(
            'cmt',
            curr.comments.map((c) => c.id),
          ),
          text,
          scope,
          ...(subjectId !== undefined ? { subjectId } : {}),
          ...(assignmentId !== undefined ? { assignmentId } : {}),
          scoreMode,
          scoreValue: val,
          order: nextOrderInList(bucket),
        };

        return {
          ...curr,
          comments: [...curr.comments, nextComment],
        };
      },
      () => {
        setNewCmtText('');
        setNewCmtValue('1');
        setShowAddComment(false);
      },
    );
  };

  const startEditComment = (comment: CommentItem) => {
    setEditingCommentId(comment.id);
    setEditCmtText(comment.text);
    setEditCmtScope(comment.scope);
    setEditCmtMode(comment.scoreMode);
    setEditCmtValue(String(comment.scoreValue));
    setBankError(null);
  };

  const handleSaveCommentEdit = (e: React.FormEvent, original: CommentItem) => {
    e.preventDefault();
    const text = editCmtText.trim();
    if (!text) {
      setBankError('กรุณากรอกข้อความคอมเมนต์');
      return;
    }
    const val = editCmtMode === 'none' ? 0 : parseNonNegativeNumber(editCmtValue);
    if (val === null) {
      setBankError('จำนวนคะแนนของคอมเมนต์ต้องเป็นตัวเลขที่ไม่ติดลบ');
      return;
    }

    const nextScope = editCmtScope;
    const nextSubjectId =
      nextScope === 'global' ? undefined : (original.subjectId ?? activeSubject?.id);
    const nextAssignmentId =
      nextScope === 'assignment' ? (original.assignmentId ?? activeAssignment?.id) : undefined;

    if (nextScope === 'subject' && !nextSubjectId) {
      setBankError('กรุณาเลือกรายวิชาสำหรับคอมเมนต์ระดับรายวิชา');
      return;
    }
    if (nextScope === 'assignment' && (!nextSubjectId || !nextAssignmentId)) {
      setBankError('กรุณาเลือกใบงานสำหรับคอมเมนต์ระดับใบงาน');
      return;
    }

    const scopeChanged = nextScope !== original.scope;

    void applyBankMutation(
      (curr) => {
        const targetBucket = scopeChanged
          ? curr.comments.filter((c) => {
              if (c.scope !== nextScope) return false;
              if (nextScope === 'global') return true;
              if (nextScope === 'subject') return c.subjectId === nextSubjectId;
              return c.subjectId === nextSubjectId && c.assignmentId === nextAssignmentId;
            })
          : [];

        return {
          ...curr,
          comments: curr.comments.map((cmt) => {
            if (cmt.id !== original.id) return cmt;
            return {
              id: cmt.id,
              text,
              scope: nextScope,
              ...(nextSubjectId !== undefined ? { subjectId: nextSubjectId } : {}),
              ...(nextAssignmentId !== undefined ? { assignmentId: nextAssignmentId } : {}),
              scoreMode: editCmtMode,
              scoreValue: val,
              order: scopeChanged ? nextOrderInList(targetBucket) : cmt.order,
            };
          }),
        };
      },
      () => {
        setEditingCommentId(null);
      },
    );
  };

  const handleDeleteComment = (commentId: string) => {
    void applyBankMutation(
      (curr) => ({
        ...curr,
        comments: curr.comments.filter((c) => c.id !== commentId),
      }),
      () => {
        if (editingCommentId === commentId) {
          setEditingCommentId(null);
        }
      },
    );
  };

  const getTierBounds = (comment: CommentItem): { index: number; length: number } => {
    const tier = bank.comments
      .filter((item) => isSameCommentBucket(item, comment))
      .sort((a, b) => a.order - b.order);
    return {
      index: tier.findIndex((item) => item.id === comment.id),
      length: tier.length,
    };
  };

  return (
    <div className="stack-sm">
      {bankError ? (
        <div className="notice-banner notice-banner--error" role="alert">
          {bankError}
        </div>
      ) : null}

      {/* Subjects Card */}
      <section className="card" data-testid="manage-subjects-section">
        <div className="manage-section-header">
          <h2 className="manage-section-title">รายวิชา ({sortedSubjects.length})</h2>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => setShowAddSubject((prev) => !prev)}
          >
            + เพิ่มรายวิชา
          </button>
        </div>

        {showAddSubject ? (
          <form className="manage-form" onSubmit={handleAddSubject}>
            <div>
              <label htmlFor="add-subject-name" className="field-label">
                ชื่อรายวิชา
              </label>
              <input
                id="add-subject-name"
                type="text"
                className="input"
                placeholder="เช่น Web Programming"
                value={newSubName}
                onChange={(e) => setNewSubName(e.target.value)}
              />
            </div>
            <div className="manage-form-row">
              <div>
                <label htmlFor="add-subject-max" className="field-label">
                  คะแนนเต็มเริ่มต้น
                </label>
                <input
                  id="add-subject-max"
                  type="number"
                  min={0}
                  step="any"
                  className="input"
                  value={newSubMax}
                  onChange={(e) => setNewSubMax(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="add-subject-base" className="field-label">
                  ฐานคะแนนเริ่มต้น
                </label>
                <select
                  id="add-subject-base"
                  className="select"
                  value={newSubBase}
                  onChange={(e) => setNewSubBase(e.target.value as ScoringBase)}
                >
                  <option value="max">หักจากคะแนนเต็ม</option>
                  <option value="zero">บวกจาก 0</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="add-subject-rubric" className="field-label">
                เกณฑ์/บริบทสำหรับ AI (ไม่บังคับ)
              </label>
              <textarea
                id="add-subject-rubric"
                rows={2}
                className="textarea"
                placeholder="ระบุแนวทางการตรวจสำหรับ AI ในรายวิชานี้..."
                value={newSubRubric}
                onChange={(e) => setNewSubRubric(e.target.value)}
              />
            </div>
            <div className="manage-form-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAddSubject(false)}
              >
                ยกเลิก
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                เพิ่มรายวิชา
              </button>
            </div>
          </form>
        ) : null}

        {sortedSubjects.length === 0 ? (
          <p className="empty-hint">ยังไม่มีรายวิชา กด + เพิ่มรายวิชา เพื่อเริ่มต้น</p>
        ) : (
          <div className="manage-list">
            {sortedSubjects.map((subject, idx) => {
              const isSelected = activeSubject?.id === subject.id;
              const isEditing = editingSubjectId === subject.id;
              return (
                <div
                  key={subject.id}
                  data-testid={`manage-subject-${subject.id}`}
                  className={`manage-item${isSelected ? ' manage-item--selected' : ''}`}
                >
                  <div className="manage-item-row">
                    <button
                      type="button"
                      className="manage-item-select"
                      aria-label={`เลือกรายวิชา ${subject.name}`}
                      onClick={() => {
                        setSelectedSubjectId(subject.id);
                        setSelectedAssignmentId(undefined);
                      }}
                    >
                      <span className="manage-item-title">{subject.name}</span>
                      <span className="manage-item-meta">
                        เต็ม {subject.defaultMaxScore} •{' '}
                        {subject.defaultScoringBase === 'max' ? 'หักจากเต็ม' : 'บวกจาก 0'}
                        {subject.rubricContext ? ' • มีเกณฑ์ AI' : ''}
                      </span>
                    </button>

                    <div className="manage-item-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`เลื่อนรายวิชา ${subject.name} ขึ้น`}
                        disabled={idx === 0}
                        onClick={() =>
                          void applyBankMutation((curr) => ({
                            ...curr,
                            subjects: reorderInBucket(
                              curr.subjects,
                              () => true,
                              subject.id,
                              -1,
                            ),
                          }))
                        }
                      >
                        <ChevronIcon direction="up" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`เลื่อนรายวิชา ${subject.name} ลง`}
                        disabled={idx === sortedSubjects.length - 1}
                        onClick={() =>
                          void applyBankMutation((curr) => ({
                            ...curr,
                            subjects: reorderInBucket(
                              curr.subjects,
                              () => true,
                              subject.id,
                              1,
                            ),
                          }))
                        }
                      >
                        <ChevronIcon direction="down" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        aria-label={`แก้ไขรายวิชา ${subject.name}`}
                        onClick={() => startEditSubject(subject)}
                      >
                        แก้ไข
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        aria-label={`ลบรายวิชา ${subject.name}`}
                        onClick={() => setConfirmDeleteSubjectId(subject.id)}
                      >
                        ลบ
                      </button>
                    </div>
                  </div>

                  {confirmDeleteSubjectId === subject.id ? (
                    <div
                      className="confirm-box"
                      role="alertdialog"
                      aria-label={`ยืนยันการลบรายวิชา ${subject.name}`}
                    >
                      <span>
                        ยืนยันลบวิชานี้? ใบงานและคอมเมนต์ทั้งหมดในรายวิชา &ldquo;{subject.name}
                        &rdquo; จะถูกลบด้วย
                      </span>
                      <div className="manage-form-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setConfirmDeleteSubjectId(null)}
                        >
                          ยกเลิก
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => handleConfirmDeleteSubject(subject.id)}
                        >
                          ยืนยันลบ
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {isEditing ? (
                    <form
                      className="manage-form"
                      data-testid="edit-subject-form"
                      onSubmit={(e) => handleSaveSubjectEdit(e, subject.id)}
                    >
                      <div>
                        <label htmlFor={`edit-sub-name-${subject.id}`} className="field-label">
                          แก้ไขชื่อรายวิชา
                        </label>
                        <input
                          id={`edit-sub-name-${subject.id}`}
                          type="text"
                          className="input"
                          value={editSubName}
                          onChange={(e) => setEditSubName(e.target.value)}
                        />
                      </div>
                      <div className="manage-form-row">
                        <div>
                          <label htmlFor={`edit-sub-max-${subject.id}`} className="field-label">
                            แก้ไขคะแนนเต็มเริ่มต้น
                          </label>
                          <input
                            id={`edit-sub-max-${subject.id}`}
                            type="number"
                            min={0}
                            step="any"
                            className="input"
                            value={editSubMax}
                            onChange={(e) => setEditSubMax(e.target.value)}
                          />
                        </div>
                        <div>
                          <label htmlFor={`edit-sub-base-${subject.id}`} className="field-label">
                            แก้ไขฐานคะแนนเริ่มต้น
                          </label>
                          <select
                            id={`edit-sub-base-${subject.id}`}
                            className="select"
                            value={editSubBase}
                            onChange={(e) => setEditSubBase(e.target.value as ScoringBase)}
                          >
                            <option value="max">หักจากคะแนนเต็ม</option>
                            <option value="zero">บวกจาก 0</option>
                          </select>
                        </div>
                      </div>
                      <div>
                        <label htmlFor={`edit-sub-rubric-${subject.id}`} className="field-label">
                          แก้ไขเกณฑ์รายวิชาสำหรับ AI
                        </label>
                        <textarea
                          id={`edit-sub-rubric-${subject.id}`}
                          rows={2}
                          className="textarea"
                          value={editSubRubric}
                          onChange={(e) => setEditSubRubric(e.target.value)}
                        />
                      </div>
                      <div className="manage-form-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setEditingSubjectId(null)}
                        >
                          ยกเลิก
                        </button>
                        <button type="submit" className="btn btn-primary btn-sm">
                          บันทึก
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Assignments Card */}
      <section className="card" data-testid="manage-assignments-section">
        <div className="manage-section-header">
          <h2 className="manage-section-title">
            ใบงาน{activeSubject ? ` (${activeSubject.name})` : ''}
          </h2>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!activeSubject}
            onClick={() => setShowAddAssignment((prev) => !prev)}
          >
            + เพิ่มใบงาน
          </button>
        </div>

        {showAddAssignment && activeSubject ? (
          <form className="manage-form" onSubmit={handleAddAssignment}>
            <div>
              <label htmlFor="add-assignment-name" className="field-label">
                ชื่อใบงาน
              </label>
              <input
                id="add-assignment-name"
                type="text"
                className="input"
                placeholder="เช่น Lab 1: Responsive Grid"
                value={newAsnName}
                onChange={(e) => setNewAsnName(e.target.value)}
              />
            </div>
            <div className="manage-form-row">
              <div>
                <label htmlFor="add-assignment-max" className="field-label">
                  คะแนนเต็มเฉพาะใบงาน (ว่าง = ใช้ค่าวิชา)
                </label>
                <input
                  id="add-assignment-max"
                  type="number"
                  min={0}
                  step="any"
                  className="input"
                  placeholder={String(activeSubject.defaultMaxScore)}
                  value={newAsnMax}
                  onChange={(e) => setNewAsnMax(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="add-assignment-base" className="field-label">
                  ฐานคะแนนเฉพาะใบงาน
                </label>
                <select
                  id="add-assignment-base"
                  className="select"
                  value={newAsnBase}
                  onChange={(e) => setNewAsnBase(e.target.value as '' | ScoringBase)}
                >
                  <option value="">ใช้ตามรายวิชา</option>
                  <option value="max">หักจากคะแนนเต็ม</option>
                  <option value="zero">บวกจาก 0</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="add-assignment-rubric" className="field-label">
                เกณฑ์ใบงานสำหรับ AI (ไม่บังคับ)
              </label>
              <textarea
                id="add-assignment-rubric"
                rows={2}
                className="textarea"
                placeholder="ระบุคำสั่งหรือจุดสำคัญของใบงานนี้..."
                value={newAsnRubric}
                onChange={(e) => setNewAsnRubric(e.target.value)}
              />
            </div>
            <div className="manage-form-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAddAssignment(false)}
              >
                ยกเลิก
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                เพิ่มใบงาน
              </button>
            </div>
          </form>
        ) : null}

        {!activeSubject ? (
          <p className="empty-hint">เลือกรายวิชาด้านบนเพื่อจัดการใบงาน</p>
        ) : subjectAssignments.length === 0 ? (
          <p className="empty-hint">ยังไม่มีใบงานในรายวิชานี้</p>
        ) : (
          <div className="manage-list">
            {subjectAssignments.map((assignment, idx) => {
              const isSelected = activeAssignment?.id === assignment.id;
              const isEditing = editingAssignmentId === assignment.id;
              return (
                <div
                  key={assignment.id}
                  data-testid={`manage-assignment-${assignment.id}`}
                  className={`manage-item${isSelected ? ' manage-item--selected' : ''}`}
                >
                  <div className="manage-item-row">
                    <button
                      type="button"
                      className="manage-item-select"
                      aria-label={`เลือกใบงาน ${assignment.name}`}
                      onClick={() => setSelectedAssignmentId(assignment.id)}
                    >
                      <span className="manage-item-title">{assignment.name}</span>
                      <span className="manage-item-meta">
                        เต็ม {assignment.maxScore ?? activeSubject.defaultMaxScore}
                        {assignment.rubricContext ? ' • มีเกณฑ์ AI' : ''}
                      </span>
                    </button>
                    <div className="manage-item-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`เลื่อนใบงาน ${assignment.name} ขึ้น`}
                        disabled={idx === 0}
                        onClick={() =>
                          void applyBankMutation((curr) => ({
                            ...curr,
                            assignments: reorderInBucket(
                              curr.assignments,
                              (a) => a.subjectId === activeSubject.id,
                              assignment.id,
                              -1,
                            ),
                          }))
                        }
                      >
                        <ChevronIcon direction="up" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`เลื่อนใบงาน ${assignment.name} ลง`}
                        disabled={idx === subjectAssignments.length - 1}
                        onClick={() =>
                          void applyBankMutation((curr) => ({
                            ...curr,
                            assignments: reorderInBucket(
                              curr.assignments,
                              (a) => a.subjectId === activeSubject.id,
                              assignment.id,
                              1,
                            ),
                          }))
                        }
                      >
                        <ChevronIcon direction="down" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        aria-label={`ทำซ้ำใบงาน ${assignment.name}`}
                        title="คัดลอกคะแนนเต็ม เกณฑ์ AI และคอมเมนต์ของใบงานนี้"
                        onClick={() => handleDuplicateAssignment(assignment.id)}
                      >
                        ทำซ้ำ
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        aria-label={`แก้ไขใบงาน ${assignment.name}`}
                        onClick={() => startEditAssignment(assignment)}
                      >
                        แก้ไข
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        aria-label={`ลบใบงาน ${assignment.name}`}
                        onClick={() => handleDeleteAssignment(assignment.id)}
                      >
                        ลบ
                      </button>
                    </div>
                  </div>

                  {isEditing ? (
                    <form
                      className="manage-form"
                      data-testid="edit-assignment-form"
                      onSubmit={(e) => handleSaveAssignmentEdit(e, assignment.id)}
                    >
                      <div>
                        <label htmlFor={`edit-asn-name-${assignment.id}`} className="field-label">
                          แก้ไขชื่อใบงาน
                        </label>
                        <input
                          id={`edit-asn-name-${assignment.id}`}
                          type="text"
                          className="input"
                          value={editAsnName}
                          onChange={(e) => setEditAsnName(e.target.value)}
                        />
                      </div>
                      <div className="manage-form-row">
                        <div>
                          <label htmlFor={`edit-asn-max-${assignment.id}`} className="field-label">
                            แก้ไขคะแนนเต็มใบงาน
                          </label>
                          <input
                            id={`edit-asn-max-${assignment.id}`}
                            type="number"
                            min={0}
                            step="any"
                            className="input"
                            value={editAsnMax}
                            onChange={(e) => setEditAsnMax(e.target.value)}
                          />
                        </div>
                        <div>
                          <label htmlFor={`edit-asn-base-${assignment.id}`} className="field-label">
                            แก้ไขฐานคะแนนใบงาน
                          </label>
                          <select
                            id={`edit-asn-base-${assignment.id}`}
                            className="select"
                            value={editAsnBase}
                            onChange={(e) => setEditAsnBase(e.target.value as '' | ScoringBase)}
                          >
                            <option value="">ใช้ตามรายวิชา</option>
                            <option value="max">หักจากคะแนนเต็ม</option>
                            <option value="zero">บวกจาก 0</option>
                          </select>
                        </div>
                      </div>
                      <div>
                        <label htmlFor={`edit-asn-rubric-${assignment.id}`} className="field-label">
                          แก้ไขเกณฑ์ใบงานสำหรับ AI
                        </label>
                        <textarea
                          id={`edit-asn-rubric-${assignment.id}`}
                          rows={2}
                          className="textarea"
                          value={editAsnRubric}
                          onChange={(e) => setEditAsnRubric(e.target.value)}
                        />
                      </div>
                      <div className="manage-form-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setEditingAssignmentId(null)}
                        >
                          ยกเลิก
                        </button>
                        <button type="submit" className="btn btn-primary btn-sm">
                          บันทึก
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Comments Card */}
      <section className="card" data-testid="manage-comments-section">
        <div className="manage-section-header">
          <h2 className="manage-section-title">คอมเมนต์ ({visibleComments.length})</h2>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              if (!showAddComment) {
                if (scopeFilter !== 'all') {
                  setNewCmtScope(scopeFilter);
                } else if (activeAssignment) {
                  setNewCmtScope('assignment');
                } else if (activeSubject) {
                  setNewCmtScope('subject');
                } else {
                  setNewCmtScope('global');
                }
              }
              setShowAddComment((prev) => !prev);
            }}
          >
            + เพิ่มคอมเมนต์
          </button>
        </div>

        <div
          className="segmented-control"
          role="group"
          aria-label="กรองขอบเขตคอมเมนต์"
          style={{ marginBottom: 8 }}
        >
          {(
            [
              { value: 'all', label: 'ทั้งหมด' },
              { value: 'global', label: 'ส่วนกลาง' },
              { value: 'subject', label: 'รายวิชา' },
              { value: 'assignment', label: 'ใบงาน' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={`segmented-btn${scopeFilter === opt.value ? ' segmented-btn--active' : ''}`}
              aria-pressed={scopeFilter === opt.value}
              onClick={() => setScopeFilter(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {showAddComment ? (
          <form className="manage-form" onSubmit={handleAddComment}>
            <div>
              <label htmlFor="add-comment-text" className="field-label">
                ข้อความคอมเมนต์
              </label>
              <input
                id="add-comment-text"
                type="text"
                className="input"
                placeholder="เช่น ลืมปิดวงเล็บ"
                value={newCmtText}
                onChange={(e) => setNewCmtText(e.target.value)}
              />
            </div>
            <div className="quick-add-grid">
              <div>
                <label htmlFor="add-comment-scope" className="field-label">
                  ขอบเขต
                </label>
                <select
                  id="add-comment-scope"
                  className="select"
                  value={effectiveNewCommentScope}
                  onChange={(e) => setNewCmtScope(e.target.value as CommentScope)}
                >
                  <option value="global">ส่วนกลาง</option>
                  {activeSubject ? <option value="subject">รายวิชา</option> : null}
                  {activeAssignment ? <option value="assignment">ใบงาน</option> : null}
                </select>
              </div>
              <div>
                <label htmlFor="add-comment-mode" className="field-label">
                  ผลต่อคะแนน
                </label>
                <select
                  id="add-comment-mode"
                  className="select"
                  value={newCmtMode}
                  onChange={(e) => setNewCmtMode(e.target.value as ScoreMode)}
                >
                  <option value="deduct">หัก (-)</option>
                  <option value="add">เพิ่ม (+)</option>
                  <option value="set">กำหนด (=)</option>
                  <option value="none">ไม่คิดคะแนน</option>
                </select>
              </div>
              <div>
                <label htmlFor="add-comment-value" className="field-label">
                  จำนวนคะแนน
                </label>
                <input
                  id="add-comment-value"
                  type="number"
                  min={0}
                  step="any"
                  className="input"
                  disabled={newCmtMode === 'none'}
                  value={newCmtMode === 'none' ? '0' : newCmtValue}
                  onChange={(e) => setNewCmtValue(e.target.value)}
                />
              </div>
            </div>
            <div className="manage-form-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAddComment(false)}
              >
                ยกเลิก
              </button>
              <button type="submit" className="btn btn-primary btn-sm">
                เพิ่มคอมเมนต์
              </button>
            </div>
          </form>
        ) : null}

        {visibleComments.length === 0 ? (
          <p className="empty-hint">ไม่พบคอมเมนต์ในหมวดนี้</p>
        ) : (
          <div className="manage-list">
            {visibleComments.map((comment) => {
              const pill = formatScorePill(comment);
              const isEditing = editingCommentId === comment.id;
              const { index, length } = getTierBounds(comment);

              return (
                <div
                  key={comment.id}
                  data-testid={`manage-comment-${comment.id}`}
                  className="manage-item"
                >
                  <div className="manage-item-row">
                    <div className="manage-item-select" style={{ cursor: 'default' }}>
                      <span className="manage-item-title">{comment.text}</span>
                      <span className="manage-item-meta">
                        <span className="scope-badge">{SCOPE_LABELS[comment.scope]}</span>{' '}
                        <span className={pill.className}>{pill.label}</span>
                      </span>
                    </div>
                    <div className="manage-item-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`เลื่อนคอมเมนต์ ${comment.text} ขึ้น`}
                        disabled={index <= 0}
                        onClick={() =>
                          void applyBankMutation((curr) => ({
                            ...curr,
                            comments: reorderInBucket(
                              curr.comments,
                              (item) => isSameCommentBucket(item, comment),
                              comment.id,
                              -1,
                            ),
                          }))
                        }
                      >
                        <ChevronIcon direction="up" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label={`เลื่อนคอมเมนต์ ${comment.text} ลง`}
                        disabled={index < 0 || index >= length - 1}
                        onClick={() =>
                          void applyBankMutation((curr) => ({
                            ...curr,
                            comments: reorderInBucket(
                              curr.comments,
                              (item) => isSameCommentBucket(item, comment),
                              comment.id,
                              1,
                            ),
                          }))
                        }
                      >
                        <ChevronIcon direction="down" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        aria-label={`แก้ไขคอมเมนต์ ${comment.text}`}
                        onClick={() => startEditComment(comment)}
                      >
                        แก้ไข
                      </button>
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        aria-label={`ลบคอมเมนต์ ${comment.text}`}
                        onClick={() => handleDeleteComment(comment.id)}
                      >
                        ลบ
                      </button>
                    </div>
                  </div>

                  {isEditing ? (
                    <form
                      className="manage-form"
                      data-testid="edit-comment-form"
                      onSubmit={(e) => handleSaveCommentEdit(e, comment)}
                    >
                      <div>
                        <label htmlFor={`edit-cmt-text-${comment.id}`} className="field-label">
                          แก้ไขข้อความคอมเมนต์
                        </label>
                        <input
                          id={`edit-cmt-text-${comment.id}`}
                          type="text"
                          className="input"
                          value={editCmtText}
                          onChange={(e) => setEditCmtText(e.target.value)}
                        />
                      </div>
                      <div className="quick-add-grid">
                        <div>
                          <label htmlFor={`edit-cmt-scope-${comment.id}`} className="field-label">
                            แก้ไขขอบเขตคอมเมนต์
                          </label>
                          <select
                            id={`edit-cmt-scope-${comment.id}`}
                            className="select"
                            value={editCmtScope}
                            onChange={(e) => setEditCmtScope(e.target.value as CommentScope)}
                          >
                            <option value="global">ส่วนกลาง</option>
                            {activeSubject || comment.subjectId ? (
                              <option value="subject">รายวิชา</option>
                            ) : null}
                            {activeAssignment || comment.assignmentId ? (
                              <option value="assignment">ใบงาน</option>
                            ) : null}
                          </select>
                        </div>
                        <div>
                          <label htmlFor={`edit-cmt-mode-${comment.id}`} className="field-label">
                            แก้ไขผลต่อคะแนนคอมเมนต์
                          </label>
                          <select
                            id={`edit-cmt-mode-${comment.id}`}
                            className="select"
                            value={editCmtMode}
                            onChange={(e) => setEditCmtMode(e.target.value as ScoreMode)}
                          >
                            <option value="deduct">หัก (-)</option>
                            <option value="add">เพิ่ม (+)</option>
                            <option value="set">กำหนด (=)</option>
                            <option value="none">ไม่คิดคะแนน</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor={`edit-cmt-val-${comment.id}`} className="field-label">
                            แก้ไขจำนวนคะแนนคอมเมนต์
                          </label>
                          <input
                            id={`edit-cmt-val-${comment.id}`}
                            type="number"
                            min={0}
                            step="any"
                            className="input"
                            disabled={editCmtMode === 'none'}
                            value={editCmtMode === 'none' ? '0' : editCmtValue}
                            onChange={(e) => setEditCmtValue(e.target.value)}
                          />
                        </div>
                      </div>
                      <div className="manage-form-actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setEditingCommentId(null)}
                        >
                          ยกเลิก
                        </button>
                        <button type="submit" className="btn btn-primary btn-sm">
                          บันทึก
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

interface AiSettingsSectionProps {
  aiConfig: AiConfig;
  onUpdateAiConfig: (nextConfig: AiConfig) => void | Promise<void>;
  onTestAiConnection: (config: AiConfig) => Promise<AiConnectionTestResult>;
}

function AiSettingsSection({
  aiConfig,
  onUpdateAiConfig,
  onTestAiConnection,
}: AiSettingsSectionProps) {
  const [draft, setDraft] = useState<AiConfig>(aiConfig);
  const draftRef = useRef<AiConfig>(draft);
  draftRef.current = draft;
  const aiConfigRef = useRef<AiConfig>(aiConfig);
  aiConfigRef.current = aiConfig;

  const [showApiKey, setShowApiKey] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiConnectionTestResult | null>(null);
  const [saveNotice, setSaveNotice] = useState<{
    message: string;
    tone: 'success' | 'error';
  } | null>(null);
  const testRequestSeqRef = useRef(0);
  const pendingWritesRef = useRef(0);

  useEffect(() => {
    if (pendingWritesRef.current > 0) return;
    setDraft((prev) => {
      if (areAiConfigsEqual(prev, aiConfig)) {
        return prev;
      }
      draftRef.current = aiConfig;
      return aiConfig;
    });
  }, [aiConfig]);

  const persistConfig = async (next: AiConfig, showSuccessNotice: boolean): Promise<void> => {
    pendingWritesRef.current += 1;
    let failed = false;
    try {
      await onUpdateAiConfig(next);
      setSaveNotice(
        showSuccessNotice ? { message: 'บันทึกการตั้งค่า AI แล้ว', tone: 'success' } : null,
      );
    } catch (err) {
      failed = true;
      setSaveNotice({
        message: err instanceof Error ? err.message : 'ไม่สามารถบันทึกการตั้งค่า AI ได้',
        tone: 'error',
      });
    } finally {
      pendingWritesRef.current = Math.max(0, pendingWritesRef.current - 1);
      if (failed && pendingWritesRef.current === 0) {
        const persisted = aiConfigRef.current;
        draftRef.current = persisted;
        setDraft(persisted);
      }
    }
  };

  const updateField = <K extends keyof AiConfig>(key: K, value: AiConfig[K]) => {
    const next = { ...draftRef.current, [key]: value };
    draftRef.current = next;
    setDraft(next);
    void persistConfig(next, false);
  };

  const handleProviderChange = (provider: AiProviderType) => {
    setTestResult(null);
    updateField('provider', provider);
  };

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void persistConfig(draftRef.current, true);
  };

  const handleTestConnection = async () => {
    const seq = ++testRequestSeqRef.current;
    setIsTesting(true);
    setTestResult(null);
    try {
      const res = await onTestAiConnection(draft);
      if (seq !== testRequestSeqRef.current) return;
      setTestResult(res);
    } catch (err) {
      if (seq !== testRequestSeqRef.current) return;
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : 'ไม่สามารถทดสอบการเชื่อมต่อได้',
      });
    } finally {
      if (seq === testRequestSeqRef.current) {
        setIsTesting(false);
      }
    }
  };

  return (
    <form className="card stack-sm" onSubmit={handleSaveSubmit}>
      <div>
        <span className="field-label">ผู้ให้บริการ AI</span>
        <div className="segmented-control" role="group" aria-label="ผู้ให้บริการ AI">
          <button
            type="button"
            className={`segmented-btn${draft.provider === 'gemini' ? ' segmented-btn--active' : ''}`}
            aria-pressed={draft.provider === 'gemini'}
            onClick={() => handleProviderChange('gemini')}
          >
            Gemini API
          </button>
          <button
            type="button"
            className={`segmented-btn${draft.provider === 'local' ? ' segmented-btn--active' : ''}`}
            aria-pressed={draft.provider === 'local'}
            title="Ollama / LM Studio"
            onClick={() => handleProviderChange('local')}
          >
            Local AI
          </button>
          <button
            type="button"
            className={`segmented-btn${draft.provider === 'mcp' ? ' segmented-btn--active' : ''}`}
            aria-pressed={draft.provider === 'mcp'}
            onClick={() => handleProviderChange('mcp')}
          >
            Antigravity MCP
          </button>
        </div>
      </div>

      {draft.provider === 'gemini' ? (
        <div className="stack-sm">
          <div>
            <label htmlFor="ai-gemini-key" className="field-label">
              Gemini API Key
            </label>
            <div className="input-with-addon">
              <input
                id="ai-gemini-key"
                type={showApiKey ? 'text' : 'password'}
                className="input"
                placeholder="AIza..."
                autoComplete="off"
                value={draft.geminiApiKey}
                onChange={(e) => updateField('geminiApiKey', e.target.value)}
              />
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setShowApiKey((prev) => !prev)}
              >
                {showApiKey ? 'ซ่อนคีย์' : 'แสดงคีย์'}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="ai-gemini-model" className="field-label">
              Gemini Model
            </label>
            <input
              id="ai-gemini-model"
              type="text"
              className="input"
              placeholder={DEFAULT_GEMINI_MODEL}
              value={draft.geminiModel}
              onChange={(e) => updateField('geminiModel', e.target.value)}
            />
            <div className="preset-chips" role="group" aria-label="โมเดลแนะนำ">
              {GEMINI_MODEL_PRESETS.map((model) => (
                <button
                  key={model}
                  type="button"
                  className={`preset-chip${draft.geminiModel === model ? ' preset-chip--active' : ''}`}
                  onClick={() => updateField('geminiModel', model)}
                >
                  {model}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : draft.provider === 'mcp' ? (
        <div className="stack-sm">
          <div>
            <label htmlFor="ai-mcp-url" className="field-label">
              MCP Bridge URL
            </label>
            <input
              id="ai-mcp-url"
              type="url"
              className="input"
              placeholder={DEFAULT_MCP_BRIDGE_URL}
              value={draft.mcpBridgeUrl ?? DEFAULT_MCP_BRIDGE_URL}
              onChange={(e) => updateField('mcpBridgeUrl', e.target.value)}
            />
          </div>

          <div className="tip-box">
            ไม่ต้องใช้ API Key แคปภาพหรือแนบไฟล์แล้วกดส่ง จากนั้นพิมพ์{' '}
            <code className="tip-code">ตรวจ</code> ในแชต Antigravity เพื่อตรวจและติ๊กคอมเมนต์ให้
          </div>
        </div>
      ) : (
        <div className="stack-sm">
          <div>
            <label htmlFor="ai-local-url" className="field-label">
              Local AI Base URL
            </label>
            <input
              id="ai-local-url"
              type="url"
              className="input"
              placeholder={DEFAULT_LOCAL_BASE_URL}
              value={draft.localBaseUrl}
              onChange={(e) => updateField('localBaseUrl', e.target.value)}
            />
          </div>

          <div>
            <label htmlFor="ai-local-format" className="field-label">
              รูปแบบ API
            </label>
            <select
              id="ai-local-format"
              className="select"
              value={draft.localApiFormat}
              onChange={(e) => updateField('localApiFormat', e.target.value as LocalApiFormat)}
            >
              <option value="openai">OpenAI-compatible (/v1/chat/completions)</option>
              <option value="ollama">Ollama (/api/chat)</option>
            </select>
          </div>

          <div>
            <label htmlFor="ai-local-model" className="field-label">
              ชื่อโมเดล Local AI
            </label>
            <input
              id="ai-local-model"
              type="text"
              className="input"
              placeholder="เช่น qwen2.5vl หรือ gemma3"
              value={draft.localModel}
              onChange={(e) => updateField('localModel', e.target.value)}
            />
          </div>

          <div className="tip-box">
            <strong>Ollama บน Windows:</strong> ตั้งค่า{' '}
            <code className="tip-code">OLLAMA_ORIGINS=*</code> แล้วรีสตาร์ท Ollama เพื่อไม่ให้ติด CORS
          </div>
        </div>
      )}

      <div className="manage-form-actions" style={{ justifyContent: 'space-between' }}>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={isTesting}
          onClick={() => void handleTestConnection()}
        >
          {isTesting ? 'กำลังทดสอบ...' : 'ทดสอบการเชื่อมต่อ'}
        </button>
        <button type="submit" className="btn btn-primary">
          บันทึกการตั้งค่า AI
        </button>
      </div>

      {testResult ? (
        <div
          data-testid="ai-test-result"
          role={testResult.ok ? 'status' : 'alert'}
          className={`notice-banner notice-banner--${testResult.ok ? 'success' : 'error'}`}
        >
          {testResult.ok
            ? `${testResult.message ?? 'เชื่อมต่อสำเร็จ'} (${testResult.latencyMs} ms)`
            : testResult.error}
        </div>
      ) : null}

      {saveNotice ? (
        <div
          data-testid="ai-save-notice"
          role={saveNotice.tone === 'error' ? 'alert' : 'status'}
          className={`notice-banner notice-banner--${saveNotice.tone}`}
        >
          {saveNotice.message}
        </div>
      ) : null}
    </form>
  );
}

interface GeneralBackupSectionProps {
  bank: GradingBankData;
  onUpdateBank: (updater: BankUpdater) => void | Promise<void>;
  onDownloadJson?: (filename: string, content: string) => void;
}

function GeneralBackupSection({
  bank,
  onUpdateBank,
  onDownloadJson,
}: GeneralBackupSectionProps) {
  const [quickScoresDraft, setQuickScoresDraft] = useState(
    bank.preferences.quickScores.join(', '),
  );
  const quickScoresDraftRef = useRef(quickScoresDraft);
  quickScoresDraftRef.current = quickScoresDraft;
  const [importMode, setImportMode] = useState<ImportMode>('merge');
  const [backupNotice, setBackupNotice] = useState<{
    message: string;
    tone: 'success' | 'error';
  } | null>(null);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);
  const bankRef = useRef(bank);
  bankRef.current = bank;
  const pendingQuickScoreWritesRef = useRef(0);
  const lastDispatchedQuickScoresRef = useRef<number[]>(bank.preferences.quickScores);
  if (pendingQuickScoreWritesRef.current === 0) {
    lastDispatchedQuickScoresRef.current = bank.preferences.quickScores;
  }

  useEffect(() => {
    if (pendingQuickScoreWritesRef.current > 0) return;
    const parsedDraft = parseQuickScoresInput(quickScoresDraftRef.current);
    if (!arraysEqual(parsedDraft, bank.preferences.quickScores)) {
      const formatted = bank.preferences.quickScores.join(', ');
      quickScoresDraftRef.current = formatted;
      setQuickScoresDraft(formatted);
    }
  }, [bank.preferences.quickScores]);

  const updatePreferences = (
    patch: Partial<GradingBankData['preferences']>,
    isQuickScoresUpdate = false,
  ) => {
    if (isQuickScoresUpdate) {
      pendingQuickScoreWritesRef.current += 1;
    }
    void (async () => {
      let failed = false;
      try {
        await onUpdateBank((curr) => ({
          ...curr,
          preferences: {
            ...curr.preferences,
            ...patch,
          },
        }));
      } catch (err) {
        failed = true;
        setBackupNotice({
          message: err instanceof Error ? err.message : 'ไม่สามารถบันทึกการตั้งค่าได้',
          tone: 'error',
        });
      } finally {
        if (isQuickScoresUpdate) {
          pendingQuickScoreWritesRef.current = Math.max(
            0,
            pendingQuickScoreWritesRef.current - 1,
          );
          if (failed && pendingQuickScoreWritesRef.current === 0) {
            const persisted = bankRef.current.preferences.quickScores;
            lastDispatchedQuickScoresRef.current = persisted;
            const formatted = persisted.join(', ');
            quickScoresDraftRef.current = formatted;
            setQuickScoresDraft(formatted);
          }
        }
      }
    })();
  };

  const handleQuickScoresChange = (raw: string) => {
    quickScoresDraftRef.current = raw;
    setQuickScoresDraft(raw);
    const parsed = parseQuickScoresInput(raw);
    if (!arraysEqual(parsed, lastDispatchedQuickScoresRef.current)) {
      lastDispatchedQuickScoresRef.current = parsed;
      updatePreferences({ quickScores: parsed }, true);
    }
  };

  const handleQuickScoresBlur = () => {
    const parsed = parseQuickScoresInput(quickScoresDraftRef.current);
    const formatted = parsed.join(', ');
    quickScoresDraftRef.current = formatted;
    setQuickScoresDraft(formatted);
    if (!arraysEqual(parsed, lastDispatchedQuickScoresRef.current)) {
      lastDispatchedQuickScoresRef.current = parsed;
      updatePreferences({ quickScores: parsed }, true);
    }
  };

  const handleExportJson = () => {
    const filename = buildExportFilename();
    const content = serializeGradingBankExport(bank);
    (onDownloadJson ?? triggerBrowserJsonDownload)(filename, content);
    setBackupNotice({
      message: `ส่งออกไฟล์ ${filename} เรียบร้อยแล้ว (ไม่รวม API Key)`,
      tone: 'success',
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    let rawText: string;
    try {
      rawText = await readFileAsText(file);
    } catch (err) {
      setBackupNotice({
        message: err instanceof Error ? err.message : 'ไม่สามารถอ่านไฟล์ JSON ได้',
        tone: 'error',
      });
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      setBackupNotice({
        message: 'ไฟล์ JSON ไม่ถูกต้อง อ่านโครงสร้างไม่ได้',
        tone: 'error',
      });
      return;
    }

    const validation = validateGradingBank(parsed);
    if (!validation.ok) {
      setBackupNotice({
        message: validation.error,
        tone: 'error',
      });
      return;
    }

    const importedData = validation.data;
    const mode = importMode;
    try {
      await onUpdateBank((curr) =>
        mode === 'merge' ? mergeGradingBank(curr, importedData) : importedData,
      );
      setBackupNotice({
        message:
          mode === 'merge'
            ? 'นำเข้าและผสานข้อมูลสำเร็จ (Merge)'
            : 'นำเข้าและแทนที่ข้อมูลทั้งหมดสำเร็จ (Replace)',
        tone: 'success',
      });
    } catch (err) {
      setBackupNotice({
        message: err instanceof Error ? err.message : 'ไม่สามารถบันทึกข้อมูลที่นำเข้าได้',
        tone: 'error',
      });
    }
  };

  const handleConfirmResetSeed = async () => {
    try {
      await onUpdateBank(() => createSeedGradingBank());
      setConfirmResetOpen(false);
      setBackupNotice({
        message: 'รีเซ็ตข้อมูลเป็นชุดตัวอย่างเริ่มต้นเรียบร้อยแล้ว',
        tone: 'success',
      });
    } catch (err) {
      setBackupNotice({
        message: err instanceof Error ? err.message : 'ไม่สามารถรีเซ็ตข้อมูลได้',
        tone: 'error',
      });
    }
  };

  return (
    <div className="stack-sm">
      <section className="card stack-sm">
        <h2 className="manage-section-title">การตั้งค่าทั่วไป</h2>

        <div>
          <label htmlFor="pref-separator" className="field-label">
            รูปแบบตัวคั่นคอมเมนต์
          </label>
          <select
            id="pref-separator"
            className="select"
            value={bank.preferences.separator}
            onChange={(e) => updatePreferences({ separator: e.target.value as CommentSeparator })}
          >
            <option value="bullet">- ขึ้นบรรทัด (ใส่ - เมื่อมีหลายข้อ)</option>
            <option value="newline">ขึ้นบรรทัดใหม่</option>
            <option value="comma">คั่นด้วย ,</option>
          </select>
        </div>

        <div>
          <label htmlFor="pref-fill-mode" className="field-label">
            โหมดการกรอกคอมเมนต์ลง Classroom
          </label>
          <select
            id="pref-fill-mode"
            className="select"
            value={bank.preferences.commentFillMode}
            onChange={(e) =>
              updatePreferences({ commentFillMode: e.target.value as CommentFillMode })
            }
          >
            <option value="append">ต่อท้ายข้อความเดิม</option>
            <option value="replace">แทนที่ข้อความเดิม</option>
          </select>
        </div>

        <label className="switch-row">
          <input
            type="checkbox"
            checked={bank.preferences.autoResetOnStudentChange}
            onChange={(e) => updatePreferences({ autoResetOnStudentChange: e.target.checked })}
          />
          <span>ล้างค่าอัตโนมัติเมื่อเปลี่ยนนักเรียน</span>
        </label>

        <label className="switch-row">
          <input
            type="checkbox"
            checked={bank.preferences.autoMatchContext ?? true}
            onChange={(e) => updatePreferences({ autoMatchContext: e.target.checked })}
          />
          <span>สลับรายวิชาและใบงานอัตโนมัติตามหน้า Classroom</span>
        </label>

        <label className="switch-row">
          <input
            type="checkbox"
            checked={bank.preferences.autoDetectMaxScore}
            onChange={(e) => updatePreferences({ autoDetectMaxScore: e.target.checked })}
          />
          <span>ดึงคะแนนเต็มจากหน้า Classroom อัตโนมัติ</span>
        </label>

        <label className="switch-row">
          <input
            type="checkbox"
            checked={Boolean(bank.preferences.autoPostComment)}
            onChange={(e) => updatePreferences({ autoPostComment: e.target.checked })}
          />
          <span>โพสต์คอมเมนต์อัตโนมัติหลังกรอก (ไม่กดปุ่ม Return)</span>
        </label>

        <label className="switch-row">
          <input
            type="checkbox"
            checked={bank.preferences.skipGradedInAutoLoop ?? true}
            onChange={(e) => updatePreferences({ skipGradedInAutoLoop: e.target.checked })}
          />
          <span>ข้ามนักเรียนที่มีคะแนนอยู่แล้วอัตโนมัติระหว่างตรวจต่อเนื่อง</span>
        </label>

        <label className="switch-row">
          <input
            type="checkbox"
            checked={bank.preferences.autoLatePenaltyEnabled ?? true}
            onChange={(e) => updatePreferences({ autoLatePenaltyEnabled: e.target.checked })}
          />
          <span>หักคะแนนอัตโนมัติเมื่อส่งช้า (Done late) โดยไม่เพิ่มข้อความในคอมเมนต์</span>
        </label>

        <div>
          <label htmlFor="pref-late-penalty" className="field-label">
            คะแนนที่หักเมื่อส่งช้า (Done late)
          </label>
          <input
            id="pref-late-penalty"
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            className="input"
            value={bank.preferences.latePenaltyPoints ?? 1}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              if (!Number.isNaN(parsed) && Number.isFinite(parsed) && parsed >= 0) {
                updatePreferences({ latePenaltyPoints: Math.round(parsed * 100) / 100 });
              }
            }}
          />
        </div>

        <div>
          <label htmlFor="pref-quick-scores" className="field-label">
            ปุ่มลัดคะแนน (คั่นด้วยจุลภาค)
          </label>
          <input
            id="pref-quick-scores"
            type="text"
            className="input"
            placeholder="10, 8, 5, 0"
            value={quickScoresDraft}
            onChange={(e) => handleQuickScoresChange(e.target.value)}
            onBlur={handleQuickScoresBlur}
          />
        </div>

        <div>
          <div className="cursor-scale-header">
            <label htmlFor="pref-cursor-scale" className="field-label">
              ขนาดเคอร์เซอร์ AI (สีรุ้ง)
            </label>
            <span className="cursor-scale-value tabular-num">
              {`${(bank.preferences.cursorScale ?? DEFAULT_CURSOR_SCALE).toFixed(2).replace(/\.00$/, '')}x`}
            </span>
          </div>
          <input
            id="pref-cursor-scale"
            type="range"
            min={0.8}
            max={2.4}
            step={0.05}
            className="cursor-scale-slider"
            value={bank.preferences.cursorScale ?? DEFAULT_CURSOR_SCALE}
            onChange={(e) => {
              const next = Number(e.target.value);
              if (Number.isFinite(next) && next >= 0.75 && next <= 2.5) {
                updatePreferences({ cursorScale: Math.round(next * 100) / 100 });
              }
            }}
          />
          <div className="preset-chips" role="group" aria-label="ขนาดเคอร์เซอร์แนะนำ">
            {[
              { label: 'ปกติ (1x)', value: 1 },
              { label: 'กลาง (1.25x)', value: 1.25 },
              { label: 'ใหญ่ (1.6x)', value: 1.6 },
              { label: 'ใหญ่มาก (2.1x)', value: 2.1 },
            ].map((preset) => {
              const current = bank.preferences.cursorScale ?? DEFAULT_CURSOR_SCALE;
              const isActive = Math.abs(current - preset.value) < 0.03;
              return (
                <button
                  key={preset.value}
                  type="button"
                  className={`preset-chip${isActive ? ' preset-chip--active' : ''}`}
                  aria-pressed={isActive}
                  onClick={() => updatePreferences({ cursorScale: preset.value })}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <section className="card stack-sm">
        <h2 className="manage-section-title">สำรอง &amp; กู้คืนข้อมูล (JSON)</h2>

        <div>
          <button type="button" className="btn btn-primary" onClick={handleExportJson}>
            Export JSON
          </button>
        </div>

        <div className="radio-group" role="radiogroup" aria-label="โหมดการนำเข้า JSON">
          <span className="field-label">โหมดการนำเข้า (Import JSON)</span>
          <label className="radio-row">
            <input
              type="radio"
              name="import-mode"
              value="merge"
              checked={importMode === 'merge'}
              onChange={() => setImportMode('merge')}
            />
            <span>ผสานกับของเดิม (Merge)</span>
          </label>
          <label className="radio-row">
            <input
              type="radio"
              name="import-mode"
              value="replace"
              checked={importMode === 'replace'}
              onChange={() => setImportMode('replace')}
            />
            <span>แทนที่ทั้งหมด (Replace)</span>
          </label>
        </div>

        <div>
          <label htmlFor="import-json-file" className="field-label">
            เลือกไฟล์ JSON สำรองข้อมูล
          </label>
          <input
            id="import-json-file"
            type="file"
            accept=".json,application/json"
            className="input"
            onChange={(e) => void handleImportFile(e)}
          />
        </div>

        {backupNotice ? (
          <div
            data-testid="backup-notice"
            role={backupNotice.tone === 'error' ? 'alert' : 'status'}
            className={`notice-banner notice-banner--${backupNotice.tone}`}
          >
            {backupNotice.message}
          </div>
        ) : null}
      </section>

      <section className="card stack-sm">
        <h2 className="manage-section-title">รีเซ็ตข้อมูล</h2>
        {!confirmResetOpen ? (
          <div>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => setConfirmResetOpen(true)}
            >
              รีเซ็ตเป็นชุดตัวอย่างเริ่มต้น
            </button>
          </div>
        ) : (
          <div className="confirm-box" role="alertdialog" aria-label="ยืนยันการรีเซ็ตข้อมูล">
            <span>
              ยืนยันการรีเซ็ตข้อมูลทั้งหมดกลับเป็นชุดตัวอย่างเริ่มต้น? (รายการที่สร้างเองจะถูกลบทั้งหมด)
            </span>
            <div className="manage-form-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setConfirmResetOpen(false)}
              >
                ยกเลิก
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => void handleConfirmResetSeed()}
              >
                ยืนยันรีเซ็ต
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

/**
 * Side Panel Manage & Settings tab covering Bank CRUD, AI configuration & connection testing,
 * general preferences, JSON export/import, and two-step starter seed reset.
 */
export function ManageTab({
  bank,
  aiConfig,
  subView,
  onSubViewChange,
  onUpdateBank,
  onUpdateAiConfig,
  onTestAiConnection,
  onDownloadJson,
}: ManageTabProps) {
  const [internalSubView, setInternalSubView] = useState<ManageSubView>('bank');
  const activeSubView = subView ?? internalSubView;

  const setSubView = (next: ManageSubView) => {
    if (subView === undefined) {
      setInternalSubView(next);
    }
    onSubViewChange?.(next);
  };

  return (
    <div className="manage-tab" data-testid="manage-tab">
      <div className="segmented-control" role="group" aria-label="หมวดจัดการและตั้งค่า">
        {(
          [
            { value: 'bank', label: 'ชุดคอมเมนต์' },
            { value: 'ai', label: 'ตั้งค่า AI' },
            { value: 'general', label: 'ทั่วไป & สำรองข้อมูล' },
          ] as const
        ).map((item) => (
          <button
            key={item.value}
            type="button"
            className={`segmented-btn${activeSubView === item.value ? ' segmented-btn--active' : ''}`}
            aria-pressed={activeSubView === item.value}
            onClick={() => setSubView(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {activeSubView === 'bank' ? (
        <BankManagerSection bank={bank} onUpdateBank={onUpdateBank} />
      ) : null}

      {activeSubView === 'ai' ? (
        <AiSettingsSection
          aiConfig={aiConfig}
          onUpdateAiConfig={onUpdateAiConfig}
          onTestAiConnection={onTestAiConnection}
        />
      ) : null}

      {activeSubView === 'general' ? (
        <GeneralBackupSection
          bank={bank}
          onUpdateBank={onUpdateBank}
          onDownloadJson={onDownloadJson}
        />
      ) : null}
    </div>
  );
}
