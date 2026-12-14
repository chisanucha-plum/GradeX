import type { FillClassroomPayload, FillResult } from '../core/types';
import { detectMaxScore, findGradeInput, findPrivateCommentInput } from './selectors';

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

/**
 * Safely fills Grade and Private Comment fields in Google Classroom without ever clicking Post or Return.
 */
export function fillClassroomFields(doc: Document, payload: FillClassroomPayload): FillResult {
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

  if (trimmedComment.length === 0) {
    commentSkipped = true;
  } else {
    const commentInput = findPrivateCommentInput(doc);
    if (commentInput) {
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
    gradeFilled,
    commentFilled,
    gradeSkipped,
    commentSkipped,
    detectedMaxScore,
    ...(reason ? { reason } : {}),
  };
}
