import { useEffect, useMemo, useRef, useState } from 'react';
import { evaluateSubmission, testAiConnection } from '../ai/evaluator';
import {
  buildContextKeys,
  resolveContextMatch,
  upsertContextMapping,
} from '../core/contextMatcher';
import {
  clearGradingLogGroup,
  upsertGradingLog,
} from '../core/gradingLog';
import { createStorageClient } from '../core/storageClient';
import { createDefaultAiConfig, createSeedGradingBank } from '../core/storageSchema';
import {
  DEFAULT_CURSOR_SCALE,
  type AiConfig,
  type AiConnectionTestResult,
  type AppPreferences,
  type CaptureTabResult,
  type ClassroomStatus,
  type CommentItem,
  type FetchClassroomFilesResult,
  type FillClassroomPayload,
  type GradingBankData,
  type GradingLogEntry,
} from '../core/types';
import {
  applyToClassroomWithFallback,
  captureActiveTabScreenshot,
  fetchClassroomFiles,
  getClassroomStatus,
  navigateClassroomUrl,
  setAgentCursorState,
  subscribeClassroomUpdates,
  type ApplyOutcome,
} from './chromeBridge';
import { GradeTab, type QuickAddCommentInput } from './components/GradeTab';
import { ManageTab, type ManageSubView } from './components/ManageTab';

type AppTab = 'grade' | 'manage';

export interface AppBridge {
  getClassroomStatus: () => Promise<ClassroomStatus>;
  captureActiveTabScreenshot: () => Promise<CaptureTabResult>;
  fetchClassroomFiles?: () => Promise<FetchClassroomFilesResult>;
  setAgentCursorState?: (active?: boolean, label?: string, scale?: number) => void;
  navigateClassroomUrl?: (url: string) => Promise<boolean>;
  applyToClassroomWithFallback: (payload: FillClassroomPayload) => Promise<ApplyOutcome>;
  subscribeClassroomUpdates: (handler: (status: ClassroomStatus) => void) => () => void;
  copyText?: (text: string) => Promise<boolean>;
}

interface AppProps {
  storageClient?: ReturnType<typeof createStorageClient>;
  bridge?: AppBridge;
  evaluateAi?: typeof evaluateSubmission;
  testConnection?: (config: AiConfig) => Promise<AiConnectionTestResult>;
  downloadJson?: (filename: string, content: string) => void;
}

const DEFAULT_CLASSROOM_STATUS: ClassroomStatus = {
  onClassroom: false,
  canFillGrade: false,
  canFillComment: false,
  detectedMaxScore: null,
  studentKey: null,
};

