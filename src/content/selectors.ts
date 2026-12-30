import type { ClassroomFileKind, ClassroomFileRef, ClassroomStatus } from '../core/types';
import { getAgentCursor } from './agentCursor';

const GRADE_LABEL_TERMS = ['คะแนน', 'เกรด', 'grade', 'points', 'score'];
const GRADE_EXCLUSION_TERMS = [
  'ค้นหา',
  'search',
  'แก้ไขคะแนนเต็ม',
  'แก้ไขคะแนน',
  'เปลี่ยนคะแนนเต็ม',
  'ตั้งคะแนนเต็ม',
  'max points',
  'maximum points',
  'total points',
  'change total points',
  'edit max',
  'edit points',
];

const PRIVATE_COMMENT_TERMS = [
  'เพิ่มความคิดเห็นส่วนตัว',
  'ความคิดเห็นส่วนตัว',
  'add private comment',
  'private comment',
];

const CLASS_COMMENT_EXCLUSION_TERMS = [
  'ความคิดเห็นในชั้นเรียน',
  'เพิ่มความคิดเห็นในชั้นเรียน',
  'class comment',
  'comments to class',
  'add class comment',
];

const ALLOWED_GRADE_INPUT_TYPES = new Set(['', 'text', 'number', 'tel']);
const DENOMINATOR_REGEX = /(?:^|[^\d/])\/\s*(\d+(?:\.\d+)?)(?=\s|$|[^\d./])/;

function getAriaReferencedText(el: Element, attr: 'aria-labelledby' | 'aria-describedby'): string {
  const raw = el.getAttribute(attr);
  if (!raw || !raw.trim()) return '';
  const doc = el.ownerDocument;
  if (!doc) return '';
  return raw
    .trim()
    .split(/\s+/)
    .map((id) => doc.getElementById(id)?.textContent?.trim() ?? '')
    .filter(Boolean)
    .join(' ');
}

function getAssociatedLabelText(el: Element): string {
  const parts: string[] = [];
  const doc = el.ownerDocument;
  const id = el.getAttribute('id');
  if (doc && id) {
    const labels = Array.from(doc.querySelectorAll('label[for]'));
    for (const label of labels) {
      if (label.getAttribute('for') === id && label.textContent?.trim()) {
        parts.push(label.textContent.trim());
      }
    }
  }
  const wrappingLabel = el.closest('label');
  if (wrappingLabel && wrappingLabel !== el) {
    const labelCloneText = wrappingLabel.textContent?.trim();
    if (labelCloneText) {
      parts.push(labelCloneText);
    }
  }
  return parts.join(' ');
}

function getDescriptorText(el: Element): string {
  return [
    el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),
    el.getAttribute('data-placeholder'),
    el.getAttribute('aria-placeholder'),
    el.getAttribute('title'),
    el.getAttribute('name'),
    getAriaReferencedText(el, 'aria-labelledby'),
    getAriaReferencedText(el, 'aria-describedby'),
    getAssociatedLabelText(el),
  ]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(' ')
    .toLowerCase();
}

function includesAnyTerm(text: string, terms: string[]): boolean {
  return terms.some((term) => text.includes(term));
}

function isExcludedGradeInput(input: HTMLInputElement): boolean {
  const type = (input.getAttribute('type') ?? '').trim().toLowerCase();
  if (!ALLOWED_GRADE_INPUT_TYPES.has(type)) {
    return true;
  }
  if (input.getAttribute('role')?.toLowerCase() === 'searchbox') {
    return true;
  }
  if (input.closest('[role="search"], form[role="search"]') !== null) {
    return true;
  }
  const descriptor = getDescriptorText(input);
  if (includesAnyTerm(descriptor, PRIVATE_COMMENT_TERMS)) {
    return true;
  }
  const isStandaloneMaxLabel = [
    input.getAttribute('aria-label'),
    input.getAttribute('placeholder'),
    input.getAttribute('title'),
  ].some((v) => v?.trim().toLowerCase() === 'คะแนนเต็ม');
  if (isStandaloneMaxLabel) {
    return true;
  }
  return includesAnyTerm(descriptor, GRADE_EXCLUSION_TERMS);
}

function extractDenominatorFromText(text: string | null | undefined): number | null {
  if (!text) return null;
  const match = text.match(DENOMINATOR_REGEX);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function isElementVisible(el: Element): boolean {
  if (el.tagName === 'INPUT' && (el.getAttribute('type') ?? '').trim().toLowerCase() === 'hidden') {
    return false;
  }
  if ('disabled' in el && Boolean((el as HTMLInputElement).disabled)) {
    return false;
  }
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled')?.toLowerCase() === 'true') {
    return false;
  }
  if ('readOnly' in el && Boolean((el as HTMLInputElement).readOnly)) {
    return false;
  }
  if (el.hasAttribute('readonly') || el.getAttribute('aria-readonly')?.toLowerCase() === 'true') {
    return false;
  }
  return isElementDisplayed(el);
}

