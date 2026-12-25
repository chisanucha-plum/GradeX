import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAiConfig, createSeedGradingBank } from '../../core/storageSchema';
import type {
  AiConfig,
  AiEvaluationResult,
  CaptureTabResult,
  ClassroomStatus,
  CommentItem,
  FetchClassroomFilesResult,
  GradingBankData,
} from '../../core/types';
import type { ApplyOutcome } from '../chromeBridge';
import { GradeTab, type GradeTabProps, type QuickAddCommentInput } from '../components/GradeTab';

function makeReadyClassroomStatus(overrides: Partial<ClassroomStatus> = {}): ClassroomStatus {
  return {
    onClassroom: true,
    canFillGrade: true,
    canFillComment: true,
    detectedMaxScore: null,
    studentKey: 'stu-1',
    ...overrides,
  };
}

function makeConfiguredAi(overrides: Partial<AiConfig> = {}): AiConfig {
  return {
    ...createDefaultAiConfig(),
    geminiApiKey: 'AIzaTestKey123',
    ...overrides,
  };
}

function makeProps(overrides: Partial<GradeTabProps> = {}): GradeTabProps {
  return {
    bank: createSeedGradingBank(),
    aiConfig: makeConfiguredAi(),
    classroomStatus: makeReadyClassroomStatus(),
    resetSignal: 0,
    onSelectSubject: vi.fn(),
    onSelectAssignment: vi.fn(),
    onToggleAiExpanded: vi.fn(),
    onQuickAddComment: vi.fn(
      (input: QuickAddCommentInput): CommentItem => ({
        id: 'cmt-quick-1',
        text: input.text,
        scope: input.scope,
        subjectId: input.subjectId,
        assignmentId: input.assignmentId,
        scoreMode: input.scoreMode,
        scoreValue: input.scoreValue,
        order: 99,
      }),
    ),
    onApplyToClassroom: vi.fn(
      async (): Promise<ApplyOutcome> => ({
        result: {
          gradeFilled: true,
          commentFilled: true,
          gradeSkipped: false,
          commentSkipped: false,
          detectedMaxScore: 10,
        },
        copiedToClipboard: false,
        notice: 'กรอกคะแนน + คอมเมนต์แล้ว (อย่าลืมโพสต์/ส่งคืน)',
        tone: 'success',
      }),
    ),
    onCopyText: vi.fn().mockResolvedValue(true),
    onCaptureTab: vi.fn(
      async (): Promise<CaptureTabResult> => ({
        ok: true,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        mimeType: 'image/png',
      }),
    ),
    onEvaluateAi: vi.fn(
      async (): Promise<AiEvaluationResult> => ({
        selectedCommentIds: ['cmt-subj-thai-var', 'cmt-assign-no-for'],
        summary: 'พบการใช้ชื่อตัวแปรเป็นภาษาไทยและยังไม่ใช้ลูป for',
        suggestedExtraNote: 'ควรทบทวนการใช้ for loop เพิ่มเติม',
      }),
    ),
    onOpenAiSettings: vi.fn(),
    ...overrides,
  };
}

