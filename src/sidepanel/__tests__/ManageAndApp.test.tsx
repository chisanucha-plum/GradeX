import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAiConfig, createSeedGradingBank, serializeGradingBankExport } from '../../core/storageSchema';
import { createStorageClient, type KeyValueArea } from '../../core/storageClient';
import type {
  AiConfig,
  AiConnectionTestResult,
  AiEvaluationResult,
  CaptureTabResult,
  ClassroomStatus,
  FillClassroomPayload,
  GradingBankData,
} from '../../core/types';
import { App, type AppBridge } from '../App';
import type { ApplyOutcome } from '../chromeBridge';

function createMemoryStorageArea(initial: Record<string, unknown> = {}): {
  area: KeyValueArea;
  store: Record<string, unknown>;
} {
  const store: Record<string, unknown> = structuredClone(initial);
  return {
    store,
    area: {
      async get(keys: string[]) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (key in store) {
            out[key] = structuredClone(store[key]);
          }
        }
        return out;
      },
      async set(items: Record<string, unknown>) {
        for (const [key, value] of Object.entries(items)) {
          store[key] = structuredClone(value);
        }
      },
    },
  };
}

function createFakeBridge(initialStatus?: Partial<ClassroomStatus>): {
  bridge: AppBridge;
  emitStatus: (status: ClassroomStatus) => void;
  unsubscribeSpy: ReturnType<typeof vi.fn>;
  listenerCount: () => number;
} {
  const listeners = new Set<(status: ClassroomStatus) => void>();
  const unsubscribeSpy = vi.fn();
  const status: ClassroomStatus = {
    onClassroom: true,
    canFillGrade: true,
    canFillComment: true,
    detectedMaxScore: null,
    studentKey: 'stu-1',
    ...initialStatus,
  };

  const bridge: AppBridge = {
    getClassroomStatus: vi.fn(async () => status),
    captureActiveTabScreenshot: vi.fn(
      async (): Promise<CaptureTabResult> => ({
        ok: true,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        mimeType: 'image/png',
      }),
    ),
    applyToClassroomWithFallback: vi.fn(
      async (payload: FillClassroomPayload): Promise<ApplyOutcome> => ({
        result: {
          gradeFilled: payload.score !== null,
          commentFilled: Boolean(payload.commentText.trim()),
          gradeSkipped: payload.score === null,
          commentSkipped: !payload.commentText.trim(),
          detectedMaxScore: status.detectedMaxScore,
        },
        copiedToClipboard: false,
        notice: 'กรอกคะแนนและ Private Comment ลง Classroom แล้ว',
        tone: 'success',
      }),
    ),
    subscribeClassroomUpdates: vi.fn((handler: (s: ClassroomStatus) => void) => {
      listeners.add(handler);
      return () => {
        listeners.delete(handler);
        unsubscribeSpy();
      };
    }),
    copyText: vi.fn().mockResolvedValue(true),
  };

  return {
    bridge,
    emitStatus: (next: ClassroomStatus) => {
      for (const listener of Array.from(listeners)) {
        listener(next);
      }
    },
    unsubscribeSpy,
    listenerCount: () => listeners.size,
  };
}

function makeTestHarness(options?: {
  bank?: GradingBankData;
  aiConfig?: AiConfig;
  initialStatus?: Partial<ClassroomStatus>;
  testConnection?: (config: AiConfig) => Promise<AiConnectionTestResult>;
  evaluateAi?: (args: {
    config: AiConfig;
    subject?: GradingBankData['subjects'][number];
    assignment?: GradingBankData['assignments'][number];
    activeComments: GradingBankData['comments'];
    attachments: unknown[];
  }) => Promise<AiEvaluationResult>;
}) {
  const initialStore: Record<string, unknown> = {};
  if (options?.bank) {
    initialStore.gradingBank = options.bank;
  }
  if (options?.aiConfig) {
    initialStore.aiConfig = options.aiConfig;
  }

  const { area, store } = createMemoryStorageArea(initialStore);
  const storageClient = createStorageClient(area);
  const fakeBridge = createFakeBridge(options?.initialStatus);
  const downloadJson = vi.fn();
  const testConnection =
    options?.testConnection ??
    vi.fn(
      async (config: AiConfig): Promise<AiConnectionTestResult> => ({
        ok: true,
        latencyMs: 42,
        message:
          config.provider === 'local'
            ? `เชื่อมต่อ Local AI (${config.localModel}) สำเร็จ`
            : `เชื่อมต่อ Gemini (${config.geminiModel}) สำเร็จ`,
      }),
    );
  const evaluateAi =
    options?.evaluateAi ??
    vi.fn(
      async (): Promise<AiEvaluationResult> => ({
        selectedCommentIds: [],
        summary: 'ประเมินเรียบร้อย',
      }),
    );

  return {
    store,
    storageClient,
    ...fakeBridge,
    downloadJson,
    testConnection,
    evaluateAi,
  };
}