function readExistingGrade(gradeInput: HTMLInputElement | null): number | null {
  if (!gradeInput) return null;
  const raw = (gradeInput.value ?? '').trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function detectMaxScore(doc: Document, gradeInput?: HTMLInputElement | null): number | null {
  const target = gradeInput === undefined ? findGradeInput(doc) : gradeInput;
  if (!target) {
    return null;
  }

  const siblings: Array<Element | null> = [target.nextElementSibling, target.previousElementSibling];
  for (const sibling of siblings) {
    if (sibling && isElementVisible(sibling)) {
      const found = extractDenominatorFromText(sibling.textContent);
      if (found !== null) {
        return found;
      }
    }
  }

  let container: Element | null = target.parentElement;
  for (let depth = 0; depth < 3 && container; depth++) {
    if (container === doc.body || container === doc.documentElement) {
      break;
    }
    const text = container.textContent ?? '';
    if (text.length <= 120) {
      const found = extractDenominatorFromText(text);
      if (found !== null) {
        return found;
      }
    }
    container = container.parentElement;
  }

  return null;
}

export function findGradeInput(doc: Document): HTMLInputElement | null {
  const candidates = Array.from(doc.querySelectorAll('input')).filter(
    (input) => isElementVisible(input) && !isExcludedGradeInput(input),
  );

  const labelMatches = candidates.filter((input) =>
    includesAnyTerm(getDescriptorText(input), GRADE_LABEL_TERMS),
  );

  if (labelMatches.length > 0) {
    const preferred =
      labelMatches.find(
        (input) =>
          detectMaxScore(doc, input) !== null ||
          input.closest('aside, [role="complementary"]') !== null,
      ) ?? labelMatches[0];
    return preferred;
  }

  const proximityMatch = candidates.find((input) => detectMaxScore(doc, input) !== null);
  return proximityMatch ?? null;
}

function collectNearbyShortLabels(
  el: Element,
  stopAtElement: Element | null,
  maxDepth = 5,
): string[] {
  const doc = el.ownerDocument;
  const labels: string[] = [];
  let cur: Element | null = el.parentElement;

  for (let depth = 0; depth < maxDepth && cur && cur !== doc?.body && cur !== doc?.documentElement; depth++) {
    if (stopAtElement && cur.contains(stopAtElement)) {
      break;
    }

    const candidates = Array.from(
      cur.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"], label, span, div, p'),
    );
    const layerParts: string[] = [];
    for (const node of candidates) {
      if (node === el || el.contains(node) || node.contains(el)) {
        continue;
      }
      if (node.querySelector('input, textarea, [contenteditable]')) {
        continue;
      }
      const text = node.textContent?.trim();
      if (text && text.length <= 80) {
        layerParts.push(text.toLowerCase());
      }
    }
    if (layerParts.length > 0) {
      labels.push(layerParts.join(' '));
    }
    cur = cur.parentElement;
  }

  return labels;
}

function getContainerHeadingText(el: Element): string {
  const section = el.closest('section, [role="region"], article, fieldset') ?? el.parentElement;
  if (!section) return '';
  const headings = Array.from(
    section.querySelectorAll('h1, h2, h3, h4, h5, h6, [role="heading"], label'),
  );
  return headings
    .map((h) => h.textContent ?? '')
    .join(' ')
    .toLowerCase();
}

function isExcludedClassComment(el: Element, gradeInput: HTMLInputElement | null): boolean {
  const descriptor = getDescriptorText(el);
  if (includesAnyTerm(descriptor, CLASS_COMMENT_EXCLUSION_TERMS)) {
    return true;
  }

  const nearbyLayers = collectNearbyShortLabels(el, gradeInput, 4);
  for (const layerText of nearbyLayers) {
    const hasPrivate = includesAnyTerm(layerText, PRIVATE_COMMENT_TERMS);
    const hasClass = includesAnyTerm(layerText, CLASS_COMMENT_EXCLUSION_TERMS);
    if (hasPrivate) {
      return false;
    }
    if (hasClass) {
      return true;
    }
  }

  const headingText = getContainerHeadingText(el);
  if (
    includesAnyTerm(headingText, CLASS_COMMENT_EXCLUSION_TERMS) &&
    !includesAnyTerm(headingText, PRIVATE_COMMENT_TERMS)
  ) {
    return true;
  }
  return false;
}

function isEditableCommentCandidate(el: Element): boolean {
  if (el.tagName === 'TEXTAREA') {
    return true;
  }
  if (el.tagName === 'INPUT') {
    const type = (el.getAttribute('type') ?? '').trim().toLowerCase();
    return type === '' || type === 'text';
  }
  const ce = el.getAttribute('contenteditable');
  if (ce !== null && ce.trim().toLowerCase() !== 'false') {
    return true;
  }
  return el.getAttribute('role')?.trim().toLowerCase() === 'textbox';
}

const PRIVATE_POST_BUTTON_EXCLUSIONS = [
  'return',
  'ส่งคืน',
  'cancel',
  'ยกเลิก',
  'delete',
  'ลบ',
  'edit',
  'แก้ไข',
  'class comment',
  'ความคิดเห็นในชั้นเรียน',
];

function isElementDisplayed(el: Element): boolean {
  const win = el.ownerDocument?.defaultView ?? null;
  let current: Element | null = el;
  while (current) {
    if (current.hasAttribute('hidden') || current.getAttribute('aria-hidden')?.toLowerCase() === 'true') {
      return false;
    }
    const htmlEl = current as HTMLElement;
    const inlineDisplay = htmlEl.style?.display?.toLowerCase();
    const inlineVisibility = htmlEl.style?.visibility?.toLowerCase();
    if (inlineDisplay === 'none' || inlineVisibility === 'hidden' || inlineVisibility === 'collapse') {
      return false;
    }
    if (win) {
      const computed = win.getComputedStyle(current);
      if (
        computed.display === 'none' ||
        computed.visibility === 'hidden' ||
        computed.visibility === 'collapse'
      ) {
        return false;
      }
    }
    current = current.parentElement;
  }
  return true;
}

export function isButtonEnabled(el: Element): boolean {
  if (!isElementDisplayed(el)) {
    return false;
  }
  if ('disabled' in el && Boolean((el as HTMLButtonElement).disabled)) {
    return false;
  }
  if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled')?.toLowerCase() === 'true') {
    return false;
  }
  return true;
}

