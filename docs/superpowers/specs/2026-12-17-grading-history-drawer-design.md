# GradeX Grading History Drawer Design

Date: 2026-12-17
Status: Draft for review

## Goal

Give teachers a fast, scannable grading log inside the GradeX Chrome Side Panel (320px width) so they can:
1. Double-check flagged or deducted students before clicking Google Classroom's `Return` button, jumping back to any student's Classroom page in one click.
2. Copy or export a room's grades directly to Google Sheets / Excel (TSV clipboard or UTF-8 BOM CSV).

## Product Invariants & Constraints

- Zero Google Classroom API calls (DOM extraction and Chrome tab navigation only).
- Never click Google Classroom's `Return` / `ส่งคืน` button.
- Store logs under a dedicated `chrome.storage.local` key (`gradingLogs`), isolated from `gradingBank` and `aiConfig`. Never include images, base64 payloads, or API keys in logs.
- Keep the existing 2-tab top header (`ตรวจงาน` | `จัดการ & ตั้งค่า`). The log opens as a full-height overlay drawer inside the `ตรวจงาน` tab.

## 1. UI & Interaction (`HistoryDrawer.tsx` + `GradeTab.tsx`)

### Trigger in `GradeTab`
- Add a compact button on the right side of `.status-row` (opposite `.status-pill`, adding zero vertical height when closed):
  - Normal: `ประวัติ (N)` where `N` is the entry count for the active room + assignment group (or `ประวัติ` when `0`).
  - With flagged entries (`M > 0`): `ประวัติ (N · เช็ก M)` with amber accent.

### Drawer Shell
- Overlay fixed beneath `.app-header` (`position: fixed; inset: 46px 0 0 0; z-index: 30;`) with a single vertical scroll container inside `.history-drawer-list`.
- Closing via `×` button or `Escape` restores the teacher's exact scroll and draft state in `GradeTab` without resetting inputs.
- Layout top-to-bottom:
  1. **Header:** Title `ประวัติการตรวจ`, close button (`×`), and group `<select>` listing all saved `ห้องเรียน / ใบงาน` groups (auto-selecting the active Classroom course + assignment when present).
  2. **Summary & Filters:**
     - Single summary strip: `ทั้งหมด N · เต็ม A · หัก B · เช็ก C` (`tabular-nums`).
     - Three filter pills: `ทั้งหมด`, `ต้องเช็ก`, `หักคะแนน`.
     - Compact student name search input (`type="search"`).
  3. **Student Rows (2 lines collapsed, expandable on click):**
     - Line 1: `studentName` (left, truncated cleanly) + score pill `9/10` (right: green = full score, amber = deducted, red = `needsReview`).
     - Line 2: compact deduction/status summary (e.g. `1.6 โอที (-1), ส่งช้า (-1)` or `กรอกไม่สำเร็จ`) + `เปิด` button (navigates active Classroom tab to `studentUrl` and closes drawer; disabled/hidden when `studentUrl` is absent).
     - Expanded details (clicking row toggles): `aiSummary` (if present), `reviewReasons` (if flagged), `fillNotice` (if fill failed), source (`ตรวจเอง` / `AI` / `ตรวจต่อเนื่อง`), and local timestamp (`HH:mm`).
  4. **Sticky Footer Actions:**
     - `คัดลอกลง Sheets` (copies TSV of current group to clipboard with inline status notice).
     - `Export CSV` (downloads UTF-8 BOM `.csv` file for current group).
     - `ล้างห้องนี้` (inline 2-step confirmation deleting only entries in the selected group).

## 2. Data Model & Storage (`src/core/gradingLog.ts`, `src/core/storageClient.ts`)

### Types
```ts
export type GradingLogSource = 'manual' | 'ai' | 'auto-loop';

export interface GradingLogEntry {
  id: string;
  groupKey: string;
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
  needsReview: boolean;
  reviewReasons: string[];
  updatedAt: number;
}
```

### Grouping, Deduplication & Retention
- `courseLabel`: `classroomStatus.courseTitle?.trim() || activeSubject?.name || 'ไม่ระบุห้อง'`.
- `assignmentLabel`: `classroomStatus.assignmentTitle?.trim() || activeAssignment?.name || 'ไม่ระบุใบงาน'`.
- `groupKey`: normalized `${courseLabel.toLowerCase()}::${assignmentLabel.toLowerCase()}`.
- Deduplication `id`:
  - When `studentKey` is present: `${groupKey}::${studentKey}` (re-grading the same student updates the existing row in place rather than creating duplicates).
  - When offline (`studentKey === null`): `offline::${groupKey}::${updatedAt}`.
- Retention cap: `MAX_LOG_ENTRIES = 1000`. When upserting exceeds 1000 entries, drop the oldest entries by `updatedAt`.
- Storage key: `STORAGE_KEYS.GRADING_LOGS = 'gradingLogs'` in `storageClient.ts` (`loadGradingLogs(): Promise<GradingLogEntry[]>`, `saveGradingLogs(entries: GradingLogEntry[]): Promise<void>`). Corrupted/invalid storage payloads safely sanitize to valid entries or `[]`.

