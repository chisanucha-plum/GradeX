import type { FillClassroomPayload, FillResult } from '../core/types';
import { getAgentCursor } from './agentCursor';
import {
  detectMaxScore,
  findGradeInput,
  findNextStudentButton,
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
): {
  result: FillResult;
  gradeInput: HTMLInputElement | null;
  commentInput: HTMLTextAreaElement | HTMLElement | null;
} {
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
    gradeInput,
    commentInput: matchedCommentInput,
  };
}

export function fillClassroomFields(doc: Document, payload: FillClassroomPayload): FillResult {
  return fillClassroomFieldsInternal(doc, payload).result;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function blurGradeInput(el: HTMLInputElement): void {
  const hadFocus = el.ownerDocument?.activeElement === el;
  el.blur();
  if (!hadFocus) {
    const win = el.ownerDocument?.defaultView;
    const FocusEventCtor = win?.FocusEvent ?? FocusEvent;
    el.dispatchEvent(new FocusEventCtor('blur', { bubbles: false }));
    el.dispatchEvent(new FocusEventCtor('focusout', { bubbles: true }));
  }
}

interface FillActionOptions {
  maxWaitMs?: number;
  pollIntervalMs?: number;
  postSettleMaxWaitMs?: number;
  scoreSettleDelayMs?: number;
  nextStudentDelayMs?: number;
}

/**
 * Fills Grade and Private Comment fields, optionally posts the Private Comment,
 * and optionally advances to the next student (`>`).
 * Never clicks Google Classroom's Return (`ส่งคืน`) button.
 */
export async function fillAndOptionallyPostClassroomFields(
  doc: Document,
  payload: FillClassroomPayload,
  options: FillActionOptions = {},
): Promise<FillResult> {
  const cursor = getAgentCursor(doc);

  if (payload.skipOnly) {
    const gradeInput = findGradeInput(doc);
    const detectedMaxScore = detectMaxScore(doc, gradeInput);
    const nextBtn = findNextStudentButton(doc);
    if (nextBtn && isButtonEnabled(nextBtn)) {
      await cursor.moveTo(nextBtn, 'ข้าม (ตรวจแล้ว)', { click: true });
      const ViewMouseEvent = nextBtn.ownerDocument?.defaultView?.MouseEvent ?? MouseEvent;
      nextBtn.dispatchEvent(new ViewMouseEvent('mousedown', { bubbles: true, cancelable: true }));
      nextBtn.dispatchEvent(new ViewMouseEvent('mouseup', { bubbles: true, cancelable: true }));
      nextBtn.click();
      return {
        gradeFilled: false,
        commentFilled: false,
        gradeSkipped: true,
        commentSkipped: true,
        detectedMaxScore,
        movedToNextStudent: true,
      };
    }
    return {
      gradeFilled: false,
      commentFilled: false,
      gradeSkipped: true,
      commentSkipped: true,
      detectedMaxScore,
      movedToNextStudent: false,
    };
  }

  const { result, gradeInput, commentInput } = fillClassroomFieldsInternal(doc, payload);
  if (result.gradeFilled && gradeInput && payload.score !== null) {
    await cursor.moveTo(gradeInput, `กรอกคะแนน ${payload.score}`);
  }
  if (result.commentFilled && commentInput) {
    await cursor.moveTo(commentInput, 'กรอกคอมเมนต์');
  }
  const pollIntervalMs = options.pollIntervalMs ?? 30;
  let currentResult: FillResult = result;
  let waitedForPost = false;

  if (payload.autoPostComment && currentResult.commentFilled && commentInput) {
    const maxWaitMs = options.maxWaitMs ?? 500;
    const deadline = Date.now() + maxWaitMs;
    let posted = false;

    while (true) {
      const postBtn = findPrivateCommentPostButton(doc, commentInput);
      if (postBtn && isButtonEnabled(postBtn)) {
        await cursor.moveTo(postBtn, 'โพสต์คอมเมนต์', { click: true });
        postBtn.click();
        posted = true;
        break;
      }
      if (Date.now() >= deadline) {
        break;
      }
      await delay(pollIntervalMs);
    }

    currentResult = { ...currentResult, commentPosted: posted };
    if (posted && payload.autoNextStudent) {
      waitedForPost = true;
      const postSettleDeadline = Date.now() + (options.postSettleMaxWaitMs ?? 700);
      while (readCommentText(commentInput).length > 0 && Date.now() < postSettleDeadline) {
        await delay(pollIntervalMs);
      }
      const nextStudentDelayMs = options.nextStudentDelayMs ?? 80;
      if (nextStudentDelayMs > 0) {
        await delay(nextStudentDelayMs);
      }
    }
  }

  if (!payload.autoNextStudent) {
    return currentResult;
  }

  const gradeOk = currentResult.gradeFilled || currentResult.gradeSkipped;
  const commentOk = currentResult.commentFilled || currentResult.commentSkipped;
  const hasWork = currentResult.gradeFilled || currentResult.commentFilled;
  const commentSafelyHandled =
    !currentResult.commentFilled ||
    (Boolean(payload.autoPostComment) && currentResult.commentPosted === true);

  if (!gradeOk || !commentOk || !hasWork || !commentSafelyHandled) {
    return {
      ...currentResult,
      movedToNextStudent: false,
    };
  }

  if (!waitedForPost) {
    if (currentResult.gradeFilled && gradeInput) {
      blurGradeInput(gradeInput);
    }
    const scoreSettleDelayMs = options.scoreSettleDelayMs ?? 180;
    if (scoreSettleDelayMs > 0) {
      await delay(scoreSettleDelayMs);
    }
  }

  const nextBtn = findNextStudentButton(doc);
  if (nextBtn && isButtonEnabled(nextBtn)) {
    await cursor.moveTo(nextBtn, 'ไปคนถัดไป', { click: true });
    const ViewMouseEvent = nextBtn.ownerDocument?.defaultView?.MouseEvent ?? MouseEvent;
    nextBtn.dispatchEvent(new ViewMouseEvent('mousedown', { bubbles: true, cancelable: true }));
    nextBtn.dispatchEvent(new ViewMouseEvent('mouseup', { bubbles: true, cancelable: true }));
    nextBtn.click();
    return {
      ...currentResult,
      movedToNextStudent: true,
    };
  }

  return {
    ...currentResult,
    movedToNextStudent: false,
  };
}
