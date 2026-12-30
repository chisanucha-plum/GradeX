import {
  createOfflineClassroomStatus,
  type CaptureTabResult,
  type ClassroomStatus,
  type FetchClassroomFilesResult,
  type FillClassroomPayload,
  type FillResult,
  type RuntimeEvent,
  type RuntimeRequest,
} from '../core/types';

export interface ApplyOutcome {
  result: FillResult;
  copiedToClipboard: boolean;
  notice: string;
  tone: 'success' | 'warning' | 'error';
}

export type RuntimeSender = (request: RuntimeRequest) => Promise<unknown>;
export type ClipboardWriter = (text: string) => Promise<void>;

type RuntimeMessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response?: unknown) => void,
) => void;

interface RuntimeEventSource {
  addListener(listener: RuntimeMessageListener): void;
  removeListener(listener: RuntimeMessageListener): void;
}

const CAPTURE_FALLBACK_ERROR =
  'แท็บนี้แคปอัตโนมัติไม่ได้ ให้กด Win+Shift+S แล้ววางด้วย Ctrl+V แทน';

const CLIPBOARD_COPIED_SUFFIX = ' (คัดลอกแล้ว Ctrl+V)';

function sendRuntimeMessage(request: RuntimeRequest): Promise<unknown> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return Promise.reject(new Error('chrome.runtime.sendMessage is not available'));
  }
  return chrome.runtime.sendMessage(request);
}

async function safeSend(runtimeSender: RuntimeSender, request: RuntimeRequest): Promise<unknown> {
  try {
    return await runtimeSender(request);
  } catch {
    return undefined;
  }
}

async function defaultClipboardWriter(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error('Clipboard API is not available');
}

function extractSenderTab(sender: unknown): { active?: unknown; windowId?: unknown } | null {
  const tab = (sender as { tab?: unknown } | null)?.tab;
  return tab && typeof tab === 'object' ? (tab as { active?: unknown; windowId?: unknown }) : null;
}

function isClassroomStatusEvent(message: unknown): message is RuntimeEvent {
  const candidate = message as { type?: unknown; status?: unknown } | null;
  return (
    candidate?.type === 'CLASSROOM_STATE_UPDATED' &&
    Boolean(candidate.status) &&
    typeof candidate.status === 'object'
  );
}

function formatAutoNextNotice(
  base: string,
  movedToNextStudent: boolean | undefined,
  requestedAutoNext: boolean,
  fallbackSuffix: string,
  nextLabel = 'ไปคนถัดไป',
): { notice: string; tone: 'success' } {
  if (movedToNextStudent) {
    return { tone: 'success', notice: `${base} • ${nextLabel}` };
  }
  if (requestedAutoNext && movedToNextStudent === false) {
    return { tone: 'success', notice: `${base} (ไม่พบคนถัดไป)` };
  }
  return { tone: 'success', notice: `${base}${fallbackSuffix}` };
}

