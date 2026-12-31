import { useEffect, useRef, useState } from 'react';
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
  { id: DEFAULT_GEMINI_MODEL, label: 'Flash-Lite (เร็ว/ประหยัด)' },
  { id: 'gemini-helium', label: 'Helium (ทั่วไป)' },
  { id: 'gemini-4-neon', label: 'Neon (แม่นสุด)' },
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
  const [saveError, setSaveError] = useState<string | null>(null);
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

  const persistConfig = async (next: AiConfig): Promise<void> => {
    pendingWritesRef.current += 1;
    let failed = false;
    try {
      await onUpdateAiConfig(next);
      setSaveError(null);
    } catch (err) {
      failed = true;
      setSaveError(err instanceof Error ? err.message : 'บันทึกการตั้งค่า AI ไม่ได้');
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
    void persistConfig(next);
  };

  const handleProviderChange = (provider: AiProviderType) => {
    setTestResult(null);
    updateField('provider', provider);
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
        error: err instanceof Error ? err.message : 'ทดสอบการเชื่อมต่อไม่ได้',
      });
    } finally {
      if (seq === testRequestSeqRef.current) {
        setIsTesting(false);
      }
    }
  };

  return (
    <div className="card stack-sm">
      <div>
        <span className="field-label">ตัวช่วย AI</span>
        <div className="segmented-control" role="group" aria-label="ตัวช่วย AI">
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
                {showApiKey ? 'ซ่อน' : 'แสดง'}
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="ai-gemini-model" className="field-label">
              โมเดล Gemini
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
              {GEMINI_MODEL_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.id}
                  className={`preset-chip${draft.geminiModel === preset.id ? ' preset-chip--active' : ''}`}
                  onClick={() => updateField('geminiModel', preset.id)}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : draft.provider === 'mcp' ? (
        <div className="stack-sm">
          <div className="tip-box">
            ไม่ต้องใช้ API Key กดตรวจใน Side Panel แล้วพิมพ์ <code className="tip-code">ตรวจ</code>{' '}
            ในแชต Antigravity
          </div>

          <details className="advanced-disclosure">
            <summary>ตั้งค่าพอร์ต (ขั้นสูง)</summary>
            <div className="advanced-disclosure-body">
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
          </details>
        </div>
      ) : (
        <div className="stack-sm">
          <div>
            <label htmlFor="ai-local-url" className="field-label">
              ที่อยู่เซิร์ฟเวอร์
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
              โปรแกรมที่ใช้
            </label>
            <select
              id="ai-local-format"
              className="select"
              value={draft.localApiFormat}
              onChange={(e) => updateField('localApiFormat', e.target.value as LocalApiFormat)}
            >
              <option value="openai">LM Studio / OpenAI (/v1/chat/completions)</option>
              <option value="ollama">Ollama (/api/chat)</option>
            </select>
          </div>

          <div>
            <label htmlFor="ai-local-model" className="field-label">
              ชื่อโมเดล
            </label>
            <input
              id="ai-local-model"
              type="text"
              className="input"
              placeholder="เช่น qwen3-vl:8b หรือ gemma3"
              value={draft.localModel}
              onChange={(e) => updateField('localModel', e.target.value)}
            />
          </div>

          <div className="tip-box">
            <strong>Ollama บน Windows:</strong> ตั้ง <code className="tip-code">OLLAMA_ORIGINS=*</code>{' '}
            แล้วรีสตาร์ท Ollama
          </div>
        </div>
      )}

      <div className="ai-footer-bar">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={isTesting}
          onClick={() => void handleTestConnection()}
        >
          {isTesting ? 'กำลังทดสอบ...' : 'ทดสอบการเชื่อมต่อ'}
        </button>
        <span className="ai-autosave-hint">บันทึกอัตโนมัติ</span>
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

      {saveError ? (
        <div
          data-testid="ai-save-notice"
          role="alert"
          className="notice-banner notice-banner--error"
        >
          {saveError}
        </div>
      ) : null}
    </div>
  );
}
