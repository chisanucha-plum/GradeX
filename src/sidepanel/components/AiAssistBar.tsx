import React, { useRef, useState } from 'react';
import { ATTACHMENT_LIMITS } from '../../ai/fileReader';
import {
  DEFAULT_MCP_BRIDGE_URL,
  type AiConfig,
  type AiEvaluationResult,
  type EvaluationAttachment,
} from '../../models';
import { ChevronIcon, CloseIcon } from './uiHelpers';

interface AiAssistBarProps {
  aiConfig: AiConfig;
  expanded?: boolean;
  onToggleExpanded?: (next: boolean) => void;
  attachments: EvaluationAttachment[];
  canAutoFetch?: boolean;
  willAutoLoop?: boolean;
  isCapturing?: boolean;
  isFetchingFiles?: boolean;
  isEvaluating: boolean;
  isAutoLoopRunning?: boolean;
  aiResult: AiEvaluationResult | null;
  aiError: string | null;
  attachmentError?: string | null;
  onCaptureTab: () => void | Promise<void>;
  onAddFiles: (files: FileList | File[]) => void | Promise<void>;
  onPasteImage: (file: File) => void | Promise<void>;
  onRemoveAttachment: (id: string) => void;
  onEvaluate: () => void | Promise<void>;
  onStopAutoLoop?: () => void;
  onUseSuggestedNote: (note: string) => void;
  onOpenAiSettings: () => void;
}

const ACCEPTED_FILE_EXTENSIONS =
  '.png,.jpg,.jpeg,.webp,.pdf,.py,.ipynb,.c,.cpp,.h,.hpp,.java,.js,.jsx,.ts,.tsx,.html,.css,.sql,.json,.md,.txt,.csv,.xml,.yaml,.yml';

export function isAiConfigured(config: AiConfig): boolean {
  if (config.provider === 'mcp') {
    return (config.mcpBridgeUrl ?? DEFAULT_MCP_BRIDGE_URL).trim().length > 0;
  }
  if (config.provider === 'gemini') {
    return config.geminiApiKey.trim().length > 0;
  }
  return config.localBaseUrl.trim().length > 0 && config.localModel.trim().length > 0;
}

function formatAttachmentSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return '0 KB';
  }
  if (sizeBytes >= 1024 * 1024) {
    return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  const kb = sizeBytes / 1024;
  return kb < 10 ? `${Math.max(0.1, kb).toFixed(1)} KB` : `${Math.round(kb)} KB`;
}

function extractPastedImages(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) {
    return [];
  }

  const fromItems: File[] = [];
  if (clipboardData.items) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          fromItems.push(file);
        }
      }
    }
  }
  if (fromItems.length > 0) {
    return fromItems;
  }

  if (clipboardData.files) {
    return Array.from(clipboardData.files).filter((file) => file.type.startsWith('image/'));
  }
  return [];
}

function kindBadgeLabel(kind: EvaluationAttachment['kind']): string {
  if (kind === 'document') return 'PDF';
  if (kind === 'image') return 'รูป';
  return 'โค้ด';
}

