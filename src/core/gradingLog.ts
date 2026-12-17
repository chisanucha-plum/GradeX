import type { GradingLogEntry, GradingLogSource } from './types';

export const MAX_LOG_ENTRIES = 1000;

const VALID_SOURCES = new Set<GradingLogSource>(['manual', 'ai', 'auto-loop']);
const FORMULA_PREFIX_RE = /^[=+\-@]/;

export interface CreateGradingLogInput {
  courseLabel: string;
  assignmentLabel: string;
  studentKey: string | null;
  studentName: string;
  studentUrl: string | null;
  score: number | null;
  maxScore: number;
  deductions: string[];
  aiSummary?: string;
  source: GradingLogSource;
  fillOk: boolean;
  fillNotice?: string;
  isLate: boolean;
  updatedAt?: number;
}

function isSafeClassroomUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' && parsed.hostname === 'classroom.google.com'
      ? parsed.href
      : null;
  } catch {
    return null;
  }
}

export function buildLogGroupKey(courseLabel: string, assignmentLabel: string): string {
  const course = courseLabel.trim().replace(/\s+/g, ' ').toLowerCase() || 'ไม่ระบุห้อง';
  const assignment = assignmentLabel.trim().replace(/\s+/g, ' ').toLowerCase() || 'ไม่ระบุใบงาน';
  return `${course}::${assignment}`;
}

export function computeReviewFlags(input: {
  score: number | null;
  maxScore: number;
  fillOk: boolean;
}): { needsReview: boolean; reviewReasons: string[] } {
  const reviewReasons: string[] = [];
  if (!input.fillOk) {
    reviewReasons.push('กรอก/โพสต์ไม่สำเร็จ');
  }
  if (input.score !== null) {
    if (input.score <= 0) {
      reviewReasons.push('ได้ 0 คะแนน');
    } else if (input.maxScore > 0 && input.score < input.maxScore / 2) {
      reviewReasons.push('คะแนนต่ำกว่าครึ่ง');
    }
  }
  return {
    needsReview: reviewReasons.length > 0,
    reviewReasons,
  };
}

export function createGradingLogEntry(input: CreateGradingLogInput): GradingLogEntry {
  const courseLabel = input.courseLabel.trim() || 'ไม่ระบุห้อง';
  const assignmentLabel = input.assignmentLabel.trim() || 'ไม่ระบุใบงาน';
  const groupKey = buildLogGroupKey(courseLabel, assignmentLabel);
  const studentKey = input.studentKey?.trim() || null;
  const studentName = input.studentName.trim() || studentKey || 'นักเรียน (ไม่ระบุชื่อ)';
  const studentUrl = isSafeClassroomUrl(input.studentUrl);
  const updatedAt =
    typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt)
      ? input.updatedAt
      : Date.now();
  const maxScore = Number.isFinite(input.maxScore) && input.maxScore >= 0 ? input.maxScore : 0;
  const score =
    input.score !== null && Number.isFinite(input.score) ? input.score : null;
  const deductions = input.deductions.map((d) => d.trim()).filter(Boolean);
  const aiSummary = input.aiSummary?.trim() || undefined;
  const fillNotice = input.fillNotice?.trim() || undefined;
  const { needsReview, reviewReasons } = computeReviewFlags({
    score,
    maxScore,
    fillOk: input.fillOk,
  });

  const id = studentKey ? `${groupKey}::${studentKey}` : `offline::${groupKey}::${updatedAt}`;

  return {
    id,
    groupKey,
    courseLabel,
    assignmentLabel,
    studentKey,
    studentName,
    studentUrl,
    score,
    maxScore,
    deductions,
    ...(aiSummary ? { aiSummary } : {}),
    source: VALID_SOURCES.has(input.source) ? input.source : 'manual',
    fillOk: Boolean(input.fillOk),
    ...(fillNotice ? { fillNotice } : {}),
    isLate: Boolean(input.isLate),
    needsReview,
    reviewReasons,
    updatedAt,
  };
}

export function upsertGradingLog(
  entries: GradingLogEntry[],
  next: GradingLogEntry,
  maxEntries = MAX_LOG_ENTRIES,
): GradingLogEntry[] {
  const merged = [next, ...entries.filter((e) => e.id !== next.id)];
  merged.sort((a, b) => b.updatedAt - a.updatedAt);
  return merged.slice(0, Math.max(1, maxEntries));
}

export function clearGradingLogGroup(
  entries: GradingLogEntry[],
  groupKey: string,
): GradingLogEntry[] {
  return entries.filter((e) => e.groupKey !== groupKey);
}

