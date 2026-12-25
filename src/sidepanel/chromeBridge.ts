import type {
  CaptureTabResult,
  ClassroomStatus,
  FetchClassroomFilesResult,
  FillClassroomPayload,
  FillResult,
  RuntimeEvent,
  RuntimeRequest,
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

function defaultClassroomStatus(): ClassroomStatus {
  return {
    onClassroom: false,
    canFillGrade: false,
    canFillComment: false,
    detectedMaxScore: null,
    studentKey: null,
  };
}

function sendRuntimeMessage(request: RuntimeRequest): Promise<unknown> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    return Promise.reject(new Error('chrome.runtime.sendMessage is not available'));
  }
  return chrome.runtime.sendMessage(request);
}

async function defaultClipboardWriter(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  throw new Error('Clipboard API is not available');
}

function extractSenderTab(
  sender: unknown,
): { active?: unknown; windowId?: unknown } | null {
  if (!sender || typeof sender !== 'object') {
    return null;
  }
  const tab = (sender as { tab?: unknown }).tab;
  if (!tab || typeof tab !== 'object') {
    return null;
  }
  return tab as { active?: unknown; windowId?: unknown };
}

function isClassroomStatusEvent(message: unknown): message is RuntimeEvent {
  if (!message || typeof message !== 'object') {
    return false;
  }
  const candidate = message as { type?: unknown; status?: unknown };
  return (
    candidate.type === 'CLASSROOM_STATE_UPDATED' &&
    Boolean(candidate.status) &&
    typeof candidate.status === 'object'
  );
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
    if (result.movedToNextStudent) {
      return {
        tone: 'success',
        notice: 'มีคะแนนแล้ว • ข้ามไปคนถัดไป',
      };
    }
    if (requestedAutoNext && result.movedToNextStudent === false) {
      return {
        tone: 'success',
        notice: 'มีคะแนนแล้ว (ไม่พบคนถัดไป)',
      };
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
        if (result.movedToNextStudent) {
          return { tone: 'success', notice: `${prefix} • ไปคนถัดไป` };
        }
        if (requestedAutoNext && result.movedToNextStudent === false) {
          return { tone: 'success', notice: `${prefix} (ไม่พบคนถัดไป)` };
        }
        return { tone: 'success', notice: `${prefix} (อย่าลืมส่งคืน)` };
      }
      return {
        tone: 'warning',
        notice: result.gradeFilled ? 'กรอกแล้ว กด Post เอง' : 'กรอกคอมเมนต์แล้ว กด Post เอง',
      };
    }
    if (result.gradeFilled && result.commentFilled) {
      if (requestedAutoNext) {
        return {
          tone: 'warning',
          notice: 'กรอกแล้ว ยังไม่โพสต์ (ไม่ข้ามคนถัดไป)',
        };
      }
      return {
        tone: 'success',
        notice: 'กรอกคะแนน + คอมเมนต์แล้ว (อย่าลืมโพสต์/ส่งคืน)',
      };
    }
    if (result.gradeFilled) {
      if (result.movedToNextStudent) {
        return { tone: 'success', notice: 'กรอกคะแนนแล้ว • ไปคนถัดไป' };
      }
      if (requestedAutoNext && result.movedToNextStudent === false) {
        return { tone: 'success', notice: 'กรอกคะแนนแล้ว (ไม่พบคนถัดไป)' };
      }
      return {
        tone: 'success',
        notice: 'กรอกคะแนนแล้ว (อย่าลืมส่งคืน)',
      };
    }
    if (requestedAutoNext) {
      return {
        tone: 'warning',
        notice: 'กรอกคอมเมนต์แล้ว ยังไม่โพสต์ (ไม่ข้ามคนถัดไป)',
      };
    }
    return {
      tone: 'success',
      notice: 'กรอกคอมเมนต์แล้ว (อย่าลืมโพสต์)',
    };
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
  try {
    const response = await runtimeSender({ type: 'GET_CLASSROOM_STATUS' });
    if (response && typeof response === 'object') {
      return response as ClassroomStatus;
    }
    return defaultClassroomStatus();
  } catch {
    return defaultClassroomStatus();
  }
}

export async function captureActiveTabScreenshot(
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<CaptureTabResult> {
  try {
    const response = await runtimeSender({ type: 'CAPTURE_ACTIVE_TAB' });
    if (response && typeof response === 'object' && 'ok' in response) {
      return response as CaptureTabResult;
    }
    return { ok: false, error: CAPTURE_FALLBACK_ERROR };
  } catch {
    return { ok: false, error: CAPTURE_FALLBACK_ERROR };
  }
}

export function setAgentCursorState(
  active?: boolean,
  label?: string,
  scale?: number,
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): void {
  void runtimeSender({
    type: 'SET_AGENT_CURSOR',
    ...(active !== undefined ? { active } : {}),
    ...(label ? { label } : {}),
    ...(typeof scale === 'number' ? { scale } : {}),
  }).catch(() => {});
}

export async function fetchClassroomFiles(
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<FetchClassroomFilesResult> {
  try {
    const response = await runtimeSender({ type: 'FETCH_CLASSROOM_FILES' });
    if (response && typeof response === 'object' && 'ok' in response) {
      return response as FetchClassroomFilesResult;
    }
    return { ok: false, error: CAPTURE_FALLBACK_ERROR };
  } catch {
    return { ok: false, error: CAPTURE_FALLBACK_ERROR };
  }
}

export async function navigateClassroomUrl(
  url: string,
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<boolean> {
  try {
    const response = await runtimeSender({ type: 'NAVIGATE_CLASSROOM_URL', url });
    return Boolean(
      response &&
        typeof response === 'object' &&
        (response as { ok?: unknown }).ok === true,
    );
  } catch {
    return false;
  }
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
  let result: FillResult;
  try {
    const response = await runtimeSender({ type: 'FILL_CLASSROOM', payload });
    result =
      response && typeof response === 'object'
        ? (response as FillResult)
        : buildRuntimeErrorResult(payload);
  } catch {
    result = buildRuntimeErrorResult(payload);
  }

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
