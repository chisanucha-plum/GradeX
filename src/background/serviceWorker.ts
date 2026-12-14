import type {
  CaptureTabResult,
  ClassroomStatus,
  FillClassroomPayload,
  FillResult,
  RuntimeRequest,
} from '../core/types';

export const CAPTURE_UNSUPPORTED_ERROR =
  'แท็บนี้แคปอัตโนมัติไม่ได้ — ใช้ Win+Shift+S แล้วกด Ctrl+V วางภาพที่นี่แทนได้ครับ';

const MAX_PNG_BYTES = 2 * 1024 * 1024;
const HANDLED_REQUEST_TYPES = new Set<RuntimeRequest['type']>([
  'GET_CLASSROOM_STATUS',
  'CAPTURE_ACTIVE_TAB',
  'FILL_CLASSROOM',
  'PING_STATUS',
]);

export interface ChromeTabLike {
  id?: number;
  url?: string;
  windowId?: number;
  active?: boolean;
}

export interface ChromeLike {
  tabs?: {
    query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<ChromeTabLike[]>;
    sendMessage(tabId: number, message: unknown): Promise<unknown>;
    captureVisibleTab(
      windowId: number | undefined,
      options: { format: 'png' | 'jpeg'; quality?: number },
    ): Promise<string>;
    onActivated?: {
      addListener(callback: (activeInfo: { tabId: number; windowId: number }) => void): void;
    };
    onUpdated?: {
      addListener(
        callback: (
          tabId: number,
          changeInfo: { status?: string; url?: string },
          tab: ChromeTabLike,
        ) => void,
      ): void;
    };
  };
  windows?: {
    WINDOW_ID_NONE?: number;
    onFocusChanged?: {
      addListener(callback: (windowId: number) => void): void;
    };
  };
  sidePanel?: {
    setPanelBehavior(behavior: { openPanelOnActionClick?: boolean }): Promise<void>;
  };
  runtime?: {
    sendMessage?(message: unknown): Promise<unknown> | void;
    onMessage?: {
      addListener(
        callback: (
          message: unknown,
          sender: unknown,
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void;
    };
  };
}

function isClassroomUrl(url: string | undefined): boolean {
  if (!url) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname === 'classroom.google.com';
  } catch {
    return false;
  }
}

function defaultOfflineStatus(): ClassroomStatus {
  return {
    onClassroom: false,
    canFillGrade: false,
    canFillComment: false,
    detectedMaxScore: null,
    studentKey: null,
  };
}

function needsRefreshStatus(): ClassroomStatus {
  return {
    onClassroom: true,
    canFillGrade: false,
    canFillComment: false,
    detectedMaxScore: null,
    studentKey: null,
    needsRefresh: true,
  };
}

function buildFailedFillResult(
  payload: FillClassroomPayload,
  extra: Partial<FillResult>,
): FillResult {
  return {
    gradeFilled: false,
    commentFilled: false,
    gradeSkipped: payload.score === null,
    commentSkipped: !payload.commentText.trim(),
    detectedMaxScore: null,
    ...extra,
  };
}

function estimateDataUrlBytes(dataUrl: string): number {
  const commaIndex = dataUrl.indexOf(',');
  const base64 = (commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl).trim();
  if (!base64) {
    return 0;
  }
  let padding = 0;
  if (base64.endsWith('==')) {
    padding = 2;
  } else if (base64.endsWith('=')) {
    padding = 1;
  }
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function resolveChromeApi(chromeApi?: ChromeLike): ChromeLike {
  if (chromeApi) {
    return chromeApi;
  }
  if (typeof chrome !== 'undefined') {
    return chrome;
  }
  throw new Error('Chrome extension APIs are not available');
}

async function getActiveTab(chromeApi: ChromeLike): Promise<ChromeTabLike | undefined> {
  const tabs = await chromeApi.tabs?.query({ active: true, currentWindow: true });
  return tabs?.[0];
}

async function handleGetClassroomStatus(chromeApi: ChromeLike): Promise<ClassroomStatus> {
  let tab: ChromeTabLike | undefined;
  try {
    tab = await getActiveTab(chromeApi);
  } catch {
    return defaultOfflineStatus();
  }

  if (!tab || tab.id === undefined || !isClassroomUrl(tab.url)) {
    return defaultOfflineStatus();
  }

  try {
    const response = await chromeApi.tabs?.sendMessage(tab.id, { type: 'PING_STATUS' });
    if (response && typeof response === 'object') {
      return response as ClassroomStatus;
    }
    return needsRefreshStatus();
  } catch {
    return needsRefreshStatus();
  }
}

async function handleCaptureActiveTab(chromeApi: ChromeLike): Promise<CaptureTabResult> {
  try {
    const tab = await getActiveTab(chromeApi);
    if (!chromeApi.tabs?.captureVisibleTab) {
      return { ok: false, error: CAPTURE_UNSUPPORTED_ERROR };
    }

    const pngDataUrl = await chromeApi.tabs.captureVisibleTab(tab?.windowId, { format: 'png' });
    if (estimateDataUrlBytes(pngDataUrl) > MAX_PNG_BYTES) {
      const jpegDataUrl = await chromeApi.tabs.captureVisibleTab(tab?.windowId, {
        format: 'jpeg',
        quality: 85,
      });
      return {
        ok: true,
        dataUrl: jpegDataUrl,
        mimeType: 'image/jpeg',
      };
    }

    return {
      ok: true,
      dataUrl: pngDataUrl,
      mimeType: 'image/png',
    };
  } catch {
    return { ok: false, error: CAPTURE_UNSUPPORTED_ERROR };
  }
}

async function handleFillClassroom(
  payload: FillClassroomPayload,
  chromeApi: ChromeLike,
): Promise<FillResult> {
  let tab: ChromeTabLike | undefined;
  try {
    tab = await getActiveTab(chromeApi);
  } catch {
    return buildFailedFillResult(payload, { reason: 'not_on_classroom' });
  }

  if (!tab || tab.id === undefined || !isClassroomUrl(tab.url)) {
    return buildFailedFillResult(payload, { reason: 'not_on_classroom' });
  }

  try {
    const response = await chromeApi.tabs?.sendMessage(tab.id, {
      type: 'FILL_CLASSROOM',
      payload,
    });
    if (response && typeof response === 'object') {
      return response as FillResult;
    }
    return buildFailedFillResult(payload, {
      needsRefresh: true,
      reason: 'needs_refresh',
    });
  } catch {
    return buildFailedFillResult(payload, {
      needsRefresh: true,
      reason: 'needs_refresh',
    });
  }
}

function isHandledRuntimeRequest(message: unknown): message is RuntimeRequest {
  if (!message || typeof message !== 'object') {
    return false;
  }
  const type = (message as { type?: unknown }).type;
  return typeof type === 'string' && HANDLED_REQUEST_TYPES.has(type as RuntimeRequest['type']);
}

/**
 * Handles runtime requests sent from the Side Panel to the MV3 background service worker.
 */
export async function handleRuntimeRequest(
  request: RuntimeRequest,
  chromeApi?: ChromeLike,
): Promise<unknown> {
  const api = resolveChromeApi(chromeApi);
  switch (request.type) {
    case 'GET_CLASSROOM_STATUS':
    case 'PING_STATUS':
      return handleGetClassroomStatus(api);
    case 'CAPTURE_ACTIVE_TAB':
      return handleCaptureActiveTab(api);
    case 'FILL_CLASSROOM':
      return handleFillClassroom(request.payload, api);
  }
}

const pushSeqByApi = new WeakMap<ChromeLike, number>();

/**
 * Queries the active tab's Classroom readiness and pushes `CLASSROOM_STATE_UPDATED`
 * to an open Side Panel, ignoring harmless disconnect errors when no panel is open.
 */
export async function pushActiveTabStatus(chromeApi?: ChromeLike): Promise<void> {
  const api = resolveChromeApi(chromeApi);
  const seq = (pushSeqByApi.get(api) ?? 0) + 1;
  pushSeqByApi.set(api, seq);

  let status: ClassroomStatus;
  try {
    status = (await handleRuntimeRequest(
      { type: 'GET_CLASSROOM_STATUS' },
      api,
    )) as ClassroomStatus;
  } catch {
    status = defaultOfflineStatus();
  }

  if (pushSeqByApi.get(api) !== seq) {
    return;
  }

  try {
    const maybePromise = api.runtime?.sendMessage?.({
      type: 'CLASSROOM_STATE_UPDATED',
      status,
    });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
      (maybePromise as Promise<unknown>).catch(() => {
        // Side Panel may be closed ("Receiving end does not exist"); ignore harmlessly.
      });
    }
  } catch {
    // Ignore synchronous runtime disconnect errors when Side Panel is closed.
  }
}

/**
 * Configures Side Panel action behavior and registers runtime, tab, and window listeners.
 */
export function registerBackgroundListeners(chromeApi?: ChromeLike): void {
  const api = chromeApi ?? (typeof chrome !== 'undefined' ? chrome : undefined);
  if (!api) {
    return;
  }

  try {
    const maybePromise = api.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true });
    if (maybePromise && typeof maybePromise.catch === 'function') {
      maybePromise.catch(() => {
        // Ignore environments where sidePanel behavior cannot be configured.
      });
    }
  } catch {
    // Ignore synchronous errors from sidePanel.setPanelBehavior.
  }

  api.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
    if (!isHandledRuntimeRequest(message)) {
      return false;
    }
    handleRuntimeRequest(message, api)
      .then((response) => {
        sendResponse(response);
      })
      .catch(() => {
        sendResponse(undefined);
      });
    return true;
  });

  api.tabs?.onActivated?.addListener(() => {
    void pushActiveTabStatus(api);
  });

  api.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
    if (
      tab?.active === true &&
      (changeInfo?.status === 'complete' || typeof changeInfo?.url === 'string')
    ) {
      void pushActiveTabStatus(api);
    }
  });

  api.windows?.onFocusChanged?.addListener((windowId) => {
    const windowIdNone = api.windows?.WINDOW_ID_NONE ?? -1;
    if (windowId === windowIdNone || windowId === -1) {
      return;
    }
    void pushActiveTabStatus(api);
  });
}

if (typeof chrome !== 'undefined' && Boolean(chrome.runtime?.onMessage)) {
  registerBackgroundListeners(chrome);
}