### Flagging Rules (`needsReview`)
Computed purely from entry fields:
1. `!fillOk` (grade fill failed, or `autoPostComment` was requested and failed to post) adds reason `กรอก/โพสต์ไม่สำเร็จ`.
2. `score !== null && (score <= 0 || (maxScore > 0 && score < maxScore / 2))` adds reason `คะแนนต่ำกว่าครึ่ง` (or `ได้ 0 คะแนน` when `score <= 0`).

`needsReview` is `true` if and only if at least one of those two conditions holds. Normal deductions (e.g. `8/10`, `9/10`) do not set `needsReview`; they appear under `หักคะแนน`.

## 3. Classroom Extraction & Navigation

### Student Name & URL (`src/content/selectors.ts`, `src/core/types.ts`)
- Extend `ClassroomStatus` with `studentName?: string | null` and `studentUrl?: string | null`.
- `detectStudentName(doc)`: inspect visible student-picker controls in the Classroom grader header (`header [role="combobox"]`, `header [aria-haspopup="listbox"]`, `nav [aria-haspopup="listbox"]`), extract trimmed display text (rejecting generic button labels like `Return`, `Previous student`, `Next student`, or empty strings).
- `studentUrl`: set to `href` when `isClassroomUrl(href)` and `studentKey !== null`; otherwise `null`.

### Jump Back to Student (`src/background/serviceWorker.ts`, `src/sidepanel/chromeBridge.ts`)
- Add `RuntimeRequest`: `{ type: 'NAVIGATE_CLASSROOM_URL'; url: string }`.
- In `serviceWorker.ts`:
  - Reject any non-Classroom URL (`!isClassroomUrl(request.url)` returns `{ ok: false }`).
  - Only accepted from extension pages (`sender.tab === undefined`, preserving existing sender boundary).
  - Update the active Classroom tab via `chrome.tabs.update(tab.id, { url: request.url })` (if the active tab is not Classroom, find a Classroom tab in the current window and activate + update it; otherwise return `{ ok: false }`).

## 4. Recording Triggers (`src/sidepanel/components/GradeTab.tsx`, `src/sidepanel/App.tsx`)

- **Manual `Done`:** After `onApplyToClassroom` resolves, upsert entry with `source: 'manual'`, `fillOk = outcome.result.gradeFilled && (!requestedAutoPost || Boolean(outcome.result.commentPosted))`, `fillNotice = fillOk ? undefined : outcome.notice`, current `score`, `deductions`, and `aiResult?.summary`.
- **Single-student AI evaluation (`autoNextStudent` off):** After `onEvaluateAi` resolves, upsert entry with `source: 'ai'`, `fillOk: true`, computed score from AI-selected comments, `deductions`, and `aiResult.summary`. When the teacher later clicks `Done`, the same `groupKey::studentKey` entry updates in place.
- **Continuous auto-loop (`autoAdvance === true`):** Record once right after `onApplyToClassroom` resolves (`source: 'auto-loop'`), combining both `aiResult.summary` and final `fillOk`.

## 5. TSV / CSV Export (`src/core/gradingLog.ts`)

Columns (fixed order):
1. `ชื่อนักเรียน`
2. `คะแนน`
3. `เต็ม`
4. `สถานะ` (`ต้องเช็ก` / `เต็ม` / `หักคะแนน`)
5. `รายการหัก` (joined with `, `)
6. `สรุปจาก AI`
7. `เวลา` (`YYYY-MM-DD HH:mm`)

- **TSV (`formatLogsAsTsv`):** Replace tabs/newlines inside cells with single spaces; neutralize spreadsheet formula injection on text cells starting with `=`, `+`, `-`, `@` by prefixing `'`.
- **CSV (`formatLogsAsCsv`):** Prepend UTF-8 BOM (`\uFEFF`), apply RFC-4180 quoting, and apply the same formula-injection neutralization on text cells (leaving numeric `คะแนน` and `เต็ม` columns unprefixed).

## 6. Verification Plan

- `src/core/__tests__/gradingLog.test.ts`: upsert deduplication, 1000-entry pruning, `needsReview` two-rule matrix, sanitization of corrupted storage, TSV/CSV escaping + UTF-8 BOM + formula-injection neutralization.
- `src/content/__tests__/classroomDom.test.ts`: `studentName` and `studentUrl` extraction from grader top bar without matching `Return` or nav buttons.
- `src/background/__tests__/serviceWorker.test.ts`: `NAVIGATE_CLASSROOM_URL` updates Classroom tab and rejects non-Classroom URLs and content-script senders.
- `src/sidepanel/__tests__/HistoryDrawer.test.tsx`: opening/closing drawer (`Esc` and button), group selection, filter pills (`ทั้งหมด` / `ต้องเช็ก` / `หักคะแนน`), search, expand AI summary, `เปิด` navigation callback, copy TSV, export CSV, and 2-step group clear.
- Full verification: `impeccable detect --json`, `tsc --noEmit --noUnusedLocals --noUnusedParameters`, `vitest run`, `npm run build`, `CONTENT_JS_IMPORTS=0`, `DIST_OK=true`.
