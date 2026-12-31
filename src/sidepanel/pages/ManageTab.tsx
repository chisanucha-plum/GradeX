import { useState } from 'react';
import type { AiConfig, AiConnectionTestResult, GradingBankData } from '../../models';
import { AiSettingsSection } from '../components/AiSettingsSection';
import { BankManagerSection, type BankUpdater } from '../components/BankManagerSection';
import { GeneralBackupSection } from '../components/GeneralBackupSection';

export type ManageSubView = 'bank' | 'ai' | 'general';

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