function isPostButtonCandidate(el: Element): boolean {
  const combined = `${getDescriptorText(el)} ${(el.textContent ?? '').trim().toLowerCase()}`.trim();
  if (!combined) return false;
  if (includesAnyTerm(combined, PRIVATE_POST_BUTTON_EXCLUSIONS)) {
    return false;
  }
  const exactOrPrefix = [
    el.textContent?.trim().toLowerCase() ?? '',
    el.getAttribute('aria-label')?.trim().toLowerCase() ?? '',
    el.getAttribute('title')?.trim().toLowerCase() ?? '',
  ].filter(Boolean);

  return exactOrPrefix.some(
    (label) =>
      label === 'post' ||
      label === 'โพสต์' ||
      label.startsWith('post ') ||
      label.startsWith('โพสต์') ||
      label === 'post private comment' ||
      label === 'โพสต์ความคิดเห็นส่วนตัว',
  );
}

const NEXT_STUDENT_TERMS = [
  'next student',
  'next submission',
  'นักเรียนถัดไป',
  'นักเรียนคนถัดไป',
  'ผู้เรียนถัดไป',
  'งานถัดไป',
  'คนถัดไป',
];

const NEXT_STUDENT_EXCLUSIONS = [
  'return',
  'ส่งคืน',
  'previous',
  'prev',
  'ก่อนหน้า',
  'ย้อนกลับ',
  'back',
  'close',
  'ปิด',
  'next page',
  'หน้าถัดไป',
  'next file',
  'ไฟล์ถัดไป',
  'next attachment',
  'ไฟล์แนบถัดไป',
  'next slide',
  'สไลด์ถัดไป',
  'delete',
  'ลบ',
  'post',
  'โพสต์',
  'save',
  'บันทึก',
];

const NEXT_ICON_REGEX = /^(?:chevron_right|navigate_next|keyboard_arrow_right|arrow_forward_ios|>|›)$/i;
const PREV_OR_NEXT_ICON_REGEX =
  /^(?:chevron_left|chevron_right|navigate_before|navigate_next|keyboard_arrow_left|keyboard_arrow_right|arrow_back_ios|arrow_forward_ios|<|>|‹|›)$/i;

function getButtonLabelBundle(el: Element): string {
  return [
    getDescriptorText(el),
    el.getAttribute('data-tooltip')?.toLowerCase() ?? '',
    (el.textContent ?? '').trim().toLowerCase(),
  ]
    .filter(Boolean)
    .join(' ');
}

const STUDENT_COMBOBOX_SELECTORS = [
  'header [role="combobox"], header button[aria-haspopup="listbox"]',
  '[role="banner"] [role="combobox"], [role="banner"] button[aria-haspopup="listbox"]',
  '[role="combobox"], button[aria-haspopup="listbox"]',
];

function isSearchControl(el: Element): boolean {
  const desc = getDescriptorText(el);
  return desc.includes('ค้นหา') || desc.includes('search');
}

function findStudentSelectorControl(doc: Document): Element | null {
  for (const selector of STUDENT_COMBOBOX_SELECTORS) {
    for (const el of Array.from(doc.querySelectorAll(selector))) {
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') continue;
      if (!isElementDisplayed(el) || isSearchControl(el)) continue;
      if (isExcludedStudentPickerElement(el)) continue;
      const text = extractVisibleControlText(el);
      if (text && isExcludedStudentPickerLabel(text)) continue;
      return el;
    }
  }
  return null;
}

// Excludes Return, Previous, and attachment navigation so auto-next never triggers destructive clicks.
export function findNextStudentButton(doc: Document): HTMLElement | null {
  const root = doc.body ?? doc.documentElement;
  if (!root) return null;

  const allButtons = Array.from(root.querySelectorAll('button, [role="button"]')).filter(
    (el) =>
      isElementDisplayed(el) &&
      el.closest('[role="listbox"], [role="menu"]') === null,
  );

  for (const btn of allButtons) {
    const combined = getButtonLabelBundle(btn);
    if (!combined || includesAnyTerm(combined, NEXT_STUDENT_EXCLUSIONS)) {
      continue;
    }
    if (includesAnyTerm(combined, NEXT_STUDENT_TERMS)) {
      return btn as HTMLElement;
    }
  }

  const studentControl = findStudentSelectorControl(doc);
  if (!studentControl) {
    return null;
  }

  const headerBoundary = studentControl.closest('header, [role="banner"]');
  let container: Element | null = studentControl.parentElement;
  for (let depth = 0; depth < 6 && container && container !== doc.body && container !== doc.documentElement; depth++) {
    const followingButtons = Array.from(container.querySelectorAll('button, [role="button"]')).filter(
      (btn) => {
        if (btn === studentControl || studentControl.contains(btn)) return false;
        if (!isElementDisplayed(btn)) return false;
        if (!(studentControl.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING)) {
          return false;
        }
        const combined = getButtonLabelBundle(btn);
        return !includesAnyTerm(combined, NEXT_STUDENT_EXCLUSIONS);
      },
    );

    const explicitNext = followingButtons.find((btn) => {
      const text = (btn.textContent ?? '').trim().toLowerCase();
      const aria = (btn.getAttribute('aria-label') ?? '').trim().toLowerCase();
      const tooltip = (btn.getAttribute('data-tooltip') ?? '').trim().toLowerCase();
      return (
        aria === 'next' ||
        aria === 'ถัดไป' ||
        aria.includes('next student') ||
        tooltip === 'next' ||
        tooltip === 'ถัดไป' ||
        tooltip.includes('next student') ||
        NEXT_ICON_REGEX.test(text)
      );
    });
    if (explicitNext) {
      return explicitNext as HTMLElement;
    }

    const iconPair = followingButtons.filter((btn) => {
      const text = (btn.textContent ?? '').trim();
      return text.length === 0 || PREV_OR_NEXT_ICON_REGEX.test(text);
    });
    if (iconPair.length >= 2) {
      return iconPair[1] as HTMLElement;
    }

    if (container === headerBoundary) {
      break;
    }
    container = container.parentElement;
  }

  return null;
}