export function AiAssistBar({
  aiConfig,
  expanded,
  onToggleExpanded,
  attachments,
  canAutoFetch = false,
  willAutoLoop = false,
  isCapturing = false,
  isFetchingFiles = false,
  isEvaluating,
  isAutoLoopRunning = false,
  aiResult,
  aiError,
  attachmentError = null,
  onCaptureTab,
  onAddFiles,
  onPasteImage,
  onRemoveAttachment,
  onEvaluate,
  onStopAutoLoop,
  onUseSuggestedNote,
  onOpenAiSettings,
}: AiAssistBarProps) {
  const [internalExpanded, setInternalExpanded] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isExpanded = expanded !== undefined ? expanded : internalExpanded;
  const configured = isAiConfigured(aiConfig);
  const atMaxAttachments = attachments.length >= ATTACHMENT_LIMITS.MAX_COUNT;

  const handleToggle = () => {
    const next = !isExpanded;
    if (expanded === undefined) {
      setInternalExpanded(next);
    }
    onToggleExpanded?.(next);
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      void onAddFiles(e.target.files);
      e.target.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
      void onAddFiles(e.dataTransfer.files);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLElement>) => {
    const images = extractPastedImages(e.clipboardData);
    if (images.length === 0) {
      return;
    }
    e.preventDefault();
    void (async () => {
      for (const file of images) {
        await onPasteImage(file);
      }
    })();
  };

  return (
    <section
      className="card ai-assist-card"
      data-testid="ai-assist-section"
      onPaste={handlePaste}
    >
      <button
        type="button"
        className="ai-assist-toggle"
        aria-expanded={isExpanded}
        onClick={handleToggle}
      >
        <span className="ai-assist-title">
          <span>AI ช่วยประเมิน</span>
        </span>
        <span className="ai-assist-meta">
          {attachments.length > 0 ? <span>{attachments.length} ไฟล์</span> : null}
          <span className="disclosure-label">
            <span>{isExpanded ? 'ซ่อน' : 'เปิด'}</span>
            <ChevronIcon direction={isExpanded ? 'up' : 'down'} />
          </span>
        </span>
      </button>

      {isExpanded ? (
        <div className="ai-assist-body">
          <div className="ai-action-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isCapturing || isFetchingFiles || isEvaluating || atMaxAttachments}
              onClick={() => void onCaptureTab()}
            >
              {isCapturing ? 'กำลังแคป...' : 'แคปหน้าจอ'}
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={isFetchingFiles || isEvaluating || atMaxAttachments}
              onClick={() => fileInputRef.current?.click()}
            >
              แนบไฟล์ / รูป
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={ACCEPTED_FILE_EXTENSIONS}
              className="sr-only"
              data-testid="ai-file-input"
              aria-label="เลือกไฟล์งานนักเรียน"
              onChange={handleFileChange}
            />
          </div>

          <div
            className={`ai-dropzone${isDragging ? ' ai-dropzone--active' : ''}`}
            role="region"
            tabIndex={0}
            aria-label="พื้นที่วางไฟล์หรือรูปภาพ Ctrl+V"
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragEnter={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            วางภาพ (Ctrl+V) หรือลากไฟล์มาวาง (สูงสุด {ATTACHMENT_LIMITS.MAX_COUNT} ไฟล์)
          </div>

          {attachments.length > 0 ? (
            <div className="attachment-list">
              {attachments.map((att, index) => (
                <div
                  key={att.id}
                  className="attachment-chip"
                  data-testid={`attachment-chip-${index}`}
                >
                  {att.kind === 'image' && att.base64Data ? (
                    <img
                      className="attachment-thumb"
                      src={`data:${att.mimeType};base64,${att.base64Data}`}
                      alt={att.name}
                    />
                  ) : (
                    <span className="attachment-kind-tag">{kindBadgeLabel(att.kind)}</span>
                  )}
                  <span className="attachment-name" title={att.name}>
                    {att.name}
                  </span>
                  <span className="attachment-size">{formatAttachmentSize(att.sizeBytes)}</span>
                  <button
                    type="button"
                    className="attachment-remove"
                    aria-label={`ลบไฟล์ ${att.name}`}
                    onClick={() => onRemoveAttachment(att.id)}
                  >
                    <CloseIcon />
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {attachmentError ? (
            <div className="notice-banner notice-banner--error" role="alert">
              {attachmentError}
            </div>
          ) : null}

          {!configured ? (
            <div className="ai-unconfigured-box">
              <span>
                {aiConfig.provider === 'gemini'
                  ? 'ยังไม่ได้ระบุ Gemini API Key'
                  : aiConfig.provider === 'mcp'
                    ? 'ยังไม่ได้ระบุ MCP Bridge URL'
                    : 'ยังไม่ได้ตั้งค่า URL หรือชื่อโมเดล Local AI'}
              </span>
              <button type="button" className="btn-link" onClick={onOpenAiSettings}>
                ไปตั้งค่า AI
              </button>
            </div>
          ) : null}

          <button
            type="button"
            className="btn btn-primary"
            disabled={
              !configured ||
              isEvaluating ||
              isFetchingFiles ||
              isAutoLoopRunning ||
              (attachments.length === 0 && !canAutoFetch)
            }
            onClick={() => void onEvaluate()}
          >
            {isFetchingFiles
              ? 'กำลังดึงไฟล์...'
              : aiConfig.provider === 'mcp'
                ? isEvaluating
                  ? 'รอผลจาก Antigravity...'
                  : isAutoLoopRunning
                    ? 'ไปคนถัดไป...'
                    : willAutoLoop
                      ? 'ตรวจต่อเนื่อง (Antigravity)'
                      : 'ตรวจด้วย Antigravity'
                : isEvaluating
                  ? 'กำลังตรวจ...'
                  : isAutoLoopRunning
                    ? 'ไปคนถัดไป...'
                    : willAutoLoop
                      ? 'ตรวจต่อเนื่องด้วย AI'
                      : 'ให้ AI ตรวจ'}
          </button>

          {isAutoLoopRunning && onStopAutoLoop ? (
            <button
              type="button"
              className="btn btn-danger btn-sm"
              onClick={onStopAutoLoop}
            >
              หยุดตรวจ
            </button>
          ) : null}

          {aiError ? (
            <div className="notice-banner notice-banner--error" role="alert">
              {aiError}
            </div>
          ) : null}

          {aiResult ? (
            <div className="ai-result-banner" role="status">
              <div className="ai-result-header">
                <span className="ai-result-count">
                  {aiResult.selectedCommentIds.length > 0
                    ? `แนะนำ ${aiResult.selectedCommentIds.length} รายการ`
                    : 'งานเรียบร้อย (ไม่พบจุดหัก)'}
                </span>
              </div>
              <p className="ai-result-summary">{aiResult.summary}</p>
              {aiResult.suggestedExtraNote ? (
                <div className="ai-extra-note-row">
                  <span>หมายเหตุแนะนำ: {aiResult.suggestedExtraNote}</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => onUseSuggestedNote(aiResult.suggestedExtraNote!)}
                  >
                    + ใส่ในหมายเหตุ
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
