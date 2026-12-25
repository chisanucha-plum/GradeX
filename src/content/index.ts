import type { ClassroomStatus, RuntimeEvent, RuntimeRequest } from '../core/types';
import { getAgentCursor } from './agentCursor';
import { fillAndOptionallyPostClassroomFields, fillClassroomFields } from './filler';
import {
  activateAttachmentCard,
  collectClassroomFileRefs,
  extractClassroomFileRefs,
  findClassroomAttachmentCards,
  inspectClassroomPage,
} from './selectors';

interface ContentScriptOptions {
  doc?: Document;
  win?: Window;
  getHref?: () => string;
  debounceMs?: number;
  urlPollMs?: number;
  onMessageAddListener?: (
    listener: (
      message: RuntimeRequest,
      sender: unknown,
      sendResponse: (response: unknown) => void,
    ) => boolean | void,
  ) => void;
  sendMessage?: (message: RuntimeEvent) => Promise<unknown> | void;
}

interface ContentScriptController {
  cleanup: () => void;
}

function serializeStatus(status: ClassroomStatus): string {
  return JSON.stringify([
    status.onClassroom,
    status.canFillGrade,
    status.canFillComment,
    status.detectedMaxScore,
    status.existingGrade ?? null,
    status.studentKey,
    status.studentName ?? null,
    status.studentUrl ?? null,
    status.courseTitle ?? null,
    status.assignmentTitle ?? null,
    Boolean(status.isLateSubmission),
  ]);
}

function emitRuntimeEvent(
  sendMessage: (message: RuntimeEvent) => Promise<unknown> | void,
  status: ClassroomStatus,
): void {
  try {
    const maybePromise = sendMessage({ type: 'CLASSROOM_STATE_UPDATED', status });
    if (maybePromise && typeof (maybePromise as Promise<unknown>).catch === 'function') {
      (maybePromise as Promise<unknown>).catch(() => {
        // Side Panel may be closed ("Receiving end does not exist"); ignore harmlessly.
      });
    }
  } catch {
    // Ignore synchronous runtime disconnect errors.
  }
}

