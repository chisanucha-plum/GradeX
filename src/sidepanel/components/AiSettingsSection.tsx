import React, { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_MCP_BRIDGE_URL,
  type AiConfig,
  type AiConnectionTestResult,
  type AiProviderType,
  type LocalApiFormat,
} from '../../models';

const GEMINI_MODEL_PRESETS = [
  DEFAULT_GEMINI_MODEL,
  'gemini-helium',
  'gemini-4-neon',
] as const;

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

interface AiSettingsSectionProps {
  aiConfig: AiConfig;
  onUpdateAiConfig: (nextConfig: AiConfig) => void | Promise<void>;
  onTestAiConnection: (config: AiConfig) => Promise<AiConnectionTestResult>;
}

export function AiSettingsSection({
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