function buildOutcomeSummary(
  result: FillResult,
  copiedToClipboard: boolean,
  requestedAutoPost: boolean,
  requestedAutoNext: boolean,
): { notice: string; tone: 'success' | 'warning' | 'error' } {
  const clipboardSuffix = copiedToClipboard ? CLIPBOARD_COPIED_SUFFIX : '';

  if (result.needsRefresh) {
    return {
      tone: 'warning',
      notice: `รีเฟรชหน้า Classroom 1 ครั้ง${clipboardSuffix}`,
    };
  }

  if (result.reason === 'not_on_classroom') {
    return {
      tone: 'warning',
      notice: `ไม่ได้อยู่หน้า Classroom${clipboardSuffix}`,
    };
  }

  if (result.gradeSkipped && result.commentSkipped) {
    if (result.movedToNextStudent || (requestedAutoNext && result.movedToNextStudent === false)) {
      return formatAutoNextNotice(
        'มีคะแนนแล้ว',
        result.movedToNextStudent,
        requestedAutoNext,
        '',
        'ข้ามไปคนถัดไป',
      );
    }
    return {
      tone: 'warning',
      notice: 'ยังไม่มีคะแนนหรือคอมเมนต์',
    };
  }

  const gradeOk = result.gradeFilled || result.gradeSkipped;
  const commentOk = result.commentFilled || result.commentSkipped;
  if (gradeOk && commentOk) {
    if (result.commentFilled && requestedAutoPost) {
      if (result.commentPosted) {
        const prefix = result.gradeFilled ? 'กรอก + โพสต์แล้ว' : 'โพสต์แล้ว';
        return formatAutoNextNotice(
          prefix,
          result.movedToNextStudent,
          requestedAutoNext,
          ' (อย่าลืมส่งคืน)',
        );
      }
      return {
        tone: 'warning',
        notice: result.gradeFilled ? 'กรอกแล้ว กด Post เอง' : 'กรอกคอมเมนต์แล้ว กด Post เอง',
      };
    }
    if (result.gradeFilled && result.commentFilled) {
      return requestedAutoNext
        ? { tone: 'warning', notice: 'กรอกแล้ว ยังไม่โพสต์ (ไม่ข้ามคนถัดไป)' }
        : { tone: 'success', notice: 'กรอกคะแนน + คอมเมนต์แล้ว (อย่าลืมโพสต์/ส่งคืน)' };
    }
    if (result.gradeFilled) {
      return formatAutoNextNotice(
        'กรอกคะแนนแล้ว',
        result.movedToNextStudent,
        requestedAutoNext,
        ' (อย่าลืมส่งคืน)',
      );
    }
    return requestedAutoNext
      ? { tone: 'warning', notice: 'กรอกคอมเมนต์แล้ว ยังไม่โพสต์ (ไม่ข้ามคนถัดไป)' }
      : { tone: 'success', notice: 'กรอกคอมเมนต์แล้ว (อย่าลืมโพสต์)' };
  }

  if (result.gradeFilled && !result.commentFilled) {
    return {
      tone: 'warning',
      notice: copiedToClipboard
        ? `กรอกคะแนนแล้ว ไม่พบช่องคอมเมนต์${CLIPBOARD_COPIED_SUFFIX}`
        : 'กรอกคะแนนแล้ว ไม่พบช่องคอมเมนต์',
    };
  }

  if (!result.gradeFilled && result.commentFilled) {
    if (requestedAutoPost && result.commentPosted) {
      return {
        tone: 'warning',
        notice: 'โพสต์คอมเมนต์แล้ว ไม่พบช่องคะแนน',
      };
    }
    if (requestedAutoPost && !result.commentPosted) {
      return {
        tone: 'warning',
        notice: 'กรอกคอมเมนต์แล้ว ไม่พบช่องคะแนน และกด Post ไม่ได้',
      };
    }
    return {
      tone: 'warning',
      notice: 'กรอกคอมเมนต์แล้ว ไม่พบช่องคะแนน',
    };
  }

  if (result.reason === 'runtime_error') {
    return {
      tone: 'error',
      notice: `ติดต่อหน้าเว็บไม่ได้${clipboardSuffix}`,
    };
  }

  return {
    tone: 'warning',
    notice: `ไม่พบช่องคะแนนหรือคอมเมนต์${clipboardSuffix}`,
  };
}