describe('ManageTab & App integration', () => {
  afterEach(() => {
    cleanup();
  });

  it('supports Subject & Assignment CRUD (with rubricContext), reorder, and Subject cascade delete', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness();

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByRole('tab', { name: 'ตรวจงาน' });
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));

    const manageTab = await screen.findByTestId('manage-tab');

    // 1. Add a new Subject: Web Programming
    await user.click(within(manageTab).getByRole('button', { name: '+ เพิ่มรายวิชา' }));
    await user.type(within(manageTab).getByLabelText('ชื่อรายวิชา'), 'Web Programming');
    const maxScoreInput = within(manageTab).getByLabelText('คะแนนเต็มเริ่มต้น') as HTMLInputElement;
    await user.clear(maxScoreInput);
    await user.type(maxScoreInput, '20');
    await user.selectOptions(within(manageTab).getByLabelText('ฐานคะแนนเริ่มต้น'), 'max');
    await user.type(
      within(manageTab).getByLabelText('เกณฑ์/บริบทสำหรับ AI (ไม่บังคับ)'),
      'เน้นโครงสร้าง HTML5 และความถูกต้องของ CSS',
    );
    await user.click(within(manageTab).getByRole('button', { name: 'เพิ่มรายวิชา' }));

    expect(await within(manageTab).findByText('Web Programming')).toBeInTheDocument();

    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.subjects.some((s) => s.name === 'Web Programming')).toBe(true);
    });

    const createdSubject = (harness.store.gradingBank as GradingBankData).subjects.find(
      (s) => s.name === 'Web Programming',
    )!;
    expect(createdSubject.defaultMaxScore).toBe(20);
    expect(createdSubject.rubricContext).toBe('เน้นโครงสร้าง HTML5 และความถูกต้องของ CSS');

    await user.click(screen.getByRole('button', { name: 'เลือกรายวิชา Web Programming' }));

    // Edit Web Programming inline (name & rubricContext)
    await user.click(screen.getByRole('button', { name: 'แก้ไขรายวิชา Web Programming' }));
    const editSubForm = screen.getByTestId('edit-subject-form');
    const editSubMax = within(editSubForm).getByLabelText('แก้ไขคะแนนเต็มเริ่มต้น');
    await user.clear(editSubMax);
    await user.type(editSubMax, '25');
    await user.click(within(editSubForm).getByRole('button', { name: 'บันทึก' }));
    await waitFor(() => {
      const updated = (harness.store.gradingBank as GradingBankData).subjects.find(
        (s) => s.id === createdSubject.id,
      );
      expect(updated?.defaultMaxScore).toBe(25);
    });

    // Reorder Web Programming up above Python พื้นฐาน
    await user.click(screen.getByRole('button', { name: 'เลื่อนรายวิชา Web Programming ขึ้น' }));
    await waitFor(() => {
      const ordered = [...(harness.store.gradingBank as GradingBankData).subjects].sort(
        (a, b) => a.order - b.order,
      );
      expect(ordered[0].name).toBe('Web Programming');
    });

    // 2. Add an Assignment with rubricContext under Web Programming
    await user.click(screen.getByRole('button', { name: '+ เพิ่มใบงาน' }));
    await user.type(screen.getByLabelText('ชื่อใบงาน'), 'Lab 1: Responsive Grid');
    const asnMaxInput = screen.getByLabelText('คะแนนเต็มเฉพาะใบงาน (ว่าง = ใช้ค่าวิชา)');
    await user.type(asnMaxInput, '15');
    await user.type(
      screen.getByLabelText('เกณฑ์ใบงานสำหรับ AI (ไม่บังคับ)'),
      'ต้องใช้ CSS Grid อย่างน้อย 2 คอลัมน์',
    );
    await user.click(screen.getByRole('button', { name: 'เพิ่มใบงาน' }));

    expect(await within(manageTab).findByText('Lab 1: Responsive Grid')).toBeInTheDocument();

    // Edit the assignment inline
    await user.click(screen.getByRole('button', { name: 'แก้ไขใบงาน Lab 1: Responsive Grid' }));
    const editAsnForm = screen.getByTestId('edit-assignment-form');
    const editAsnName = within(editAsnForm).getByLabelText('แก้ไขชื่อใบงาน');
    await user.clear(editAsnName);
    await user.type(editAsnName, 'Lab 1: CSS Grid Layout');
    await user.click(within(editAsnForm).getByRole('button', { name: 'บันทึก' }));

    expect(await within(manageTab).findByText('Lab 1: CSS Grid Layout')).toBeInTheDocument();

    // Select the edited assignment and add assignment-scoped & subject-scoped comments
    await user.click(screen.getByRole('button', { name: 'เลือกใบงาน Lab 1: CSS Grid Layout' }));

    await user.click(screen.getByRole('button', { name: '+ เพิ่มคอมเมนต์' }));
    await user.type(screen.getByLabelText('ข้อความคอมเมนต์'), 'ลืมใช้ display: grid');
    await user.selectOptions(screen.getByLabelText('ขอบเขต'), 'assignment');
    await user.selectOptions(screen.getByLabelText('ผลต่อคะแนน'), 'deduct');
    const cmtScoreInput = screen.getByLabelText('จำนวนคะแนน') as HTMLInputElement;
    await user.clear(cmtScoreInput);
    await user.type(cmtScoreInput, '3');
    await user.click(screen.getByRole('button', { name: 'เพิ่มคอมเมนต์' }));

    await user.click(screen.getByRole('button', { name: '+ เพิ่มคอมเมนต์' }));
    await user.type(screen.getByLabelText('ข้อความคอมเมนต์'), 'แท็ก HTML ปิดไม่ครบ');
    await user.selectOptions(screen.getByLabelText('ขอบเขต'), 'subject');
    await user.selectOptions(screen.getByLabelText('ผลต่อคะแนน'), 'deduct');
    await user.click(screen.getByRole('button', { name: 'เพิ่มคอมเมนต์' }));

    expect(await screen.findByText('ลืมใช้ display: grid')).toBeInTheDocument();
    expect(await screen.findByText('แท็ก HTML ปิดไม่ครบ')).toBeInTheDocument();

    // 3. Delete Subject Web Programming -> inline confirmation then cascades assignments & scoped comments cleanly
    await user.click(screen.getByRole('button', { name: 'ลบรายวิชา Web Programming' }));
    const confirmDialog = screen.getByRole('alertdialog', {
      name: 'ยืนยันการลบรายวิชา Web Programming',
    });
    expect(within(confirmDialog).getByText(/ยืนยันลบวิชานี้\?/)).toBeInTheDocument();
    await user.click(within(confirmDialog).getByRole('button', { name: 'ยืนยันลบ' }));

    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.subjects.some((s) => s.id === createdSubject.id)).toBe(false);
      expect(bank.assignments.some((a) => a.subjectId === createdSubject.id)).toBe(false);
      expect(bank.comments.some((c) => c.text === 'ลืมใช้ display: grid')).toBe(false);
      expect(bank.comments.some((c) => c.text === 'แท็ก HTML ปิดไม่ครบ')).toBe(false);
      expect(bank.subjects.some((s) => s.name === 'Python พื้นฐาน')).toBe(true);
      expect(bank.comments.some((c) => c.text === 'ส่งงานไม่ครบ')).toBe(true);
    });
  });

  it('supports Comment scope filtering, inline edit, reorder, and Assignment cascade delete', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness();

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByRole('tab', { name: 'ตรวจงาน' });
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));

    // Filter comments by scope: ใบงาน vs ส่วนกลาง (scoped to ManageTab's comments section)
    const manageComments = screen.getByTestId('manage-comments-section');
    const filterGroup = within(manageComments).getByRole('group', { name: 'กรองขอบเขตคอมเมนต์' });
    await user.click(within(filterGroup).getByRole('button', { name: 'ใบงาน' }));
    expect(within(manageComments).getByText('อธิบาย f')).toBeInTheDocument();
    expect(within(manageComments).queryByText('ส่งงานไม่ครบ')).not.toBeInTheDocument();

    await user.click(within(filterGroup).getByRole('button', { name: 'ส่วนกลาง' }));
    expect(within(manageComments).getByText('ส่งงานไม่ครบ')).toBeInTheDocument();
    expect(within(manageComments).queryByText('อธิบาย f')).not.toBeInTheDocument();

    await user.click(within(filterGroup).getByRole('button', { name: 'ใบงาน' }));

    // Reorder assignment comment 'ยังไม่ใช้ for' up above 'อธิบาย f'
    await user.click(
      within(manageComments).getByRole('button', { name: 'เลื่อนคอมเมนต์ ยังไม่ใช้ for ขึ้น' }),
    );
    await waitFor(() => {
      const assignComments = (harness.store.gradingBank as GradingBankData).comments
        .filter((c) => c.scope === 'assignment')
        .sort((a, b) => a.order - b.order);
      expect(assignComments[0].text).toBe('ยังไม่ใช้ for');
    });

    // Edit comment inline
    await user.click(
      within(manageComments).getByRole('button', { name: 'แก้ไขคอมเมนต์ อธิบาย f' }),
    );
    const editCmtForm = within(manageComments).getByTestId('edit-comment-form');
    const editCmtText = within(editCmtForm).getByLabelText('แก้ไขข้อความคอมเมนต์');
    await user.clear(editCmtText);
    await user.type(editCmtText, 'อธิบาย f-string');
    await user.click(within(editCmtForm).getByRole('button', { name: 'บันทึก' }));
    expect(await within(manageComments).findByText('อธิบาย f-string')).toBeInTheDocument();

    // Delete Assignment cascades assignment comments while keeping subject & subject/global comments
    await user.click(
      screen.getByRole('button', { name: 'ลบใบงาน Lab ตัวอย่าง - String & Loop' }),
    );
    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.assignments.some((a) => a.name === 'Lab ตัวอย่าง - String & Loop')).toBe(false);
      expect(
        bank.comments.some((c) => c.assignmentId === 'assign-python-string-loop'),
      ).toBe(false);
      expect(bank.subjects).toHaveLength(1);
      expect(bank.comments.some((c) => c.text === 'ส่งงานไม่ครบ')).toBe(true);
    });
  });

  it('configures Gemini and Local AI, preserves fields on switch, shows OLLAMA_ORIGINS=*, and tests connection', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness({
      testConnection: vi
        .fn()
        .mockImplementationOnce(async (config: AiConfig): Promise<AiConnectionTestResult> => ({
          ok: true,
          latencyMs: 85,
          message: `เชื่อมต่อ Local AI (${config.localModel}) สำเร็จ`,
        }))
        .mockImplementationOnce(async (): Promise<AiConnectionTestResult> => ({
          ok: false,
          error: 'Gemini API Key ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน (401/403)',
        })),
    });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    // Shortcut from GradeTab unconfigured AI box navigates straight to ManageTab -> ตั้งค่า AI
    await screen.findByRole('button', { name: /AI ช่วยประเมิน/ });
    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    await user.click(screen.getByRole('button', { name: 'ไปตั้งค่า AI' }));

    const apiKeyInput = (await screen.findByLabelText('Gemini API Key')) as HTMLInputElement;
    expect(apiKeyInput.type).toBe('password');
    await user.type(apiKeyInput, 'AIzaSecretKey99');
    await user.click(screen.getByRole('button', { name: 'แสดงคีย์' }));
    expect(apiKeyInput.type).toBe('text');

    await user.click(screen.getByRole('button', { name: 'gemini-3.5-flash-lite' }));
    expect((screen.getByLabelText('Gemini Model') as HTMLInputElement).value).toBe(
      'gemini-3.5-flash-lite',
    );

    // Switch to Local AI
    await user.click(screen.getByRole('button', { name: 'Local AI' }));
    expect(screen.getByText(/OLLAMA_ORIGINS=\*/)).toBeInTheDocument();

    const baseUrlInput = screen.getByLabelText('Local AI Base URL') as HTMLInputElement;
    expect(baseUrlInput.value).toBe('http://localhost:11434');
    await user.selectOptions(screen.getByLabelText('รูปแบบ API'), 'ollama');
    await user.type(screen.getByLabelText('ชื่อโมเดล Local AI'), 'qwen2.5vl');

    await user.click(screen.getByRole('button', { name: 'ทดสอบการเชื่อมต่อ' }));

    await waitFor(() => {
      expect(harness.testConnection).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'local',
          localBaseUrl: 'http://localhost:11434',
          localApiFormat: 'ollama',
          localModel: 'qwen2.5vl',
          geminiApiKey: 'AIzaSecretKey99',
          geminiModel: 'gemini-3.5-flash-lite',
        }),
      );
    });

    expect(await screen.findByTestId('ai-test-result')).toHaveTextContent(
      'เชื่อมต่อ Local AI (qwen2.5vl) สำเร็จ (85 ms)',
    );

    // Switch back to Gemini and verify Gemini fields were preserved + error banner on failed test
    await user.click(screen.getByRole('button', { name: 'Gemini API' }));
    expect((screen.getByLabelText('Gemini API Key') as HTMLInputElement).value).toBe(
      'AIzaSecretKey99',
    );
    expect((screen.getByLabelText('Gemini Model') as HTMLInputElement).value).toBe(
      'gemini-3.5-flash-lite',
    );
    await user.click(screen.getByRole('button', { name: 'ทดสอบการเชื่อมต่อ' }));
    expect(await screen.findByTestId('ai-test-result')).toHaveTextContent(
      'Gemini API Key ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน (401/403)',
    );

    // Switch back to Local AI and verify Local AI fields were preserved too
    await user.click(screen.getByRole('button', { name: 'Local AI' }));
    expect((screen.getByLabelText('ชื่อโมเดล Local AI') as HTMLInputElement).value).toBe(
      'qwen2.5vl',
    );

    // Verify storage separation: gradingBank has no geminiApiKey, aiConfig holds it
    const savedBankJson = JSON.stringify(harness.store.gradingBank);
    expect(savedBankJson).not.toContain('AIzaSecretKey99');
    expect((harness.store.aiConfig as AiConfig).geminiApiKey).toBe('AIzaSecretKey99');
  });

  it('handles preferences, Export JSON without API key, invalid JSON rejection, Merge & Replace import, and Seed Reset', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness({
      aiConfig: {
        ...createDefaultAiConfig(),
        geminiApiKey: 'AIzaTopSecretDoNotExport',
      },
    });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByRole('tab', { name: 'ตรวจงาน' });
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));

    // Edit quickScores safely ignoring non-numeric entries + change separator & fill mode
    await user.selectOptions(screen.getByLabelText('รูปแบบตัวคั่นคอมเมนต์'), 'comma');
    await user.selectOptions(screen.getByLabelText('โหมดการกรอกคอมเมนต์ลง Classroom'), 'replace');
    const quickScoresInput = screen.getByLabelText('ปุ่มลัดคะแนน (คั่นด้วยจุลภาค)');
    await user.clear(quickScoresInput);
    await user.type(quickScoresInput, '20, invalid, 15, 0');
    await user.tab();

    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.preferences.separator).toBe('comma');
      expect(bank.preferences.commentFillMode).toBe('replace');
      expect(bank.preferences.quickScores).toEqual([20, 15, 0]);
    });

    // Export JSON -> no geminiApiKey / aiConfig leaked
    await user.click(screen.getByRole('button', { name: 'Export JSON' }));
    expect(harness.downloadJson).toHaveBeenCalledTimes(1);
    const [filename, exportedJson] = harness.downloadJson.mock.calls[0] as [string, string];
    expect(filename).toMatch(/^classroom-grading-bank-\d{4}-\d{2}-\d{2}\.json$/);
    expect(exportedJson).not.toContain('AIzaTopSecretDoNotExport');
    expect(exportedJson).not.toContain('geminiApiKey');
    expect(JSON.parse(exportedJson).subjects).toHaveLength(1);

    const importInput = screen.getByLabelText('เลือกไฟล์ JSON สำรองข้อมูล') as HTMLInputElement;

    // 1. Corrupt JSON rejected with Thai error without mutating bank
    const corruptFile = new File(['{not valid json'], 'corrupt.json', {
      type: 'application/json',
    });
    await user.upload(importInput, corruptFile);
    expect(await screen.findByTestId('backup-notice')).toHaveTextContent(/ไม่ถูกต้อง|JSON/);
    expect((harness.store.gradingBank as GradingBankData).subjects).toHaveLength(1);

    // 2. Schema-invalid JSON (dangling FK) rejected with Thai error
    const invalidBank = {
      ...createSeedGradingBank(),
      assignments: [
        {
          id: 'asn-bad',
          subjectId: 'missing-subject',
          name: 'Orphan Assignment',
          order: 0,
        },
      ],
    };
    const invalidSchemaFile = new File([JSON.stringify(invalidBank)], 'invalid-fk.json', {
      type: 'application/json',
    });
    await user.upload(importInput, invalidSchemaFile);
    expect(await screen.findByTestId('backup-notice')).toHaveTextContent('พบใบงานที่อ้างอิงรายวิชาที่ไม่มีอยู่');
    expect((harness.store.gradingBank as GradingBankData).subjects).toHaveLength(1);

    // 3. Valid Import in Merge mode preserves existing + adds imported subject
    const extraBank: GradingBankData = {
      ...createSeedGradingBank(),
      subjects: [
        {
          id: 'subj-db',
          name: 'Database Systems',
          defaultMaxScore: 20,
          defaultScoringBase: 'max',
          order: 1,
        },
      ],
      assignments: [
        {
          id: 'asn-sql',
          subjectId: 'subj-db',
          name: 'Lab SQL Join',
          order: 0,
        },
      ],
      comments: [
        {
          id: 'cmt-sql-alias',
          text: 'ควรตั้ง alias ให้ชัดเจน',
          scope: 'assignment',
          subjectId: 'subj-db',
          assignmentId: 'asn-sql',
          scoreMode: 'deduct',
          scoreValue: 1,
          order: 0,
        },
      ],
    };
    await user.click(screen.getByLabelText('ผสานกับของเดิม (Merge)'));
    const mergeFile = new File([serializeGradingBankExport(extraBank)], 'merge.json', {
      type: 'application/json',
    });
    await user.upload(importInput, mergeFile);

    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.subjects.map((s) => s.name)).toEqual(['Python พื้นฐาน', 'Database Systems']);
    });

    // 4. Valid Import in Replace mode replaces bank cleanly
    await user.click(screen.getByLabelText('แทนที่ทั้งหมด (Replace)'));
    const replaceFile = new File([serializeGradingBankExport(extraBank)], 'replace.json', {
      type: 'application/json',
    });
    await user.upload(importInput, replaceFile);

    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.subjects.map((s) => s.name)).toEqual(['Database Systems']);
    });

    // 5. Reset to seed via two-step inline confirmation (no window.confirm)
    await user.click(screen.getByRole('button', { name: 'รีเซ็ตเป็นชุดตัวอย่างเริ่มต้น' }));
    await user.click(screen.getByRole('button', { name: 'ยืนยันรีเซ็ต' }));

    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.subjects.map((s) => s.name)).toEqual(['Python พื้นฐาน']);
      expect(bank.preferences.quickScores).toEqual([10, 8, 5, 0]);
    });
  });

  it('auto-resets GradeTab selections & AI attachments on studentKey switch when autoResetOnStudentChange is true, and preserves when false', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness({
      initialStatus: { studentKey: 'stu-1', detectedMaxScore: null },
    });

    const { unmount } = render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    const noForCheckbox = await screen.findByRole('checkbox', { name: /ยังไม่ใช้ for/ });
    await user.click(noForCheckbox);
    expect(noForCheckbox).toBeChecked();

    // Attach a file in AI Assist Bar
    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    const fileInput = screen.getByTestId('ai-file-input') as HTMLInputElement;
    await user.upload(fileInput, new File(['print(1)'], 'work1.py', { type: 'text/x-python' }));
    expect(await screen.findByText('work1.py')).toBeInTheDocument();

    // Same studentKey / transient null flicker should NOT reset
    act(() => {
      harness.emitStatus({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: null,
        studentKey: null,
      });
    });
    expect(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ })).toBeChecked();
    expect(screen.getByText('work1.py')).toBeInTheDocument();

    // Switch to a DIFFERENT studentKey -> auto-resets!
    act(() => {
      harness.emitStatus({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: null,
        studentKey: 'stu-2',
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ })).not.toBeChecked();
      expect(screen.queryByText('work1.py')).not.toBeInTheDocument();
    });

    // Disable autoResetOnStudentChange in General settings
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));
    const autoResetCheckbox = screen.getByLabelText('ล้างค่าอัตโนมัติเมื่อเปลี่ยนนักเรียน');
    expect(autoResetCheckbox).toBeChecked();
    await user.click(autoResetCheckbox);
    expect(autoResetCheckbox).not.toBeChecked();

    // Go back to GradeTab, check a comment & attach a file
    await user.click(screen.getByRole('tab', { name: 'ตรวจงาน' }));
    await user.click(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ }));
    await user.upload(
      screen.getByTestId('ai-file-input') as HTMLInputElement,
      new File(['print(2)'], 'work2.py', { type: 'text/x-python' }),
    );
    expect(await screen.findByText('work2.py')).toBeInTheDocument();

    // Switch to stu-3 with autoResetOnStudentChange = false -> preserved!
    act(() => {
      harness.emitStatus({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: null,
        studentKey: 'stu-3',
      });
    });

    expect(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ })).toBeChecked();
    expect(screen.getByText('work2.py')).toBeInTheDocument();

    // Cleanup unsubscribes listener
    expect(harness.listenerCount()).toBe(1);
    unmount();
    expect(harness.unsubscribeSpy).toHaveBeenCalledTimes(1);
    expect(harness.listenerCount()).toBe(0);
  });

  it('propagates detectedMaxScore: 20 when autoDetectMaxScore is true and ignores it when false', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness({
      initialStatus: { studentKey: 'stu-1', detectedMaxScore: null },
    });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    const maxScoreInput = (await screen.findByLabelText('คะแนนเต็ม')) as HTMLInputElement;
    const scoreInput = screen.getByLabelText('คะแนน') as HTMLInputElement;
    expect(maxScoreInput.value).toBe('10');
    expect(scoreInput.value).toBe('10');

    act(() => {
      harness.emitStatus({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 20,
        studentKey: 'stu-1',
      });
    });

    await waitFor(() => {
      expect((screen.getByLabelText('คะแนนเต็ม') as HTMLInputElement).value).toBe('20');
      expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('20');
    });

    // Toggle autoDetectMaxScore off -> falls back to assignment/subject default (10)
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));
    await user.click(screen.getByLabelText('ดึงคะแนนเต็มจากหน้า Classroom อัตโนมัติ'));
    await user.click(screen.getByRole('tab', { name: 'ตรวจงาน' }));

    await waitFor(() => {
      expect((screen.getByLabelText('คะแนนเต็ม') as HTMLInputElement).value).toBe('10');
    });
  });

  it('persists quick-added comment from GradeTab to ManageTab and does not resurrect it after deletion', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness();

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByRole('button', { name: '+ เพิ่มด่วน' });
    await user.click(screen.getByRole('button', { name: '+ เพิ่มด่วน' }));
    await user.type(screen.getByLabelText('ข้อความคอมเมนต์ใหม่'), 'ลืมใส่ชื่อ-สกุล');
    await user.selectOptions(screen.getByLabelText('ขอบเขตคอมเมนต์'), 'global');
    await user.click(screen.getByRole('button', { name: 'บันทึกและเลือก' }));

    expect(await screen.findByRole('checkbox', { name: /ลืมใส่ชื่อ-สกุล/ })).toBeChecked();

    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    const manageComments = await screen.findByTestId('manage-comments-section');
    expect(within(manageComments).getByText('ลืมใส่ชื่อ-สกุล')).toBeInTheDocument();
    expect(
      (harness.store.gradingBank as GradingBankData).comments.some(
        (c) => c.text === 'ลืมใส่ชื่อ-สกุล',
      ),
    ).toBe(true);

    // Delete the quick-added comment in ManageTab, return to GradeTab, and verify it stays deleted
    await user.click(
      within(manageComments).getByRole('button', { name: 'ลบคอมเมนต์ ลืมใส่ชื่อ-สกุล' }),
    );
    await waitFor(() => {
      expect(within(manageComments).queryByText('ลืมใส่ชื่อ-สกุล')).not.toBeInTheDocument();
    });

    await user.click(screen.getByRole('tab', { name: 'ตรวจงาน' }));
    expect(screen.queryByRole('checkbox', { name: /ลืมใส่ชื่อ-สกุล/ })).not.toBeInTheDocument();
  });

  it('preserves previous bank state cleanly when storage write fails during JSON import or seed reset', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness();
    const saveSpy = vi
      .spyOn(harness.storageClient, 'saveGradingBank')
      .mockRejectedValue(new Error('QuotaExceededError: พื้นที่จัดเก็บเต็ม'));

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByRole('tab', { name: 'ตรวจงาน' });
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));

    const replacementBank: GradingBankData = {
      ...createSeedGradingBank(),
      subjects: [
        {
          id: 'subj-new-fail',
          name: 'Imported Failed Subject',
          defaultMaxScore: 50,
          defaultScoringBase: 'max',
          order: 0,
        },
      ],
      assignments: [],
      comments: [],
    };

    await user.click(screen.getByLabelText('แทนที่ทั้งหมด (Replace)'));
    const importInput = screen.getByLabelText('เลือกไฟล์ JSON สำรองข้อมูล') as HTMLInputElement;
    await user.upload(
      importInput,
      new File([serializeGradingBankExport(replacementBank)], 'quota-fail.json', {
        type: 'application/json',
      }),
    );

    expect(await screen.findByTestId('backup-notice')).toHaveTextContent(
      'QuotaExceededError: พื้นที่จัดเก็บเต็ม',
    );
    expect(saveSpy).toHaveBeenCalledTimes(1);

    // Previous in-memory bank state was NOT mutated
    await user.click(screen.getByRole('button', { name: 'ชุดคอมเมนต์' }));
    const manageSubjects = screen.getByTestId('manage-subjects-section');
    expect(within(manageSubjects).getByText('Python พื้นฐาน')).toBeInTheDocument();
    expect(within(manageSubjects).queryByText('Imported Failed Subject')).not.toBeInTheDocument();

    // Seed reset failure also surfaces cleanly without unhandled rejection
    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));
    await user.click(screen.getByRole('button', { name: 'รีเซ็ตเป็นชุดตัวอย่างเริ่มต้น' }));
    await user.click(screen.getByRole('button', { name: 'ยืนยันรีเซ็ต' }));
    expect(await screen.findByTestId('backup-notice')).toHaveTextContent(
      'QuotaExceededError: พื้นที่จัดเก็บเต็ม',
    );

    await user.click(screen.getByRole('tab', { name: 'ตรวจงาน' }));
    expect(screen.getByRole('option', { name: 'Python พื้นฐาน' })).toBeInTheDocument();
  });

  it('preserves selected comments, extra note, and AI attachments across tab switch and ไปตั้งค่า AI shortcut', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness();

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    const noForCheckbox = await screen.findByRole('checkbox', { name: /ยังไม่ใช้ for/ });
    await user.click(noForCheckbox);
    await user.type(screen.getByLabelText('หมายเหตุเพิ่มเติม (เฉพาะคนนี้)'), 'ตรวจสอบบรรทัดที่ 5');

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    await user.upload(
      screen.getByTestId('ai-file-input') as HTMLInputElement,
      new File(['print("draft")'], 'draft.py', { type: 'text/x-python' }),
    );
    expect(await screen.findByText('draft.py')).toBeInTheDocument();

    // Jump to ManageTab via ไปตั้งค่า AI shortcut, configure key, and return to ตรวจงาน
    await user.click(screen.getByRole('button', { name: 'ไปตั้งค่า AI' }));
    const apiKeyInput = await screen.findByLabelText('Gemini API Key');
    await user.type(apiKeyInput, 'AIzaKeepGradingState');
    await user.click(screen.getByRole('tab', { name: 'ตรวจงาน' }));

    expect(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ })).toBeChecked();
    expect(
      (screen.getByLabelText('หมายเหตุเพิ่มเติม (เฉพาะคนนี้)') as HTMLInputElement).value,
    ).toBe('ตรวจสอบบรรทัดที่ 5');
    expect((screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement).value).toBe(
      'ยังไม่ใช้ for\nตรวจสอบบรรทัดที่ 5',
    );
    expect(screen.getByText('draft.py')).toBeInTheDocument();

    // Also verify switching via top Manage tab button and back preserves GradeTab state
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('tab', { name: 'ตรวจงาน' }));
    expect(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ })).toBeChecked();
    expect(
      (screen.getByLabelText('หมายเหตุเพิ่มเติม (เฉพาะคนนี้)') as HTMLInputElement).value,
    ).toBe('ตรวจสอบบรรทัดที่ 5');
  });

  it('requires inline 2-step confirmation for Subject delete (cancel preserves, confirm cascades without window.confirm)', async () => {
    const user = userEvent.setup({ delay: null });
    const confirmSpy = vi.spyOn(window, 'confirm');
    const harness = makeTestHarness();

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByRole('tab', { name: 'ตรวจงาน' });
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));

    // Click Delete -> shows inline confirmation; Subject still exists
    await user.click(screen.getByRole('button', { name: 'ลบรายวิชา Python พื้นฐาน' }));
    const dialog = screen.getByRole('alertdialog', {
      name: 'ยืนยันการลบรายวิชา Python พื้นฐาน',
    });
    expect(within(dialog).getByText(/ยืนยันลบวิชานี้\?/)).toBeInTheDocument();
    expect((harness.store.gradingBank as GradingBankData).subjects).toHaveLength(1);
    expect(confirmSpy).not.toHaveBeenCalled();

    // Cancel keeps subject, assignment, and comments intact
    await user.click(within(dialog).getByRole('button', { name: 'ยกเลิก' }));
    expect(
      screen.queryByRole('alertdialog', { name: 'ยืนยันการลบรายวิชา Python พื้นฐาน' }),
    ).not.toBeInTheDocument();
    expect((harness.store.gradingBank as GradingBankData).subjects).toHaveLength(1);
    expect((harness.store.gradingBank as GradingBankData).assignments).toHaveLength(2);

    // Confirm cascade-deletes subject + its assignment + subject/assignment comments, keeping global
    await user.click(screen.getByRole('button', { name: 'ลบรายวิชา Python พื้นฐาน' }));
    const dialog2 = screen.getByRole('alertdialog', {
      name: 'ยืนยันการลบรายวิชา Python พื้นฐาน',
    });
    await user.click(within(dialog2).getByRole('button', { name: 'ยืนยันลบ' }));

    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.subjects).toHaveLength(0);
      expect(bank.assignments).toHaveLength(0);
      expect(bank.comments.map((c) => c.text)).toEqual(['ส่งงานไม่ครบ']);
    });
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('reverts AI draft back to persisted config and keeps Thai error notice when saveAiConfig rejects', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness({
      aiConfig: {
        ...createDefaultAiConfig(),
        provider: 'gemini',
        geminiApiKey: 'AIzaPersistedKey',
      },
    });
    vi.spyOn(harness.storageClient, 'saveAiConfig').mockRejectedValue(
      new Error('ไม่สามารถบันทึกการตั้งค่า AI ได้ (Quota)'),
    );

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByRole('tab', { name: 'ตรวจงาน' });
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: 'ตั้งค่า AI' }));

    // Switching provider fails to persist -> reverts draft back to 'gemini' & shows error notice
    await user.click(screen.getByRole('button', { name: 'Local AI' }));
    expect(await screen.findByTestId('ai-save-notice')).toHaveTextContent(
      'ไม่สามารถบันทึกการตั้งค่า AI ได้ (Quota)',
    );
    expect(screen.getByRole('button', { name: 'Gemini API' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect((screen.getByLabelText('Gemini API Key') as HTMLInputElement).value).toBe(
      'AIzaPersistedKey',
    );

    // Editing Gemini API Key when write fails also reverts back to 'AIzaPersistedKey'
    const apiKeyInput = screen.getByLabelText('Gemini API Key') as HTMLInputElement;
    await user.type(apiKeyInput, 'X');
    await waitFor(() => {
      expect((screen.getByLabelText('Gemini API Key') as HTMLInputElement).value).toBe(
        'AIzaPersistedKey',
      );
    });
    expect(screen.getByTestId('ai-save-notice')).toHaveTextContent(
      'ไม่สามารถบันทึกการตั้งค่า AI ได้ (Quota)',
    );
    expect((harness.store.aiConfig as AiConfig).geminiApiKey).toBe('AIzaPersistedKey');
  });

  it('serializes concurrent bank updates so a failed write never corrupts subsequent valid updates or merged imports', async () => {
    const user = userEvent.setup({ delay: null });
    const harness = makeTestHarness();
    const originalSave = harness.storageClient.saveGradingBank.bind(harness.storageClient);

    let rejectFirstWrite!: (reason?: unknown) => void;
    let callCount = 0;
    vi.spyOn(harness.storageClient, 'saveGradingBank').mockImplementation((nextBank) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<void>((_, reject) => {
          rejectFirstWrite = reject;
        });
      }
      return originalSave(nextBank);
    });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByRole('tab', { name: 'ตรวจงาน' });
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));

    // Mutation 1 (in-flight, will reject): add Subject "Failed Subject"
    await user.click(screen.getByRole('button', { name: '+ เพิ่มรายวิชา' }));
    await user.type(screen.getByLabelText('ชื่อรายวิชา'), 'Failed Subject');
    await user.click(screen.getByRole('button', { name: 'เพิ่มรายวิชา' }));

    // Mutation 2 (queued concurrently before Mutation 1 rejects): switch to General & change separator to 'comma'
    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));
    await user.selectOptions(screen.getByLabelText('รูปแบบตัวคั่นคอมเมนต์'), 'comma');

    // Mutation 3 (queued concurrently): quick-add / merge import while Mutation 2 commits
    const importExtra: GradingBankData = {
      ...createSeedGradingBank(),
      subjects: [
        {
          id: 'subj-concurrent',
          name: 'Concurrent Subject',
          defaultMaxScore: 30,
          defaultScoringBase: 'max',
          order: 1,
        },
      ],
      assignments: [],
      comments: [],
    };
    await user.upload(
      screen.getByLabelText('เลือกไฟล์ JSON สำรองข้อมูล') as HTMLInputElement,
      new File([serializeGradingBankExport(importExtra)], 'concurrent.json', {
        type: 'application/json',
      }),
    );

    // Reject Mutation 1 now; queued Mutation 2 (separator='comma') & Mutation 3 (merge) run cleanly
    await act(async () => {
      rejectFirstWrite(new Error('Disk full'));
      await Promise.resolve();
    });

    await waitFor(() => {
      const bank = harness.store.gradingBank as GradingBankData;
      expect(bank.subjects.map((s) => s.name)).toEqual([
        'Python พื้นฐาน',
        'Concurrent Subject',
      ]);
      expect(bank.subjects.some((s) => s.name === 'Failed Subject')).toBe(false);
      expect(bank.preferences.separator).toBe('comma');
    });
  });

  it('learns manual subject/assignment choice and auto-switches across parallel Classroom rooms without fighting manual overrides', async () => {
    const user = userEvent.setup();
    const seed = createSeedGradingBank();
    const pythonId = seed.subjects[0].id;
    const initialBank: GradingBankData = {
      ...seed,
      subjects: [
        ...seed.subjects,
        {
          id: 'subj-prog',
          name: 'การเขียนโปรแกรมคอมพิวเตอร์ 2',
          defaultMaxScore: 10,
          defaultScoringBase: 'max',
          order: 1,
        },
      ],
      assignments: [
        ...seed.assignments,
        {
          id: 'asn-if',
          subjectId: pythonId,
          name: 'คำสั่ง if',
          maxScore: 5,
          scoringBase: 'max',
          order: 1,
        },
        {
          id: 'asn-loop',
          subjectId: 'subj-prog',
          name: 'งานลูป',
          maxScore: 10,
          scoringBase: 'max',
          order: 0,
        },
      ],
    };

    const harness = makeTestHarness({
      bank: initialBank,
      initialStatus: {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 5,
        studentKey: 'stu-m45-1',
        courseTitle: 'ม.4/5 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
        assignmentTitle: 'งานในคาบเรียน คำสั่ง if',
      },
    });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    const subjectSelect = (await screen.findByLabelText('รายวิชา')) as HTMLSelectElement;
    const assignmentSelect = screen.getByLabelText('ใบงาน') as HTMLSelectElement;

    // Teacher manually picks Python พื้นฐาน + คำสั่ง if on ม.4/5 -> auto-learned
    await user.selectOptions(subjectSelect, pythonId);
    await user.selectOptions(assignmentSelect, 'asn-if');
    await waitFor(() => {
      expect(subjectSelect.value).toBe(pythonId);
      expect(assignmentSelect.value).toBe('asn-if');
    });

    // Switch Classroom to ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 / งานลูป -> auto-matches by name
    act(() => {
      harness.emitStatus({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 10,
        studentKey: 'stu-m412-1',
        courseTitle: 'ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 - 2/2569',
        assignmentTitle: 'งานลูป',
      });
    });

    await waitFor(() => {
      expect(subjectSelect.value).toBe('subj-prog');
      expect(assignmentSelect.value).toBe('asn-loop');
    });

    // Switch to parallel room ม.4/11 คอมพิวเตอร์ประยุกต์ 2 / งานในคาบเรียน คำสั่ง if -> auto-switches via remembered mapping
    act(() => {
      harness.emitStatus({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 5,
        studentKey: 'stu-m411-1',
        courseTitle: 'ม.4/11 คอมพิวเตอร์ประยุกต์ 2 - 2/2569',
        assignmentTitle: 'งานในคาบเรียน คำสั่ง if',
      });
    });

    await waitFor(() => {
      expect(subjectSelect.value).toBe(pythonId);
      expect(assignmentSelect.value).toBe('asn-if');
    });
  });

  it('respects autoMatchContext toggle in ManageTab General settings', async () => {
    const user = userEvent.setup();
    const seed = createSeedGradingBank();
    const pythonId = seed.subjects[0].id;
    const initialBank: GradingBankData = {
      ...seed,
      subjects: [
        ...seed.subjects,
        {
          id: 'subj-prog',
          name: 'การเขียนโปรแกรมคอมพิวเตอร์ 2',
          defaultMaxScore: 10,
          defaultScoringBase: 'max',
          order: 1,
        },
      ],
    };

    const harness = makeTestHarness({ bank: initialBank });
    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByLabelText('รายวิชา');
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));

    const autoMatchCheckbox = screen.getByRole('checkbox', {
      name: /สลับรายวิชาและใบงานอัตโนมัติตามหน้า Classroom/,
    });
    expect(autoMatchCheckbox).toBeChecked();
    await user.click(autoMatchCheckbox);
    expect(autoMatchCheckbox).not.toBeChecked();

    await user.click(screen.getByRole('tab', { name: 'ตรวจงาน' }));
    const subjectSelect = screen.getByLabelText('รายวิชา') as HTMLSelectElement;
    expect(subjectSelect.value).toBe(pythonId);

    act(() => {
      harness.emitStatus({
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 10,
        studentKey: 'stu-m412-2',
        courseTitle: 'ม.4/12 การเขียนโปรแกรมคอมพิวเตอร์ 2 - 2/2569',
        assignmentTitle: 'Lab 1',
      });
    });

    // Wait a tick and verify subject did NOT switch
    await Promise.resolve();
    expect(subjectSelect.value).toBe(pythonId);
  });

  it('records the order-first active subject when selecting an assignment with unset lastSelectedSubjectId after reordering', async () => {
    const user = userEvent.setup();
    const seed = createSeedGradingBank();
    const pythonId = seed.subjects[0].id;
    // Array index 0 has order: 1, array index 1 has order: 0 -> GradeTab displays 'subj-first' as active subject
    const initialBank: GradingBankData = {
      ...seed,
      subjects: [
        { ...seed.subjects[0], order: 1 },
        {
          id: 'subj-first',
          name: 'วิชาแรกตามลำดับ',
          defaultMaxScore: 10,
          defaultScoringBase: 'max',
          order: 0,
        },
      ],
      assignments: [
        ...seed.assignments,
        {
          id: 'asn-first-1',
          subjectId: 'subj-first',
          name: 'Lab แรก',
          order: 0,
        },
      ],
      preferences: {
        ...seed.preferences,
        lastSelectedSubjectId: undefined,
        lastSelectedAssignmentId: undefined,
      },
    };

    const harness = makeTestHarness({
      bank: initialBank,
      initialStatus: {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 10,
        studentKey: 'stu-order-1',
        courseTitle: 'ม.4/1 คอมพิวเตอร์พิเศษ - 2/2569',
        assignmentTitle: 'งานทดสอบลำดับ',
      },
    });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    const assignmentSelect = (await screen.findByLabelText('ใบงาน')) as HTMLSelectElement;
    await user.selectOptions(assignmentSelect, 'asn-first-1');

    await waitFor(() => {
      const saved = harness.store.gradingBank as GradingBankData;
      const mapped = saved.preferences.contextMappings?.['pair:คอมพิวเตอร์พิเศษ::งานทดสอบลำดับ'];
      expect(mapped).toEqual({
        subjectId: 'subj-first',
        assignmentId: 'asn-first-1',
      });
      expect(mapped?.subjectId).not.toBe(pythonId);
    });
  });

  it('persists autoPostComment and autoNextStudent toggles independently from GradeTab Done bar', async () => {
    const user = userEvent.setup();
    const harness = makeTestHarness({ bank: createSeedGradingBank() });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    const fillCommentToggle = await screen.findByRole('checkbox', { name: 'กรอกคอมเมนต์' });
    const postToggle = screen.getByRole('checkbox', { name: 'โพสต์ทันที' });
    const nextToggle = screen.getByRole('checkbox', { name: 'ไปคนถัดไปอัตโนมัติ' });
    expect(fillCommentToggle).toBeChecked();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'สอบกลางภาค' })).toBeInTheDocument();

    await user.click(nextToggle);
    await waitFor(() => {
      const saved = harness.store.gradingBank as GradingBankData;
      expect(saved.preferences.autoNextStudent).toBe(true);
      expect(Boolean(saved.preferences.autoPostComment)).toBe(false);
    });

    await user.click(postToggle);
    await waitFor(() => {
      const saved = harness.store.gradingBank as GradingBankData;
      expect(saved.preferences.autoPostComment).toBe(true);
      expect(saved.preferences.autoNextStudent).toBe(true);
    });

    await user.click(fillCommentToggle);
    await waitFor(() => {
      const saved = harness.store.gradingBank as GradingBankData;
      expect(saved.preferences.fillCommentEnabled).toBe(false);
    });
  });

  it('lets teacher select Antigravity MCP in ManageTab AI settings, edit MCP Bridge URL, and test connection', async () => {
    const user = userEvent.setup();
    const harness = makeTestHarness({
      testConnection: vi.fn().mockResolvedValue({
        ok: true,
        latencyMs: 7,
        message: 'เชื่อมต่อ Antigravity MCP Bridge สำเร็จ',
      }),
    });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByLabelText('รายวิชา');
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: 'ตั้งค่า AI' }));

    const mcpBtn = screen.getByRole('button', { name: 'Antigravity MCP' });
    await user.click(mcpBtn);
    expect(mcpBtn).toHaveAttribute('aria-pressed', 'true');

    const urlInput = screen.getByLabelText('MCP Bridge URL') as HTMLInputElement;
    expect(urlInput.value).toBe('http://127.0.0.1:18765');

    await user.clear(urlInput);
    await user.type(urlInput, 'http://127.0.0.1:19876');

    await waitFor(() => {
      const savedAi = harness.store.aiConfig as AiConfig;
      expect(savedAi.provider).toBe('mcp');
      expect(savedAi.mcpBridgeUrl).toBe('http://127.0.0.1:19876');
    });

    await user.click(screen.getByRole('button', { name: 'ทดสอบการเชื่อมต่อ' }));
    expect(await screen.findByTestId('ai-test-result')).toHaveTextContent(
      /เชื่อมต่อ Antigravity MCP Bridge สำเร็จ/,
    );
    expect(harness.testConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'mcp',
        mcpBridgeUrl: 'http://127.0.0.1:19876',
      }),
    );
  });

  it('persists gradingLogs under isolated storage key, deduplicates re-graded students, and clears only the active room', async () => {
    const user = userEvent.setup();
    const harness = makeTestHarness({
      initialStatus: {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 10,
        studentKey: 'stu-app-1',
        studentName: 'Atipat Aissara',
        studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-app-1',
        courseTitle: 'ม.4/3 คอมพิวเตอร์',
        assignmentTitle: 'สอบกลางภาค',
      },
    });

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByLabelText('รายวิชา');

    // Click Done twice for the same student -> deduplicated to 1 saved entry
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'ประวัติ (1)' })).toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      const saved = harness.store.gradingLogs as Array<{ studentName: string }>;
      expect(saved).toHaveLength(1);
      expect(saved[0].studentName).toBe('Atipat Aissara');
    });

    // Open drawer and clear current room
    await user.click(screen.getByRole('button', { name: 'ประวัติ (1)' }));
    await user.click(screen.getByRole('button', { name: 'ล้างห้องนี้' }));
    await user.click(screen.getByRole('button', { name: 'ยืนยันล้าง' }));

    await waitFor(() => {
      expect(harness.store.gradingLogs).toEqual([]);
    });
  });

  it('persists cursorScale presets in General settings and syncs scale to Classroom bridge', async () => {
    const user = userEvent.setup();
    const setAgentCursorState = vi.fn();
    const harness = makeTestHarness({
      initialStatus: {
        onClassroom: true,
        canFillGrade: true,
        canFillComment: true,
        detectedMaxScore: 10,
        studentKey: 'stu-scale-1',
      },
    });
    harness.bridge.setAgentCursorState = setAgentCursorState;

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByLabelText('รายวิชา');
    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));

    await user.click(screen.getByRole('button', { name: 'ใหญ่มาก (2.1x)' }));

    await waitFor(() => {
      const savedBank = harness.store.gradingBank as GradingBankData;
      expect(savedBank.preferences.cursorScale).toBe(2.1);
      expect(setAgentCursorState).toHaveBeenLastCalledWith(undefined, undefined, 2.1);
    });
  });

  it('duplicates an assignment with its rubric and comments via ทำซ้ำ and toggles skipGradedInAutoLoop', async () => {
    const user = userEvent.setup();
    const harness = makeTestHarness();

    render(
      <App
        storageClient={harness.storageClient}
        bridge={harness.bridge}
        evaluateAi={harness.evaluateAi}
        testConnection={harness.testConnection}
        downloadJson={harness.downloadJson}
      />,
    );

    await screen.findByLabelText('รายวิชา');
    const initialBank = harness.store.gradingBank as GradingBankData;
    const sourceAssignment = initialBank.assignments[0];
    const sourceCommentCount = initialBank.comments.filter(
      (c) => c.scope === 'assignment' && c.assignmentId === sourceAssignment.id,
    ).length;

    await user.click(screen.getByRole('tab', { name: 'จัดการ & ตั้งค่า' }));
    await user.click(screen.getByRole('button', { name: `ทำซ้ำใบงาน ${sourceAssignment.name}` }));

    await waitFor(() => {
      const savedBank = harness.store.gradingBank as GradingBankData;
      expect(savedBank.assignments).toHaveLength(initialBank.assignments.length + 1);
      const copy = savedBank.assignments.find((a) => a.name === `${sourceAssignment.name} (สำเนา)`);
      expect(copy).toBeDefined();
      const copiedComments = savedBank.comments.filter(
        (c) => c.scope === 'assignment' && c.assignmentId === copy!.id,
      );
      expect(copiedComments).toHaveLength(sourceCommentCount);
    });
    expect(screen.getByTestId('edit-assignment-form')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'ทั่วไป & สำรองข้อมูล' }));
    const skipToggle = screen.getByLabelText(
      'ข้ามนักเรียนที่มีคะแนนอยู่แล้วอัตโนมัติระหว่างตรวจต่อเนื่อง',
    ) as HTMLInputElement;
    expect(skipToggle.checked).toBe(true);
    await user.click(skipToggle);
    await waitFor(() => {
      const savedBank = harness.store.gradingBank as GradingBankData;
      expect(savedBank.preferences.skipGradedInAutoLoop).toBe(false);
    });
  });
});
