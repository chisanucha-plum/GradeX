# GradeX Grading History Drawer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a scannable, filterable Grading History Drawer inside the GradeX Side Panel `ตรวจงาน` tab with automatic log recording, 1-click jump back to a student's Google Classroom page, and TSV/CSV export.

**Architecture:** Introduce a pure core module (`src/core/gradingLog.ts`) for entry construction, `needsReview` evaluation, deduplicated upsert with a 1,000-entry cap, and TSV/CSV export; persist logs under a dedicated `gradingLogs` key in `chrome.storage.local` via `src/core/storageClient.ts`; extract `studentName` and `studentUrl` in `src/content/selectors.ts` and add a strictly validated `NAVIGATE_CLASSROOM_URL` handler in `src/background/serviceWorker.ts`; render a full-height overlay drawer (`HistoryDrawer.tsx`) triggered from `.status-row` in `GradeTab.tsx`.

**Tech Stack:** TypeScript, React 19, Vite (MV3 Side Panel + IIFE content script), Vitest + Testing Library + jsdom, Chrome MV3 APIs (`chrome.storage.local`, `chrome.tabs.update`).

**Spec:** `docs/superpowers/specs/2026-12-17-grading-history-drawer-design.md`

## Global Constraints

- Zero Google Classroom API calls (DOM extraction and `chrome.tabs.update` only).
- Never click Google Classroom's `Return` / `ส่งคืน` button.
- Store logs under `chrome.storage.local` key `gradingLogs`, isolated from `gradingBank` and `aiConfig`; never store images, base64 payloads, or API keys in logs.
- Preserve the existing 2-tab top header (`ตรวจงาน` | `จัดการ & ตั้งค่า`).
- Keep UI copy clean Thai without em dashes (`—`) or chatbot fillers (`ครับ`, `กรุณา`).
- `npm run build` must succeed with `CONTENT_JS_IMPORTS=0` (`dist/content.js` classic IIFE) and `DIST_OK=true` (zero null bytes in `.html`/`.js`/`.css`/`.json`), and `impeccable.cmd detect --json` on modified UI files must return `[]`.
- Shell is Windows PowerShell 5.1 (use `;` and check `$LASTEXITCODE`, never `&&` or `||`).

## Review Focus

1. Re-grading the same student (single-student AI review followed by manual `Done`) updates the existing `groupKey::studentKey` row in place without duplicating rows and retains `aiSummary` when manual `Done` has one.
2. Text cells containing `=`, `+`, `-`, `@`, quotes, tabs, or newlines are safely neutralized in TSV and CSV exports while numeric `คะแนน`/`เต็ม` columns remain unprefixed numbers and CSV starts with UTF-8 BOM `\uFEFF`.
3. Corrupted `gradingLogs` entries in storage are silently dropped without breaking boot, and upserts above 1,000 entries prune the oldest entries by `updatedAt`.
4. `NAVIGATE_CLASSROOM_URL` rejects non-`https://classroom.google.com/*` URLs and content-script senders (`sender.tab` set) without calling `chrome.tabs.update`.
5. Opening and closing `HistoryDrawer` (via button or `Escape`) preserves unsaved score, selected comments, and `extraNote` state in `GradeTab`, and auto-selects the active Classroom room + assignment group when available.

## File Structure