export async function getClassroomStatus(
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<ClassroomStatus> {
  const response = await safeSend(runtimeSender, { type: 'GET_CLASSROOM_STATUS' });
  return response && typeof response === 'object'
    ? (response as ClassroomStatus)
    : createOfflineClassroomStatus();
}

export async function captureActiveTabScreenshot(
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<CaptureTabResult> {
  const response = await safeSend(runtimeSender, { type: 'CAPTURE_ACTIVE_TAB' });
  return response && typeof response === 'object' && 'ok' in response
    ? (response as CaptureTabResult)
    : { ok: false, error: CAPTURE_FALLBACK_ERROR };
}

export function setAgentCursorState(
  active?: boolean,
  label?: string,
  scale?: number,
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): void {
  void safeSend(runtimeSender, {
    type: 'SET_AGENT_CURSOR',
    ...(active !== undefined ? { active } : {}),
    ...(label ? { label } : {}),
    ...(typeof scale === 'number' ? { scale } : {}),
  });
}

export async function fetchClassroomFiles(
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<FetchClassroomFilesResult> {
  const response = await safeSend(runtimeSender, { type: 'FETCH_CLASSROOM_FILES' });
  return response && typeof response === 'object' && 'ok' in response
    ? (response as FetchClassroomFilesResult)
    : { ok: false, error: CAPTURE_FALLBACK_ERROR };
}

export async function navigateClassroomUrl(
  url: string,
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<boolean> {
  const response = await safeSend(runtimeSender, { type: 'NAVIGATE_CLASSROOM_URL', url });
  return Boolean(
    response && typeof response === 'object' && (response as { ok?: unknown }).ok === true,
  );
}

function buildRuntimeErrorResult(payload: FillClassroomPayload): FillResult {
  return {
    gradeFilled: false,
    commentFilled: false,
    gradeSkipped: payload.score === null,
    commentSkipped: !payload.commentText.trim(),
    detectedMaxScore: null,
    reason: 'runtime_error',
  };
}

export async function applyToClassroomWithFallback(
  payload: FillClassroomPayload,
  clipboardWriter: ClipboardWriter = defaultClipboardWriter,
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<ApplyOutcome> {
  const response = await safeSend(runtimeSender, { type: 'FILL_CLASSROOM', payload });
  const result =
    response && typeof response === 'object'
      ? (response as FillResult)
      : buildRuntimeErrorResult(payload);

  let copiedToClipboard = false;
  if (payload.commentText.trim().length > 0 && !result.commentFilled) {
    try {
      await clipboardWriter(payload.commentText);
      copiedToClipboard = true;
    } catch {
      copiedToClipboard = false;
    }
  }

  const { notice, tone } = buildOutcomeSummary(
    result,
    copiedToClipboard,
    Boolean(payload.autoPostComment),
    Boolean(payload.autoNextStudent),
  );
  return {
    result,
    copiedToClipboard,
    notice,
    tone,
  };
}

export function subscribeClassroomUpdates(
  handler: (status: ClassroomStatus) => void,
  eventSource?: RuntimeEventSource,
): () => void {
  const source: RuntimeEventSource | undefined =
    eventSource ??
    (typeof chrome !== 'undefined' && chrome.runtime?.onMessage
      ? chrome.runtime.onMessage
      : undefined);

  if (!source) {
    return () => {};
  }

  let active = true;
  let nextSeq = 0;
  let lastDeliveredSeq = 0;

  const listener: RuntimeMessageListener = (message, sender) => {
    if (!isClassroomStatusEvent(message)) {
      return;
    }

    const tab = extractSenderTab(sender);
    if (!tab) {
      // No sender.tab -> pushed directly from the background service worker.
      const seq = ++nextSeq;
      lastDeliveredSeq = seq;
      handler(message.status);
      return;
    }

    if (tab.active !== true) {
      return;
    }

    const getLastFocused =
      typeof chrome !== 'undefined' ? chrome.windows?.getLastFocused : undefined;

    if (typeof tab.windowId === 'number' && typeof getLastFocused === 'function') {
      const seq = ++nextSeq;
      const targetWindowId = tab.windowId;
      Promise.resolve(getLastFocused({ windowTypes: ['normal'] }))
        .then((win) => {
          if (!active || seq <= lastDeliveredSeq) return;
          if (typeof win?.id === 'number' && win.id !== targetWindowId) {
            return;
          }
          lastDeliveredSeq = seq;
          handler(message.status);
        })
        .catch(() => {
          if (active && seq > lastDeliveredSeq) {
            lastDeliveredSeq = seq;
            handler(message.status);
          }
        });
      return;
    }

    const seq = ++nextSeq;
    lastDeliveredSeq = seq;
    handler(message.status);
  };

  source.addListener(listener);
  return () => {
    active = false;
    source.removeListener(listener);
  };
}