export function initClassroomContentScript(
  options: ContentScriptOptions = {},
): ContentScriptController {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const getHref = options.getHref ?? (() => win.location.href);
  const debounceMs = options.debounceMs ?? 150;
  const urlPollMs = options.urlPollMs ?? 200;

  const addListener =
    options.onMessageAddListener ??
    ((listener) => {
      if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
        chrome.runtime.onMessage.addListener(listener);
      }
    });

  const sendMessage =
    options.sendMessage ??
    ((event: RuntimeEvent) => {
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        return chrome.runtime.sendMessage(event);
      }
      return undefined;
    });

  let lastHref = getHref();
  const initialStatus = inspectClassroomPage(doc, lastHref);
  let lastStableStatus = initialStatus;
  let lastStatusKey = serializeStatus(initialStatus);
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let isCollectingFiles = false;
  let isScanningFiles = false;
  const isSuppressingStatus = () => isCollectingFiles || isScanningFiles;
  // Sync baseline after suppressed card-cycling so leaving the viewer on another attachment doesn't trigger a false student switch.
  const syncSuppressedStatus = () => {
    lastHref = getHref();
    lastStableStatus = inspectClassroomPage(doc, lastHref);
    lastStatusKey = serializeStatus(lastStableStatus);
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') {
      return;
    }
    if (message.type === 'PING_STATUS') {
      sendResponse(isSuppressingStatus() ? lastStableStatus : inspectClassroomPage(doc, getHref()));
      return;
    }
    if (message.type === 'EXTRACT_CLASSROOM_FILES') {
      const href = getHref();
      const initial = extractClassroomFileRefs(doc, href);
      const cards = findClassroomAttachmentCards(doc);
      if (cards.length < 2 || initial.length >= cards.length) {
        sendResponse(initial);
        return;
      }
      isCollectingFiles = true;
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      void collectClassroomFileRefs(doc, href)
        .then(sendResponse, () => sendResponse(initial))
        .finally(() => {
          isCollectingFiles = false;
          syncSuppressedStatus();
        });
      return true;
    }
    if (message.type === 'SET_AGENT_CURSOR') {
      const cursor = getAgentCursor(doc);
      if (typeof message.scale === 'number') {
        cursor.setScale(message.scale);
      }
      if (message.active === true) {
        isScanningFiles = true;
        if (debounceTimer !== null) {
          clearTimeout(debounceTimer);
          debounceTimer = null;
        }
        cursor.startScanning(message.label, {
          getFileCards: () => findClassroomAttachmentCards(doc),
          onClickCard: activateAttachmentCard,
        });
      } else if (message.active === false) {
        const wasScanning = isScanningFiles;
        isScanningFiles = false;
        cursor.stopScanning();
        if (wasScanning) {
          syncSuppressedStatus();
        }
      }
      sendResponse({ ok: true });
      return;
    }
    if (message.type === 'FILL_CLASSROOM') {
      if (isScanningFiles) {
        isScanningFiles = false;
        syncSuppressedStatus();
      }
      if (
        message.payload?.skipOnly ||
        message.payload?.autoPostComment ||
        message.payload?.autoNextStudent
      ) {
        void fillAndOptionallyPostClassroomFields(doc, message.payload).then(
          (result) => {
            sendResponse(result);
            if (result.movedToNextStudent) {
              scheduleCheck();
            }
          },
          () => {
            sendResponse(
              fillClassroomFields(doc, {
                ...message.payload,
                autoPostComment: false,
                autoNextStudent: false,
              }),
            );
          },
        );
        return true;
      }
      const syncResult = fillClassroomFields(doc, message.payload);
      if (syncResult.gradeFilled) {
        syncSuppressedStatus();
      }
      sendResponse(syncResult);
    }
  });

  emitRuntimeEvent(sendMessage, initialStatus);

  const flushStatusCheck = () => {
    debounceTimer = null;
    if (isSuppressingStatus()) return;
    const href = getHref();
    lastHref = href;
    const nextStatus = inspectClassroomPage(doc, href);
    const nextKey = serializeStatus(nextStatus);
    if (nextKey !== lastStatusKey) {
      lastStableStatus = nextStatus;
      lastStatusKey = nextKey;
      emitRuntimeEvent(sendMessage, nextStatus);
    }
  };

  const scheduleCheck = () => {
    if (isSuppressingStatus()) return;
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(flushStatusCheck, debounceMs);
  };

  const ObserverCtor =
    (win as Window & { MutationObserver?: typeof MutationObserver }).MutationObserver ??
    MutationObserver;
  const observer = new ObserverCtor(() => {
    scheduleCheck();
  });

  const targetNode = doc.body ?? doc.documentElement;
  if (targetNode) {
    observer.observe(targetNode, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'aria-label',
        'aria-hidden',
        'hidden',
        'style',
        'disabled',
        'readonly',
        'contenteditable',
      ],
    });
  }

  const onUrlEvent = () => scheduleCheck();
  win.addEventListener?.('popstate', onUrlEvent);
  win.addEventListener?.('hashchange', onUrlEvent);

  const urlInterval = setInterval(() => {
    const currentHref = getHref();
    if (currentHref !== lastHref) {
      lastHref = currentHref;
      if (debounceTimer === null) {
        scheduleCheck();
      }
    }
  }, urlPollMs);

  return {
    cleanup: () => {
      isCollectingFiles = false;
      isScanningFiles = false;
      observer.disconnect();
      getAgentCursor(doc).destroy();
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      clearInterval(urlInterval);
      win.removeEventListener?.('popstate', onUrlEvent);
      win.removeEventListener?.('hashchange', onUrlEvent);
    },
  };
}

if (
  typeof chrome !== 'undefined' &&
  Boolean(chrome.runtime?.onMessage) &&
  typeof document !== 'undefined' &&
  typeof window !== 'undefined'
) {
  initClassroomContentScript();
}