- Create: `src/core/gradingLog.ts` — pure log entry factory, `needsReview` rules, dedup upsert + pruning, storage sanitizer, group aggregation, TSV/CSV formatters.
- Create: `src/core/__tests__/gradingLog.test.ts` — unit tests for `gradingLog.ts` and `storageClient` `gradingLogs` persistence.
- Create: `src/sidepanel/components/HistoryDrawer.tsx` — overlay drawer UI (group selector, summary strip, filters, search, expandable rows, jump button, copy TSV, export CSV, 2-step clear).
- Create: `src/sidepanel/__tests__/HistoryDrawer.test.tsx` — component tests for `HistoryDrawer`.
- Modify: `src/core/types.ts` — add `GradingLogSource`, `GradingLogEntry`, `ClassroomStatus.studentName`/`studentUrl`, and `RuntimeRequest` `NAVIGATE_CLASSROOM_URL`.
- Modify: `src/core/storageClient.ts` — add `STORAGE_KEYS.GRADING_LOGS`, `loadGradingLogs()`, and `saveGradingLogs()`.
- Modify: `src/content/selectors.ts` — add `detectStudentName(doc)` and populate `studentName`/`studentUrl` in `inspectClassroomPage`.
- Modify: `src/content/index.ts` — include `studentName` and `studentUrl` in `serializeStatus`.
- Modify: `src/background/serviceWorker.ts` — handle `NAVIGATE_CLASSROOM_URL` with `isClassroomUrl` check and `tabs.update`.
- Modify: `src/sidepanel/chromeBridge.ts` — add `navigateClassroomUrl(url)`.
- Modify: `src/sidepanel/styles.css` — add `.history-trigger-btn` and `.history-drawer*` styles.
- Modify: `src/sidepanel/App.tsx` — load/persist `gradingLogs`, wire `onRecordGradingLog`, `onClearGradingLogGroup`, `onNavigateClassroomUrl`, and `downloadFile`.
- Modify: `src/sidepanel/components/GradeTab.tsx` — render trigger pill in `.status-row`, mount `HistoryDrawer`, and emit log records on `Done`, single-student AI eval, and auto-loop apply.

---

### Task 1: Grading Log Core Logic, Types & TSV/CSV Export

**Files:**
- Modify: `src/core/types.ts:115-176`
- Create: `src/core/gradingLog.ts`
- Test: `src/core/__tests__/gradingLog.test.ts`

**Interfaces:**
- Consumes: `src/core/types.ts` (`ClassroomStatus`, `RuntimeRequest`)
- Produces:
  - `src/core/types.ts`: `GradingLogSource`, `GradingLogEntry`, `ClassroomStatus.studentName?: string | null`, `ClassroomStatus.studentUrl?: string | null`, `RuntimeRequest` member `{ type: 'NAVIGATE_CLASSROOM_URL'; url: string }`
  - `src/core/gradingLog.ts`:
    - `MAX_LOG_ENTRIES = 1000`
    - `buildLogGroupKey(courseLabel: string, assignmentLabel: string): string`
    - `computeReviewFlags(input: { score: number | null; maxScore: number; fillOk: boolean }): { needsReview: boolean; reviewReasons: string[] }`
    - `createGradingLogEntry(input: CreateGradingLogInput): GradingLogEntry`
    - `upsertGradingLog(entries: GradingLogEntry[], next: GradingLogEntry, maxEntries?: number): GradingLogEntry[]`
    - `clearGradingLogGroup(entries: GradingLogEntry[], groupKey: string): GradingLogEntry[]`
    - `sanitizeGradingLogs(raw: unknown): GradingLogEntry[]`
    - `summarizeGradingLogs(entries: GradingLogEntry[]): { total: number; full: number; deducted: number; needsReview: number }`
    - `formatLogsAsTsv(entries: GradingLogEntry[]): string`
    - `formatLogsAsCsv(entries: GradingLogEntry[]): string`
    - `buildLogCsvFilename(courseLabel: string, assignmentLabel: string, now?: Date): string`

- [ ] **Step 1: Write the failing unit tests in `src/core/__tests__/gradingLog.test.ts`**

Create `src/core/__tests__/gradingLog.test.ts` testing:
1. `computeReviewFlags`:
   - `score: 10, maxScore: 10, fillOk: true` -> `{ needsReview: false, reviewReasons: [] }`
   - `score: 8, maxScore: 10, fillOk: true` -> `{ needsReview: false, reviewReasons: [] }` (ordinary deduction is NOT flagged)
   - `score: 4, maxScore: 10, fillOk: true` -> `{ needsReview: true, reviewReasons: ['คะแนนต่ำกว่าครึ่ง'] }`
   - `score: 0, maxScore: 10, fillOk: true` -> `{ needsReview: true, reviewReasons: ['ได้ 0 คะแนน'] }`
   - `score: 10, maxScore: 10, fillOk: false` -> `{ needsReview: true, reviewReasons: ['กรอก/โพสต์ไม่สำเร็จ'] }`
   - `score: 0, maxScore: 10, fillOk: false` -> both reasons present