/**
 * Finds the Private Comment Post (`Post` / `โพสต์`) button scoped strictly to the container
 * around `commentInput`. Never matches `Return` / `ส่งคืน` or Class Comment buttons.
 */
export function findPrivateCommentPostButton(
  doc: Document,
  commentInput?: Element | null,
): HTMLElement | null {
  const target = commentInput === undefined ? findPrivateCommentInput(doc) : commentInput;
  if (!target) {
    return null;
  }

  const gradeInput = findGradeInput(doc);
  let cur: Element | null = target.parentElement;

  for (let depth = 0; depth < 5 && cur && cur !== doc.body && cur !== doc.documentElement; depth++) {
    if (gradeInput && cur.contains(gradeInput)) {
      break;
    }

    const buttons = Array.from(cur.querySelectorAll('button, [role="button"]')) as HTMLElement[];
    for (const btn of buttons) {
      if (btn === target || target.contains(btn)) {
        continue;
      }
      if (!isElementDisplayed(btn)) {
        continue;
      }
      if (isPostButtonCandidate(btn)) {
        return btn;
      }
    }

    cur = cur.parentElement;
  }

  return null;
}

/**
 * Finds the Private Comment input (`<textarea>`, `[contenteditable]`, `[role="textbox"]`, or `<input>`)
 * in Thai or English Google Classroom UI (classic and Material 3).
 */
export function findPrivateCommentInput(
  doc: Document,
  precomputedGradeInput?: HTMLInputElement | null,
): HTMLTextAreaElement | HTMLElement | null {
  const gradeInput =
    precomputedGradeInput === undefined ? findGradeInput(doc) : precomputedGradeInput;
  const rawCandidates = Array.from(
    doc.querySelectorAll(
      'textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], input[type="text"], input:not([type])',
    ),
  ) as Array<HTMLTextAreaElement | HTMLElement>;

  const candidates = rawCandidates.filter(
    (el) =>
      el !== gradeInput &&
      isEditableCommentCandidate(el) &&
      isElementVisible(el) &&
      el.getAttribute('role')?.toLowerCase() !== 'searchbox' &&
      el.closest('[role="search"], form[role="search"]') === null &&
      !isExcludedClassComment(el, gradeInput),
  );

  const labelMatches = candidates.filter((el) =>
    includesAnyTerm(getDescriptorText(el), PRIVATE_COMMENT_TERMS),
  );

  if (labelMatches.length > 0) {
    return (
      labelMatches.find(
        (el) =>
          el.tagName === 'TEXTAREA' ||
          el.getAttribute('role') === 'textbox' ||
          el.hasAttribute('contenteditable'),
      ) ?? labelMatches[0]
    );
  }

  const nearbyMatch = candidates.find((el) => {
    const nearbyLayers = collectNearbyShortLabels(el, gradeInput, 5);
    if (nearbyLayers.some((layer) => includesAnyTerm(layer, PRIVATE_COMMENT_TERMS))) {
      return true;
    }

    const isTextbox =
      el.tagName === 'TEXTAREA' ||
      el.getAttribute('role') === 'textbox' ||
      el.hasAttribute('contenteditable');
    if (!isTextbox) return false;

    const headingText = getContainerHeadingText(el);
    return includesAnyTerm(headingText, PRIVATE_COMMENT_TERMS);
  });

  return nearbyMatch ?? null;
}

const STUDENT_PICKER_CONTROL_RE =
  /^(?:(?:return|previous|next|menu|settings|sort(?:\s+by)?|filter(?:\s+by)?)(?:\b|$)|(?:ส่งคืน|ก่อนหน้า|ถัดไป|เมนู|ตั้งค่า|เรียงตาม|เรียงลำดับ|จัดเรียง|ตัวกรอง))/i;
const TRAILING_DROPDOWN_ICON_RE =
  /\s*(?:arrow_drop_down|keyboard_arrow_down|expand_more|unfold_more)\s*$/i;

function isExcludedStudentPickerLabel(text: string): boolean {
  const normalized = text.trim().replace(/_/g, ' ');
  return STUDENT_PICKER_CONTROL_RE.test(normalized);
}

function isExcludedStudentPickerElement(el: Element): boolean {
  const descriptor = getDescriptorText(el);
  return descriptor.length > 0 && isExcludedStudentPickerLabel(descriptor);
}

function extractVisibleControlText(el: Element): string {
  const parts: string[] = [];
  const collect = (node: Node) => {
    if (node.nodeType === 3) {
      if (node.textContent) parts.push(node.textContent);
      return;
    }
    if (node.nodeType !== 1) return;
    const childEl = node as Element;
    if (childEl !== el && childEl.getAttribute('aria-hidden')?.toLowerCase() === 'true') {
      return;
    }
    for (const child of Array.from(childEl.childNodes)) {
      collect(child);
    }
  };
  collect(el);
  return parts
    .join(' ')
    .replace(/\s+/g, ' ')
    .replace(TRAILING_DROPDOWN_ICON_RE, '')
    .trim();
}

function detectStudentName(doc: Document): string {
  const selectors = [
    '[data-student-name]',
    '[data-student-id]',
    ...STUDENT_COMBOBOX_SELECTORS.slice(0, 2),
    'header [aria-haspopup="listbox"], nav [aria-haspopup="listbox"]',
    '[aria-label*="นักเรียน"], [aria-label*="student" i]',
    STUDENT_COMBOBOX_SELECTORS[2],
  ];

  for (const selector of selectors) {
    for (const el of Array.from(doc.querySelectorAll(selector))) {
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') continue;
      if (!isElementVisible(el) || isSearchControl(el)) continue;
      if (isExcludedStudentPickerElement(el)) continue;

      if (el.tagName === 'SELECT') {
        const selected = (el as HTMLSelectElement).selectedOptions?.[0]?.textContent
          ?.replace(/\s+/g, ' ')
          .trim();
        if (selected && !isExcludedStudentPickerLabel(selected)) {
          return selected;
        }
        continue;
      }

      const text = extractVisibleControlText(el);
      if (text.length >= 2 && text.length <= 120 && !isExcludedStudentPickerLabel(text)) {
        return text;
      }

      const attrName =
        el.getAttribute('data-student-name')?.trim() ||
        el.getAttribute('data-student-id')?.trim();
      if (attrName) return attrName;
    }
  }

  return '';
}

