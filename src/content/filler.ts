import type { FillClassroomPayload, FillResult } from '../core/types';
import {
  detectMaxScore,
  findGradeInput,
  findPrivateCommentInput,
  findPrivateCommentPostButton,
  isButtonEnabled,
} from './selectors';

function dispatchInputAndChange(el: HTMLElement, data: string): void {
  const win = el.ownerDocument?.defaultView;
  let inputEvent: Event;
  try {
    const InputEventCtor = win?.InputEvent ?? InputEvent;
    inputEvent = new InputEventCtor('input', {
      bubbles: true,
      inputType: 'insertText',
      data,
    });
  } catch {
    inputEvent = new Event('input', { bubbles: true });
  }

  el.dispatchEvent(inputEvent);
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function setNativeControlValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
): void {
  const proto =
    el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  el.focus();
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  dispatchInputAndChange(el, nextValue);
}

function tryExecCommandInsert(el: HTMLElement, nextValue: string): boolean {
  const doc = el.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || typeof doc.execCommand !== 'function') {
    return false;
  }
  try {
    el.focus();
    const sel = win?.getSelection?.();
    if (sel) {
      const range = doc.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    const ok = doc.execCommand('insertText', false, nextValue);
    if (ok && readCommentText(el) === nextValue.trim()) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function setContentEditableText(el: HTMLElement, nextValue: string): void {
  el.focus();
  if (tryExecCommandInsert(el, nextValue)) {
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  const hasNativeInnerText =
    typeof HTMLElement !== 'undefined' && 'innerText' in HTMLElement.prototype;
  if (hasNativeInnerText) {
    el.innerText = nextValue;
  } else {
    el.textContent = nextValue;
    if (Object.prototype.hasOwnProperty.call(el, 'innerText')) {
      el.innerText = nextValue;
    }
  }
  dispatchInputAndChange(el, nextValue);
}

function readCommentText(el: HTMLTextAreaElement | HTMLElement): string {
  if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
    return (el as HTMLTextAreaElement | HTMLInputElement).value.trim();
  }
  return (el.innerText || el.textContent || '').trim();
}

function fillClassroomFieldsInternal(
  doc: Document,
  payload: FillClassroomPayload,
): { result: FillResult; commentInput: HTMLTextAreaElement | HTMLElement | null } {
  const gradeInput = findGradeInput(doc);
  const detectedMaxScore = detectMaxScore(doc, gradeInput);

  let gradeFilled = false;
  let gradeSkipped = false;

  if (payload.score === null || typeof payload.score !== 'number' || !Number.isFinite(payload.score)) {
    gradeSkipped = true;
  } else if (gradeInput) {
    setNativeControlValue(gradeInput, String(payload.score));
    gradeFilled = true;
  }

  const trimmedComment = payload.commentText.trim();
  let commentFilled = false;
  let commentSkipped = false;
  let matchedCommentInput: HTMLTextAreaElement | HTMLElement | null = null;

  if (trimmedComment.length === 0) {
    commentSkipped = true;
  } else {
    const commentInput = findPrivateCommentInput(doc);
    if (commentInput) {
      matchedCommentInput = commentInput;
      const existing = readCommentText(commentInput);
      const nextComment =
        payload.commentFillMode === 'append' && existing.length > 0
          ? `${existing}\n${trimmedComment}`
          : trimmedComment;

      if (commentInput.tagName === 'TEXTAREA' || commentInput.tagName === 'INPUT') {
        setNativeControlValue(commentInput as HTMLTextAreaElement, nextComment);
      } else {
        setContentEditableText(commentInput, nextComment);
      }
      commentFilled = true;
    }
  }

  let reason: string | undefined;
  if (!gradeFilled && !gradeSkipped && !commentFilled && !commentSkipped) {
    reason = 'ไม่พบช่องกรอกคะแนนและช่อง Private Comment บนหน้านี้';
  } else if (!gradeFilled && !gradeSkipped) {
    reason = 'ไม่พบช่องกรอกคะแนน';
  } else if (!commentFilled && !commentSkipped) {
    reason = 'ไม่พบช่อง Private Comment';
  }

  return {
    result: {
      gradeFilled,
      commentFilled,
      gradeSkipped,
      commentSkipped,
      detectedMaxScore,
      ...(reason ? { reason } : {}),
    },
    commentInput: matchedCommentInput,
  };
}

/**
 * Safely fills Grade and Private Comment fields in Google Classroom without ever clicking Post or Return.
 */
export function fillClassroomFields(doc: Document, payload: FillClassroomPayload): FillResult {
  return fillClassroomFieldsInternal(doc, payload).result;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Fills Grade and Private Comment fields, and when `payload.autoPostComment` is true,
 * waits briefly for the Private Comment Post button to enable and clicks it once.
 * Never clicks Google Classroom's Return (`ส่งคืน`) button.
 */
export async function fillAndOptionallyPostClassroomFields(
  doc: Document,
  payload: FillClassroomPayload,
  options: { maxWaitMs?: number; pollIntervalMs?: number } = {},
): Promise<FillResult> {
  const { result, commentInput } = fillClassroomFieldsInternal(doc, payload);
  if (!payload.autoPostComment || !result.commentFilled || !commentInput) {
    return result;
  }

  const maxWaitMs = options.maxWaitMs ?? 500;
  const pollIntervalMs = options.pollIntervalMs ?? 50;
  const deadline = Date.now() + maxWaitMs;

  while (true) {
    const postBtn = findPrivateCommentPostButton(doc, commentInput);
    if (postBtn && isButtonEnabled(postBtn)) {
      postBtn.click();
      return {
        ...result,
        commentPosted: true,
      };
    }

    if (Date.now() >= deadline) {
      return {
        ...result,
        commentPosted: false,
      };
    }

    await delay(pollIntervalMs);
  }
}