2. `upsertGradingLog`:
   - Re-grading same `groupKey::studentKey` (AI eval followed by manual `Done`) replaces the existing row in place (count stays 1, sorted newest `updatedAt` first).
   - Offline entries (`studentKey: null`) keep distinct timestamped IDs.
   - Exceeding `maxEntries` (test with `maxEntries = 3`) prunes the oldest entry by `updatedAt`.
3. `sanitizeGradingLogs`:
   - Non-array or corrupted objects return `[]` / only valid entries, never throwing.
4. `formatLogsAsTsv` & `formatLogsAsCsv`:
   - Headers match exact 7 columns: `ชื่อนักเรียน`, `คะแนน`, `เต็ม`, `สถานะ`, `รายการหัก`, `สรุปจาก AI`, `เวลา`.
   - CSV starts with `\uFEFF`, quotes cells with commas/quotes/newlines per RFC-4180, prefixes text cells starting with `=`, `+`, `-`, `@` with `'`, and keeps numeric `คะแนน`/`เต็ม` unprefixed.
   - TSV replaces tabs and newlines inside cells with single spaces and applies the same formula prefix on text cells.
5. `summarizeGradingLogs` counts `total`, `full` (`score !== null && score >= maxScore && !needsReview`), `deducted` (`score !== null && score < maxScore && !needsReview`), and `needsReview`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/core/__tests__/gradingLog.test.ts`
Expected: FAIL (cannot resolve `../gradingLog`).

- [ ] **Step 3: Add log types and status/request extensions to `src/core/types.ts`**

Add `studentName?: string | null` and `studentUrl?: string | null` to `ClassroomStatus`, add `{ type: 'NAVIGATE_CLASSROOM_URL'; url: string }` to `RuntimeRequest`, and export `GradingLogSource` and `GradingLogEntry` matching the spec verbatim.

- [ ] **Step 4: Implement `src/core/gradingLog.ts`**

Implement all exported functions listed in Interfaces with zero external dependencies. Keep `buildLogCsvFilename` producing a filesystem-safe filename (`gradex-log-YYYY-MM-DD.csv`).

- [ ] **Step 5: Run tests and verify pass**

Run: `npx vitest run src/core/__tests__/gradingLog.test.ts src/core/__tests__/types.test.ts`
Expected: PASS (all tests green).

- [ ] **Step 6: Commit Task 1**

```powershell
git add src/core/types.ts src/core/gradingLog.ts src/core/__tests__/gradingLog.test.ts
git commit --only src/core/types.ts src/core/gradingLog.ts src/core/__tests__/gradingLog.test.ts -m "feat(core): add grading log domain model, dedup upsert, and TSV/CSV export"
```

---

### Task 2: Isolated `gradingLogs` Storage in `storageClient.ts`

**Files:**
- Modify: `src/core/storageClient.ts:1-134`
- Test: `src/core/__tests__/gradingLog.test.ts`

**Interfaces:**
- Consumes: `src/core/gradingLog.ts` (`sanitizeGradingLogs`), `src/core/types.ts` (`GradingLogEntry`)
- Produces:
  - `STORAGE_KEYS.GRADING_LOGS = 'gradingLogs'`
  - `createStorageClient(area?)` adds `loadGradingLogs(): Promise<GradingLogEntry[]>` and `saveGradingLogs(entries: GradingLogEntry[]): Promise<void>`

- [ ] **Step 1: Add failing storage tests to `src/core/__tests__/gradingLog.test.ts`**

Add a `describe('storageClient gradingLogs isolation', ...)` block testing:
1. `loadGradingLogs()` returns `[]` on empty storage and returns `[]` without throwing when `gradingLogs` contains corrupted non-array data.
2. `saveGradingLogs(entries)` writes ONLY to key `gradingLogs` (leaving `gradingBank` and `aiConfig` untouched) and round-trips through `loadGradingLogs()`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/core/__tests__/gradingLog.test.ts`
Expected: FAIL (`storage.loadGradingLogs is not a function`).