function isClassroomUrl(href: string): URL | null {
  try {
    const url = new URL(href);
    return url.hostname === 'classroom.google.com' ? url : null;
  } catch {
    return null;
  }
}

export function detectStudentKey(
  doc: Document,
  href: string,
  precomputed?: { studentName?: string; hasGradingInputs?: boolean },
): string | null {
  const url = isClassroomUrl(href);
  if (!url) {
    return null;
  }

  // Keep only student-identifying URL parts so switching between a student's own attachments doesn't reset grading state.
  const subParam = url.searchParams.get('submissionId');
  const studentHash = /^#u=/i.test(url.hash) ? url.hash : '';
  const urlPart = `${url.pathname}${subParam ? `?submissionId=${subParam}` : ''}${studentHash}`;
  const studentName = precomputed?.studentName ?? detectStudentName(doc);
  const hasSubmissionUrl = /\/(submissions|g\/tg|student)\b|submissionId=|#u=/i.test(urlPart);
  const hasGradingInputs =
    precomputed?.hasGradingInputs ??
    (findGradeInput(doc) !== null || findPrivateCommentInput(doc) !== null);

  if (!studentName && !hasSubmissionUrl && !hasGradingInputs) {
    return null;
  }

  return studentName ? `${urlPart}|${studentName}` : urlPart;
}

const LATE_STATUS_REGEX =
  /^(?:done late|turned in late|handed in late|submitted late|late submission|ส่งช้า|ส่งงานช้า|เสร็จสิ้นล่าช้า|ส่งล่าช้า)$/i;

function findPrivateCommentCard(
  doc: Document,
  commentInput: Element | null,
  gradeInput: HTMLInputElement | null,
): Element | null {
  if (!commentInput) return null;
  let card: Element | null = commentInput.parentElement;
  let best: Element | null = card;
  for (let depth = 0; depth < 5 && card && card !== doc.body && card !== doc.documentElement; depth++) {
    if (gradeInput && card.contains(gradeInput)) {
      break;
    }
    best = card;
    card = card.parentElement;
  }
  return best;
}

export function detectLateSubmission(
  doc: Document,
  gradeInput?: HTMLInputElement | null,
  commentInput?: Element | null,
): boolean {
  const resolvedGrade = gradeInput === undefined ? findGradeInput(doc) : gradeInput;
  const resolvedComment = commentInput === undefined ? findPrivateCommentInput(doc) : commentInput;
  const privateCommentCard = findPrivateCommentCard(doc, resolvedComment, resolvedGrade);

  const root = doc.body ?? doc.documentElement;
  if (!root) return false;

  const nodes = Array.from(root.querySelectorAll('span, div, p, strong, em, small, [role="status"]'));
  for (const el of nodes) {
    if (el.children.length > 0) {
      continue;
    }
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
    if (!text || text.length > 40 || !LATE_STATUS_REGEX.test(text)) {
      continue;
    }
    if (!isElementDisplayed(el)) {
      continue;
    }
    if (
      el.closest(
        'input, textarea, [contenteditable], [role="textbox"], nav, [role="navigation"], [role="listbox"], [role="menu"], [role="option"], option, a[href]',
      ) !== null
    ) {
      continue;
    }
    if (privateCommentCard && privateCommentCard.contains(el)) {
      continue;
    }
    return true;
  }

  return false;
}

function extractUrlIds(url: URL): { courseId: string | null; assignmentId: string | null } {
  const path = url.pathname;
  const standardMatch = path.match(/\/c\/([^/]+)(?:\/a\/([^/]+))?/);
  if (standardMatch) {
    return {
      courseId: standardMatch[1] ?? null,
      assignmentId: standardMatch[2] ?? null,
    };
  }
  const graderMatch = path.match(/\/g\/tg\/([^/]+)\/([^/]+)/);
  if (graderMatch) {
    return {
      courseId: graderMatch[1] ?? null,
      assignmentId: graderMatch[2] ?? null,
    };
  }
  return { courseId: null, assignmentId: null };
}

function extractPrimaryLinkText(el: Element): string {
  const childElements = Array.from(el.children).filter((child) => isElementDisplayed(child));
  if (childElements.length >= 2) {
    for (const child of childElements) {
      const text = (child.textContent ?? '').trim().replace(/\s+/g, ' ');
      if (text) return text;
    }
  }
  return (el.textContent ?? '').trim().replace(/\s+/g, ' ');
}

function cleanDocumentTitle(rawTitle: string): string {
  return rawTitle
    .replace(/\s*[-–|]\s*google classroom\s*$/i, '')
    .replace(/\s*[-–|]\s*classroom\s*$/i, '')
    .trim();
}