async function writeClipboardText(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const defaultBridge: AppBridge = {
  getClassroomStatus: () => getClassroomStatus(),
  captureActiveTabScreenshot: () => captureActiveTabScreenshot(),
  fetchClassroomFiles: () => fetchClassroomFiles(),
  setAgentCursorState: (active, label, scale) => setAgentCursorState(active, label, scale),
  navigateClassroomUrl: (url) => navigateClassroomUrl(url),
  applyToClassroomWithFallback: (payload) => applyToClassroomWithFallback(payload),
  subscribeClassroomUpdates: (handler) => subscribeClassroomUpdates(handler),
  copyText: writeClipboardText,
};

let quickCommentCounter = 0;

function createQuickCommentId(existingComments: CommentItem[]): string {
  const existing = new Set(existingComments.map((c) => c.id));
  let candidate = '';
  do {
    quickCommentCounter += 1;
    candidate = `cmt-${Date.now().toString(36)}-${quickCommentCounter}`;
  } while (existing.has(candidate));
  return candidate;
}

export function App({
  storageClient: storageClientProp,
  bridge: bridgeProp,
  evaluateAi: evaluateAiProp,
  testConnection: testConnectionProp,
  downloadJson,
}: AppProps) {
  const storage = useMemo(
    () => storageClientProp ?? createStorageClient(),
    [storageClientProp],
  );
  const bridge = useMemo(() => bridgeProp ?? defaultBridge, [bridgeProp]);
  const evaluateAi = evaluateAiProp ?? evaluateSubmission;
  const testConnection = testConnectionProp ?? testAiConnection;

  const [activeTab, setActiveTab] = useState<AppTab>('grade');
  const [manageSubView, setManageSubView] = useState<ManageSubView>('bank');
  const [bank, setBank] = useState<GradingBankData | null>(null);
  const [aiConfig, setAiConfig] = useState<AiConfig>(() => createDefaultAiConfig());
  const [gradingLogs, setGradingLogs] = useState<GradingLogEntry[]>([]);
  const [classroomStatus, setClassroomStatus] = useState<ClassroomStatus>(
    DEFAULT_CLASSROOM_STATUS,
  );
  const [resetSignal, setResetSignal] = useState(0);

  const bankRef = useRef<GradingBankData | null>(bank);
  bankRef.current = bank;

  const aiConfigRef = useRef<AiConfig>(aiConfig);
  aiConfigRef.current = aiConfig;

  const gradingLogsRef = useRef<GradingLogEntry[]>(gradingLogs);
  gradingLogsRef.current = gradingLogs;

  const autoResetRef = useRef<boolean>(true);
  autoResetRef.current = bank?.preferences.autoResetOnStudentChange ?? true;

  const classroomStatusRef = useRef<ClassroomStatus>(classroomStatus);
  classroomStatusRef.current = classroomStatus;

  const prevStudentKeyRef = useRef<string | null>(null);
  const lastMatchedContextSigRef = useRef<string | null>(null);
  const hasLiveEventRef = useRef<boolean>(false);
  const bankSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const aiSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const logSaveChainRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let mounted = true;

    const loadInitialData = async () => {
      try {
        const [loadedBank, loadedAi, loadedLogs] = await Promise.all([
          storage.loadGradingBank(),
          storage.loadAiConfig(),
          typeof storage.loadGradingLogs === 'function'
            ? storage.loadGradingLogs().catch(() => [])
            : Promise.resolve([]),
        ]);
        if (!mounted) return;
        bankRef.current = loadedBank;
        autoResetRef.current = loadedBank.preferences.autoResetOnStudentChange;
        setBank(loadedBank);
        aiConfigRef.current = loadedAi;
        setAiConfig(loadedAi);
        gradingLogsRef.current = loadedLogs;
        setGradingLogs(loadedLogs);
      } catch {
        if (!mounted) return;
        const fallbackBank = createSeedGradingBank();
        const fallbackAi = createDefaultAiConfig();
        bankRef.current = fallbackBank;
        autoResetRef.current = fallbackBank.preferences.autoResetOnStudentChange;
        setBank(fallbackBank);
        aiConfigRef.current = fallbackAi;
        setAiConfig(fallbackAi);
        gradingLogsRef.current = [];
        setGradingLogs([]);
      }
    };

    void loadInitialData();

    const unsubscribe = bridge.subscribeClassroomUpdates((nextStatus) => {
      if (!mounted) return;
      hasLiveEventRef.current = true;
      setClassroomStatus(nextStatus);

      if (nextStatus.studentKey !== null) {
        if (
          prevStudentKeyRef.current !== null &&
          prevStudentKeyRef.current !== nextStatus.studentKey &&
          autoResetRef.current
        ) {
          setResetSignal((prev) => prev + 1);
        }
        prevStudentKeyRef.current = nextStatus.studentKey;
      }
    });

    void bridge
      .getClassroomStatus()
      .then((initialStatus) => {
        if (!mounted || hasLiveEventRef.current) return;
        setClassroomStatus(initialStatus);
        if (initialStatus.studentKey !== null && prevStudentKeyRef.current === null) {
          prevStudentKeyRef.current = initialStatus.studentKey;
        }
      })
      .catch(() => {});

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [storage, bridge]);

  const enqueueBankUpdate = (
    transform: (current: GradingBankData) => GradingBankData,
  ): Promise<GradingBankData> => {
    const run = bankSaveChainRef.current.then(async () => {
      const current = bankRef.current ?? createSeedGradingBank();
      const nextBank = transform(current);
      await storage.saveGradingBank(nextBank);
      bankRef.current = nextBank;
      autoResetRef.current = nextBank.preferences.autoResetOnStudentChange;
      setBank(nextBank);
      return nextBank;
    });
    bankSaveChainRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const persistBank = async (
    updater: GradingBankData | ((current: GradingBankData) => GradingBankData),
  ): Promise<void> => {
    const transform = typeof updater === 'function' ? updater : () => updater;
    await enqueueBankUpdate(transform);
  };

  const persistAiConfig = (nextConfig: AiConfig): Promise<void> => {
    const run = aiSaveChainRef.current.then(async () => {
      await storage.saveAiConfig(nextConfig);
      aiConfigRef.current = nextConfig;
      setAiConfig(nextConfig);
    });
    aiSaveChainRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const enqueueLogUpdate = (
    transform: (current: GradingLogEntry[]) => GradingLogEntry[],
  ): Promise<void> => {
    const run = logSaveChainRef.current.then(async () => {
      const nextLogs = transform(gradingLogsRef.current);
      if (typeof storage.saveGradingLogs === 'function') {
        await storage.saveGradingLogs(nextLogs);
      }
      gradingLogsRef.current = nextLogs;
      setGradingLogs(nextLogs);
    });
    logSaveChainRef.current = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  const handleRecordGradingLog = (entry: GradingLogEntry) => {
    void enqueueLogUpdate((curr) => upsertGradingLog(curr, entry)).catch(() => {});
  };

  const handleClearGradingLogGroup = async (groupKey: string) => {
    await enqueueLogUpdate((curr) => clearGradingLogGroup(curr, groupKey));
  };

  const handleNavigateClassroomUrl = (url: string): Promise<boolean> =>
    bridge.navigateClassroomUrl ? bridge.navigateClassroomUrl(url) : Promise.resolve(false);

  const hasBankLoaded = bank !== null;
  const autoMatchEnabled = bank?.preferences.autoMatchContext ?? true;
  const cursorScale = bank?.preferences.cursorScale ?? DEFAULT_CURSOR_SCALE;

  useEffect(() => {
    if (!hasBankLoaded || !classroomStatus.onClassroom) return;
    bridge.setAgentCursorState?.(undefined, undefined, cursorScale);
  }, [hasBankLoaded, classroomStatus.onClassroom, cursorScale, bridge]);

  useEffect(() => {
    if (!hasBankLoaded || !classroomStatus.onClassroom || !autoMatchEnabled) {
      return;
    }
    const { courseKey, pairKey } = buildContextKeys(
      classroomStatus.courseTitle,
      classroomStatus.assignmentTitle,
    );
    if (!courseKey && !pairKey) {
      return;
    }
    const sig = `${courseKey ?? ''}||${pairKey ?? ''}`;
    if (sig === lastMatchedContextSigRef.current) {
      return;
    }
    lastMatchedContextSigRef.current = sig;

    const currentBank = bankRef.current;
    if (!currentBank) return;
    const previewMatch = resolveContextMatch(
      currentBank,
      classroomStatus.courseTitle,
      classroomStatus.assignmentTitle,
    );
    if (!previewMatch) return;
    if (
      previewMatch.subjectId === currentBank.preferences.lastSelectedSubjectId &&
      previewMatch.assignmentId === currentBank.preferences.lastSelectedAssignmentId
    ) {
      return;
    }

    const targetCourse = classroomStatus.courseTitle;
    const targetAssignment = classroomStatus.assignmentTitle;
    void enqueueBankUpdate((current) => {
      if ((current.preferences.autoMatchContext ?? true) === false) {
        return current;
      }
      const match = resolveContextMatch(current, targetCourse, targetAssignment);
      if (!match) {
        return current;
      }
      if (
        match.subjectId === current.preferences.lastSelectedSubjectId &&
        match.assignmentId === current.preferences.lastSelectedAssignmentId
      ) {
        return current;
      }
      return {
        ...current,
        preferences: {
          ...current.preferences,
          lastSelectedSubjectId: match.subjectId,
          lastSelectedAssignmentId: match.assignmentId,
        },
      };
    }).catch(() => {});
  }, [
    hasBankLoaded,
    autoMatchEnabled,
    classroomStatus.onClassroom,
    classroomStatus.courseTitle,
    classroomStatus.assignmentTitle,
  ]);

  const handleSelectSubject = (subjectId: string) => {
    if (!bankRef.current) return;
    const status = classroomStatusRef.current;
    const { courseKey, pairKey } = buildContextKeys(status.courseTitle, status.assignmentTitle);
    const hasContext = status.onClassroom && Boolean(courseKey || pairKey);
    if (hasContext) {
      lastMatchedContextSigRef.current = `${courseKey ?? ''}||${pairKey ?? ''}`;
    }

    void enqueueBankUpdate((current) => ({
      ...current,
      preferences: {
        ...current.preferences,
        lastSelectedSubjectId: subjectId,
        lastSelectedAssignmentId: undefined,
        ...(hasContext
          ? {
              contextMappings: upsertContextMapping(
                current.preferences.contextMappings,
                status.courseTitle,
                status.assignmentTitle,
                { subjectId },
              ),
            }
          : {}),
      },
    })).catch(() => {});
  };

  const handleSelectAssignment = (assignmentId: string | undefined) => {
    if (!bankRef.current) return;
    const status = classroomStatusRef.current;
    const { courseKey, pairKey } = buildContextKeys(status.courseTitle, status.assignmentTitle);
    const hasContext = status.onClassroom && Boolean(courseKey || pairKey);
    if (hasContext) {
      lastMatchedContextSigRef.current = `${courseKey ?? ''}||${pairKey ?? ''}`;
    }

    void enqueueBankUpdate((current) => {
      const assignedSubjectId = assignmentId
        ? current.assignments.find((a) => a.id === assignmentId)?.subjectId
        : undefined;
      const validLastSubjectId =
        current.preferences.lastSelectedSubjectId &&
        current.subjects.some((s) => s.id === current.preferences.lastSelectedSubjectId)
          ? current.preferences.lastSelectedSubjectId
          : undefined;
      const firstOrderedSubjectId = [...current.subjects].sort((a, b) => a.order - b.order)[0]?.id;
      const activeSubjectId = assignedSubjectId ?? validLastSubjectId ?? firstOrderedSubjectId;
      return {
        ...current,
        preferences: {
          ...current.preferences,
          ...(activeSubjectId ? { lastSelectedSubjectId: activeSubjectId } : {}),
          lastSelectedAssignmentId: assignmentId,
          ...(hasContext && activeSubjectId
            ? {
                contextMappings: upsertContextMapping(
                  current.preferences.contextMappings,
                  status.courseTitle,
                  status.assignmentTitle,
                  { subjectId: activeSubjectId, assignmentId },
                ),
              }
            : {}),
        },
      };
    }).catch(() => {});
  };

  const updatePref = (patch: Partial<AppPreferences>) => {
    if (!bankRef.current) return;
    void enqueueBankUpdate((current) => ({
      ...current,
      preferences: { ...current.preferences, ...patch },
    })).catch(() => {});
  };

  const handleQuickAddComment = async (input: QuickAddCommentInput): Promise<CommentItem> => {
    let created!: CommentItem;
    await enqueueBankUpdate((current) => {
      const subjectId = input.scope === 'global' ? undefined : input.subjectId;
      const assignmentId = input.scope === 'assignment' ? input.assignmentId : undefined;

      const sameBucket = current.comments.filter((c) => {
        if (c.scope !== input.scope) return false;
        if (input.scope === 'global') return true;
        if (input.scope === 'subject') return c.subjectId === subjectId;
        return c.subjectId === subjectId && c.assignmentId === assignmentId;
      });
      const nextOrder =
        sameBucket.length > 0 ? Math.max(...sameBucket.map((c) => c.order)) + 1 : 0;

      created = {
        id: createQuickCommentId(current.comments),
        text: input.text,
        scope: input.scope,
        ...(subjectId !== undefined ? { subjectId } : {}),
        ...(assignmentId !== undefined ? { assignmentId } : {}),
        scoreMode: input.scoreMode,
        scoreValue: input.scoreMode === 'none' ? 0 : input.scoreValue,
        order: nextOrder,
      };

      return {
        ...current,
        comments: [...current.comments, created],
      };
    });
    return created;
  };

  const handleCopyText = (text: string): Promise<boolean> =>
    bridge.copyText ? bridge.copyText(text) : writeClipboardText(text);

  const handleOpenAiSettings = () => {
    setManageSubView('ai');
    setActiveTab('manage');
  };

  return (
    <div className="app-shell">
      <header className="app-header">
        <nav className="top-tabs" role="tablist" aria-label="เมนูหลัก">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'grade'}
            className={`top-tab${activeTab === 'grade' ? ' top-tab--active' : ''}`}
            onClick={() => setActiveTab('grade')}
          >
            ตรวจงาน
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'manage'}
            className={`top-tab${activeTab === 'manage' ? ' top-tab--active' : ''}`}
            onClick={() => setActiveTab('manage')}
          >
            จัดการ &amp; ตั้งค่า
          </button>
        </nav>
      </header>

      {!bank ? (
        <div className="app-loading" role="status">
          กำลังโหลดข้อมูล...
        </div>
      ) : (
        <>
          <div hidden={activeTab !== 'grade'} className="tab-panel">
            <GradeTab
              bank={bank}
              aiConfig={aiConfig}
              classroomStatus={classroomStatus}
              resetSignal={resetSignal}
              onSelectSubject={handleSelectSubject}
              onSelectAssignment={handleSelectAssignment}
              onToggleAiExpanded={(v) => updatePref({ aiPanelExpanded: v })}
              onToggleFillCommentEnabled={(v) => updatePref({ fillCommentEnabled: v })}
              onToggleAutoPostComment={(v) => updatePref({ autoPostComment: v })}
              onToggleAutoNextStudent={(v) => updatePref({ autoNextStudent: v })}
              onQuickAddComment={handleQuickAddComment}
              onApplyToClassroom={(payload) => bridge.applyToClassroomWithFallback(payload)}
              onCopyText={handleCopyText}
              onCaptureTab={() => bridge.captureActiveTabScreenshot()}
              onFetchClassroomFiles={
                bridge.fetchClassroomFiles ? () => bridge.fetchClassroomFiles!() : undefined
              }
              onSetAgentCursor={bridge.setAgentCursorState}
              gradingLogs={gradingLogs}
              onRecordGradingLog={handleRecordGradingLog}
              onClearGradingLogGroup={handleClearGradingLogGroup}
              onNavigateClassroomUrl={handleNavigateClassroomUrl}
              onDownloadFile={
                downloadJson
                  ? (filename, content) => downloadJson(filename, content)
                  : undefined
              }
              onEvaluateAi={(args) =>
                evaluateAi({
                  config: aiConfigRef.current,
                  ...args,
                })
              }
              onOpenAiSettings={handleOpenAiSettings}
            />
          </div>
          {activeTab === 'manage' ? (
            <ManageTab
              bank={bank}
              aiConfig={aiConfig}
              subView={manageSubView}
              onSubViewChange={setManageSubView}
              onUpdateBank={persistBank}
              onUpdateAiConfig={persistAiConfig}
              onTestAiConnection={testConnection}
              onDownloadJson={downloadJson}
            />
          ) : null}
        </>
      )}
    </div>
  );
}

export default App;