- [ ] **Step 3: Implement `loadGradingLogs` and `saveGradingLogs` in `src/core/storageClient.ts`**

Add `GRADING_LOGS: 'gradingLogs'` to `STORAGE_KEYS`, sanitize reads and writes via `sanitizeGradingLogs`, and keep `gradingBank` / `aiConfig` methods completely unchanged.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/core/__tests__/gradingLog.test.ts src/core/__tests__/storageSchema.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

```powershell
git add src/core/storageClient.ts src/core/__tests__/gradingLog.test.ts
git commit --only src/core/storageClient.ts src/core/__tests__/gradingLog.test.ts -m "feat(storage): persist gradingLogs under isolated storage key"
```

---

### Task 3: Classroom Student Name/URL Extraction & Safe Tab Navigation Bridge

**Files:**
- Modify: `src/content/selectors.ts:870-905` (and add `detectStudentName`)
- Modify: `src/content/index.ts:32-44`
- Modify: `src/background/serviceWorker.ts:20-85,446-475`
- Modify: `src/sidepanel/chromeBridge.ts:240-265`
- Tests: `src/content/__tests__/classroomDom.test.ts`, `src/background/__tests__/serviceWorker.test.ts`, `src/sidepanel/__tests__/chromeBridge.test.ts`

**Interfaces:**
- Consumes: `src/core/types.ts` (`ClassroomStatus.studentName`, `ClassroomStatus.studentUrl`, `RuntimeRequest` `NAVIGATE_CLASSROOM_URL`)
- Produces:
  - `src/content/selectors.ts`: `detectStudentName(doc: Document): string | null` and `inspectClassroomPage` returning `studentName` + `studentUrl`
  - `src/background/serviceWorker.ts`: handles `NAVIGATE_CLASSROOM_URL` returning `Promise<{ ok: boolean }>`
  - `src/sidepanel/chromeBridge.ts`: `navigateClassroomUrl(url: string, runtimeSender?: RuntimeSender): Promise<boolean>`

- [ ] **Step 1: Write failing tests across DOM, service worker, and chromeBridge**

1. In `src/content/__tests__/classroomDom.test.ts`: test `inspectClassroomPage` extracts `studentName: 'Atipat Aissara'` from `<header><div role="combobox">Atipat Aissara</div><button>Return</button></header>` and `<header><nav><button aria-haspopup="listbox">Saifa Sirikaew</button></nav></header>`, sets `studentUrl` to the Classroom submission `href`, and returns `studentName: null, studentUrl: null` on non-Classroom URLs or when only `Return`/nav buttons exist.
2. In `src/background/__tests__/serviceWorker.test.ts`:
   - `NAVIGATE_CLASSROOM_URL` with valid `https://classroom.google.com/u/0/g/tg/C1/A2/stu1` calls `tabs.update(activeTab.id, { url })` and returns `{ ok: true }`.
   - `NAVIGATE_CLASSROOM_URL` with `https://evil.example/` or `javascript:alert(1)` returns `{ ok: false }` without calling `tabs.update`.
   - `NAVIGATE_CLASSROOM_URL` sent from a content script (`sender.tab` set) is ignored (`false`) without calling `tabs.update`.
