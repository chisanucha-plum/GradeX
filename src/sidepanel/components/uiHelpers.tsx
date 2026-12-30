import type { CommentItem } from '../../core/types';

interface ScorePillMeta {
  label: string;
  className: string;
  title: string;
}

export function formatScorePill(comment: CommentItem): ScorePillMeta {
  switch (comment.scoreMode) {
    case 'deduct':
      return {
        label: `-${comment.scoreValue}`,
        className: 'score-pill score-pill--deduct',
        title: `หัก ${comment.scoreValue} คะแนน`,
      };
    case 'add':
      return {
        label: `+${comment.scoreValue}`,
        className: 'score-pill score-pill--add',
        title: `เพิ่ม ${comment.scoreValue} คะแนน`,
      };
    case 'set':
      return {
        label: `=${comment.scoreValue}`,
        className: 'score-pill score-pill--set',
        title: `กำหนดคะแนนเป็น ${comment.scoreValue}`,
      };
    case 'none':
      return {
        label: '0',
        className: 'score-pill score-pill--none',
        title: 'ไม่มีผลต่อคะแนน',
      };
  }
}

export function ChevronIcon({ direction }: { direction: 'up' | 'down' }) {
  return (
    <svg
      className={`icon-svg icon-chevron${direction === 'up' ? ' icon-chevron--up' : ''}`}
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3 4.5L6 7.5L9 4.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <svg
      className="icon-svg"
      width="11"
      height="11"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M3 3L9 9M9 3L3 9"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

let uniqueIdCounter = 0;

export function createUniqueId(prefix: string, existingIds: Iterable<string>): string {
  const used = new Set(existingIds);
  let candidate = '';
  do {
    uniqueIdCounter += 1;
    candidate = `${prefix}-${Date.now().toString(36)}-${uniqueIdCounter}`;
  } while (used.has(candidate));
  return candidate;
}

export function triggerBrowserFileDownload(
  filename: string,
  content: string,
  mimeType: string,
): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return;
  }
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}
