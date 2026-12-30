import { sanitizeGradingLogs } from './gradingLog';
import {
  createDefaultAiConfig,
  createSeedGradingBank,
  validateGradingBank,
} from './storageSchema';
import {
  AiProviderType,
  LocalApiFormat,
  type AiConfig,
  type GradingBankData,
  type GradingLogEntry,
} from '../models';

export const STORAGE_KEYS = {
  GRADING_BANK: 'gradingBank',
  AI_CONFIG: 'aiConfig',
  GRADING_LOGS: 'gradingLogs',
} as const;

/** Minimal async key-value storage abstraction (wraps `chrome.storage.local`). */
export interface KeyValueArea {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

const AI_PROVIDERS = new Set<string>(Object.values(AiProviderType));
const LOCAL_API_FORMATS = new Set<string>(Object.values(LocalApiFormat));

function getDefaultChromeStorageArea(): KeyValueArea {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    const local = chrome.storage.local;
    return {
      get: (keys: string[]) => local.get(keys),
      set: (items: Record<string, unknown>) => local.set(items),
    };
  }
  if (typeof localStorage !== 'undefined') {
    return {
      async get(keys: string[]) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          const raw = localStorage.getItem(key);
          if (raw !== null) {
            try {
              out[key] = JSON.parse(raw);
            } catch {
              out[key] = raw;
            }
          }
        }
        return out;
      },
      async set(items: Record<string, unknown>) {
        for (const [key, value] of Object.entries(items)) {
          localStorage.setItem(key, JSON.stringify(value));
        }
      },
    };
  }
  throw new Error('chrome.storage.local is not available in this environment');
}

function sanitizeAiConfig(raw: unknown): AiConfig {
  const defaults = createDefaultAiConfig();
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  return {
    provider: AI_PROVIDERS.has(obj.provider as AiProviderType)
      ? (obj.provider as AiProviderType)
      : defaults.provider,
    geminiApiKey: typeof obj.geminiApiKey === 'string' ? obj.geminiApiKey : defaults.geminiApiKey,
    geminiModel:
      typeof obj.geminiModel === 'string' && obj.geminiModel.trim().length > 0
        ? obj.geminiModel.trim()
        : defaults.geminiModel,
    localBaseUrl:
      typeof obj.localBaseUrl === 'string' && obj.localBaseUrl.trim().length > 0
        ? obj.localBaseUrl.trim()
        : defaults.localBaseUrl,
    localApiFormat: LOCAL_API_FORMATS.has(obj.localApiFormat as LocalApiFormat)
      ? (obj.localApiFormat as LocalApiFormat)
      : defaults.localApiFormat,
    localModel: typeof obj.localModel === 'string' ? obj.localModel.trim() : defaults.localModel,
    mcpBridgeUrl:
      typeof obj.mcpBridgeUrl === 'string' && obj.mcpBridgeUrl.trim().length > 0
        ? obj.mcpBridgeUrl.trim()
        : defaults.mcpBridgeUrl,
  };
}

/**
 * Creates a storage client separating `gradingBank` and `aiConfig` under distinct keys.
 */
export function createStorageClient(area?: KeyValueArea): {
  loadGradingBank(): Promise<GradingBankData>;
  saveGradingBank(data: GradingBankData): Promise<void>;
  loadAiConfig(): Promise<AiConfig>;
  saveAiConfig(config: AiConfig): Promise<void>;
  loadGradingLogs(): Promise<GradingLogEntry[]>;
  saveGradingLogs(entries: GradingLogEntry[]): Promise<void>;
} {
  const storageArea = area ?? getDefaultChromeStorageArea();

  return {
    async loadGradingBank(): Promise<GradingBankData> {
      const result = await storageArea.get([STORAGE_KEYS.GRADING_BANK]);
      const raw = result[STORAGE_KEYS.GRADING_BANK];

      if (raw === undefined || raw === null) {
        const seed = createSeedGradingBank();
        await storageArea.set({ [STORAGE_KEYS.GRADING_BANK]: seed });
        return seed;
      }

      const validated = validateGradingBank(raw);
      if (validated.ok) {
        return validated.data;
      }

      return createSeedGradingBank();
    },

    async saveGradingBank(data: GradingBankData): Promise<void> {
      const validated = validateGradingBank(data);
      if (!validated.ok) {
        throw new Error(validated.error);
      }
      await storageArea.set({ [STORAGE_KEYS.GRADING_BANK]: validated.data });
    },

    async loadAiConfig(): Promise<AiConfig> {
      const result = await storageArea.get([STORAGE_KEYS.AI_CONFIG]);
      return sanitizeAiConfig(result[STORAGE_KEYS.AI_CONFIG]);
    },

    async saveAiConfig(config: AiConfig): Promise<void> {
      const sanitized = sanitizeAiConfig(config);
      await storageArea.set({ [STORAGE_KEYS.AI_CONFIG]: sanitized });
    },

    async loadGradingLogs(): Promise<GradingLogEntry[]> {
      const result = await storageArea.get([STORAGE_KEYS.GRADING_LOGS]);
      return sanitizeGradingLogs(result[STORAGE_KEYS.GRADING_LOGS]);
    },

    async saveGradingLogs(entries: GradingLogEntry[]): Promise<void> {
      const sanitized = sanitizeGradingLogs(entries);
      await storageArea.set({ [STORAGE_KEYS.GRADING_LOGS]: sanitized });
    },
  };
}