describe('GradeTab', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders 3-tier comment groups for selected subject & assignment and hides assignment tier when unselected', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    const { rerender } = render(<GradeTab {...props} />);

    expect(screen.getByText('พร้อมกรอก (Classroom)')).toBeInTheDocument();

    const assignGroup = screen.getByTestId('comment-group-assignment');
    const subjectGroup = screen.getByTestId('comment-group-subject');
    const globalGroup = screen.getByTestId('comment-group-global');

    expect(within(assignGroup).getByText('ใบงานนี้')).toBeInTheDocument();
    expect(within(assignGroup).getByText('อธิบาย f')).toBeInTheDocument();
    expect(within(assignGroup).getByText('ยังไม่ใช้ for')).toBeInTheDocument();
    expect(within(assignGroup).getByText('อะไรคือ .replace')).toBeInTheDocument();

    expect(within(subjectGroup).getByText('รายวิชานี้')).toBeInTheDocument();
    expect(within(subjectGroup).getByText('เรียน python ไม่ใช้ภาษา c')).toBeInTheDocument();
    expect(within(subjectGroup).getByText('ตัวแปรไม่ใช่ภาษาไทย')).toBeInTheDocument();

    expect(within(globalGroup).getByText('ส่วนกลาง')).toBeInTheDocument();
    expect(within(globalGroup).getByText('ส่งงานไม่ครบ')).toBeInTheDocument();

    const assignmentSelect = screen.getByLabelText('ใบงาน');
    await user.selectOptions(assignmentSelect, '');
    expect(props.onSelectAssignment).toHaveBeenCalledWith(undefined);

    const bankWithoutAssignment: GradingBankData = {
      ...props.bank,
      preferences: {
        ...props.bank.preferences,
        lastSelectedAssignmentId: undefined,
      },
    };
    rerender(<GradeTab {...props} bank={bankWithoutAssignment} />);

    expect(screen.queryByTestId('comment-group-assignment')).not.toBeInTheDocument();
    expect(screen.getByTestId('comment-group-subject')).toBeInTheDocument();
    expect(screen.getByTestId('comment-group-global')).toBeInTheDocument();
  });

  it('updates live hybrid score and bullet preview when toggling multiple comments and extra note', async () => {
    const user = userEvent.setup();
    render(<GradeTab {...makeProps()} />);

    const scoreInput = screen.getByLabelText('คะแนน') as HTMLInputElement;
    const previewTextarea = screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement;

    expect(scoreInput.value).toBe('10');
    expect(previewTextarea.value).toBe('');

    await user.click(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ }));
    expect(scoreInput.value).toBe('8');
    expect(previewTextarea.value).toBe('ยังไม่ใช้ for');

    await user.click(screen.getByRole('checkbox', { name: /ตัวแปรไม่ใช่ภาษาไทย/ }));
    expect(scoreInput.value).toBe('7');
    expect(previewTextarea.value).toBe('- ยังไม่ใช้ for\n- ตัวแปรไม่ใช่ภาษาไทย');

    // Set (=0) comment overrides calculated score, unchecking restores 7
    await user.click(screen.getByRole('checkbox', { name: /เรียน python ไม่ใช้ภาษา c/ }));
    expect(scoreInput.value).toBe('0');
    await user.click(screen.getByRole('checkbox', { name: /เรียน python ไม่ใช้ภาษา c/ }));
    expect(scoreInput.value).toBe('7');

    // Extra note appends on new line
    const extraNoteInput = screen.getByLabelText('หมายเหตุเพิ่มเติม (เฉพาะคนนี้)');
    await user.type(extraNoteInput, 'ส่งแก้ภายในวันศุกร์');
    expect(previewTextarea.value).toBe(
      '- ยังไม่ใช้ for\n- ตัวแปรไม่ใช่ภาษาไทย\nส่งแก้ภายในวันศุกร์',
    );
  });

  it('supports manual score override and restores calculated score with คำนวณใหม่', async () => {
    const user = userEvent.setup();
    render(<GradeTab {...makeProps()} />);

    await user.click(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ }));
    const scoreInput = screen.getByLabelText('คะแนน') as HTMLInputElement;
    expect(scoreInput.value).toBe('8');
    expect(screen.queryByRole('button', { name: 'คำนวณใหม่' })).not.toBeInTheDocument();

    await user.clear(scoreInput);
    await user.type(scoreInput, '6');

    expect(scoreInput.value).toBe('6');
    const recalcBtn = screen.getByRole('button', { name: 'คำนวณใหม่' });
    expect(recalcBtn).toBeInTheDocument();

    await user.click(recalcBtn);
    expect(scoreInput.value).toBe('8');
    expect(screen.queryByRole('button', { name: 'คำนวณใหม่' })).not.toBeInTheDocument();
  });

  it('syncs detectedMaxScore when autoDetectMaxScore is true unless teacher manually edited max score', async () => {
    const user = userEvent.setup();
    const baseProps = makeProps({
      classroomStatus: makeReadyClassroomStatus({ detectedMaxScore: 20 }),
    });
    const { rerender } = render(<GradeTab {...baseProps} />);

    const maxScoreInput = screen.getByLabelText('คะแนนเต็ม') as HTMLInputElement;
    const scoreInput = screen.getByLabelText('คะแนน') as HTMLInputElement;

    expect(maxScoreInput.value).toBe('20');
    expect(scoreInput.value).toBe('20');

    await user.clear(maxScoreInput);
    await user.type(maxScoreInput, '15');
    expect(maxScoreInput.value).toBe('15');
    expect(scoreInput.value).toBe('15');

    // Subsequent classroom status max-score update should not override manual edit
    rerender(
      <GradeTab
        {...baseProps}
        classroomStatus={makeReadyClassroomStatus({ detectedMaxScore: 25 })}
      />,
    );
    expect(maxScoreInput.value).toBe('15');

    // Switching student (resetSignal increment) resets manual max-score flag
    rerender(
      <GradeTab
        {...baseProps}
        resetSignal={1}
        classroomStatus={makeReadyClassroomStatus({ studentKey: 'stu-2', detectedMaxScore: 25 })}
      />,
    );
    expect(maxScoreInput.value).toBe('25');
  });

  it('preserves direct edits to preview textarea across chip toggles until clicking ซิงก์จากรายการที่เลือก', async () => {
    const user = userEvent.setup();
    render(<GradeTab {...makeProps()} />);

    await user.click(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ }));
    const previewTextarea = screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement;
    expect(previewTextarea.value).toBe('ยังไม่ใช้ for');

    await user.clear(previewTextarea);
    await user.type(previewTextarea, 'ข้อความที่ครูปรับเอง');
    expect(previewTextarea.value).toBe('ข้อความที่ครูปรับเอง');

    const syncBtn = screen.getByRole('button', { name: 'ซิงก์จากรายการที่เลือก' });
    expect(syncBtn).toBeInTheDocument();

    // Toggling another comment must NOT overwrite custom preview text
    await user.click(screen.getByRole('checkbox', { name: /ส่งงานไม่ครบ/ }));
    expect(previewTextarea.value).toBe('ข้อความที่ครูปรับเอง');

    await user.click(syncBtn);
    expect(previewTextarea.value).toBe('- ยังไม่ใช้ for\n- ส่งงานไม่ครบ');
    expect(screen.queryByRole('button', { name: 'ซิงก์จากรายการที่เลือก' })).not.toBeInTheDocument();
  });

  it('creates a new comment via inline + เพิ่มด่วน and immediately selects it', async () => {
    const user = userEvent.setup();
    const createdComment: CommentItem = {
      id: 'cmt-quick-new',
      text: 'ลืมปิดวงเล็บ',
      scope: 'assignment',
      subjectId: 'subj-python-basics',
      assignmentId: 'assign-python-string-loop',
      scoreMode: 'deduct',
      scoreValue: 1.5,
      order: 10,
    };
    const onQuickAddComment = vi.fn().mockResolvedValue(createdComment);

    render(<GradeTab {...makeProps({ onQuickAddComment })} />);

    await user.click(screen.getByRole('button', { name: '+ เพิ่มด่วน' }));

    await user.type(screen.getByLabelText('ข้อความคอมเมนต์ใหม่'), 'ลืมปิดวงเล็บ');
    await user.selectOptions(screen.getByLabelText('ขอบเขตคอมเมนต์'), 'assignment');
    await user.selectOptions(screen.getByLabelText('ผลต่อคะแนน'), 'deduct');
    const scoreValInput = screen.getByLabelText('จำนวนคะแนน') as HTMLInputElement;
    await user.clear(scoreValInput);
    await user.type(scoreValInput, '1.5');

    await user.click(screen.getByRole('button', { name: 'บันทึกและเลือก' }));

    await waitFor(() => {
      expect(onQuickAddComment).toHaveBeenCalledWith({
        text: 'ลืมปิดวงเล็บ',
        scope: 'assignment',
        subjectId: 'subj-python-basics',
        assignmentId: 'assign-python-string-loop',
        scoreMode: 'deduct',
        scoreValue: 1.5,
      });
    });

    const addedCheckbox = await screen.findByRole('checkbox', { name: /ลืมปิดวงเล็บ/ });
    expect(addedCheckbox).toBeChecked();
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('8.5');
    expect((screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement).value).toBe(
      'ลืมปิดวงเล็บ',
    );
  });

  it('disables evaluation when AI config is incomplete and offers ไปตั้งค่า AI link', async () => {
    const user = userEvent.setup();
    const onOpenAiSettings = vi.fn();
    render(
      <GradeTab
        {...makeProps({
          aiConfig: createDefaultAiConfig(),
          onOpenAiSettings,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));

    expect(screen.getByRole('button', { name: 'ให้ AI ประเมิน' })).toBeDisabled();
    const settingsBtn = screen.getByRole('button', { name: 'ไปตั้งค่า AI' });
    await user.click(settingsBtn);
    expect(onOpenAiSettings).toHaveBeenCalledTimes(1);
  });

  it('expands AI Assist Bar, attaches .py file, runs evaluation, applies AI badges & 1-click extra note', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<GradeTab {...props} />);

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    expect(props.onToggleAiExpanded).toHaveBeenCalledWith(true);

    const fileInput = screen.getByTestId('ai-file-input') as HTMLInputElement;
    const pyFile = new File(['x = input("name")\nprint(x)'], 'student_work.py', {
      type: 'text/x-python',
    });
    await user.upload(fileInput, pyFile);

    const chip = await screen.findByTestId('attachment-chip-0');
    expect(within(chip).getByText('student_work.py')).toBeInTheDocument();
    expect(within(chip).getByText(/KB|MB/)).toBeInTheDocument();
    expect(within(chip).getByRole('button', { name: /ลบไฟล์ student_work\.py/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'ให้ AI ประเมิน' }));

    await waitFor(() => {
      expect(props.onEvaluateAi).toHaveBeenCalledTimes(1);
    });

    const evalCallArgs = (props.onEvaluateAi as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(evalCallArgs.attachments).toHaveLength(1);
    expect(evalCallArgs.attachments[0].name).toBe('student_work.py');

    // Suggested comments are checked and marked with AI pill badge
    const thaiVarCheckbox = screen.getByRole('checkbox', { name: /ตัวแปรไม่ใช่ภาษาไทย/ });
    const noForCheckbox = screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ });
    expect(thaiVarCheckbox).toBeChecked();
    expect(noForCheckbox).toBeChecked();

    expect(
      within(thaiVarCheckbox.closest('.comment-row') as HTMLElement).getByText('AI'),
    ).toBeInTheDocument();
    expect(
      within(noForCheckbox.closest('.comment-row') as HTMLElement).getByText('AI'),
    ).toBeInTheDocument();

    expect(
      screen.getByText('พบการใช้ชื่อตัวแปรเป็นภาษาไทยและยังไม่ใช้ลูป for'),
    ).toBeInTheDocument();

    const useNoteBtn = screen.getByRole('button', { name: '+ ใส่ในหมายเหตุ' });
    await user.click(useNoteBtn);

    expect(
      (screen.getByLabelText('หมายเหตุเพิ่มเติม (เฉพาะคนนี้)') as HTMLInputElement).value,
    ).toBe('ควรทบทวนการใช้ for loop เพิ่มเติม');
    expect(
      (screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement).value,
    ).toContain('ควรทบทวนการใช้ for loop เพิ่มเติม');
  });

  it('supports Ctrl+V image paste and tab screenshot capture inside AI Assist Bar', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<GradeTab {...props} />);

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    await user.click(screen.getByRole('button', { name: 'แคปหน้าจอแท็บนี้' }));

    await waitFor(() => {
      expect(props.onCaptureTab).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/screenshot\.png/)).toBeInTheDocument();

    const pasteFile = new File([new Uint8Array([137, 80, 78, 71])], 'clipboard.png', {
      type: 'image/png',
    });
    const aiSection = screen.getByTestId('ai-assist-section');
    fireEvent.paste(aiSection, {
      clipboardData: {
        items: [
          {
            kind: 'file',
            type: 'image/png',
            getAsFile: () => pasteFile,
          },
        ],
        files: [pasteFile],
      },
    });

    expect(await screen.findByText('clipboard.png')).toBeInTheDocument();
  });

  it('ignores stale AI evaluation response when resetSignal increments before resolution (Review Focus #5)', async () => {
    const user = userEvent.setup();
    let resolveLateAi!: (value: AiEvaluationResult) => void;
    const pendingAiPromise = new Promise<AiEvaluationResult>((resolve) => {
      resolveLateAi = resolve;
    });

    const props = makeProps({
      onEvaluateAi: vi.fn().mockReturnValue(pendingAiPromise),
    });

    const { rerender } = render(<GradeTab {...props} />);

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    const fileInput = screen.getByTestId('ai-file-input') as HTMLInputElement;
    await user.upload(
      fileInput,
      new File(['print(1)'], 'student_a.py', { type: 'text/x-python' }),
    );
    await screen.findByText('student_a.py');

    await user.click(screen.getByRole('button', { name: 'ให้ AI ประเมิน' }));
    expect(props.onEvaluateAi).toHaveBeenCalledTimes(1);

    // Teacher switches to Student B before Student A's AI response returns
    rerender(
      <GradeTab
        {...props}
        resetSignal={1}
        classroomStatus={makeReadyClassroomStatus({ studentKey: 'stu-2' })}
      />,
    );

    // Late AI response for Student A resolves now
    await act(async () => {
      resolveLateAi({
        selectedCommentIds: ['cmt-subj-thai-var', 'cmt-assign-no-for'],
        summary: 'ผลประเมินของนักเรียน A ที่มาช้า',
        suggestedExtraNote: 'หมายเหตุนักเรียน A',
      });
      await Promise.resolve();
    });

    // Zero comments checked, no AI badges, and no stale summary on Student B
    const checkedBoxes = screen
      .getAllByRole('checkbox')
      .filter((el) => el.classList.contains('comment-checkbox') && (el as HTMLInputElement).checked);
    expect(checkedBoxes).toHaveLength(0);
    expect(screen.queryByText('ผลประเมินของนักเรียน A ที่มาช้า')).not.toBeInTheDocument();
    expect(screen.queryByText('AI')).not.toBeInTheDocument();
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('10');
  });

  it('calls onApplyToClassroom with score, commentText, commentFillMode and renders returned notice', async () => {
    const user = userEvent.setup();
    const props = makeProps();
    render(<GradeTab {...props} />);

    await user.click(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ }));
    await user.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() => {
      expect(props.onApplyToClassroom).toHaveBeenCalledWith({
        score: 8,
        commentText: 'ยังไม่ใช้ for',
        commentFillMode: 'append',
        autoPostComment: false,
        autoNextStudent: false,
      });
    });

    const noticeBanner = await screen.findByTestId('action-notice');
    expect(noticeBanner).toHaveTextContent('กรอกคะแนน + คอมเมนต์แล้ว (อย่าลืมโพสต์/ส่งคืน)');
  });

  it('ignores stale AI rejection after resetSignal and after manual ล้างค่า', async () => {
    const user = userEvent.setup();
    let rejectLateAi!: (reason?: unknown) => void;
    const pendingAiPromise = new Promise<AiEvaluationResult>((_, reject) => {
      rejectLateAi = reject;
    });

    const props = makeProps({
      onEvaluateAi: vi.fn().mockReturnValue(pendingAiPromise),
    });

    render(<GradeTab {...props} />);

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    const fileInput = screen.getByTestId('ai-file-input') as HTMLInputElement;
    await user.upload(
      fileInput,
      new File(['print(1)'], 'student_err.py', { type: 'text/x-python' }),
    );
    await screen.findByText('student_err.py');

    await user.click(screen.getByRole('button', { name: 'ให้ AI ประเมิน' }));
    expect(props.onEvaluateAi).toHaveBeenCalledTimes(1);

    // Teacher clicks ล้างค่า while AI is still running
    await user.click(screen.getByRole('button', { name: 'ล้างค่า' }));

    await act(async () => {
      rejectLateAi(new Error('Gemini API error 500'));
      await Promise.resolve();
    });

    expect(screen.queryByText('Gemini API error 500')).not.toBeInTheDocument();
    expect(screen.queryByTestId('attachment-chip-0')).not.toBeInTheDocument();
  });

  it('filters comments with search input, supports quick-score buttons, Copy, ล้างค่า, and drag-and-drop / remove attachment', async () => {
    const user = userEvent.setup();
    const props = makeProps({
      aiConfig: makeConfiguredAi({
        provider: 'local',
        localBaseUrl: 'http://localhost:11434',
        localModel: '',
      }),
    });
    render(<GradeTab {...props} />);

    // Local AI with empty model shows unconfigured warning + disables evaluate
    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    expect(screen.getByRole('button', { name: 'ให้ AI ประเมิน' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'ไปตั้งค่า AI' })).toBeInTheDocument();

    // Drag-and-drop file onto dropzone and remove it
    const dropzone = screen.getByLabelText(/พื้นที่วางไฟล์หรือรูปภาพ/);
    const droppedFile = new File(['print("hello")'], 'dropped.py', { type: 'text/x-python' });
    fireEvent.drop(dropzone, { dataTransfer: { files: [droppedFile] } });
    expect(await screen.findByText('dropped.py')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /ลบไฟล์ dropped\.py/ }));
    expect(screen.queryByText('dropped.py')).not.toBeInTheDocument();

    // Search filters comments
    const searchInput = screen.getByLabelText('ค้นหาคอมเมนต์');
    await user.type(searchInput, 'for');
    expect(screen.getByText('ยังไม่ใช้ for')).toBeInTheDocument();
    expect(screen.queryByText('ส่งงานไม่ครบ')).not.toBeInTheDocument();
    await user.clear(searchInput);

    // Quick score button + Copy + ล้างค่า
    await user.click(screen.getByRole('checkbox', { name: /ส่งงานไม่ครบ/ }));
    await user.click(screen.getByRole('button', { name: '5' }));
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('5');
    expect(screen.getByRole('button', { name: 'คำนวณใหม่' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(props.onCopyText).toHaveBeenCalledWith('ส่งงานไม่ครบ');
    expect(await screen.findByTestId('action-notice')).toHaveTextContent(
      'คัดลอกข้อความลงคลิปบอร์ดแล้ว',
    );

    await user.click(screen.getByRole('button', { name: 'ล้างค่า' }));
    expect(screen.getByRole('checkbox', { name: /ส่งงานไม่ครบ/ })).not.toBeChecked();
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('10');
    expect((screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement).value).toBe(
      '',
    );
  });

  it('re-enables Done and ignores stale notice when resetSignal, ล้างค่า, or context switch happens mid-apply', async () => {
    const user = userEvent.setup();
    let resolveFirstApply!: (value: ApplyOutcome) => void;
    let rejectSecondApply!: (reason?: unknown) => void;
    let resolveThirdApply!: (value: ApplyOutcome) => void;

    const onApplyToClassroom = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<ApplyOutcome>((resolve) => {
            resolveFirstApply = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<ApplyOutcome>((_, reject) => {
            rejectSecondApply = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<ApplyOutcome>((resolve) => {
            resolveThirdApply = resolve;
          }),
      );

    const props = makeProps({ onApplyToClassroom });
    const { rerender } = render(<GradeTab {...props} />);

    // 1. In-flight apply interrupted by resetSignal increment
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'กำลังส่ง...' })).toBeDisabled();

    rerender(
      <GradeTab
        {...props}
        resetSignal={1}
        classroomStatus={makeReadyClassroomStatus({ studentKey: 'stu-2' })}
      />,
    );

    const applyButtonAfterReset = screen.getByRole('button', { name: 'Done' });
    expect(applyButtonAfterReset).toBeEnabled();

    await act(async () => {
      resolveFirstApply({
        result: {
          gradeFilled: true,
          commentFilled: true,
          gradeSkipped: false,
          commentSkipped: false,
          detectedMaxScore: 10,
        },
        copiedToClipboard: false,
        notice: 'ผลลัพธ์นักเรียนคนก่อนหน้า',
        tone: 'success',
      });
      await Promise.resolve();
    });
    expect(screen.queryByTestId('action-notice')).not.toBeInTheDocument();

    // 2. In-flight apply interrupted by manual ล้างค่า
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'กำลังส่ง...' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'ล้างค่า' }));
    expect(screen.getByRole('button', { name: 'Done' })).toBeEnabled();

    await act(async () => {
      rejectSecondApply(new Error('stale apply error'));
      await Promise.resolve();
    });
    expect(screen.queryByTestId('action-notice')).not.toBeInTheDocument();

    // 3. In-flight apply interrupted by switching assignment (contextKey change)
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'กำลังส่ง...' })).toBeDisabled();

    const bankWithoutAssignment: GradingBankData = {
      ...props.bank,
      preferences: {
        ...props.bank.preferences,
        lastSelectedAssignmentId: undefined,
      },
    };
    rerender(<GradeTab {...props} resetSignal={1} bank={bankWithoutAssignment} />);
    expect(screen.getByRole('button', { name: 'Done' })).toBeEnabled();

    await act(async () => {
      resolveThirdApply({
        result: {
          gradeFilled: true,
          commentFilled: true,
          gradeSkipped: false,
          commentSkipped: false,
          detectedMaxScore: 10,
        },
        copiedToClipboard: false,
        notice: 'ผลลัพธ์ใบงานเก่า',
        tone: 'success',
      });
      await Promise.resolve();
    });
    expect(screen.queryByTestId('action-notice')).not.toBeInTheDocument();
  });

  it('ignores stale onQuickAddComment resolution after resetSignal and clears saving state', async () => {
    const user = userEvent.setup();
    let resolveQuickAdd!: (value: CommentItem) => void;
    const pendingQuickAdd = new Promise<CommentItem>((resolve) => {
      resolveQuickAdd = resolve;
    });

    const props = makeProps({
      onQuickAddComment: vi.fn().mockReturnValue(pendingQuickAdd),
    });

    const { rerender } = render(<GradeTab {...props} />);

    await user.click(screen.getByRole('button', { name: '+ เพิ่มด่วน' }));
    await user.type(screen.getByLabelText('ข้อความคอมเมนต์ใหม่'), 'คอมเมนต์นักเรียนคนแรก');
    await user.click(screen.getByRole('button', { name: 'บันทึกและเลือก' }));

    expect(screen.getByRole('button', { name: 'กำลังบันทึก...' })).toBeDisabled();

    // Switch student before onQuickAddComment resolves
    rerender(
      <GradeTab
        {...props}
        resetSignal={1}
        classroomStatus={makeReadyClassroomStatus({ studentKey: 'stu-2' })}
      />,
    );

    // Saving state must be cleared immediately on student switch
    expect(screen.getByRole('button', { name: 'บันทึกและเลือก' })).toBeEnabled();

    const lateComment: CommentItem = {
      id: 'cmt-quick-late',
      text: 'คอมเมนต์นักเรียนคนแรก',
      scope: 'assignment',
      subjectId: 'subj-python-basics',
      assignmentId: 'assign-python-string-loop',
      scoreMode: 'deduct',
      scoreValue: 2,
      order: 99,
    };

    await act(async () => {
      resolveQuickAdd(lateComment);
      await Promise.resolve();
    });

    // Must NOT check or add the stale comment onto Student 2, nor alter score/preview
    expect(screen.queryByRole('checkbox', { name: /คอมเมนต์นักเรียนคนแรก/ })).not.toBeInTheDocument();
    const checkedBoxes = screen
      .getAllByRole('checkbox')
      .filter((el) => el.classList.contains('comment-checkbox') && (el as HTMLInputElement).checked);
    expect(checkedBoxes).toHaveLength(0);
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('10');
    expect((screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement).value).toBe(
      '',
    );
  });

  it('keeps attachment count accurate after removal + capture and never exceeds 10 on concurrent capture/paste', async () => {
    const user = userEvent.setup();
    let resolveCapture!: (value: CaptureTabResult) => void;
    const onCaptureTab = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<CaptureTabResult>((resolve) => {
            resolveCapture = resolve;
          }),
      )
      .mockResolvedValue({
        ok: true,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        mimeType: 'image/png',
      });

    const props = makeProps({ onCaptureTab });
    render(<GradeTab {...props} />);

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));

    // Upload 9 files first (count = 9)
    const fileInput = screen.getByTestId('ai-file-input') as HTMLInputElement;
    const files = Array.from({ length: 9 }, (_, idx) =>
      new File([`print(${idx + 1})`], `file${idx + 1}.py`, { type: 'text/x-python' }),
    );
    await user.upload(fileInput, files);
    await screen.findByTestId('attachment-chip-8');

    // Start tab capture while count is 9
    await user.click(screen.getByRole('button', { name: 'แคปหน้าจอแท็บนี้' }));
    expect(screen.getByRole('button', { name: 'กำลังแคปหน้าจอ...' })).toBeDisabled();

    // While capture is in-flight, paste a 10th image -> count reaches 10
    const pasteFile = new File([new Uint8Array([137, 80, 78, 71])], 'paste10.png', {
      type: 'image/png',
    });
    fireEvent.paste(screen.getByTestId('ai-assist-section'), {
      clipboardData: {
        items: [{ kind: 'file', type: 'image/png', getAsFile: () => pasteFile }],
        files: [pasteFile],
      },
    });
    await screen.findByText('paste10.png');

    // In-flight capture now resolves -> must NOT exceed 10 attachments, shows max-count error
    await act(async () => {
      resolveCapture({
        ok: true,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        mimeType: 'image/png',
      });
      await Promise.resolve();
    });

    expect(screen.getByText('10 ไฟล์')).toBeInTheDocument();
    expect(screen.queryByTestId('attachment-chip-10')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('แนบไฟล์ได้สูงสุด 10 ไฟล์ต่อครั้ง');

    // Remove 1 attachment -> count drops to 9 -> immediate capture succeeds and brings count back to 10
    await user.click(screen.getByRole('button', { name: /ลบไฟล์ file1\.py/ }));
    expect(screen.queryByText('file1.py')).not.toBeInTheDocument();
    expect(screen.getByText('9 ไฟล์')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'แคปหน้าจอแท็บนี้' }));
    expect(await screen.findByText(/screenshot\.png/)).toBeInTheDocument();
    expect(screen.getByText('10 ไฟล์')).toBeInTheDocument();
    expect(screen.queryByTestId('attachment-chip-10')).not.toBeInTheDocument();
  });

  it('keeps primary button labeled Done and toggles autoPostComment and autoNextStudent independently', async () => {
    const user = userEvent.setup();
    const bank = createSeedGradingBank();
    const onToggleAutoPostComment = vi.fn();
    const onToggleAutoNextStudent = vi.fn();
    const onApplyToClassroom = vi.fn().mockResolvedValue({
      result: {
        gradeFilled: true,
        commentFilled: true,
        commentPosted: true,
        movedToNextStudent: true,
        gradeSkipped: false,
        commentSkipped: false,
        detectedMaxScore: 10,
      },
      copiedToClipboard: false,
      notice: 'กรอก + โพสต์แล้ว • ไปคนถัดไป',
      tone: 'success' as const,
    });

    const { rerender } = render(
      <GradeTab
        {...makeProps({
          bank,
          onToggleAutoPostComment,
          onToggleAutoNextStudent,
          onApplyToClassroom,
        })}
      />,
    );

    const postToggle = screen.getByRole('checkbox', { name: 'โพสต์ทันที' });
    const nextToggle = screen.getByRole('checkbox', { name: 'ไปคนถัดไปอัตโนมัติ' });
    expect(postToggle).not.toBeChecked();
    expect(nextToggle).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();

    await user.click(postToggle);
    expect(onToggleAutoPostComment).toHaveBeenCalledWith(true);

    await user.click(nextToggle);
    expect(onToggleAutoNextStudent).toHaveBeenCalledWith(true);

    const updatedBank = {
      ...bank,
      preferences: { ...bank.preferences, autoPostComment: true, autoNextStudent: true },
    };
    rerender(
      <GradeTab
        {...makeProps({
          bank: updatedBank,
          onToggleAutoPostComment,
          onToggleAutoNextStudent,
          onApplyToClassroom,
        })}
      />,
    );

    expect(screen.getByRole('checkbox', { name: 'โพสต์ทันที' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'ไปคนถัดไปอัตโนมัติ' })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ }));
    await user.click(screen.getByRole('button', { name: 'Done' }));

    expect(onApplyToClassroom).toHaveBeenCalledWith(
      expect.objectContaining({
        commentText: 'ยังไม่ใช้ for',
        autoPostComment: true,
        autoNextStudent: true,
      }),
    );
  });

  it('disables sending comments when กรอกคอมเมนต์ is unchecked while still computing score and supporting autoNextStudent', async () => {
    const user = userEvent.setup();
    const bank = createSeedGradingBank();
    const onToggleFillCommentEnabled = vi.fn();
    const onApplyToClassroom = vi.fn().mockResolvedValue({
      result: {
        gradeFilled: true,
        commentFilled: false,
        movedToNextStudent: true,
        gradeSkipped: false,
        commentSkipped: true,
        detectedMaxScore: 10,
      },
      copiedToClipboard: false,
      notice: 'กรอกคะแนนแล้ว • ไปคนถัดไป',
      tone: 'success' as const,
    });

    const { rerender } = render(
      <GradeTab
        {...makeProps({
          bank,
          onToggleFillCommentEnabled,
          onApplyToClassroom,
        })}
      />,
    );

    const fillCommentToggle = screen.getByRole('checkbox', { name: 'กรอกคอมเมนต์' });
    expect(fillCommentToggle).toBeChecked();

    await user.click(fillCommentToggle);
    expect(onToggleFillCommentEnabled).toHaveBeenCalledWith(false);

    rerender(
      <GradeTab
        {...makeProps({
          bank: {
            ...bank,
            preferences: {
              ...bank.preferences,
              fillCommentEnabled: false,
              autoPostComment: true,
              autoNextStudent: true,
            },
          },
          onToggleFillCommentEnabled,
          onApplyToClassroom,
        })}
      />,
    );

    expect(screen.getByRole('checkbox', { name: 'กรอกคอมเมนต์' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'โพสต์ทันที' })).toBeDisabled();
    expect(screen.getByText(/ปิดส่งคอมเมนต์/)).toBeInTheDocument();

    // Ticking a -2 comment still deducts score from 10 to 8, but Done sends empty commentText
    await user.click(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ }));
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('8');

    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onApplyToClassroom).toHaveBeenCalledWith({
      score: 8,
      commentText: '',
      commentFillMode: 'append',
      autoPostComment: false,
      autoNextStudent: true,
    });
  });

  it('auto-deducts late penalty on Done late without adding comment text, supports 1-click exempt, and resets on resetSignal', async () => {
    const user = userEvent.setup();
    const bank = createSeedGradingBank();

    // On-time student -> no Done late banner, full score 10
    const { rerender } = render(
      <GradeTab
        {...makeProps({
          bank,
          classroomStatus: makeReadyClassroomStatus({
            detectedMaxScore: 5,
            isLateSubmission: false,
          }),
        })}
      />,
    );
    expect(screen.queryByTestId('late-banner')).not.toBeInTheDocument();
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('5');

    // Late student -> amber banner, auto -1 -> score 4, comment preview stays empty
    rerender(
      <GradeTab
        {...makeProps({
          bank,
          classroomStatus: makeReadyClassroomStatus({
            detectedMaxScore: 5,
            isLateSubmission: true,
            studentKey: 'stu-late',
          }),
        })}
      />,
    );

    const banner = screen.getByTestId('late-banner');
    expect(banner).toHaveTextContent(/ส่งช้า/);
    expect(banner).toHaveTextContent(/-1/);
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('4');
    expect((screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement).value).toBe('');

    // Selecting a -2 comment stacks cleanly: 5 - 2 - 1 = 2
    await user.click(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ }));
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('2');
    expect((screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement).value).toBe(
      'ยังไม่ใช้ for',
    );

    // 1-click exempt restores +1 -> score 3
    await user.click(screen.getByRole('button', { name: 'ยกเว้นส่งช้า' }));
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('3');
    expect(screen.getByRole('button', { name: /หัก -1 กลับ/ })).toBeInTheDocument();

    // Next late student (resetSignal increments) -> exemption resets -> auto -1 active again (score 4)
    rerender(
      <GradeTab
        {...makeProps({
          bank,
          resetSignal: 1,
          classroomStatus: makeReadyClassroomStatus({
            detectedMaxScore: 5,
            isLateSubmission: true,
            studentKey: 'stu-late-2',
          }),
        })}
      />,
    );
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('4');
    expect(screen.getByRole('button', { name: 'ยกเว้นส่งช้า' })).toBeInTheDocument();
  });

  it('warns without auto-deducting when autoLatePenaltyEnabled is false and allows 1-click manual late deduction', async () => {
    const user = userEvent.setup();
    const base = createSeedGradingBank();
    const bank: GradingBankData = {
      ...base,
      preferences: {
        ...base.preferences,
        autoLatePenaltyEnabled: false,
        latePenaltyPoints: 2,
      },
    };

    render(
      <GradeTab
        {...makeProps({
          bank,
          classroomStatus: makeReadyClassroomStatus({
            detectedMaxScore: 10,
            isLateSubmission: true,
          }),
        })}
      />,
    );

    expect(screen.getByTestId('late-banner')).toBeInTheDocument();
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('10');

    await user.click(screen.getByRole('button', { name: /หัก -2/ }));
    expect((screen.getByLabelText('คะแนน') as HTMLInputElement).value).toBe('8');
    expect((screen.getByLabelText('ข้อความคอมเมนต์ที่จะกรอก') as HTMLTextAreaElement).value).toBe('');
  });

  it('supports mcp provider without API key, passes AbortSignal, and aborts in-flight evaluation on ล้างค่า', async () => {
    const user = userEvent.setup();
    let capturedSignal: AbortSignal | undefined;
    let resolveEval!: (value: AiEvaluationResult) => void;
    const onEvaluateAi = vi.fn(
      (args: { signal?: AbortSignal }) =>
        new Promise<AiEvaluationResult>((resolve) => {
          capturedSignal = args.signal;
          resolveEval = resolve;
        }),
    );

    const mcpConfig: AiConfig = {
      ...createDefaultAiConfig(),
      provider: 'mcp',
      geminiApiKey: '',
      localModel: '',
    };

    render(
      <GradeTab
        {...makeProps({
          aiConfig: mcpConfig,
          onEvaluateAi,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    expect(screen.queryByRole('button', { name: 'ไปตั้งค่า AI' })).not.toBeInTheDocument();

    const fileInput = screen.getByTestId('ai-file-input') as HTMLInputElement;
    await user.upload(fileInput, new File(['print(1)'], 'midterm.py', { type: 'text/x-python' }));
    await screen.findByText('midterm.py');

    const sendBtn = screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' });
    expect(sendBtn).toBeEnabled();
    await user.click(sendBtn);

    expect(onEvaluateAi).toHaveBeenCalledTimes(1);
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);
    expect(screen.getByRole('button', { name: /รอผลจาก Antigravity/ })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'ล้างค่า' }));
    expect(capturedSignal?.aborted).toBe(true);

    // Late resolution from aborted job must be ignored
    await act(async () => {
      resolveEval({ selectedCommentIds: ['cmt-assign-no-for'], summary: 'stale' });
      await Promise.resolve();
    });
    expect(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ })).not.toBeChecked();
  });

  it('auto-fetches Classroom files in 1 click when attachments are empty on Classroom, and guards against student switch mid-fetch', async () => {
    const user = userEvent.setup();
    const fetchedAttachments = [
      {
        id: 'att-drive-1',
        name: 'code.png',
        kind: 'image' as const,
        mimeType: 'image/png',
        sizeBytes: 120,
        base64Data: 'AAAA',
      },
      {
        id: 'att-drive-2',
        name: 'output.png',
        kind: 'image' as const,
        mimeType: 'image/png',
        sizeBytes: 140,
        base64Data: 'BBBB',
      },
    ];
    const onFetchClassroomFiles = vi
      .fn<() => Promise<FetchClassroomFilesResult>>()
      .mockResolvedValue({ ok: true, source: 'drive', attachments: fetchedAttachments });
    const onEvaluateAi = vi.fn().mockResolvedValue({
      selectedCommentIds: ['cmt-assign-no-for'],
      summary: 'ตรวจครบ 2 ภาพแล้ว',
    });

    const mcpConfig: AiConfig = {
      ...createDefaultAiConfig(),
      provider: 'mcp',
    };

    const { rerender } = render(
      <GradeTab
        {...makeProps({
          aiConfig: mcpConfig,
          onFetchClassroomFiles,
          onEvaluateAi,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    const sendBtn = screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' });
    expect(sendBtn).toBeEnabled();

    await user.click(sendBtn);

    await waitFor(() => {
      expect(onFetchClassroomFiles).toHaveBeenCalledTimes(1);
      expect(onEvaluateAi).toHaveBeenCalledTimes(1);
    });
    expect(onEvaluateAi.mock.calls[0][0].attachments).toEqual(fetchedAttachments);
    expect(screen.getByText('code.png')).toBeInTheDocument();
    expect(screen.getByText('output.png')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /ยังไม่ใช้ for/ })).toBeChecked();

    // Off-Classroom with empty attachments keeps button disabled
    rerender(
      <GradeTab
        {...makeProps({
          aiConfig: mcpConfig,
          resetSignal: 1,
          classroomStatus: makeReadyClassroomStatus({ onClassroom: false }),
          onFetchClassroomFiles,
          onEvaluateAi,
        })}
      />,
    );
    expect(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' })).toBeDisabled();

    // Switching student mid-fetch discards stale files and does NOT call onEvaluateAi
    let resolveSlowFetch!: (res: FetchClassroomFilesResult) => void;
    const slowFetch = vi.fn(
      () =>
        new Promise<FetchClassroomFilesResult>((resolve) => {
          resolveSlowFetch = resolve;
        }),
    );
    const evalSpy2 = vi.fn();

    rerender(
      <GradeTab
        {...makeProps({
          aiConfig: mcpConfig,
          resetSignal: 2,
          classroomStatus: makeReadyClassroomStatus({ onClassroom: true, studentKey: 'stu-slow' }),
          onFetchClassroomFiles: slowFetch,
          onEvaluateAi: evalSpy2,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' }));
    expect(screen.getByRole('button', { name: /กำลังดึงไฟล์จาก Classroom/ })).toBeDisabled();

    rerender(
      <GradeTab
        {...makeProps({
          aiConfig: mcpConfig,
          resetSignal: 3,
          classroomStatus: makeReadyClassroomStatus({ onClassroom: true, studentKey: 'stu-next' }),
          onFetchClassroomFiles: slowFetch,
          onEvaluateAi: evalSpy2,
        })}
      />,
    );

    await act(async () => {
      resolveSlowFetch({ ok: true, source: 'drive', attachments: fetchedAttachments });
      await Promise.resolve();
    });

    expect(evalSpy2).not.toHaveBeenCalled();
    expect(screen.queryByText('code.png')).not.toBeInTheDocument();
  });

  it('runs continuous auto-grade loop from a single click on ส่งให้ Antigravity ประเมิน when autoNextStudent is enabled, and stops on หยุดตรวจต่อเนื่อง', async () => {
    const user = userEvent.setup();
    const baseBank = createSeedGradingBank();
    const mcpConfig: AiConfig = { ...createDefaultAiConfig(), provider: 'mcp' };

    // 1. Guard: autoNextStudent=true with fillCommentEnabled=true and autoPostComment=false warns without starting
    const onFetch = vi.fn<() => Promise<FetchClassroomFilesResult>>();
    const { rerender } = render(
      <GradeTab
        {...makeProps({
          bank: {
            ...baseBank,
            preferences: { ...baseBank.preferences, autoNextStudent: true },
          },
          aiConfig: mcpConfig,
          onFetchClassroomFiles: onFetch,
          autoLoopSettleMs: 10,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    expect(screen.queryByRole('button', { name: /ตรวจต่อเนื่อง/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' }));
    expect(screen.getByTestId('action-notice')).toHaveTextContent(/กรอกคอมเมนต์|โพสต์ทันที/);
    expect(onFetch).not.toHaveBeenCalled();

    // 2. Exam mode (fillCommentEnabled: false, autoNextStudent: true) -> 1 click grades S1 -> Auto Done + Next -> S2 -> stops at last student
    const examBank: GradingBankData = {
      ...baseBank,
      preferences: {
        ...baseBank.preferences,
        fillCommentEnabled: false,
        autoNextStudent: true,
      },
    };

    const fetchMulti = vi
      .fn<() => Promise<FetchClassroomFilesResult>>()
      .mockResolvedValueOnce({
        ok: true,
        source: 'drive',
        attachments: [
          { id: 's1-a', name: 'p1.png', kind: 'image', mimeType: 'image/png', sizeBytes: 10, base64Data: 'AA==' },
          { id: 's1-b', name: 'p2.png', kind: 'image', mimeType: 'image/png', sizeBytes: 10, base64Data: 'BB==' },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        source: 'drive',
        attachments: [
          { id: 's2-a', name: 's2.png', kind: 'image', mimeType: 'image/png', sizeBytes: 10, base64Data: 'CC==' },
        ],
      });

    const evalMock = vi
      .fn()
      .mockResolvedValueOnce({ selectedCommentIds: ['cmt-assign-no-for'], summary: 'S1' })
      .mockResolvedValueOnce({ selectedCommentIds: [], summary: 'S2' });

    const applyMock = vi
      .fn()
      .mockResolvedValueOnce({
        result: {
          gradeFilled: true,
          commentFilled: false,
          movedToNextStudent: true,
          gradeSkipped: false,
          commentSkipped: true,
          detectedMaxScore: 10,
        },
        copiedToClipboard: false,
        notice: 'กรอกคะแนนแล้ว • ไปคนถัดไป',
        tone: 'success' as const,
      })
      .mockResolvedValueOnce({
        result: {
          gradeFilled: true,
          commentFilled: false,
          movedToNextStudent: false,
          gradeSkipped: false,
          commentSkipped: true,
          detectedMaxScore: 10,
        },
        copiedToClipboard: false,
        notice: 'กรอกคะแนนแล้ว (ไม่พบคนถัดไป)',
        tone: 'success' as const,
      });

    const examProps = makeProps({
      bank: examBank,
      aiConfig: mcpConfig,
      classroomStatus: makeReadyClassroomStatus({ studentKey: 'stu-1' }),
      onFetchClassroomFiles: fetchMulti,
      onEvaluateAi: evalMock,
      onApplyToClassroom: applyMock,
      autoLoopSettleMs: 10,
    });

    rerender(<GradeTab {...examProps} />);
    await user.click(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' }));

    await waitFor(() => {
      expect(applyMock).toHaveBeenCalledTimes(1);
    });
    expect(applyMock).toHaveBeenNthCalledWith(1, {
      score: 8,
      commentText: '',
      commentFillMode: 'append',
      autoPostComment: false,
      autoNextStudent: true,
    });

    // Simulate Classroom advancing to Student 2
    rerender(
      <GradeTab
        {...examProps}
        resetSignal={1}
        classroomStatus={makeReadyClassroomStatus({ studentKey: 'stu-2' })}
      />,
    );

    await waitFor(() => {
      expect(applyMock).toHaveBeenCalledTimes(2);
    });
    expect(applyMock).toHaveBeenNthCalledWith(2, {
      score: 10,
      commentText: '',
      commentFillMode: 'append',
      autoPostComment: false,
      autoNextStudent: true,
    });
    expect(screen.getByTestId('action-notice')).toHaveTextContent('ตรวจต่อเนื่องครบทุกคนแล้ว');
    expect(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' })).toBeEnabled();

    // 3. Clicking หยุดตรวจต่อเนื่อง mid-fetch invalidates the epoch so late fetch never triggers onEvaluateAi
    let resolveLateFetch!: (res: FetchClassroomFilesResult) => void;
    const slowFetch = vi.fn(
      () =>
        new Promise<FetchClassroomFilesResult>((resolve) => {
          resolveLateFetch = resolve;
        }),
    );
    const evalAfterStop = vi.fn();
    rerender(
      <GradeTab
        {...examProps}
        resetSignal={2}
        classroomStatus={makeReadyClassroomStatus({ studentKey: 'stu-3' })}
        onFetchClassroomFiles={slowFetch}
        onEvaluateAi={evalAfterStop}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' }));
    await user.click(screen.getByRole('button', { name: 'หยุดตรวจต่อเนื่อง' }));

    await act(async () => {
      resolveLateFetch({
        ok: true,
        source: 'drive',
        attachments: [
          { id: 'late-1', name: 'late.png', kind: 'image', mimeType: 'image/png', sizeBytes: 10, base64Data: 'AA==' },
        ],
      });
      await Promise.resolve();
    });

    expect(evalAfterStop).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' })).toBeEnabled();
  });

  it('ignores spurious resetSignal while auto-loop is evaluating so the loop is not aborted', async () => {
    const user = userEvent.setup();
    const baseBank = createSeedGradingBank();
    const examBank: GradingBankData = {
      ...baseBank,
      preferences: {
        ...baseBank.preferences,
        fillCommentEnabled: false,
        autoNextStudent: true,
        aiPanelExpanded: true,
      },
    };
    const mcpConfig: AiConfig = {
      ...createDefaultAiConfig(),
      provider: 'mcp',
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true as const,
      source: 'drive' as const,
      attachments: [
        { id: 'f1', name: 'code.png', kind: 'image' as const, mimeType: 'image/png', sizeBytes: 10, base64Data: 'AA==' },
      ],
    });
    let resolveEval!: (res: AiEvaluationResult) => void;
    let capturedSignal: AbortSignal | undefined;
    const evalMock = vi.fn(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise<AiEvaluationResult>((resolve) => {
          capturedSignal = signal;
          resolveEval = resolve;
        }),
    );
    const applyMock = vi.fn().mockResolvedValue({
      result: {
        gradeFilled: true,
        commentFilled: false,
        movedToNextStudent: false,
        gradeSkipped: false,
        commentSkipped: true,
        detectedMaxScore: 10,
      },
      copiedToClipboard: false,
      notice: 'กรอกคะแนนแล้ว',
      tone: 'success' as const,
    });

    const props = makeProps({
      bank: examBank,
      aiConfig: mcpConfig,
      classroomStatus: makeReadyClassroomStatus({ studentKey: 'stu-1' }),
      onFetchClassroomFiles: fetchMock,
      onEvaluateAi: evalMock,
      onApplyToClassroom: applyMock,
      autoLoopSettleMs: 10,
    });

    const { rerender } = render(<GradeTab {...props} />);
    await user.click(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' }));
    await waitFor(() => expect(evalMock).toHaveBeenCalledTimes(1));

    // Spurious resetSignal mid-evaluation must NOT abort eval or stop auto-loop.
    rerender(<GradeTab {...props} resetSignal={1} />);
    expect(capturedSignal?.aborted).toBe(false);

    await act(async () => {
      resolveEval({ selectedCommentIds: [], summary: 'ดีมาก' });
      await Promise.resolve();
    });

    await waitFor(() => expect(applyMock).toHaveBeenCalledTimes(1));
  });

  it('records grading log on manual Done, single-student AI eval, and auto-loop, and toggles HistoryDrawer without losing draft inputs', async () => {
    const user = userEvent.setup();
    const onRecordGradingLog = vi.fn();
    const onClearGradingLogGroup = vi.fn();
    const onNavigateClassroomUrl = vi.fn().mockResolvedValue(true);

    const status = makeReadyClassroomStatus({
      studentKey: 'stu-log-1',
      studentName: 'Atipat Aissara',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-log-1',
      courseTitle: 'ม.4/3 คอมพิวเตอร์',
      assignmentTitle: 'สอบกลางภาค',
      isLateSubmission: true,
    });

    const existingLogs = [
      {
        id: 'ม.4/3 คอมพิวเตอร์::สอบกลางภาค::stu-prev',
        groupKey: 'ม.4/3 คอมพิวเตอร์::สอบกลางภาค',
        courseLabel: 'ม.4/3 คอมพิวเตอร์',
        assignmentLabel: 'สอบกลางภาค',
        studentKey: 'stu-prev',
        studentName: 'Prev Student',
        studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-prev',
        score: 2,
        maxScore: 10,
        deductions: ['ไม่ส่งภาพโค้ด (-5)'],
        source: 'manual' as const,
        fillOk: true,
        isLate: false,
        needsReview: true,
        reviewReasons: ['คะแนนต่ำกว่าครึ่ง'],
        updatedAt: 1700000000000,
      },
    ];

    const onEvaluateAi = vi.fn().mockResolvedValue({
      selectedCommentIds: ['cmt-assign-no-for'],
      summary: 'ยังไม่ใช้ลูป for ในข้อ 2',
    });

    const props = makeProps({
      classroomStatus: status,
      onEvaluateAi,
      gradingLogs: existingLogs,
      onRecordGradingLog,
      onClearGradingLogGroup,
      onNavigateClassroomUrl,
    });

    render(<GradeTab {...props} />);

    // Trigger pill in status row shows count + flagged count
    const trigger = screen.getByRole('button', { name: 'ประวัติ (1 · เช็ก 1)' });
    expect(trigger).toBeInTheDocument();

    // Type an unsaved extraNote, open drawer, press Escape -> extraNote preserved
    const noteInput = screen.getByLabelText('หมายเหตุเพิ่มเติม (เฉพาะคนนี้)') as HTMLInputElement;
    await user.type(noteInput, 'ตรวจซ้ำแล้ว');
    await user.click(trigger);
    expect(screen.getByRole('dialog', { name: 'ประวัติการตรวจ' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(noteInput.value).toBe('ตรวจซ้ำแล้ว');

    // Single-student AI evaluation records source: 'ai' with summary
    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    const fileInput = screen.getByTestId('ai-file-input') as HTMLInputElement;
    await user.upload(fileInput, new File(['print(1)'], 'main.py', { type: 'text/x-python' }));
    await user.click(screen.getByRole('button', { name: 'ให้ AI ประเมิน' }));
    await waitFor(() => expect(onRecordGradingLog).toHaveBeenCalledTimes(1));
    expect(onRecordGradingLog.mock.calls[0][0]).toMatchObject({
      studentName: 'Atipat Aissara',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-log-1',
      source: 'ai',
      aiSummary: 'ยังไม่ใช้ลูป for ในข้อ 2',
      fillOk: true,
    });

    // Clicking Done records source: 'manual' retaining aiSummary & exact score/late deduction
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(onRecordGradingLog).toHaveBeenCalledTimes(2));
    expect(onRecordGradingLog.mock.calls[1][0]).toMatchObject({
      studentName: 'Atipat Aissara',
      source: 'manual',
      aiSummary: 'ยังไม่ใช้ลูป for ในข้อ 2',
      fillOk: true,
      isLate: true,
    });
  });

  it('snapshots started student and manualScoreOverride during single-student AI eval, and logs source: auto-loop on continuous grading', async () => {
    const user = userEvent.setup();
    const onRecordGradingLog = vi.fn();
    let resolveSlowAi!: (res: { selectedCommentIds: string[]; summary: string }) => void;
    const slowAi = vi.fn(
      () =>
        new Promise<{ selectedCommentIds: string[]; summary: string }>((resolve) => {
          resolveSlowAi = resolve;
        }),
    );

    const statusA = makeReadyClassroomStatus({
      studentKey: 'stu-A',
      studentName: 'Student Alpha',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-A',
      courseTitle: 'ม.4/3',
      assignmentTitle: 'สอบกลางภาค',
    });
    const statusB = makeReadyClassroomStatus({
      studentKey: 'stu-B',
      studentName: 'Student Beta',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-B',
      courseTitle: 'ม.4/3',
      assignmentTitle: 'สอบกลางภาค',
    });

    const baseProps = makeProps({
      classroomStatus: statusA,
      onEvaluateAi: slowAi,
      onRecordGradingLog,
    });
    const { rerender, unmount } = render(<GradeTab {...baseProps} />);

    // Set manual score override (7) before running single-student AI eval
    const scoreInput = screen.getByLabelText('คะแนน') as HTMLInputElement;
    await user.clear(scoreInput);
    await user.type(scoreInput, '7');

    await user.click(screen.getByRole('button', { name: /AI ช่วยประเมิน/ }));
    await user.upload(
      screen.getByTestId('ai-file-input') as HTMLInputElement,
      new File(['print(1)'], 'a.py', { type: 'text/x-python' }),
    );
    await user.click(screen.getByRole('button', { name: 'ให้ AI ประเมิน' }));
    await waitFor(() => expect(slowAi).toHaveBeenCalledTimes(1));

    // Classroom switches to Student Beta while autoResetOnStudentChange is off (resetSignal unchanged)
    rerender(<GradeTab {...baseProps} classroomStatus={statusB} />);
    await act(async () => {
      resolveSlowAi({ selectedCommentIds: [], summary: 'สรุปของ Alpha' });
      await Promise.resolve();
    });

    await waitFor(() => expect(onRecordGradingLog).toHaveBeenCalledTimes(1));
    expect(onRecordGradingLog.mock.calls[0][0]).toMatchObject({
      studentName: 'Student Alpha',
      studentKey: 'stu-A',
      score: 7,
      source: 'ai',
      aiSummary: 'สรุปของ Alpha',
    });
    unmount();

    // Auto-loop logs source: 'auto-loop' after apply resolves
    const loopLogSpy = vi.fn();
    const seed = createSeedGradingBank();
    const examBank: GradingBankData = {
      ...seed,
      preferences: {
        ...seed.preferences,
        aiPanelExpanded: true,
        fillCommentEnabled: false,
        autoNextStudent: true,
      },
    };
    const mcpConfig: AiConfig = { ...createDefaultAiConfig(), provider: 'mcp' };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true as const,
      source: 'drive' as const,
      attachments: [
        {
          id: 'att-loop',
          name: 'code.png',
          kind: 'image' as const,
          mimeType: 'image/png',
          sizeBytes: 64,
          base64Data: 'AAAA',
        },
      ],
    });
    const evalLoopMock = vi.fn().mockResolvedValue({
      selectedCommentIds: [],
      summary: 'ครบทุกข้อ 10/10',
    });
    const applyLoopMock = vi.fn().mockResolvedValue({
      result: {
        gradeFilled: true,
        commentFilled: false,
        movedToNextStudent: false,
        gradeSkipped: false,
        commentSkipped: true,
        detectedMaxScore: 10,
      },
      copiedToClipboard: false,
      notice: 'กรอกคะแนนแล้ว',
      tone: 'success' as const,
    });

    render(
      <GradeTab
        {...makeProps({
          bank: examBank,
          aiConfig: mcpConfig,
          classroomStatus: statusA,
          onFetchClassroomFiles: fetchMock,
          onEvaluateAi: evalLoopMock,
          onApplyToClassroom: applyLoopMock,
          onRecordGradingLog: loopLogSpy,
          autoLoopSettleMs: 10,
        })}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' }));
    await waitFor(() => expect(loopLogSpy).toHaveBeenCalledTimes(1));
    expect(loopLogSpy.mock.calls[0][0]).toMatchObject({
      studentName: 'Student Alpha',
      source: 'auto-loop',
      aiSummary: 'ครบทุกข้อ 10/10',
      fillOk: true,
    });
  });

  it('skips already-graded students immediately in continuous auto-loop without fetching files or calling AI', async () => {
    const user = userEvent.setup();
    const base = createSeedGradingBank();
    const loopBank: GradingBankData = {
      ...base,
      preferences: {
        ...base.preferences,
        aiPanelExpanded: true,
        fillCommentEnabled: false,
        autoNextStudent: true,
        skipGradedInAutoLoop: true,
      },
    };
    const mcpConfig: AiConfig = { ...createDefaultAiConfig(), provider: 'mcp' };

    const statusGraded: ClassroomStatus = {
      onClassroom: true,
      canFillGrade: true,
      canFillComment: true,
      detectedMaxScore: 10,
      existingGrade: 9,
      studentKey: 'stu-graded-1',
      studentName: 'Student Done',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-graded-1',
    };
    const statusUngraded: ClassroomStatus = {
      onClassroom: true,
      canFillGrade: true,
      canFillComment: true,
      detectedMaxScore: 10,
      existingGrade: null,
      studentKey: 'stu-ungraded-2',
      studentName: 'Student Pending',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-ungraded-2',
    };

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true as const,
      source: 'drive' as const,
      attachments: [
        {
          id: 'att-u2',
          name: 'code.py',
          kind: 'text' as const,
          mimeType: 'text/x-python',
          sizeBytes: 12,
          textContent: 'print(1)',
        },
      ],
    });
    const evalMock = vi.fn().mockResolvedValue({
      selectedCommentIds: [],
      summary: 'All good.',
    });
    const logSpy = vi.fn();
    let rerenderFn!: (ui: React.ReactElement) => void;

    const applyMock = vi.fn().mockImplementation(async (payload) => {
      if (payload.skipOnly) {
        rerenderFn(
          <GradeTab
            {...makeProps({
              bank: loopBank,
              aiConfig: mcpConfig,
              classroomStatus: statusUngraded,
              resetSignal: 1,
              onFetchClassroomFiles: fetchMock,
              onEvaluateAi: evalMock,
              onApplyToClassroom: applyMock,
              onRecordGradingLog: logSpy,
              autoLoopSettleMs: 10,
            })}
          />,
        );
        return {
          result: {
            gradeFilled: false,
            commentFilled: false,
            gradeSkipped: true,
            commentSkipped: true,
            movedToNextStudent: true,
            detectedMaxScore: 10,
          },
          copiedToClipboard: false,
          notice: 'มีคะแนนแล้ว • ข้ามไปคนถัดไป',
          tone: 'success' as const,
        };
      }
      return {
        result: {
          gradeFilled: true,
          commentFilled: false,
          gradeSkipped: false,
          commentSkipped: true,
          movedToNextStudent: false,
          detectedMaxScore: 10,
        },
        copiedToClipboard: false,
        notice: 'กรอกคะแนนแล้ว',
        tone: 'success' as const,
      };
    });

    const rendered = render(
      <GradeTab
        {...makeProps({
          bank: loopBank,
          aiConfig: mcpConfig,
          classroomStatus: statusGraded,
          onFetchClassroomFiles: fetchMock,
          onEvaluateAi: evalMock,
          onApplyToClassroom: applyMock,
          onRecordGradingLog: logSpy,
          autoLoopSettleMs: 10,
        })}
      />,
    );
    rerenderFn = rendered.rerender;

    expect(screen.getByTestId('existing-grade-pill')).toHaveTextContent('ตรวจแล้ว 9/10');

    await user.click(screen.getByRole('button', { name: 'ส่งให้ Antigravity ประเมิน' }));
    await waitFor(() => expect(evalMock).toHaveBeenCalledTimes(1));

    // Student 1 skipped via skipOnly without fetch/AI; Student 2 fetched, evaluated, filled, and logged.
    expect(applyMock).toHaveBeenCalledTimes(2);
    expect(applyMock.mock.calls[0][0]).toMatchObject({ skipOnly: true, autoNextStudent: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy.mock.calls[0][0]).toMatchObject({ studentName: 'Student Pending', source: 'auto-loop' });
  });
});