export function detectClassroomContext(
  doc: Document,
  href: string,
): { courseTitle: string | null; assignmentTitle: string | null } {
  const url = isClassroomUrl(href);
  if (!url) {
    return { courseTitle: null, assignmentTitle: null };
  }

  const { courseId, assignmentId } = extractUrlIds(url);
  const root = doc.body ?? doc.documentElement;
  let courseTitle: string | null = null;
  let assignmentTitle: string | null = null;

  if (root) {
    const headerScope = root.querySelector('header, [role="banner"]') ?? root;
    const links = Array.from(headerScope.querySelectorAll('a[href]')).filter(
      (a) => isElementDisplayed(a) && a.closest('nav, [role="navigation"]') === null,
    );

    const stripQueryAndHash = (rawHref: string): string => rawHref.split(/[?#]/)[0];

    const courseLinks = links.filter((a) => {
      const linkPath = stripQueryAndHash(a.getAttribute('href') ?? '');
      return /\/c\/[^/]+\/?$/.test(linkPath) && !/\/a\//.test(linkPath);
    });

    const matchedCourseLink =
      (courseId
        ? courseLinks.find((a) => {
            const linkPath = stripQueryAndHash(a.getAttribute('href') ?? '');
            return linkPath.endsWith(`/c/${courseId}`) || linkPath.endsWith(`/c/${courseId}/`);
          })
        : undefined) ?? courseLinks[0];

    if (matchedCourseLink) {
      const text = extractPrimaryLinkText(matchedCourseLink);
      if (text && !/^(google\s+)?classroom$/i.test(text)) {
        courseTitle = text;
      }
    }

    const assignmentLinks = links.filter((a) => {
      const linkPath = stripQueryAndHash(a.getAttribute('href') ?? '');
      return /\/a\/[^/]+/.test(linkPath);
    });
    const matchedAssignmentLink =
      (assignmentId
        ? assignmentLinks.find((a) => {
            const linkPath = stripQueryAndHash(a.getAttribute('href') ?? '');
            return (
              linkPath.includes(`/a/${assignmentId}/`) || linkPath.endsWith(`/a/${assignmentId}`)
            );
          })
        : undefined) ?? assignmentLinks[0];

    if (matchedAssignmentLink) {
      const text = extractPrimaryLinkText(matchedAssignmentLink);
      if (text) {
        assignmentTitle = text;
      }
    }
  }

  const cleanedTitle = cleanDocumentTitle(doc.title ?? '');
  if (cleanedTitle && !/^(google\s+)?classroom$/i.test(cleanedTitle)) {
    const isAssignmentOrSubmissionPage =
      assignmentId !== null || /\/(submissions|g\/tg)\b/i.test(url.pathname);
    if (courseTitle) {
      const lowerTitle = cleanedTitle.toLowerCase();
      const lowerCourse = courseTitle.toLowerCase();
      const idx = lowerTitle.lastIndexOf(lowerCourse);
      if (idx > 0) {
        const prefix = cleanedTitle
          .slice(0, idx)
          .replace(/[\s\-–:|]+$/g, '')
          .trim();
        if (prefix && !assignmentTitle) {
          assignmentTitle = prefix;
        }
      } else if (lowerTitle !== lowerCourse && !assignmentTitle) {
        assignmentTitle = cleanedTitle;
      }
    } else if (!isAssignmentOrSubmissionPage && courseId) {
      courseTitle = cleanedTitle;
    } else if (isAssignmentOrSubmissionPage && !assignmentTitle) {
      assignmentTitle = cleanedTitle;
    }
  }

  return { courseTitle, assignmentTitle };
}

export function inspectClassroomPage(doc: Document, href: string): ClassroomStatus {
  if (!isClassroomUrl(href)) {
    return {
      onClassroom: false,
      canFillGrade: false,
      canFillComment: false,
      detectedMaxScore: null,
      existingGrade: null,
      studentKey: null,
      studentName: null,
      studentUrl: null,
      courseTitle: null,
      assignmentTitle: null,
      isLateSubmission: false,
    };
  }

  const gradeInput = findGradeInput(doc);
  const commentInput = findPrivateCommentInput(doc, gradeInput);
  const { courseTitle, assignmentTitle } = detectClassroomContext(doc, href);
  const rawStudentName = detectStudentName(doc);
  const studentKey = detectStudentKey(doc, href, {
    studentName: rawStudentName,
    hasGradingInputs: gradeInput !== null || commentInput !== null,
  });
  const studentName = rawStudentName || null;

  return {
    onClassroom: true,
    canFillGrade: gradeInput !== null,
    canFillComment: commentInput !== null,
    detectedMaxScore: detectMaxScore(doc, gradeInput),
    existingGrade: readExistingGrade(gradeInput),
    studentKey,
    studentName,
    studentUrl: studentKey ? href : null,
    courseTitle,
    assignmentTitle,
    isLateSubmission: detectLateSubmission(doc, gradeInput, commentInput),
  };
}

const DRIVE_ID_RE = /^(?=.*[A-Za-z])[A-Za-z0-9_-]{15,80}$/;
const STRICT_DATA_ID_RE = /^(?=.*[A-Za-z])[A-Za-z0-9_-]{20,64}$/;
const GENERIC_FILE_LABEL_RE = /^(?:open|preview|download|view|เปิด|ดาวน์โหลด|ดูตัวอย่าง)$/i;
const FILE_EXT_HINT_RE = /\.[a-z0-9]{1,5}\b/i;

function extractAuthUser(href: string): string | undefined {
  try {
    const url = new URL(href);
    const param = url.searchParams.get('authuser')?.trim();
    if (param && /^\d+$/.test(param)) return param;
    const pathMatch = url.pathname.match(/\/u\/(\d+)(?:\/|$)/);
    if (pathMatch?.[1]) return pathMatch[1];
  } catch {
    // Ignore malformed URLs.
  }
  return undefined;
}

function parseDriveUrl(rawUrl: string): { driveId: string; kind: ClassroomFileKind } | null {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  const pathname = url.pathname;

  if (host === 'docs.google.com') {
    const docMatch = pathname.match(/^\/(?:u\/\d+\/)?(document|spreadsheets|presentation)\/d\/([^/]+)/);
    if (docMatch && DRIVE_ID_RE.test(docMatch[2])) {
      const kindMap: Record<string, ClassroomFileKind> = {
        document: 'gdoc',
        spreadsheets: 'gsheet',
        presentation: 'gslide',
      };
      return { driveId: docMatch[2], kind: kindMap[docMatch[1]] };
    }
  }

  if (host === 'drive.google.com' || host === 'docs.google.com') {
    const fileMatch = pathname.match(/^\/(?:u\/\d+\/)?file\/d\/([^/]+)/);
    if (fileMatch && DRIVE_ID_RE.test(fileMatch[1])) {
      return { driveId: fileMatch[1], kind: 'drive' };
    }
  }

  if (host === 'colab.research.google.com') {
    const colabMatch = pathname.match(/^\/(?:u\/\d+\/)?drive\/([^/]+)/);
    if (colabMatch && DRIVE_ID_RE.test(colabMatch[1])) {
      return { driveId: colabMatch[1], kind: 'drive' };
    }
  }

  if (host === 'drive.google.com' || (host === 'classroom.google.com' && pathname.includes('/drive'))) {
    const queryId = url.searchParams.get('id')?.trim();
    if (queryId && DRIVE_ID_RE.test(queryId)) {
      return { driveId: queryId, kind: 'drive' };
    }
  }

  if (host === 'lh3.googleusercontent.com') {
    const imgMatch = pathname.match(/^\/d\/([A-Za-z0-9_-]{15,80})(?:[=/]|$)/);
    if (imgMatch && DRIVE_ID_RE.test(imgMatch[1])) {
      return { driveId: imgMatch[1], kind: 'drive' };
    }
  }

  return null;
}

function extractElementFileName(el: Element): string | undefined {
  const candidates = [
    el.getAttribute('title'),
    el.getAttribute('aria-label'),
    el.textContent,
  ];
  for (const raw of candidates) {
    const text = (raw ?? '').trim().replace(/\s+/g, ' ');
    if (text && text.length <= 160 && !GENERIC_FILE_LABEL_RE.test(text)) {
      return text;
    }
  }
  return undefined;
}

function isExcludedAttachmentElement(el: Element): boolean {
  if (!isElementDisplayed(el)) return true;
  if (el.closest('nav, [role="navigation"], [role="menu"]') !== null) return true;
  if (el.closest('header [role="listbox"], [role="banner"] [role="listbox"]') !== null) return true;
  return false;
}

export function extractClassroomFileRefs(
  doc: Document,
  href: string,
  maxCount = 10,
): ClassroomFileRef[] {
  if (!isClassroomUrl(href)) return [];
  const root = doc.body ?? doc.documentElement;
  if (!root) return [];

  const authuser = extractAuthUser(href);
  const byId = new Map<string, ClassroomFileRef>();
  const order: string[] = [];

  const record = (driveId: string, kind: ClassroomFileKind, name?: string) => {
    const existing = byId.get(driveId);
    if (existing) {
      if (!existing.name && name) existing.name = name;
      if (existing.kind === 'drive' && kind !== 'drive') existing.kind = kind;
      return;
    }
    if (order.length >= maxCount) return;
    const ref: ClassroomFileRef = {
      driveId,
      kind,
      ...(name ? { name } : {}),
      ...(authuser !== undefined ? { authuser } : {}),
    };
    byId.set(driveId, ref);
    order.push(driveId);
  };

  const candidates = Array.from(
    root.querySelectorAll(
      'a[href], [data-url], [data-drive-id], [data-file-id], [data-drive-resource-id], [data-attachment-drive-id], [data-id], [data-item-id], iframe[src], img[src]',
    ),
  );

  for (const el of candidates) {
    if (isExcludedAttachmentElement(el)) continue;

    if (el.tagName === 'IFRAME' || el.tagName === 'IMG') {
      const parsed = parseDriveUrl(el.getAttribute('src') ?? '');
      if (parsed) {
        const name =
          el.tagName === 'IMG'
            ? el.getAttribute('alt')?.trim() || undefined
            : extractElementFileName(el);
        record(parsed.driveId, parsed.kind, name);
      }
      continue;
    }

    const urlParsed =
      parseDriveUrl(el.getAttribute('href') ?? '') ??
      parseDriveUrl(el.getAttribute('data-url') ?? '');
    if (urlParsed) {
      record(urlParsed.driveId, urlParsed.kind, extractElementFileName(el));
      continue;
    }

    const explicitId = (
      el.getAttribute('data-drive-id') ??
      el.getAttribute('data-file-id') ??
      el.getAttribute('data-drive-resource-id') ??
      el.getAttribute('data-attachment-drive-id') ??
      ''
    ).trim();
    if (DRIVE_ID_RE.test(explicitId)) {
      record(explicitId, 'drive', extractElementFileName(el));
      continue;
    }

    if (el.closest('header, [role="banner"]') !== null) continue;
    const dataId = (el.getAttribute('data-id') ?? el.getAttribute('data-item-id') ?? '').trim();
    if (!STRICT_DATA_ID_RE.test(dataId)) continue;
    const name = extractElementFileName(el);
    const inListRole =
      el.matches('[role="listitem"], [role="option"], [role="tab"]') ||
      el.closest('[role="list"], [role="listbox"], [role="tablist"]') !== null;
    if (!inListRole && !(name && FILE_EXT_HINT_RE.test(name))) continue;
    record(dataId, 'drive', name);
  }

  return order.map((id) => byId.get(id)!);
}

const ATTACHMENT_CARD_EXCLUSIONS = [
  'return',
  'ส่งคืน',
  'post',
  'โพสต์',
  'history',
  'ประวัติ',
  'comment bank',
  'คลังความคิดเห็น',
  'private comment',
  'ความคิดเห็นส่วนตัว',
  'grade',
  'คะแนน',
  'close',
  'ปิด',
  'collapse',
  'ซ่อน',
  'expand',
  'ขยาย',
  'help',
  'ช่วยเหลือ',
  'more option',
  'ตัวเลือกเพิ่มเติม',
];

function findGradingSidebarRoot(doc: Document, gradeInput: HTMLInputElement): Element {
  let root: Element = gradeInput.parentElement ?? gradeInput;
  let cur: Element | null = root.parentElement;
  for (let depth = 0; depth < 16 && cur && cur !== doc.body && cur !== doc.documentElement; depth += 1) {
    if (cur.querySelector('main, header, [role="banner"], nav, [role="navigation"], iframe')) {
      break;
    }
    root = cur;
    cur = cur.parentElement;
  }
  return root;
}

export function findClassroomAttachmentCards(doc: Document): HTMLElement[] {
  const explicit = Array.from(doc.querySelectorAll('[data-attachment-id]')).filter(
    (el): el is HTMLElement =>
      !isExcludedAttachmentElement(el) &&
      el.closest('header, [role="banner"]') === null &&
      !el.querySelector('input, textarea, [contenteditable]'),
  );
  if (explicit.length >= 2) {
    return explicit;
  }

  const gradeInput = findGradeInput(doc);
  if (!gradeInput) return [];

  const sidebar = findGradingSidebarRoot(doc, gradeInput);
  const raw = Array.from(
    sidebar.querySelectorAll('button, [role="option"], [role="tab"], [role="button"], a[href], [tabindex="0"]'),
  ).filter((el): el is HTMLElement => {
    if (isExcludedAttachmentElement(el)) return false;
    if (el.contains(gradeInput) || el.querySelector('input, textarea, [contenteditable]')) return false;
    if (!(el.compareDocumentPosition(gradeInput) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
    if (text.length < 2 || text.length > 160) return false;
    return !includesAnyTerm(getButtonLabelBundle(el), ATTACHMENT_CARD_EXCLUSIONS);
  });

  const topLevel = raw.filter((el) => !raw.some((other) => other !== el && other.contains(el)));
  const groups = new Map<Element, HTMLElement[]>();
  for (const el of topLevel) {
    const parent = el.parentElement;
    if (!parent) continue;
    const container =
      (parent.tagName === 'LI' || parent.getAttribute('role') === 'listitem') && parent.parentElement
        ? parent.parentElement
        : parent;
    const list = groups.get(container) ?? [];
    list.push(el);
    groups.set(container, list);
  }

  let best: HTMLElement[] = [];
  for (const list of groups.values()) {
    if (list.length >= 2 && list.length >= best.length) {
      best = list;
    }
  }
  return best;
}

function isCardSelected(el: HTMLElement): boolean {
  return (
    el.getAttribute('aria-selected') === 'true' ||
    el.getAttribute('aria-checked') === 'true' ||
    (el.hasAttribute('aria-current') && el.getAttribute('aria-current') !== 'false')
  );
}

export function activateAttachmentCard(card: HTMLElement): void {
  const ViewMouseEvent = card.ownerDocument?.defaultView?.MouseEvent ?? MouseEvent;
  card.dispatchEvent(new ViewMouseEvent('mousedown', { bubbles: true, cancelable: true }));
  card.dispatchEvent(new ViewMouseEvent('mouseup', { bubbles: true, cancelable: true }));
  card.click();
}

// shortcut: caps at 10 files and 2.5s per preview switch; raise if students submit >10 files or on very slow networks.
export async function collectClassroomFileRefs(
  doc: Document,
  href: string,
  options: { maxCount?: number; perCardTimeoutMs?: number; pollIntervalMs?: number } = {},
): Promise<ClassroomFileRef[]> {
  const maxCount = options.maxCount ?? 10;
  const perCardTimeoutMs = options.perCardTimeoutMs ?? 2500;
  const pollIntervalMs = options.pollIntervalMs ?? 50;

  const initial = extractClassroomFileRefs(doc, href, maxCount);
  const cards = findClassroomAttachmentCards(doc);
  if (cards.length < 2 || initial.length >= cards.length || initial.length >= maxCount) {
    return initial;
  }

  const collected = new Map<string, ClassroomFileRef>();
  const order: string[] = [];
  const addRef = (ref: ClassroomFileRef, fallbackName?: string) => {
    const existing = collected.get(ref.driveId);
    if (existing) {
      if (!existing.name && (ref.name || fallbackName)) {
        existing.name = ref.name ?? fallbackName;
      }
      return false;
    }
    if (order.length >= maxCount) return false;
    collected.set(ref.driveId, {
      ...ref,
      ...(ref.name || fallbackName ? { name: ref.name ?? fallbackName } : {}),
    });
    order.push(ref.driveId);
    return true;
  };

  const selectedIndex = cards.findIndex(isCardSelected);
  const initialIndex = selectedIndex >= 0 ? selectedIndex : 0;
  const initialCard = cards[initialIndex];
  const initialCardName = extractElementFileName(initialCard);
  for (const ref of initial) {
    addRef(ref, initial.length === 1 ? initialCardName : undefined);
  }

  const cursor = getAgentCursor(doc);
  const hadInitialRef = order.length > 0;
  for (let i = 0; i < cards.length && order.length < maxCount; i += 1) {
    if (i === initialIndex && hadInitialRef) continue;
    const card = cards[i];
    const cardName = extractElementFileName(card);
    await cursor.moveTo(card, `อ่านไฟล์ ${i + 1}/${cards.length}`, { settleMs: 0 });
    activateAttachmentCard(card);

    const deadline = Date.now() + perCardTimeoutMs;
    while (Date.now() <= deadline) {
      let foundNew = false;
      for (const ref of extractClassroomFileRefs(doc, href, maxCount)) {
        if (addRef(ref, cardName)) {
          foundNew = true;
        }
      }
      if (foundNew) break;
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }

  return order.map((id) => collected.get(id)!);
}
