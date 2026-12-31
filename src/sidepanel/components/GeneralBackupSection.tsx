import React, { useEffect, useRef, useState } from 'react';
import {
  createSeedGradingBank,
  mergeGradingBank,
  serializeGradingBankExport,
  validateGradingBank,
} from '../../core/storageSchema';
import {
  DEFAULT_CURSOR_SCALE,
  type CommentSeparator,
  type GradingBankData,
} from '../../models';
import type { BankUpdater } from './BankManagerSection';
import { triggerBrowserFileDownload } from './uiHelpers';

type ImportMode = 'merge' | 'replace';

const CURSOR_SIZE_PRESETS = [
  { label: 'ปกติ', value: 1 },
  { label: 'กลาง', value: 1.25 },
  { label: 'ใหญ่', value: 1.6 },
  { label: 'ใหญ่มาก', value: 2.1 },
] as const;

function parseQuickScoresInput(raw: string): number[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => Number(part))
    .filter((num) => Number.isFinite(num) && num >= 0);
}

async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('อ่านไฟล์ที่เลือกไม่ได้'));
    reader.readAsText(file, 'utf-8');
  });
}

function buildExportFilename(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `gradex-backup-${year}-${month}-${day}.json`;
}

function arraysEqual(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((val, idx) => val === b[idx]);
}

interface GeneralBackupSectionProps {
  bank: GradingBankData;
  onUpdateBank: (updater: BankUpdater) => void | Promise<void>;
  onDownloadJson?: (filename: string, content: string) => void;
}

export function GeneralBackupSection({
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
          message: err instanceof Error ? err.message : 'บันทึกการตั้งค่าไม่ได้',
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
    if (onDownloadJson) {
      onDownloadJson(filename, content);
    } else {
      triggerBrowserFileDownload(filename, content, 'application/json;charset=utf-8');
    }
    setBackupNotice({
      message: `ส่งออก ${filename} แล้ว (ไม่รวม API Key)`,
      tone: 'success',
    });
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const mode = importMode;
    try {
      const rawText = await readFileAsText(file);
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        setBackupNotice({ message: 'ไฟล์ JSON ไม่ถูกต้อง', tone: 'error' });
        return;
      }

      const validation = validateGradingBank(parsed);
      if (!validation.ok) {
        setBackupNotice({ message: validation.error, tone: 'error' });
        return;
      }

      await onUpdateBank((curr) =>
        mode === 'merge' ? mergeGradingBank(curr, validation.data) : validation.data,
      );
      setBackupNotice({
        message: mode === 'merge' ? 'นำเข้าแบบผสานแล้ว' : 'นำเข้าและแทนที่ข้อมูลแล้ว',
        tone: 'success',
      });
    } catch (err) {
      setBackupNotice({
        message: err instanceof Error ? err.message : 'นำเข้าข้อมูลไม่ได้',
        tone: 'error',
      });
    }
  };

  const handleConfirmResetSeed = async () => {
    try {
      await onUpdateBank(() => createSeedGradingBank());
      setConfirmResetOpen(false);
      setBackupNotice({ message: 'รีเซ็ตเป็นค่าเริ่มต้นแล้ว', tone: 'success' });
    } catch (err) {
      setBackupNotice({
        message: err instanceof Error ? err.message : 'รีเซ็ตข้อมูลไม่ได้',
        tone: 'error',
      });
    }
  };

  const latePenaltyEnabled = bank.preferences.autoLatePenaltyEnabled ?? true;
  const cursorScale = bank.preferences.cursorScale ?? DEFAULT_CURSOR_SCALE;

  return (
    <div className="stack-sm">
      <section className="card stack-sm">
        <h2 className="manage-section-title">ตั้งค่าทั่วไป</h2>

        <div>
          <label htmlFor="pref-separator" className="field-label">
            รูปแบบคอมเมนต์
          </label>
          <select
            id="pref-separator"
            className="select"
            value={bank.preferences.separator}
            onChange={(e) => updatePreferences({ separator: e.target.value as CommentSeparator })}
          >
            <option value="bullet">- ขึ้นบรรทัด (หลายข้อ)</option>
            <option value="newline">ขึ้นบรรทัดใหม่</option>
            <option value="comma">คั่นด้วย ,</option>
          </select>
        </div>

        <label className="switch-row">
          <input
            type="checkbox"
            checked={bank.preferences.skipGradedInAutoLoop ?? true}
            onChange={(e) => updatePreferences({ skipGradedInAutoLoop: e.target.checked })}
          />
          <span>ข้ามคนที่มีคะแนนแล้วระหว่างตรวจต่อเนื่อง</span>
        </label>

        <div className="stack-sm">
          <label className="switch-row">
            <input
              type="checkbox"
              checked={latePenaltyEnabled}
              onChange={(e) => updatePreferences({ autoLatePenaltyEnabled: e.target.checked })}
            />
            <span>หักคะแนนงานส่งช้า (ไม่เพิ่มข้อความในคอมเมนต์)</span>
          </label>

          {latePenaltyEnabled ? (
            <div className="late-points-inline">
              <label htmlFor="pref-late-penalty" className="field-label">
                หักกี่คะแนน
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
                  if (Number.isFinite(parsed) && parsed >= 0) {
                    updatePreferences({ latePenaltyPoints: Math.round(parsed * 100) / 100 });
                  }
                }}
              />
            </div>
          ) : null}
        </div>

        <div>
          <label htmlFor="pref-quick-scores" className="field-label">
            ปุ่มคะแนนด่วน (คั่นด้วย ,)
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
          <span className="field-label">ขนาดเคอร์เซอร์ AI</span>
          <div className="preset-chips" role="group" aria-label="ขนาดเคอร์เซอร์ AI">
            {CURSOR_SIZE_PRESETS.map((preset) => {
              const isActive = Math.abs(cursorScale - preset.value) < 0.03;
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
        <h2 className="manage-section-title">สำรองข้อมูล &amp; รีเซ็ต</h2>

        <div>
          <button type="button" className="btn btn-primary" onClick={handleExportJson}>
            ส่งออก JSON
          </button>
        </div>

        <div className="radio-group" role="radiogroup" aria-label="วิธีนำเข้า JSON">
          <span className="field-label">นำเข้าไฟล์ JSON</span>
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
            เลือกไฟล์ JSON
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

        {!confirmResetOpen ? (
          <div>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={() => setConfirmResetOpen(true)}
            >
              รีเซ็ตเป็นค่าเริ่มต้น
            </button>
          </div>
        ) : (
          <div className="confirm-box" role="alertdialog" aria-label="ยืนยันการรีเซ็ตข้อมูล">
            <span>ลบข้อมูลที่สร้างเองทั้งหมดแล้วกลับเป็นชุดตัวอย่าง?</span>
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
