import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { buildLogGroupKey, createGradingLogEntry } from '../../core/gradingLog';
import { HistoryDrawer } from '../components/HistoryDrawer';

function makeEntries() {
  return [
    createGradingLogEntry({
      courseLabel: 'ม.4/3 คอมพิวเตอร์',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 'stu-1',
      studentName: 'Patcharada',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-1',
      score: 10,
      maxScore: 10,
      deductions: [],
      aiSummary: 'ครบทุกข้อ 1.1-1.7',
      source: 'auto-loop',
      fillOk: true,
      isLate: false,
      updatedAt: new Date(2026, 11, 17, 14, 10).getTime(),
    }),
    createGradingLogEntry({
      courseLabel: 'ม.4/3 คอมพิวเตอร์',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 'stu-2',
      studentName: 'Atipat Aissara',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-2',
      score: 9,
      maxScore: 10,
      deductions: ['1.6 โอที (-1)'],
      aiSummary: 'สูตร OT ลบ 2 ชม.',
      source: 'ai',
      fillOk: true,
      isLate: false,
      updatedAt: new Date(2026, 11, 17, 14, 12).getTime(),
    }),
    createGradingLogEntry({
      courseLabel: 'ม.4/3 คอมพิวเตอร์',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 'stu-3',
      studentName: 'Somchai Test',
      studentUrl: 'https://classroom.google.com/u/0/g/tg/C1/A2/stu-3',
      score: 3,
      maxScore: 10,
      deductions: ['ไม่ส่งภาพโค้ด (-5)', 'ส่งช้า (-2)'],
      aiSummary: 'ไม่มีภาพโค้ดในไฟล์แนบ',
      source: 'manual',
      fillOk: false,
      fillNotice: 'ไม่พบช่องคะแนน',
      isLate: true,
      updatedAt: new Date(2026, 11, 17, 14, 15).getTime(),
    }),
    createGradingLogEntry({
      courseLabel: 'ม.4/5 คอมพิวเตอร์',
      assignmentLabel: 'สอบกลางภาค',
      studentKey: 'stu-9',
      studentName: 'Nida Room5',
      studentUrl: null,
      score: 10,
      maxScore: 10,
      deductions: [],
      source: 'manual',
      fillOk: true,
      isLate: false,
      updatedAt: new Date(2026, 11, 17, 14, 20).getTime(),
    }),
  ];
}

describe('HistoryDrawer', () => {
  it('renders nothing when closed and shows auto-selected room summary, filters, search, expand, jump, export, and 2-step clear when open', async () => {
    const user = userEvent.setup();
    const entries = makeEntries();
    const activeGroupKey = buildLogGroupKey('ม.4/3 คอมพิวเตอร์', 'สอบกลางภาค');
    const onClose = vi.fn();
    const onOpenStudentUrl = vi.fn().mockResolvedValue(true);
    const onCopyText = vi.fn().mockResolvedValue(true);
    const onDownloadFile = vi.fn();
    const onClearGroup = vi.fn();

    const { rerender } = render(
      <HistoryDrawer
        open={false}
        entries={entries}
        activeGroupKey={activeGroupKey}
        onClose={onClose}
        onOpenStudentUrl={onOpenStudentUrl}
        onCopyText={onCopyText}
        onDownloadFile={onDownloadFile}
        onClearGroup={onClearGroup}
      />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    rerender(
      <HistoryDrawer
        open={true}
        entries={entries}
        activeGroupKey={activeGroupKey}
        onClose={onClose}
        onOpenStudentUrl={onOpenStudentUrl}
        onCopyText={onCopyText}
        onDownloadFile={onDownloadFile}
        onClearGroup={onClearGroup}
      />,
    );

    const dialog = screen.getByRole('dialog', { name: 'ประวัติการตรวจ' });
    expect(dialog).toBeInTheDocument();
    expect(document.body.style.overflow).toBe('hidden');
    expect(screen.getByTestId('history-summary')).toHaveTextContent('ทั้งหมด 3 · เต็ม 1 · หัก 1 · เช็ก 1');
    expect(screen.getByText('Patcharada')).toBeInTheDocument();
    expect(screen.getByText('Atipat Aissara')).toBeInTheDocument();
    expect(screen.getByText('Somchai Test')).toBeInTheDocument();
    expect(screen.queryByText('Nida Room5')).not.toBeInTheDocument();

    // Filter: ต้องเช็ก
    await user.click(screen.getByRole('button', { name: /ต้องเช็ก/ }));
    expect(screen.getByText('Somchai Test')).toBeInTheDocument();
    expect(screen.queryByText('Atipat Aissara')).not.toBeInTheDocument();

    // Filter: หักคะแนน
    await user.click(screen.getByRole('button', { name: /หักคะแนน/ }));
    expect(screen.getByText('Atipat Aissara')).toBeInTheDocument();
    expect(screen.queryByText('Patcharada')).not.toBeInTheDocument();

    // Back to all + search
    await user.click(screen.getByRole('button', { name: /ทั้งหมด/ }));
    const search = screen.getByLabelText('ค้นหาชื่อนักเรียน');
    await user.type(search, 'atipat');
    expect(screen.getByText('Atipat Aissara')).toBeInTheDocument();
    expect(screen.queryByText('Patcharada')).not.toBeInTheDocument();
    await user.clear(search);

    // Expand row to inspect AI summary, deductions, & review reasons
    await user.click(screen.getByRole('button', { name: /Somchai Test/ }));
    expect(screen.getByText(/ไม่มีภาพโค้ดในไฟล์แนบ/)).toBeInTheDocument();
    expect(screen.getByText(/รายการหัก: ไม่ส่งภาพโค้ด \(-5\), ส่งช้า \(-2\)/)).toBeInTheDocument();
    expect(screen.getByText(/กรอก\/โพสต์ไม่สำเร็จ/)).toBeInTheDocument();

    // Jump to student page
    const openBtns = screen.getAllByRole('button', { name: 'เปิด' });
    await user.click(openBtns[0]);
    expect(onOpenStudentUrl).toHaveBeenCalledWith(
      'https://classroom.google.com/u/0/g/tg/C1/A2/stu-3',
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    // Copy TSV + Export CSV
    await user.click(screen.getByRole('button', { name: 'คัดลอกลง Sheets' }));
    expect(onCopyText).toHaveBeenCalledTimes(1);
    expect(onCopyText.mock.calls[0][0]).toContain('ชื่อนักเรียน\tคะแนน\tเต็ม');
    expect(onCopyText.mock.calls[0][0]).toContain('Atipat Aissara');

    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(onDownloadFile).toHaveBeenCalledTimes(1);
    expect(onDownloadFile.mock.calls[0][0]).toMatch(/\.csv$/);
    expect(onDownloadFile.mock.calls[0][1].startsWith('\uFEFF')).toBe(true);

    // 2-step clear group
    await user.click(screen.getByRole('button', { name: 'ล้างห้องนี้' }));
    expect(onClearGroup).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'ยืนยันล้าง' }));
    expect(onClearGroup).toHaveBeenCalledWith(activeGroupKey);

    // Escape closes drawer
    onClose.mockClear();
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);

    // Closing drawer restores document.body.style.overflow
    rerender(
      <HistoryDrawer
        open={false}
        entries={entries}
        activeGroupKey={activeGroupKey}
        onClose={onClose}
        onOpenStudentUrl={onOpenStudentUrl}
        onCopyText={onCopyText}
        onDownloadFile={onDownloadFile}
        onClearGroup={onClearGroup}
      />,
    );
    expect(document.body.style.overflow).toBe('');
  });
});
