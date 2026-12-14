import type {
  CaptureTabResult,
  ClassroomStatus,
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

export interface RuntimeEventSource {
  addListener(listener: RuntimeMessageListener): void;
  removeListener(listener: RuntimeMessageListener): void;
}

const CAPTURE_FALLBACK_ERROR =
  'แท็บนี้แคปอัตโนมัติไม่ได้ — ใช้ Win+Shift+S แล้วกด Ctrl+V วางภาพที่นี่แทนได้ครับ';

const CLIPBOARD_COPIED_SUFFIX = ' — คัดลอกข้อความลงคลิปบอร์ดให้แล้ว กด Ctrl+V วางได้เลย';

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
): { notice: string; tone: 'success' | 'warning' | 'error' } {
  const clipboardSuffix = copiedToClipboard ? CLIPBOARD_COPIED_SUFFIX : '';

  if (result.needsRefresh) {
    return {
      tone: 'warning',
      notice: `กรุณารีเฟรชหน้า Google Classroom 1 ครั้ง${clipboardSuffix}`,
    };
  }

  if (result.reason === 'not_on_classroom') {
    return {
      tone: 'warning',
      notice: `ไม่ได้อยู่หน้า Google Classroom${clipboardSuffix}`,
    };
  }

  if (result.gradeSkipped && result.commentSkipped) {
    return {
      tone: 'warning',
      notice: 'ยังไม่ได้เลือกคะแนนหรือข้อความสำหรับกรอก',
    };
  }

  const gradeOk = result.gradeFilled || result.gradeSkipped;
  const commentOk = result.commentFilled || result.commentSkipped;
  if (gradeOk && commentOk) {
    if (result.commentFilled && requestedAutoPost) {
      if (result.commentPosted) {
        return {
          tone: 'success',
          notice: result.gradeFilled
            ? 'กรอกคะแนนและโพสต์ Private Comment เรียบร้อย — อย่าลืมกด Return/ส่งคืนงาน ด้วยตัวเองนะครับ'
            : 'โพสต์ Private Comment เรียบร้อย — อย่าลืมกด Return/ส่งคืนงาน ด้วยตัวเองนะครับ',
        };
      }
      return {
        tone: 'warning',
        notice: result.gradeFilled
          ? 'กรอกคะแนนและคอมเมนต์แล้ว แต่ปุ่ม Post ยังไม่พร้อมกดอัตโนมัติ (กรุณากด Post เอง)'
          : 'กรอกคอมเมนต์แล้ว แต่ปุ่ม Post ยังไม่พร้อมกดอัตโนมัติ (กรุณากด Post เอง)',
      };
    }
    if (result.gradeFilled && result.commentFilled) {
      return {
        tone: 'success',
        notice:
          'กรอกคะแนนและ Private Comment ลง Classroom แล้ว — อย่าลืมตรวจสอบและกด โพสต์/ส่งคืน ด้วยตัวเองนะครับ',
      };
    }
    if (result.gradeFilled) {
      return {
        tone: 'success',
        notice: 'กรอกคะแนนลง Classroom แล้ว — อย่าลืมตรวจสอบและกด โพสต์/ส่งคืน ด้วยตัวเองนะครับ',
      };
    }
    return {
      tone: 'success',
      notice: 'กรอก Private Comment ลง Classroom แล้ว — อย่าลืมตรวจสอบและกด โพสต์ ด้วยตัวเองนะครับ',
    };
  }

  if (result.gradeFilled && !result.commentFilled) {
    return {
      tone: 'warning',
      notice: copiedToClipboard
        ? `กรอกคะแนนแล้ว แต่ไม่พบช่อง Private Comment${CLIPBOARD_COPIED_SUFFIX}`
        : 'กรอกคะแนนแล้ว แต่ไม่พบช่อง Private Comment (กรุณาคัดลอกข้อความด้วยตนเอง)',
    };
  }

  if (!result.gradeFilled && result.commentFilled) {
    if (requestedAutoPost && result.commentPosted) {
      return {
        tone: 'warning',
        notice: 'โพสต์ Private Comment แล้ว แต่ไม่พบช่องกรอกคะแนนบนหน้านี้',
      };
    }
    if (requestedAutoPost && !result.commentPosted) {
      return {
        tone: 'warning',
        notice: 'กรอก Private Comment แล้ว แต่ไม่พบช่องกรอกคะแนน และกด Post อัตโนมัติไม่ได้',
      };
    }
    return {
      tone: 'warning',
      notice: 'กรอก Private Comment แล้ว แต่ไม่พบช่องกรอกคะแนนบนหน้านี้',
    };
  }

  if (result.reason === 'runtime_error') {
    return {
      tone: 'error',
      notice: `ไม่สามารถติดต่อส่วนขยายบนหน้าเว็บได้${clipboardSuffix}`,
    };
  }

  return {
    tone: 'warning',
    notice: `ไม่พบช่องกรอกคะแนนหรือ Private Comment บนหน้านี้${clipboardSuffix}`,
  };
}

/**
 * Queries the active tab's Google Classroom grading readiness via the background worker.
 */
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

/**
 * Captures the currently active browser tab screenshot via the background worker.
 */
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

/**
 * Sends grade & comment values to Classroom and copies the comment to clipboard if filling fails.
 */
export async function applyToClassroomWithFallback(
  payload: FillClassroomPayload,
  clipboardWriter: ClipboardWriter = defaultClipboardWriter,
  runtimeSender: RuntimeSender = sendRuntimeMessage,
): Promise<ApplyOutcome> {
  let result: FillResult;
  try {
    const response = await runtimeSender({ type: 'FILL_CLASSROOM', payload });
    if (response && typeof response === 'object') {
      result = response as FillResult;
    } else {
      result = {
        gradeFilled: false,
        commentFilled: false,
        gradeSkipped: payload.score === null,
        commentSkipped: !payload.commentText.trim(),
        detectedMaxScore: null,
        reason: 'runtime_error',
      };
    }
  } catch {
    result = {
      gradeFilled: false,
      commentFilled: false,
      gradeSkipped: payload.score === null,
      commentSkipped: !payload.commentText.trim(),
      detectedMaxScore: null,
      reason: 'runtime_error',
    };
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
  );
  return {
    result,
    copiedToClipboard,
    notice,
    tone,
  };
}

/**
 * Subscribes to `CLASSROOM_STATE_UPDATED` runtime events and returns an unsubscribe callback.
 */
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
