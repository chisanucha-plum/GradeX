import type { ClassroomStatus } from '../core/types';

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

function getDescriptorText(el: Element): string {
  return [
    el.getAttribute('aria-label'),
    el.getAttribute('placeholder'),
    el.getAttribute('data-placeholder'),
    el.getAttribute('aria-placeholder'),
    el.getAttribute('title'),
    el.getAttribute('name'),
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

/**
 * Checks element and ancestor visibility in a jsdom-safe way without relying on layout dimensions.
 */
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

  const win = el.ownerDocument?.defaultView ?? null;
  let current: Element | null = el;

  while (current) {
    if (current.hasAttribute('hidden')) {
      return false;
    }
    if (current.getAttribute('aria-hidden')?.toLowerCase() === 'true') {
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

/**
 * Extracts max score denominator (e.g., `/10`, `/100`) near the grade input.
 */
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

/**
 * Finds the active numeric grade input in Thai or English Google Classroom Grader UI.
 */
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

function isExcludedClassComment(el: Element): boolean {
  const descriptor = getDescriptorText(el);
  if (includesAnyTerm(descriptor, CLASS_COMMENT_EXCLUSION_TERMS)) {
    return true;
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

/**
 * Finds the Private Comment input (`<textarea>` or `[contenteditable="true"]`) in Thai or English UI.
 */
export function findPrivateCommentInput(doc: Document): HTMLTextAreaElement | HTMLElement | null {
  const rawCandidates = Array.from(
    doc.querySelectorAll('textarea, [contenteditable="true"]'),
  ) as Array<HTMLTextAreaElement | HTMLElement>;

  const candidates = rawCandidates.filter(
    (el) => isElementVisible(el) && !isExcludedClassComment(el),
  );

  const labelMatches = candidates.filter((el) =>
    includesAnyTerm(getDescriptorText(el), PRIVATE_COMMENT_TERMS),
  );

  if (labelMatches.length > 0) {
    return (
      labelMatches.find(
        (el) => el.tagName === 'TEXTAREA' || el.getAttribute('role') === 'textbox',
      ) ?? labelMatches[0]
    );
  }

  const sectionMatch = candidates.find((el) => {
    const isTextbox = el.tagName === 'TEXTAREA' || el.getAttribute('role') === 'textbox';
    if (!isTextbox) return false;

    const headingText = getContainerHeadingText(el);
    if (includesAnyTerm(headingText, PRIVATE_COMMENT_TERMS)) {
      return true;
    }

    let cur: Element | null = el.parentElement;
    for (let depth = 0; depth < 3 && cur && cur !== doc.body; depth++) {
      const curText = Array.from(
        cur.querySelectorAll(':scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > [role="heading"], :scope > label'),
      )
        .map((n) => n.textContent ?? '')
        .join(' ')
        .toLowerCase();
      if (includesAnyTerm(curText, PRIVATE_COMMENT_TERMS)) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  });

  return sectionMatch ?? null;
}

function detectStudentName(doc: Document): string {
  const selectors = [
    '[data-student-name]',
    '[data-student-id]',
    'header [role="combobox"], header button[aria-haspopup="listbox"]',
    '[role="banner"] [role="combobox"], [role="banner"] button[aria-haspopup="listbox"]',
    '[aria-label*="นักเรียน"], [aria-label*="student" i]',
    '[role="combobox"], button[aria-haspopup="listbox"]',
  ];

  for (const selector of selectors) {
    const elements = Array.from(doc.querySelectorAll(selector));
    for (const el of elements) {
      if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
        continue;
      }
      if (!isElementVisible(el)) {
        continue;
      }
      const descriptor = getDescriptorText(el);
      if (descriptor.includes('ค้นหา') || descriptor.includes('search')) {
        continue;
      }

      if (el.tagName === 'SELECT') {
        const select = el as HTMLSelectElement;
        const selected = select.selectedOptions?.[0]?.textContent?.trim();
        if (selected) return selected;
        continue;
      }

      const text = (el.textContent ?? '').trim();
      if (text) return text;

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

/**
 * Computes a student/submission identity key from Classroom URL and active student header.
 */
export function detectStudentKey(doc: Document, href: string): string | null {
  const url = isClassroomUrl(href);
  if (!url) {
    return null;
  }

  const urlPart = `${url.pathname}${url.search}${url.hash}`;
  const studentName = detectStudentName(doc);
  const hasSubmissionUrl = /\/(submissions|g\/tg|student)\b|submissionId=|#u=/i.test(urlPart);
  const hasGradingInputs = findGradeInput(doc) !== null || findPrivateCommentInput(doc) !== null;

  if (!studentName && !hasSubmissionUrl && !hasGradingInputs) {
    return null;
  }

  return studentName ? `${urlPart}|${studentName}` : urlPart;
}

/**
 * Inspects the active document + URL to report Classroom grading readiness.
 */
export function inspectClassroomPage(doc: Document, href: string): ClassroomStatus {
  if (!isClassroomUrl(href)) {
    return {
      onClassroom: false,
      canFillGrade: false,
      canFillComment: false,
      detectedMaxScore: null,
      studentKey: null,
    };
  }

  const gradeInput = findGradeInput(doc);
  const commentInput = findPrivateCommentInput(doc);

  return {
    onClassroom: true,
    canFillGrade: gradeInput !== null,
    canFillComment: commentInput !== null,
    detectedMaxScore: detectMaxScore(doc, gradeInput),
    studentKey: detectStudentKey(doc, href),
  };
}