3. In `src/sidepanel/__tests__/chromeBridge.test.ts`: `navigateClassroomUrl` sends `{ type: 'NAVIGATE_CLASSROOM_URL', url }` and returns `true` on `{ ok: true }` / `false` on error or `{ ok: false }`.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run src/content/__tests__/classroomDom.test.ts src/background/__tests__/serviceWorker.test.ts src/sidepanel/__tests__/chromeBridge.test.ts`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Implement `detectStudentName` + `studentUrl`, `serializeStatus`, `NAVIGATE_CLASSROOM_URL`, and `navigateClassroomUrl`**

- `src/content/selectors.ts`: `detectStudentName(doc)` queries visible `header [role="combobox"], header [aria-haspopup="listbox"], nav [role="combobox"], nav [aria-haspopup="listbox"]`, normalizes whitespace, rejects generic terms (`return`, `ส่งคืน`, `previous`, `next`, `ก่อนหน้า`, `ถัดไป`, `menu`, `sort`, `เรียง`), and caps length `2..120`. Populate `studentName` and `studentUrl: studentKey ? href : null` in `inspectClassroomPage`.
- `src/content/index.ts`: include `status.studentName ?? null` and `status.studentUrl ?? null` in `serializeStatus`.
- `src/background/serviceWorker.ts`: add `'NAVIGATE_CLASSROOM_URL'` to `HANDLED_REQUEST_TYPES`, add optional `update?(tabId: number, props: { url?: string; active?: boolean }): Promise<ChromeTabLike | undefined>` to `ChromeLike['tabs']`, and handle `NAVIGATE_CLASSROOM_URL` strictly checking `isClassroomUrl(request.url)` before calling `tabs.update` on the active Classroom tab (or a Classroom tab in the current window with `{ url, active: true }`).
- `src/sidepanel/chromeBridge.ts`: export `navigateClassroomUrl(url, runtimeSender)`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run src/content/__tests__/classroomDom.test.ts src/background/__tests__/serviceWorker.test.ts src/sidepanel/__tests__/chromeBridge.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit Task 3**

```powershell
git add src/content/selectors.ts src/content/index.ts src/background/serviceWorker.ts src/sidepanel/chromeBridge.ts src/content/__tests__/classroomDom.test.ts src/background/__tests__/serviceWorker.test.ts src/sidepanel/__tests__/chromeBridge.test.ts
git commit --only src/content/selectors.ts src/content/index.ts src/background/serviceWorker.ts src/sidepanel/chromeBridge.ts src/content/__tests__/classroomDom.test.ts src/background/__tests__/serviceWorker.test.ts src/sidepanel/__tests__/chromeBridge.test.ts -m "feat(classroom): extract studentName/studentUrl and add safe Classroom tab navigation"
```

---

### Task 4: `HistoryDrawer` Component & Styles

**Files:**
- Create: `src/sidepanel/components/HistoryDrawer.tsx`
- Create: `src/sidepanel/__tests__/HistoryDrawer.test.tsx`
- Modify: `src/sidepanel/styles.css` (append `.history-*` rules)

**Interfaces:**
- Consumes: `src/core/gradingLog.ts` (`summarizeGradingLogs`, `formatLogsAsTsv`, `formatLogsAsCsv`, `buildLogCsvFilename`), `src/core/types.ts` (`GradingLogEntry`), `src/sidepanel/components/uiHelpers.tsx` (`CloseIcon`)
- Produces:
  - `src/sidepanel/components/HistoryDrawer.tsx`:
    ```ts
    export interface HistoryDrawerProps {
      open: boolean;
      entries: GradingLogEntry[];
      activeGroupKey: string | null;
      onClose: () => void;
      onOpenStudentUrl: (url: string) => Promise<boolean> | boolean;
      onCopyText: (text: string) => Promise<boolean> | boolean;
      onDownloadFile?: (filename: string, content: string, mimeType: string) => void;
      onClearGroup: (groupKey: string) => Promise<void> | void;
    }
    export function HistoryDrawer(props: HistoryDrawerProps): JSX.Element | null;
    ```

- [ ] **Step 1: Write failing component tests in `src/sidepanel/__tests__/HistoryDrawer.test.tsx`**

Test:
1. Renders nothing when `open={false}`; renders overlay dialog (`role="dialog"`) with summary counts (`ทั้งหมด 3 · เต็ม 1 · หัก 1 · เช็ก 1`) when `open={true}` for the auto-selected `activeGroupKey`.
2. Filter pills switch cleanly between `ทั้งหมด`, `ต้องเช็ก`, and `หักคะแนน`, and search filters by `studentName` (case-insensitive).
3. Clicking a row expands `aiSummary` and `reviewReasons`; clicking `เปิด` calls `onOpenStudentUrl(entry.studentUrl)` and `onClose()`.
4. Pressing `Escape` or clicking close (`×`) calls `onClose()`.
5. Clicking `คัดลอกลง Sheets` calls `onCopyText` with TSV content; clicking `Export CSV` calls `onDownloadFile` with UTF-8 BOM CSV and `.csv` filename.
6. Clicking `ล้างห้องนี้` reveals inline 2-step confirmation (`ยืนยันล้าง`) and only calls `onClearGroup(selectedGroupKey)` after confirmation.

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run src/sidepanel/__tests__/HistoryDrawer.test.tsx`
Expected: FAIL (cannot resolve `../components/HistoryDrawer`).

