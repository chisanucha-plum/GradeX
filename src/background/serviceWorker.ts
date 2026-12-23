import {
  ATTACHMENT_LIMITS,
  bytesToAttachment,
  dataUrlToImageAttachment,
} from '../ai/fileReader';
import type {
  CaptureTabResult,
  ClassroomFileRef,
  ClassroomStatus,
  EvaluationAttachment,
  FetchClassroomFilesResult,
  FillClassroomPayload,
  FillResult,
  RuntimeRequest,
} from '../core/types';

const CAPTURE_UNSUPPORTED_ERROR =
  'แท็บนี้แคปอัตโนมัติไม่ได้ ให้กด Win+Shift+S แล้ววางด้วย Ctrl+V แทน';
const SAFE_DRIVE_ID_RE = /^(?=.*[A-Za-z])[A-Za-z0-9_-]{15,80}$/;
const SAFE_FILE_KINDS = new Set(['drive', 'gdoc', 'gsheet', 'gslide']);
const IMAGE_FILENAME_RE = /\.(?:png|jpe?g|webp|gif|bmp)$/i;
const DEFAULT_LH3_WIDTH = 1280;

const MAX_PNG_BYTES = 2 * 1024 * 1024;
const HANDLED_REQUEST_TYPES = new Set<RuntimeRequest['type']>([
  'GET_CLASSROOM_STATUS',
  'CAPTURE_ACTIVE_TAB',
  'FETCH_CLASSROOM_FILES',
  'SET_AGENT_CURSOR',
  'NAVIGATE_CLASSROOM_URL',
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
    update?(
      tabId: number,
      updateProperties: { url?: string; active?: boolean },
    ): Promise<ChromeTabLike | undefined>;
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

function parseContentDispositionFilename(header: string | null): string | undefined {
  if (!header) return undefined;
  const starMatch = header.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
  if (starMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(starMatch[1].trim().replace(/^["']|["']$/g, ''));
      const clean = decoded.split(/[\\/]/).pop()?.trim();
      if (clean) return clean;
    } catch {
      // Fall through to plain filename.
    }
  }
  const plainMatch = header.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i);
  const raw = (plainMatch?.[1] ?? plainMatch?.[2] ?? '').trim();
  const clean = raw.split(/[\\/]/).pop()?.trim();
  return clean || undefined;
}

function buildRefDownloadUrl(ref: ClassroomFileRef): string {
  const id = encodeURIComponent(ref.driveId);
  const auth = ref.authuser ? `&authuser=${encodeURIComponent(ref.authuser)}` : '';
  if (ref.kind === 'gdoc') {
    return `https://docs.google.com/document/d/${id}/export?format=txt${auth}`;
  }
  if (ref.kind === 'gsheet') {
    return `https://docs.google.com/spreadsheets/d/${id}/export?format=csv${auth}`;
  }
  if (ref.kind === 'gslide') {
    return `https://docs.google.com/presentation/d/${id}/export?format=txt${auth}`;
  }
  return `https://drive.google.com/uc?export=download&id=${id}${auth}`;
}

function buildLh3ImageUrl(ref: ClassroomFileRef, width: number): string {
  const id = encodeURIComponent(ref.driveId);
  const auth = ref.authuser ? `?authuser=${encodeURIComponent(ref.authuser)}` : '';
  return `https://lh3.googleusercontent.com/d/${id}=w${width}${auth}`;
}

function ensureFilenameExtension(name: string, kind: ClassroomFileRef['kind'], mimeType: string): string {
  const base = name.trim() || 'classroom-file';
  if (kind === 'gdoc' || kind === 'gslide') {
    return /\.(?:txt|md)$/i.test(base) ? base : `${base.replace(/\.[^.]+$/, '')}.txt`;
  }
  if (kind === 'gsheet') {
    return /\.csv$/i.test(base) ? base : `${base.replace(/\.[^.]+$/, '')}.csv`;
  }
  if (/\.[a-z0-9]{1,5}$/i.test(base)) {
    return base;
  }
  if (mimeType.includes('image/jpeg')) return `${base}.jpg`;
  if (mimeType.includes('image/webp')) return `${base}.webp`;
  if (mimeType.includes('image/png')) return `${base}.png`;
  if (mimeType.includes('application/pdf')) return `${base}.pdf`;
  if (mimeType.includes('colaboratory') || mimeType.includes('ipynb')) return `${base}.ipynb`;
  if (mimeType.startsWith('text/')) return `${base}.txt`;
  return base;
}

async function downloadClassroomFileRef(
  ref: ClassroomFileRef,
  index: number,
  existingCount: number,
  fetchImpl: typeof fetch,
): Promise<EvaluationAttachment | null> {
  const isHtmlExpected = /\.(?:html?|xhtml)$/i.test(ref.name ?? '');
  const preferDirectLh3 = ref.kind === 'drive' && IMAGE_FILENAME_RE.test(ref.name ?? '');
  let response: Response | null = null;
  let contentType = '';

  if (preferDirectLh3) {
    try {
      const fastImg = await fetchImpl(buildLh3ImageUrl(ref, DEFAULT_LH3_WIDTH), {
        method: 'GET',
        credentials: 'include',
      });
      const fastType = (fastImg.headers.get('content-type') ?? '').toLowerCase();
      if (fastImg.ok && fastType.startsWith('image/')) {
        response = fastImg;
        contentType = fastType;
      }
    } catch {
      response = null;
    }
  }

  if (!response) {
    try {
      response = await fetchImpl(buildRefDownloadUrl(ref), {
        method: 'GET',
        credentials: 'include',
      });
    } catch {
      response = null;
    }

    contentType = (response?.headers.get('content-type') ?? '').toLowerCase();
    const blockedOrHtml =
      !response || !response.ok || (contentType.includes('text/html') && !isHtmlExpected);

    if (blockedOrHtml && ref.kind === 'drive' && !preferDirectLh3) {
      try {
        const retry = await fetchImpl(buildLh3ImageUrl(ref, DEFAULT_LH3_WIDTH), {
          method: 'GET',
          credentials: 'include',
        });
        const retryType = (retry.headers.get('content-type') ?? '').toLowerCase();
        if (retry.ok && retryType.startsWith('image/')) {
          response = retry;
          contentType = retryType;
        } else {
          return null;
        }
      } catch {
        return null;
      }
    } else if (blockedOrHtml) {
      return null;
    }
  }

  let bytes = new Uint8Array(await response!.arrayBuffer());
  if (bytes.byteLength === 0) return null;

  if (
    ref.kind === 'drive' &&
    !preferDirectLh3 &&
    contentType.startsWith('image/') &&
    bytes.byteLength > ATTACHMENT_LIMITS.MAX_BINARY_BYTES
  ) {
    try {
      const smaller = await fetchImpl(buildLh3ImageUrl(ref, DEFAULT_LH3_WIDTH), {
        method: 'GET',
        credentials: 'include',
      });
      const smallerType = (smaller.headers.get('content-type') ?? '').toLowerCase();
      if (smaller.ok && smallerType.startsWith('image/')) {
        bytes = new Uint8Array(await smaller.arrayBuffer());
        contentType = smallerType;
      }
    } catch {
      // Keep original bytes and let bytesToAttachment enforce limit.
    }
  }

  const headerName = parseContentDispositionFilename(response!.headers.get('content-disposition'));
  const rawName = headerName ?? ref.name ?? `classroom-file-${index + 1}`;
  const name = ensureFilenameExtension(rawName, ref.kind, contentType);

  try {
    return bytesToAttachment({ name, mimeType: contentType, bytes, existingCount });
  } catch {
    return null;
  }
}

const activeFileFetchByApi = new WeakMap<ChromeLike, number>();

async function handleFetchClassroomFiles(
  chromeApi: ChromeLike,
  fetchFn?: typeof fetch,
): Promise<FetchClassroomFilesResult> {
  const fetchImpl = fetchFn ?? fetch;
  activeFileFetchByApi.set(chromeApi, (activeFileFetchByApi.get(chromeApi) ?? 0) + 1);
  try {
    const tab = await getActiveTab(chromeApi).catch(() => undefined);

    if (tab && tab.id !== undefined && isClassroomUrl(tab.url)) {
      try {
        const rawRefs = await chromeApi.tabs?.sendMessage(tab.id, {
          type: 'EXTRACT_CLASSROOM_FILES',
        });
        const refs = Array.isArray(rawRefs)
          ? (rawRefs as ClassroomFileRef[])
              .filter(
                (r): r is ClassroomFileRef =>
                  Boolean(
                    r &&
                      typeof r.driveId === 'string' &&
                      SAFE_DRIVE_ID_RE.test(r.driveId) &&
                      SAFE_FILE_KINDS.has(r.kind),
                  ),
              )
              .slice(0, ATTACHMENT_LIMITS.MAX_COUNT)
          : [];

        const downloaded = await Promise.all(
          refs.map((ref, idx) => downloadClassroomFileRef(ref, idx, idx, fetchImpl)),
        );
        const attachments = downloaded.filter((att): att is EvaluationAttachment => att !== null);

        if (attachments.length > 0) {
          return { ok: true, attachments, source: 'drive' };
        }
      } catch {
        // Fall through to visible tab capture fallback.
      }
    }

    const captured = await handleCaptureActiveTab(chromeApi);
    if (!captured.ok) {
      return { ok: false, error: captured.error };
    }

    try {
      const att = dataUrlToImageAttachment(captured.dataUrl, undefined, 0);
      return { ok: true, attachments: [att], source: 'capture' };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : CAPTURE_UNSUPPORTED_ERROR,
      };
    }
  } finally {
    activeFileFetchByApi.set(
      chromeApi,
      Math.max(0, (activeFileFetchByApi.get(chromeApi) ?? 1) - 1),
    );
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
  fetchFn?: typeof fetch,
): Promise<unknown> {
  const api = resolveChromeApi(chromeApi);
  switch (request.type) {
    case 'GET_CLASSROOM_STATUS':
    case 'PING_STATUS':
      return handleGetClassroomStatus(api);
    case 'CAPTURE_ACTIVE_TAB':
      return handleCaptureActiveTab(api);
    case 'FETCH_CLASSROOM_FILES':
      return handleFetchClassroomFiles(api, fetchFn);
    case 'SET_AGENT_CURSOR': {
      const tab = await getActiveTab(api).catch(() => undefined);
      if (tab?.id !== undefined && isClassroomUrl(tab.url)) {
        await api.tabs?.sendMessage(tab.id, request).catch(() => undefined);
      }
      return { ok: true };
    }
    case 'NAVIGATE_CLASSROOM_URL': {
      if (!isClassroomUrl(request.url) || !api.tabs?.update) {
        return { ok: false };
      }
      const active = await getActiveTab(api).catch(() => undefined);
      if (active?.id !== undefined && isClassroomUrl(active.url)) {
        try {
          await api.tabs.update(active.id, { url: request.url });
          return { ok: true };
        } catch {
          return { ok: false };
        }
      }
      const windowTabs = (await api.tabs?.query({ currentWindow: true }).catch(() => [])) ?? [];
      const classroomTab = windowTabs.find((t) => t.id !== undefined && isClassroomUrl(t.url));
      if (classroomTab?.id !== undefined) {
        try {
          await api.tabs.update(classroomTab.id, { url: request.url, active: true });
          return { ok: true };
        } catch {
          return { ok: false };
        }
      }
      return { ok: false };
    }
    case 'FILL_CLASSROOM':
      return handleFillClassroom(request.payload, api);
  }
}

const pushSeqByApi = new WeakMap<ChromeLike, number>();

export async function pushActiveTabStatus(chromeApi?: ChromeLike): Promise<void> {
  const api = resolveChromeApi(chromeApi);
  if ((activeFileFetchByApi.get(api) ?? 0) > 0) {
    return;
  }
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

  if (pushSeqByApi.get(api) !== seq || (activeFileFetchByApi.get(api) ?? 0) > 0) {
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

  api.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
    // Only extension pages (Side Panel) may invoke privileged background actions; ignore content-script senders.
    if (
      sender &&
      typeof sender === 'object' &&
      'tab' in sender &&
      (sender as { tab?: unknown }).tab !== undefined
    ) {
      return false;
    }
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