export function sanitizeGradingLogs(raw: unknown): GradingLogEntry[] {
  if (!Array.isArray(raw)) return [];
  const valid: GradingLogEntry[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (
      typeof rec.id !== 'string' ||
      !rec.id.trim() ||
      typeof rec.courseLabel !== 'string' ||
      typeof rec.assignmentLabel !== 'string' ||
      typeof rec.studentName !== 'string' ||
      typeof rec.maxScore !== 'number' ||
      !Number.isFinite(rec.maxScore) ||
      typeof rec.updatedAt !== 'number' ||
      !Number.isFinite(rec.updatedAt)
    ) {
      continue;
    }

    const score =
      rec.score === null
        ? null
        : typeof rec.score === 'number' && Number.isFinite(rec.score)
          ? rec.score
          : null;
    const fillOk = typeof rec.fillOk === 'boolean' ? rec.fillOk : true;
    const entry = createGradingLogEntry({
      courseLabel: rec.courseLabel,
      assignmentLabel: rec.assignmentLabel,
      studentKey: typeof rec.studentKey === 'string' ? rec.studentKey : null,
      studentName: rec.studentName,
      studentUrl: typeof rec.studentUrl === 'string' ? rec.studentUrl : null,
      score,
      maxScore: rec.maxScore,
      deductions: Array.isArray(rec.deductions)
        ? rec.deductions.filter((d): d is string => typeof d === 'string')
        : [],
      aiSummary: typeof rec.aiSummary === 'string' ? rec.aiSummary : undefined,
      source: VALID_SOURCES.has(rec.source as GradingLogSource)
        ? (rec.source as GradingLogSource)
        : 'manual',
      fillOk,
      fillNotice: typeof rec.fillNotice === 'string' ? rec.fillNotice : undefined,
      isLate: Boolean(rec.isLate),
      updatedAt: rec.updatedAt,
    });
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    valid.push(entry);
  }

  valid.sort((a, b) => b.updatedAt - a.updatedAt);
  return valid.slice(0, MAX_LOG_ENTRIES);
}

export function summarizeGradingLogs(entries: GradingLogEntry[]): {
  total: number;
  full: number;
  deducted: number;
  needsReview: number;
} {
  let full = 0;
  let deducted = 0;
  let needsReview = 0;

  for (const entry of entries) {
    if (entry.needsReview) {
      needsReview += 1;
    } else if (entry.score !== null && entry.score >= entry.maxScore) {
      full += 1;
    } else if (entry.score !== null && entry.score < entry.maxScore) {
      deducted += 1;
    }
  }

  return { total: entries.length, full, deducted, needsReview };
}

function formatEntryStatusLabel(entry: GradingLogEntry): string {
  if (entry.needsReview) return 'ต้องเช็ก';
  if (entry.score !== null && entry.score >= entry.maxScore) return 'เต็ม';
  return 'หักคะแนน';
}

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function neutralizeSpreadsheetText(value: string): string {
  return FORMULA_PREFIX_RE.test(value) ? `'${value}` : value;
}

function buildExportRows(entries: GradingLogEntry[]): string[][] {
  const header = ['ชื่อนักเรียน', 'คะแนน', 'เต็ม', 'สถานะ', 'รายการหัก', 'สรุปจาก AI', 'เวลา'];
  const rows = entries.map((entry) => [
    neutralizeSpreadsheetText(entry.studentName),
    entry.score === null ? '' : String(entry.score),
    String(entry.maxScore),
    formatEntryStatusLabel(entry),
    neutralizeSpreadsheetText(entry.deductions.join(', ')),
    neutralizeSpreadsheetText(entry.aiSummary ?? ''),
    formatTimestamp(entry.updatedAt),
  ]);
  return [header, ...rows];
}

export function formatLogsAsTsv(entries: GradingLogEntry[]): string {
  return buildExportRows(entries)
    .map((row) =>
      row
        .map((cell) => cell.replace(/[\t\r\n]+/g, ' ').trim())
        .join('\t'),
    )
    .join('\n');
}

function escapeCsvCell(cell: string): string {
  if (/[",\r\n]/.test(cell)) {
    return `"${cell.replace(/"/g, '""')}"`;
  }
  return cell;
}

export function formatLogsAsCsv(entries: GradingLogEntry[]): string {
  const body = buildExportRows(entries)
    .map((row) => row.map(escapeCsvCell).join(','))
    .join('\r\n');
  return `\uFEFF${body}`;
}

export function buildLogCsvFilename(
  courseLabel: string,
  assignmentLabel: string,
  now = new Date(),
): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const slug = `${courseLabel}-${assignmentLabel}`
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug ? `gradex-log-${slug}-${yyyy}-${mm}-${dd}.csv` : `gradex-log-${yyyy}-${mm}-${dd}.csv`;
}