- [ ] **Step 3: Implement `HistoryDrawer.tsx` and append clean CSS rules to `src/sidepanel/styles.css`**

- Keep overlay fixed below `.app-header` (`top: 46px; right: 0; bottom: 0; left: 0; z-index: 30;`), single scroll container (`.history-drawer-list`), crisp 2-line student rows, tabular-nums score badges (`--full`, `--deduct`, `--review`), accessible `role="dialog"` + `aria-modal="true"` + `Escape` listener, and zero AI-slop copy or Impeccable violations.
- When `activeGroupKey` matches an existing group on open, default to it; if user switches the group `<select>`, keep their selection until closed.

- [ ] **Step 4: Run tests and Impeccable detector**

Run:
```powershell
npx vitest run src/sidepanel/__tests__/HistoryDrawer.test.tsx
& "C:\Users\User\.gemini\config\skills\impeccable\scripts\impeccable.cmd" detect --json src/sidepanel/components/HistoryDrawer.tsx src/sidepanel/styles.css
```
Expected: Tests PASS, detector prints `[]`.

- [ ] **Step 5: Commit Task 4**

```powershell
git add src/sidepanel/components/HistoryDrawer.tsx src/sidepanel/__tests__/HistoryDrawer.test.tsx src/sidepanel/styles.css
git commit --only src/sidepanel/components/HistoryDrawer.tsx src/sidepanel/__tests__/HistoryDrawer.test.tsx src/sidepanel/styles.css -m "feat(ui): add HistoryDrawer overlay component with filters and TSV/CSV export"
```

---

### Task 5: Wire Log Persistence, Recording Triggers & Drawer Toggle in `App.tsx` and `GradeTab.tsx`

**Files:**
- Modify: `src/sidepanel/App.tsx:35-250,450-500`
- Modify: `src/sidepanel/components/GradeTab.tsx:25-90,840-1140`
- Tests: `src/sidepanel/__tests__/GradeTab.test.tsx`, `src/sidepanel/__tests__/ManageAndApp.test.tsx`

**Interfaces:**
- Consumes: `src/core/gradingLog.ts` (`buildLogGroupKey`, `createGradingLogEntry`, `upsertGradingLog`, `clearGradingLogGroup`), `src/core/storageClient.ts` (`loadGradingLogs`, `saveGradingLogs`), `src/sidepanel/chromeBridge.ts` (`navigateClassroomUrl`), `src/sidepanel/components/HistoryDrawer.tsx` (`HistoryDrawer`)
- Produces: Complete end-to-end grading history workflow inside `GradeX`.

- [ ] **Step 1: Write failing integration tests in `GradeTab.test.tsx` and `ManageAndApp.test.tsx`**

1. In `src/sidepanel/__tests__/GradeTab.test.tsx`:
   - Clicking `Done` calls `onRecordGradingLog` with `source: 'manual'`, exact `score`, `maxScore`, `deductions` (including late penalty if applied), `fillOk`, and `studentName`/`studentUrl`.
   - Running single-student AI evaluation (with `autoNextStudent` off) calls `onRecordGradingLog` with `source: 'ai'` and `aiSummary`; clicking `Done` afterwards updates with `source: 'manual'` while retaining `aiSummary`.
   - Running continuous auto-loop calls `onRecordGradingLog` once per graded student (`source: 'auto-loop'`) after `onApplyToClassroom` resolves.
   - Clicking `ประวัติ (N · เช็ก M)` in `.status-row` opens `HistoryDrawer`, and pressing `Escape` closes it while preserving typed `extraNote` and selected comments in `GradeTab`.
