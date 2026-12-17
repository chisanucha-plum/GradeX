import { useEffect, useMemo, useState } from 'react';
import {
  buildLogCsvFilename,
  formatLogsAsCsv,
  formatLogsAsTsv,
  summarizeGradingLogs,
} from '../../core/gradingLog';
import type { GradingLogEntry, GradingLogSource } from '../../core/types';
import { CloseIcon } from './uiHelpers';

type HistoryFilter = 'all' | 'review' | 'deducted';

export interface HistoryDrawerProps {
  open: boolean;
  entries: GradingLogEntry[];
  activeGroupKey: string | null;
  onClose: () => void;
  onOpenStudentUrl: (url: string) => Promise<boolean> | boolean;
  onCopyText: (text: string) => Promise<boolean> | boolean;
  onDownloadFile?: (filename: string, content: string, mimeType: string) => void;
  onClearGroup: (groupKey: string) => Promise<void> | void;
}

function triggerBrowserFileDownload(filename: string, content: string, mimeType: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}

function formatSourceLabel(source: GradingLogSource): string {
  if (source === 'auto-loop') return 'ตรวจต่อเนื่อง';
  if (source === 'ai') return 'AI';
  return 'ตรวจเอง';
}

function formatShortTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${min}`;
}

function scoreBadgeTone(entry: GradingLogEntry): 'review' | 'full' | 'deduct' {
  if (entry.needsReview) return 'review';
  if (entry.score !== null && entry.score >= entry.maxScore) return 'full';
  return 'deduct';
}

export function HistoryDrawer({
  open,
  entries,
  activeGroupKey,
  onClose,
  onOpenStudentUrl,
  onCopyText,
  onDownloadFile,
  onClearGroup,
}: HistoryDrawerProps) {
  const groups = useMemo(() => {
    const map = new Map<
      string,
      { groupKey: string; courseLabel: string; assignmentLabel: string; latestAt: number; count: number }
    >();
    for (const entry of entries) {
      const existing = map.get(entry.groupKey);
      if (existing) {
        existing.count += 1;
        if (entry.updatedAt > existing.latestAt) {
          existing.latestAt = entry.updatedAt;
        }
      } else {
        map.set(entry.groupKey, {
          groupKey: entry.groupKey,
          courseLabel: entry.courseLabel,
          assignmentLabel: entry.assignmentLabel,
          latestAt: entry.updatedAt,
          count: 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.latestAt - a.latestAt);
  }, [entries]);

  const [selectedGroupKey, setSelectedGroupKey] = useState<string>('');
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: 'success' | 'error' } | null>(null);

  useEffect(() => {
    if (!open) return;
    setFilter('all');
    setSearchQuery('');
    setExpandedId(null);
    setConfirmClearOpen(false);
    setNotice(null);
    if (activeGroupKey && groups.some((g) => g.groupKey === activeGroupKey)) {
      setSelectedGroupKey(activeGroupKey);
    } else if (groups.length > 0) {
      setSelectedGroupKey(groups[0].groupKey);
    } else {
      setSelectedGroupKey('');
    }
  }, [open, activeGroupKey]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const effectiveGroupKey = useMemo(() => {
    if (selectedGroupKey && groups.some((g) => g.groupKey === selectedGroupKey)) {
      return selectedGroupKey;
    }
    if (activeGroupKey && groups.some((g) => g.groupKey === activeGroupKey)) {
      return activeGroupKey;
    }
    return groups[0]?.groupKey ?? '';
  }, [selectedGroupKey, activeGroupKey, groups]);

  const currentGroup = useMemo(
    () => groups.find((g) => g.groupKey === effectiveGroupKey) ?? null,
    [groups, effectiveGroupKey],
  );

  const groupEntries = useMemo(
    () =>
      entries
        .filter((e) => e.groupKey === effectiveGroupKey)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [entries, effectiveGroupKey],
  );

  const summary = useMemo(() => summarizeGradingLogs(groupEntries), [groupEntries]);

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return groupEntries.filter((entry) => {
      if (filter === 'review' && !entry.needsReview) return false;
      if (
        filter === 'deducted' &&
        (entry.needsReview || entry.score === null || entry.score >= entry.maxScore)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        entry.studentName.toLowerCase().includes(q) ||
        entry.deductions.some((d) => d.toLowerCase().includes(q)) ||
        (entry.aiSummary ?? '').toLowerCase().includes(q)
      );
    });
  }, [groupEntries, filter, searchQuery]);

  if (!open) {
    return null;
  }

  const handleCopyTsv = async () => {
    if (groupEntries.length === 0) return;
    try {
      const ok = await onCopyText(formatLogsAsTsv(groupEntries));
      setNotice(
        ok
          ? { text: 'คัดลอกตารางแล้ว วางลง Sheets/Excel ได้เลย', tone: 'success' }
          : { text: 'คัดลอกไม่สำเร็จ', tone: 'error' },
      );
    } catch {
      setNotice({ text: 'คัดลอกไม่สำเร็จ', tone: 'error' });
    }
  };

  const handleExportCsv = () => {
    if (groupEntries.length === 0 || !currentGroup) return;
    const filename = buildLogCsvFilename(currentGroup.courseLabel, currentGroup.assignmentLabel);
    const csv = formatLogsAsCsv(groupEntries);
    (onDownloadFile ?? triggerBrowserFileDownload)(filename, csv, 'text/csv;charset=utf-8');
    setNotice({ text: `ส่งออก ${filename} แล้ว`, tone: 'success' });
  };

  const handleOpenStudent = async (url: string) => {
    const ok = await onOpenStudentUrl(url);
    if (ok) {
      onClose();
    } else {
      setNotice({ text: 'เปิดหน้า Classroom ไม่ได้', tone: 'error' });
    }
  };

  const handleConfirmClear = async () => {
    if (!effectiveGroupKey) return;
    await onClearGroup(effectiveGroupKey);
    setConfirmClearOpen(false);
    setNotice({ text: 'ล้างประวัติห้องนี้แล้ว', tone: 'success' });
  };

  return (
    <div
      className="history-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="ประวัติการตรวจ"
    >
      <div className="history-drawer-header">
        <div className="history-drawer-title-row">
          <h2 className="manage-section-title">ประวัติการตรวจ</h2>
          <button
            type="button"
            className="btn btn-ghost btn-sm history-close-btn"
            aria-label="ปิดประวัติการตรวจ"
            onClick={onClose}
          >
            <CloseIcon />
            <span>ปิด</span>
          </button>
        </div>

        {groups.length > 0 ? (
          <select
            aria-label="เลือกห้องและใบงาน"
            className="select"
            value={effectiveGroupKey}
            onChange={(e) => {
              setSelectedGroupKey(e.target.value);
              setExpandedId(null);
              setConfirmClearOpen(false);
            }}
          >
            {groups.map((g) => (
              <option key={g.groupKey} value={g.groupKey}>
                {`${g.courseLabel} · ${g.assignmentLabel} (${g.count})`}
              </option>
            ))}
          </select>
        ) : null}

        <div className="history-summary tabular-num" data-testid="history-summary">
          {`ทั้งหมด ${summary.total} · เต็ม ${summary.full} · หัก ${summary.deducted} · เช็ก ${summary.needsReview}`}
        </div>

        <div className="history-filter-row" role="group" aria-label="กรองรายการตรวจ">
          <button
            type="button"
            className={`preset-chip${filter === 'all' ? ' preset-chip--active' : ''}`}
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            {`ทั้งหมด (${summary.total})`}
          </button>
          <button
            type="button"
            className={`preset-chip${filter === 'review' ? ' preset-chip--active' : ''}`}
            aria-pressed={filter === 'review'}
            onClick={() => setFilter('review')}
          >
            {`ต้องเช็ก (${summary.needsReview})`}
          </button>
          <button
            type="button"
            className={`preset-chip${filter === 'deducted' ? ' preset-chip--active' : ''}`}
            aria-pressed={filter === 'deducted'}
            onClick={() => setFilter('deducted')}
          >
            {`หักคะแนน (${summary.deducted})`}
          </button>
        </div>

        <input
          type="search"
          className="input"
          aria-label="ค้นหาชื่อนักเรียน"
          placeholder="ค้นหาชื่อนักเรียนหรือข้อหัก..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
      </div>

      <div className="history-drawer-list">
        {filteredEntries.length === 0 ? (
          <p className="empty-hint">
            {entries.length === 0
              ? 'ยังไม่มีประวัติการตรวจ กด Done หรือให้ AI ตรวจเพื่อเริ่มบันทึก'
              : 'ไม่พบรายการที่ตรงกับตัวกรอง'}
          </p>
        ) : (
          filteredEntries.map((entry) => {
            const isExpanded = expandedId === entry.id;
            const tone = scoreBadgeTone(entry);
            const subtitle =
              entry.reviewReasons.length > 0 && !entry.fillOk
                ? entry.fillNotice ?? entry.reviewReasons.join(', ')
                : entry.deductions.length > 0
                  ? entry.deductions.join(', ')
                  : entry.needsReview
                    ? entry.reviewReasons.join(', ')
                    : 'ครบถ้วน';

            return (
              <div key={entry.id} className="history-row">
                <div className="history-row-top">
                  <button
                    type="button"
                    className="history-row-toggle"
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                  >
                    <span className="history-row-main">
                      <span className="history-student-name">{entry.studentName}</span>
                      <span className="history-row-sub">{subtitle}</span>
                    </span>
                    <span className={`history-score-pill history-score-pill--${tone} tabular-num`}>
                      {entry.score === null ? `- / ${entry.maxScore}` : `${entry.score}/${entry.maxScore}`}
                    </span>
                  </button>
                  {entry.studentUrl ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm history-open-btn"
                      onClick={() => void handleOpenStudent(entry.studentUrl!)}
                    >
                      เปิด
                    </button>
                  ) : null}
                </div>

                {isExpanded ? (
                  <div className="history-row-details">
                    {entry.reviewReasons.length > 0 ? (
                      <div className="history-detail-alert">
                        {`ต้องเช็ก: ${entry.reviewReasons.join(', ')}`}
                      </div>
                    ) : null}
                    {entry.fillNotice && !entry.fillOk ? (
                      <div className="history-detail-line">{`สถานะกรอก: ${entry.fillNotice}`}</div>
                    ) : null}
                    {entry.deductions.length > 0 ? (
                      <div className="history-detail-line">{`รายการหัก: ${entry.deductions.join(', ')}`}</div>
                    ) : null}
                    {entry.aiSummary ? (
                      <div className="history-detail-line">{`สรุป AI: ${entry.aiSummary}`}</div>
                    ) : null}
                    <div className="history-detail-meta tabular-num">
                      {`${formatSourceLabel(entry.source)} · ${formatShortTime(entry.updatedAt)}`}
                      {entry.isLate ? ' · ส่งช้า' : ''}
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      <div className="history-drawer-footer">
        {notice ? (
          <div
            className={`notice-banner notice-banner--${notice.tone}`}
            role={notice.tone === 'error' ? 'alert' : 'status'}
          >
            {notice.text}
          </div>
        ) : null}

        {confirmClearOpen ? (
          <div className="confirm-box" role="alertdialog" aria-label="ยืนยันการล้างประวัติห้องนี้">
            <span>{`ล้างประวัติ ${groupEntries.length} รายการของห้องนี้?`}</span>
            <div className="manage-form-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setConfirmClearOpen(false)}
              >
                ยกเลิก
              </button>
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={() => void handleConfirmClear()}
              >
                ยืนยันล้าง
              </button>
            </div>
          </div>
        ) : (
          <div className="history-footer-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={groupEntries.length === 0}
              onClick={() => void handleCopyTsv()}
            >
              คัดลอกลง Sheets
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={groupEntries.length === 0}
              onClick={handleExportCsv}
            >
              Export CSV
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={groupEntries.length === 0}
              onClick={() => setConfirmClearOpen(true)}
            >
              ล้างห้องนี้
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