2. In `src/sidepanel/__tests__/ManageAndApp.test.tsx`:
   - `App` loads persisted `gradingLogs` on mount, saves updated logs to `storageClient.saveGradingLogs` on `Done`, deduplicates re-grading the same student, and clears only the selected group on `ล้างห้องนี้`.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run src/sidepanel/__tests__/GradeTab.test.tsx src/sidepanel/__tests__/ManageAndApp.test.tsx`
Expected: FAIL on the new assertions.

- [ ] **Step 3: Wire `App.tsx` and `GradeTab.tsx`**

- `App.tsx`:
  - Add `navigateClassroomUrl?: (url: string) => Promise<boolean>` to `AppBridge` (defaulting to `chromeBridge.navigateClassroomUrl`).
  - Load `gradingLogs` alongside `gradingBank` and `aiConfig` in `loadInitialData()` (with serialized `logSaveChainRef` matching `bankSaveChainRef`, fallback `[]` if `storage.loadGradingLogs` is omitted in legacy mock storage objects).
  - Pass `gradingLogs`, `onRecordGradingLog`, `onClearGradingLogGroup`, `onNavigateClassroomUrl`, and `onDownloadFile` to `GradeTab`.
- `GradeTab.tsx`:
  - Compute `activeGroupKey` from `classroomStatus.courseTitle ?? activeSubject?.name ?? 'ไม่ระบุห้อง'` and `classroomStatus.assignmentTitle ?? activeAssignment?.name ?? 'ไม่ระบุใบงาน'`.
  - Render compact trigger button on the right side of `.status-row` (`ประวัติ` / `ประวัติ (N)` / `ประวัติ (N · เช็ก M)`).
  - Mount `<HistoryDrawer ... />` inside `.grade-tab` so `GradeTab` state stays mounted while the drawer is open.
  - Record log entries via `createGradingLogEntry` on manual `Done`, single-student AI eval (when `!autoAdvance`), and auto-loop apply (once after `onApplyToClassroom` resolves).

- [ ] **Step 4: Run full verification suite**

Run:
```powershell
& "C:\Users\User\.gemini\config\skills\impeccable\scripts\impeccable.cmd" detect --json src/sidepanel/App.tsx src/sidepanel/components/GradeTab.tsx src/sidepanel/components/HistoryDrawer.tsx src/sidepanel/styles.css
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx tsc --noEmit --noUnusedLocals --noUnusedParameters
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npx vitest run
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm run build
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
node -e "const fs=require('fs'),path=require('path'); const c=fs.readFileSync('dist/content.js','utf8'); const m=(c.match(/^\s*import\b/gm)||[]).length; console.log('CONTENT_JS_IMPORTS='+m); if(m!==0) process.exit(1); function walk(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const p=path.join(d,e.name); if(e.isDirectory()) walk(p); else if(/\.(html|js|css|json)$/i.test(e.name) && fs.readFileSync(p).includes(0)){console.error('NULL_BYTE:'+p); process.exit(1);}}} walk('dist'); console.log('DIST_OK=true');"
```
Expected: Detector `[]`, `tsc` 0 errors, all Vitest files PASS, `npm run build` PASS, `CONTENT_JS_IMPORTS=0`, `DIST_OK=true`.

- [ ] **Step 5: Commit Task 5**

```powershell
git add src/sidepanel/App.tsx src/sidepanel/components/GradeTab.tsx src/sidepanel/__tests__/GradeTab.test.tsx src/sidepanel/__tests__/ManageAndApp.test.tsx
git commit --only src/sidepanel/App.tsx src/sidepanel/components/GradeTab.tsx src/sidepanel/__tests__/GradeTab.test.tsx src/sidepanel/__tests__/ManageAndApp.test.tsx -m "feat(sidepanel): integrate grading history recording and HistoryDrawer toggle"
```
