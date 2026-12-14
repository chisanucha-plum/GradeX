# Classroom Grading Helper — Design Specification

**Date:** 2026-12-14  
**Status:** Draft for User Review  
**Workspace:** `c:\class_skt`  
**Target Environment:** Google Chrome on Windows (100% Local Execution)

---

## 1. Overview & Goals

### Purpose
Build a local-first Chrome Extension that speeds up grading student submissions in Google Classroom for an individual teacher. Teachers often type repetitive feedback comments (e.g., `ส่งงานไม่ครบ`, `อธิบาย f`, `เรียน python ไม่ใช้ภาษา c`, `ยังไม่ใช้ for`, `อะไรคือ .replace`, `ตัวแปรไม่ใช่ภาษาไทย`) alongside numeric grades. This tool lets the teacher select reusable comments, calculate hybrid scores, optionally ask an AI to evaluate a student's screenshot or submitted file against the teacher's own comment bank, and auto-fill the Grade and Private Comment boxes directly inside Google Classroom without touching the Google Classroom API.

### Hard Constraints
1. **No Google Classroom API:** All interaction with Google Classroom happens locally via browser DOM interaction only.
2. **Runs Locally on Windows Chrome:** Loaded as an unpacked Manifest V3 Chrome Extension (`dist/`) — no background daemon or server required for core grading.
3. **Flexible Across Subjects:** Supports multiple subjects and optional assignments with shared global comments.
4. **Human-in-the-Loop Safety:**
   - The extension **never** clicks Google Classroom's **Post** (โพสต์) or **Return** (ส่งคืน) buttons.
   - AI evaluation **never** writes directly into Google Classroom; it only highlights/selects suggested comments in the Side Panel for the teacher to review and adjust.

### Explicit Non-Goals
- No cloud backend, user login, or multi-user sync service.
- No automatic batch grading across multiple students unattended.
- No direct integration with Google Drive API or Classroom REST API.
- No Firefox/Safari extension packaging in v1 (Chromium Manifest V3 / Google Chrome focus).

---

## 2. Architecture Overview

The extension uses **Chrome Manifest V3** with **Chrome Side Panel API**, built with **TypeScript + Vite + React**.

```mermaid
flowchart LR
    subgraph Chrome["Google Chrome (Local Windows)"]
        SP["Side Panel UI\n(src/sidepanel/)"]
        BG["Service Worker\n(src/background/)"]
        CS["Classroom DOM Adapter\n(src/content/)"]
        ST[("chrome.storage.local\n+ JSON Export/Import")]
        GC["Google Classroom Tab\nclassroom.google.com"]
    end

    subgraph Core["Pure Domain Modules (src/core/)"]
        SC["Hybrid Scoring Engine"]
        FM["Comment Formatter & Prompt Builder"]
        SH["Schema Validator & Seed Data"]
    end

    subgraph AI["Optional AI Providers (src/ai/)"]
        GM["Gemini Provider\n(@google/genai Interactions v1)"]
        LC["Local AI Provider\n(Ollama / LM Studio localhost)"]
    end

    SP --> Core
    SP <--> ST
    SP <--> BG
    BG <--> CS
    CS <--> GC
    BG -- "captureVisibleTab" --> GC
    SP --> AI
    AI --> GM
    AI --> LC
```

### Module Boundaries
| Layer | Path | Responsibilities | Dependencies |
|---|---|---|---|
| Pure Core | `src/core/` | Data types, hybrid scoring, comment formatting, AI prompt builder, schema validation, JSON import/export, starter seed data | Zero Chrome/DOM/Network APIs |
| AI Adapter | `src/ai/` | Normalized file/image ingestion, Gemini provider, Local AI (Ollama/OpenAI-compatible) provider, strict JSON response parsing | `@google/genai`, `fetch`, `src/core/` |
| DOM Adapter | `src/content/` | Bilingual (TH/EN) Classroom element discovery, safe value injection, max-score detection, student-switch observation | Browser DOM, `chrome.runtime` |
| Background | `src/background/` | Side Panel open behavior, tab screenshot capture (`captureVisibleTab`), routing messages to active Classroom tab | Chrome Extension APIs |
| Side Panel UI | `src/sidepanel/` | Grade view (AI Assist bar, 3-tier comment chips, score/preview dock), Manage/Settings view | React, `src/core/`, `src/ai/`, `chrome.storage` |

---

## 3. Data Model & Persistence

### 3.1 Storage Split (Security by Design)
Data is stored in `chrome.storage.local` under two separate keys:
1. `gradingBank` (`GradingBankData`, `schemaVersion: 1`) — Subjects, Assignments, Comments, and UI preferences. Exported/Imported as JSON.
2. `aiConfig` (`AiConfig`) — Gemini API key and Local AI endpoint/model settings. **Never included in JSON exports by default** to prevent accidental key leakage when sharing comment banks.

### 3.2 Core Types (`src/core/types.ts`)

```typescript
export type ScoreMode = 'deduct' | 'add' | 'set' | 'none';
export type ScoringBase = 'max' | 'zero';
export type CommentScope = 'global' | 'subject' | 'assignment';
export type CommentSeparator = 'newline' | 'bullet' | 'comma';
export type CommentFillMode = 'append' | 'replace';

export interface CommentItem {
  id: string;
  text: string;
  scope: CommentScope;
  subjectId?: string;      // required when scope is 'subject' or 'assignment'
  assignmentId?: string;   // required when scope is 'assignment'
  scoreMode: ScoreMode;    // 'deduct' (-x), 'add' (+x), 'set' (=x), 'none' (0)
  scoreValue: number;      // non-negative number (ignored when scoreMode === 'none')
  order: number;
}

export interface Subject {
  id: string;
  name: string;
  defaultMaxScore: number;
  defaultScoringBase: ScoringBase;
  rubricContext?: string;  // optional course-level grading rules for AI
  order: number;
}

export interface Assignment {
  id: string;
  subjectId: string;
  name: string;
  maxScore?: number;       // falls back to subject.defaultMaxScore
  scoringBase?: ScoringBase; // falls back to subject.defaultScoringBase
  rubricContext?: string;  // optional assignment instructions for AI
  order: number;
}

export interface AppPreferences {
  separator: CommentSeparator;        // default: 'bullet' ("- item1\n- item2")
  commentFillMode: CommentFillMode;   // default: 'append'
  autoResetOnStudentChange: boolean;  // default: true
  autoDetectMaxScore: boolean;        // default: true
  quickScores: number[];              // default: [10, 8, 5, 0]
  lastSelectedSubjectId?: string;
  lastSelectedAssignmentId?: string;
}

export interface GradingBankData {
  schemaVersion: 1;
  subjects: Subject[];
  assignments: Assignment[];
  comments: CommentItem[];
  preferences: AppPreferences;
}

export type AiProviderType = 'gemini' | 'local';
export type LocalApiFormat = 'openai' | 'ollama';

export interface AiConfig {
  provider: AiProviderType;           // default: 'gemini'
  geminiApiKey: string;
  geminiModel: string;                // default: 'gemini-4-hydrogen'
  localBaseUrl: string;               // default: 'http://localhost:11434'
  localApiFormat: LocalApiFormat;     // default: 'openai' (/v1/chat/completions)
  localModel: string;                 // e.g. 'qwen2.5vl' or 'gemma3'
}
```

### 3.3 Starter Seed Data (First Install)
On first launch (when `gradingBank` is empty), the extension seeds a ready-to-use set based on the teacher's real examples (fully editable/deletable):
- **Global (`ส่วนกลาง`):**
  - `ส่งงานไม่ครบ` (`deduct`, `2`)
- **Subject (`Python พื้นฐาน`, defaultMaxScore: `10`, defaultScoringBase: `max`):**
  - `เรียน python ไม่ใช้ภาษา c` (`set`, `0`)
  - `ตัวแปรไม่ใช่ภาษาไทย` (`deduct`, `1`)
- **Assignment (`Lab ตัวอย่าง - String & Loop`, under `Python พื้นฐาน`):**
  - `อธิบาย f` (`none`, `0`)
  - `ยังไม่ใช้ for` (`deduct`, `2`)
  - `อะไรคือ .replace` (`none`, `0`)

### 3.4 JSON Export / Import
- **Export:** Downloads `classroom-grading-bank-YYYY-MM-DD.json` containing only `GradingBankData` (`aiConfig` is excluded).
- **Import:** Validates JSON against `schemaVersion: 1` and required field types before touching storage. Supports two explicit modes chosen by the user:
  - **Replace All:** Overwrites existing bank with imported data.
  - **Merge:** Adds non-duplicate subjects/assignments/comments while preserving existing IDs.

---

## 4. Hybrid Scoring & Comment Formatting

### 4.1 Deterministic Score Calculation (`src/core/scoring.ts`)
Given:
- `maxScore: number` (must be `>= 0`)
- `scoringBase: 'max' | 'zero'`
- `selectedComments: CommentItem[]` (in selection order)
- `manualScoreOverride: number | null`

Calculation rules (strict precedence):
1. **Manual Override:** If `manualScoreOverride !== null`, return `{ score: manualScoreOverride, source: 'manual' }`. Clicking a quick-score button or typing into the score input sets `manualScoreOverride`. A one-click "คำนวณใหม่" (Recalculate) button clears `manualScoreOverride` back to `null`.
2. **Direct Set (`=x`):** If one or more selected comments have `scoreMode === 'set'`, take the **most recently selected** `set` comment's `scoreValue`, clamped to `[0, maxScore]`, and return `{ score, source: 'set', appliedCommentId }`.
3. **Accumulated Base (`+x` / `-x`):**
   - `start = scoringBase === 'max' ? maxScore : 0`
   - `delta = sum(add.scoreValue) - sum(deduct.scoreValue)`
   - `raw = start + delta`
   - Round to max 2 decimal places to avoid floating-point artifacts (e.g., `10 - 0.1 - 0.2 = 9.7`), then clamp to `[0, maxScore]`.
   - Return `{ score, source: 'calculated' }`.

### 4.2 Comment Message Assembly (`src/core/formatter.ts`)
Selected comments are joined according to `preferences.separator`:
- `'bullet'`: When 1 comment is selected, output `c.text`; when 2+ comments are selected, output `selected.map(c => '- ' + c.text).join('\n')`.
- `'newline'`: `selected.map(c => c.text).join('\n')`
- `'comma'`: `selected.map(c => c.text).join(', ')`

If the teacher types an optional 1-line `extraNote` ("หมายเหตุเพิ่มเติม (เฉพาะคนนี้)"), it is appended on a new line after the formatted comment list (or used alone if no comments are selected).

The resulting text populates an editable **Preview Textarea**:
- While untouched (`isPreviewCustom === false`), toggling comment chips or editing `extraNote` updates the Preview live.
- If the teacher edits the Preview Textarea directly, `isPreviewCustom` becomes `true` so their manual wording is never overwritten unexpectedly, and a compact `ซิงก์จากรายการที่เลือก` button appears to re-sync from the selected chips + `extraNote` at any time.

---

## 5. Side Panel UX & Workflows (`src/sidepanel/`)

The Side Panel is ~360–420px wide and organized into **2 top-level tabs**:

### 5.1 Tab 1: ตรวจงาน (Grade)
1. **Context Header:**
   - Dropdown: `รายวิชา (Subject)`
   - Dropdown: `ใบงาน (Assignment)` — includes option `— ไม่ระบุใบงาน —`
   - Live status pill: `พร้อมกรอก (Classroom)` (green) / `ไม่พบช่องกรอก (ใช้โหมด Copy)` (amber)
2. **Collapsible AI Assist Section (`AI ช่วยประเมิน`):**
   - Collapsed by default when not used so manual grading remains clutter-free; remembers last open/closed state.
   - Action row:
     - `แคปหน้าจอแท็บนี้` (captures active tab screenshot via background `captureVisibleTab`)
     - `แนบไฟล์ / รูป` (file picker supporting `.png`, `.jpg`, `.jpeg`, `.webp`, `.pdf`, and text/code files `.py`, `.c`, `.cpp`, `.java`, `.js`, `.ts`, `.html`, `.css`, `.sql`, `.json`, `.md`, `.txt`)
     - Drag-and-drop onto the AI box & `Ctrl+V` clipboard image paste anywhere inside the AI box
   - Attachment chips list (thumbnail or filename + size + remove `×` button, max 5 attachments)
   - Primary button: `ให้ AI ประเมิน` (disabled when no attachments or AI config incomplete, with direct link to Settings)
   - Result banner (when AI completes): concise Thai summary of findings + badge count of suggested comments. Suggested comments are auto-checked in the list with an `AI` pill badge so the teacher can verify, uncheck, or add others before filling Classroom. If AI also returned a `suggestedExtraNote`, show a 1-click `+ ใส่ในหมายเหตุ` button (never auto-pollutes the comment without consent).
3. **3-Tier Comment Bank (Single Scrollable View):**
   - Search input (`ค้นหาคอมเมนต์...`) + `+ เพิ่มด่วน` inline popover (lets teacher type a new comment text, pick scope `ใบงานนี้ / รายวิชานี้ / ส่วนกลาง`, score effect, and immediately save + select it without leaving the Grade tab).
   - Three collapsible groups displayed in priority order:
     1. **ใบงานนี้ (Assignment)** *(hidden if no assignment selected)*
     2. **รายวิชานี้ (Subject)**
     3. **ส่วนกลาง (Global)**
   - Each comment renders as a clean toggle chip/row showing text + color-coded score pill (`-2`, `+1`, `=0`, or subtle dot for `0`) + optional `AI` badge if recommended by AI.
4. **Sticky Bottom Dock (Score + Preview + Actions):**
   - **Score Row:** Numeric input (`คะแนน`) + `/ maxScore` (editable max score, auto-filled from Classroom if detected & enabled) + `คำนวณใหม่` reset badge when manually overridden + row of compact quick-score buttons (e.g., `10`, `8`, `5`, `0`).
   - **Extra Note & Preview:** Compact 1-line `หมายเหตุเพิ่มเติม` + editable `ข้อความคอมเมนต์ที่จะกรอก` textarea.
   - **Action Bar:**
     - Primary button: **`กรอกลง Classroom`** (fills Grade + Private Comment only; displays clear toast feedback)
     - Secondary button: **`Copy`** (copies final comment text to clipboard)
     - Tertiary button: **`ล้างค่า`** (clears selections, manual override, extra note, and AI attachments/results)

### 5.2 Tab 2: จัดการ & ตั้งค่า (Manage & Settings)
Sub-sections (via compact segmented control):
1. **ชุดคอมเมนต์ (Bank):** Create/edit/delete/reorder Subjects, Assignments (including `maxScore`, `scoringBase`, `rubricContext`), and Comments across Global/Subject/Assignment scopes.
2. **ตั้งค่า AI (AI Settings):**
   - Toggle/Selector: `Gemini API` vs `Local AI (Ollama / LM Studio)`
   - **Gemini fields:** API Key (password input with show/hide), Model input (default `gemini-4-hydrogen`, presets for `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `gemini-4-argon`)
   - **Local AI fields:** Base URL (default `http://localhost:11434`), API Format (`OpenAI-compatible /v1/chat/completions` or `Ollama /api/chat`), Model name (e.g., `qwen2.5vl`, `gemma3`), plus an inline 1-line Windows setup hint for `OLLAMA_ORIGINS=*`.
   - Button: **`ทดสอบการเชื่อมต่อ`** (sends a minimal ping prompt and reports latency + success/error clearly).
3. **ทั่วไป & สำรองข้อมูล (General & Backup):**
   - Separator style (`- ขึ้นบรรทัด`, `ขึ้นบรรทัดใหม่`, `คั่นด้วย ,`)
   - Comment fill mode (`ต่อท้ายข้อความเดิม` vs `แทนที่ข้อความเดิม`)
   - Toggle `ล้างค่าอัตโนมัติเมื่อเปลี่ยนนักเรียน`
   - Toggle `ดึงคะแนนเต็มจากหน้า Classroom อัตโนมัติ`
   - Editable `ปุ่มลัดคะแนน` (comma-separated numbers)
   - **`Export JSON`** & **`Import JSON`** (Replace / Merge) + Reset to starter sample data (with confirmation).

---

## 6. Google Classroom DOM Adapter (`src/content/`)

Runs exclusively on `https://classroom.google.com/*`. Zero calls to Google Classroom API.

### 6.1 Resilient Bilingual Element Discovery (`src/content/selectors.ts`)
Google Classroom frequently obfuscates CSS class names and serves UI in either **Thai** or **English** (or user's Google account locale). Therefore, selectors use an ordered multi-strategy fallback chain based on semantic attributes and DOM proximity:

1. **Grade Input (`findGradeInput`):**
   - Strategy 1: `input` matching `aria-label` containing Thai/English grading terms (`คะแนน`, `เกรด`, `Grade`, `Points`, `Score`) inside the grading sidebar region (excluding search bars and max-points editor inputs).
   - Strategy 2: Visible `input[type="text"]` or `input[type="number"]` immediately adjacent to a `/\s*\d+` max-score denominator label (e.g., `/10`, `/100`).
2. **Max Score Hint (`detectMaxScore`):**
   - Looks near the Grade input's parent container for a denominator pattern matching `/\s*(\d+(?:\.\d+)?)/` (e.g., `/10`, `/100`). Returns `number | null`.
3. **Private Comment Input (`findPrivateCommentInput`):**
   - Strategy 1: `textarea` or `[contenteditable="true"][role="textbox"]` whose `aria-label` or `placeholder` matches Thai/English private comment strings (`เพิ่มความคิดเห็นส่วนตัว`, `ความคิดเห็นส่วนตัว`, `Add private comment`, `Private comment`).
   - Strategy 2: Any visible `textarea` or `[role="textbox"][contenteditable="true"]` inside a section whose heading contains `ความคิดเห็นส่วนตัว` or `Private comments`.
4. **Active Student Identity (`detectStudentKey`):**
   - Combines the current URL pathname/query (Google Classroom grader URLs encode submission/student tokens) plus the visible selected student name in the grader header dropdown when available. Changes to this key emit a `STUDENT_CHANGED` message to the Side Panel.

### 6.2 Safe Value Injection (`src/content/filler.ts`)
Google Classroom uses Google's Closure/Wiz framework, which ignores naive `el.value = ...` assignments unless proper DOM events fire:
- **For `<input>` and `<textarea>`:**
  1. `el.focus()`
  2. Set value via `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype / HTMLTextAreaElement.prototype, 'value')?.set?.call(el, nextValue)`
  3. Dispatch `new InputEvent('input', { bubbles: true, inputType: 'insertText', data: nextValue })` and `new Event('change', { bubbles: true })`
  4. Dispatch `new Event('blur', { bubbles: true })` on the grade input only if needed for draft persistence (verified during testing), while keeping focus unobtrusive.
- **For `[contenteditable="true"]`:**
  1. `el.focus()`
  2. Apply `append` or `replace` against existing `el.innerText.trim()`.
  3. Update contents safely via text nodes / `<br>` (or `document.execCommand('insertText')` fallback when supported) and dispatch `InputEvent('input', { bubbles: true })`.
- **Append vs Replace Policy:**
  - If `fillMode === 'append'` and existing Private Comment text is non-empty: write `existing + '\n' + newComment`.
  - If `fillMode === 'replace'`: replace existing text with `newComment`.
  - If `commentText` is empty, do not touch the Private Comment input.
  - If `score === null`, do not touch the Grade input.
- **Hard Safety Rule:** `filler.ts` contains **no** code or selector for clicking Post or Return buttons.

### 6.3 Partial Fill & Clipboard Fallback
`fillClassroomFields({ score, commentText, commentFillMode })` returns a structured result:
```typescript
export interface FillResult {
  gradeFilled: boolean;
  commentFilled: boolean;
  gradeSkipped: boolean;
  commentSkipped: boolean;
  detectedMaxScore: number | null;
  reason?: string;
}
```
If `commentText` was non-empty and `commentFilled === false`, the Side Panel automatically writes `commentText` to the clipboard (`navigator.clipboard.writeText`) and shows an actionable banner: *"กรอกคะแนนแล้ว แต่ไม่พบช่อง Private Comment — คัดลอกข้อความลงคลิปบอร์ดให้แล้ว กด Ctrl+V วางได้เลย"*.

---

## 7. AI Evaluation Module (`src/ai/`)

### 7.1 Attachment Normalization (`src/ai/fileReader.ts`)
All inputs (captured tab screenshot, pasted image, uploaded file) normalize to:
```typescript
export interface EvaluationAttachment {
  id: string;
  name: string;
  kind: 'image' | 'text' | 'document';
  mimeType: string;
  sizeBytes: number;
  base64Data?: string;  // for image & document (PDF)
  textContent?: string; // for code/text files
}
```
Guardrails:
- Max attachments per request: **5**
- Max image/PDF file size: **4 MB** per file (captured PNG screenshots from `captureVisibleTab` are encoded as JPEG quality `0.85` if larger than 2 MB to stay fast and compact)
- Max text/code file size: **200 KB** per file (decoded as UTF-8 text)

### 7.2 Prompt & Strict Output Contract (`src/core/formatter.ts`)
To keep AI evaluation grounded in the teacher's exact workflow:
- Input prompt includes:
  1. Subject name & optional `subject.rubricContext`
  2. Assignment name & optional `assignment.rubricContext`
  3. The currently active 3-tier comments serialized as a strict lookup table (`id`, `scope`, `text`, `scoreEffect`)
  4. Instructions in Thai/English: analyze the attached student work (images/code/PDF), select **only** comment IDs from the provided list that clearly match observed issues or criteria, provide a concise Thai `summary` (1–3 sentences explaining what was found), and optionally a short `suggestedExtraNote` if there is a notable issue not covered by any comment in the bank.
- Expected JSON output schema:
```json
{
  "type": "object",
  "properties": {
    "selectedCommentIds": {
      "type": "array",
      "items": { "type": "string" }
    },
    "summary": { "type": "string" },
    "suggestedExtraNote": { "type": "string" }
  },
  "required": ["selectedCommentIds", "summary"]
}
```
- **Post-validation:** Parse JSON (stripping accidental markdown fences for local models), deduplicate `selectedCommentIds`, and filter strictly so only IDs present in the active comment list survive.

### 7.3 Providers
1. **Gemini Provider (`src/ai/geminiProvider.ts`):**
   - Uses `@google/genai` (`>= 3.5.0`) via the stable `v1` **Interactions API** (`ai.interactions.create`).
   - Always sets `store: false` so student submissions are not persisted server-side.
   - Default model: `gemini-4-hydrogen` (configurable in Settings).
   - Maps attachments directly to Interactions `Content[]`:
     - `text` → `{ type: 'text', text: ... }`
     - `image` → `{ type: 'image', data: base64Data, mime_type: mimeType }`
     - `document` (PDF) → `{ type: 'document', data: base64Data, mime_type: 'application/pdf' }`
   - Enforces JSON output via `response_format: { type: 'text', mime_type: 'application/json', schema }`.
   - Reads result from `interaction.output_text`.
2. **Local AI Provider (`src/ai/localProvider.ts`):**
   - Supports two formats via `fetch`:
     - **OpenAI-compatible (`{baseUrl}/v1/chat/completions`)** — works with LM Studio, Ollama (`/v1`), llama.cpp server, vLLM. Sends images as `image_url` data URLs (`data:{mime};base64,...`) and requests `response_format: { type: 'json_object' }`.
     - **Ollama native (`{baseUrl}/api/chat`)** — sends `images: [base64Data]` and `format: 'json'`, `stream: false`.
   - **PDF handling on Local AI:** Local vision servers generally do not accept raw `application/pdf` binary payloads. If the user attaches a PDF while `provider === 'local'`, fail fast before sending with a helpful Thai message: *"Local AI ยังไม่รองรับไฟล์ PDF โดยตรง — แนะนำให้เปิด PDF บนหน้า Classroom แล้วกดปุ่ม 'แคปหน้าจอแท็บนี้' หรือสลับไปใช้ Gemini API ครับ"*.

---

## 8. Manifest V3 & Runtime Message Protocol

### 8.1 Minimal Manifest Permissions (`public/manifest.json`)
- `manifest_version`: `3`
- `permissions`: `["sidePanel", "storage", "activeTab"]`
- `host_permissions`:
  - `"https://classroom.google.com/*"` (content script, page state, and tab screenshot capture)
  - `"https://drive.google.com/*"`, `"https://docs.google.com/*"` (allows `captureVisibleTab` if teacher opens a student's Drive/Docs attachment in a separate tab)
  - `"https://generativelanguage.googleapis.com/*"` (Gemini API calls from extension context)
  - `"http://localhost/*"`, `"http://127.0.0.1/*"` (Local AI Ollama / LM Studio calls)
- `background.service_worker`: service worker enabling `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`.
- `content_scripts`: runs `content.js` on `["https://classroom.google.com/*"]` at `document_idle`.

### 8.2 Typed Runtime Messages
- Side Panel → Background:
  - `CAPTURE_ACTIVE_TAB`: captures visible tab image (`chrome.tabs.captureVisibleTab`) and returns `{ dataUrl, mimeType }`.
  - `GET_CLASSROOM_STATUS`: forwards `PING_STATUS` to active tab; returns `{ onClassroom, canFillGrade, canFillComment, detectedMaxScore, studentKey }`.
  - `FILL_CLASSROOM`: forwards `{ score, commentText, commentFillMode }` to active tab's content script; returns `FillResult`.
- Content Script → Side Panel (via `chrome.runtime.sendMessage`):
  - `CLASSROOM_STATE_UPDATED`: fired when URL/student changes or grading inputs appear/disappear.

---

## 9. Error Handling Matrix

| Scenario | Behavior |
|---|---|
| Active tab is not `classroom.google.com` | Status badge shows `ไม่ได้อยู่หน้า Classroom`; Grade & AI features still work; `Copy` remains active; clicking `กรอกลง Classroom` copies text & reminds user to open Classroom. |
| Content script not yet loaded on an already-open Classroom tab | Displays concise hint `กรุณารีเฟรชหน้า Google Classroom 1 ครั้ง` and auto-copies comment text on Apply. |
| Capture Tab clicked on an unsupported non-Google origin | Shows hint `แท็บนี้แคปอัตโนมัติไม่ได้ — ใช้ Win+Shift+S แล้วกด Ctrl+V วางภาพที่นี่แทนได้ครับ`. |
| On Classroom, but on class stream/list (not grading view) | Status badge shows `ไม่พบช่องกรอก`; partial/failed fill copies comment to clipboard and informs user clearly. |
| Grade box found, Private Comment box not found (or vice versa) | Fills whichever field exists; if comment was not filled, auto-copies comment to clipboard and reports exact partial outcome. |
| Invalid JSON on Import | Rejects import cleanly without mutating stored data; shows specific validation error. |
| Gemini API 401 / 403 / 429 / Network error | Displays concise Thai error (wrong API key / quota exceeded / offline) without clearing current selections or attachments. |
| Local AI connection refused / CORS (`403` from Ollama) | Displays clear Thai message noting Local AI is unreachable or blocked by Origin, with copyable `OLLAMA_ORIGINS=*` tip. |
| AI returns malformed JSON or hallucinated comment IDs | Strips markdown code fences if present; drops unknown IDs; if JSON is completely unparseable, shows raw summary text in error notice without crashing or modifying selections. |
| Attachment exceeds size or count limit | Rejects that file immediately with exact limit message before calling AI. |

---

## 10. Testing & Verification Strategy

### 10.1 Automated Tests (`Vitest` + `jsdom`)
1. **Core Pure Logic (`src/core/__tests__/`):**
   - `scoring.test.ts`: `max` base deductions, `zero` base additions, mixed `+`/`-`, `set (=x)` precedence (including multiple `set` comments), clamping at `0` and `maxScore`, decimal precision (`0.5`, `0.1+0.2`), manual override + clear override.
   - `formatter.test.ts`: single vs multi-comment bullet formatting, newline & comma modes, extra note combination, AI prompt assembly & response post-validation filtering unknown IDs.
   - `storageSchema.test.ts`: schema validation, corrupt JSON rejection, Replace vs Merge import, verification that Export never contains API keys, starter seed generation.
2. **AI Providers (`src/ai/__tests__/`):**
   - `geminiProvider.test.ts`: mocked `@google/genai` client verifying `store: false`, `response_format`, text/image/PDF `Content[]` mapping, JSON parsing, and error mapping.
   - `localProvider.test.ts`: mocked `fetch` for both OpenAI-compatible & Ollama native endpoints, base64 image payloads, markdown-fenced JSON parsing, PDF fail-fast guidance, and connection/CORS error messages.
   - `fileReader.test.ts`: file type detection, size limit enforcement, max attachment count guard.
3. **Classroom DOM Adapter (`src/content/__tests__/`):**
   - Realistic `jsdom` fixtures simulating Google Classroom Grader UI in **both Thai and English**:
     - Filling numeric grade + firing `input`/`change` events
     - Filling Private Comment in both `<textarea>` and `[contenteditable="true"]`
     - Append vs Replace when existing comment text is present
     - Max score denominator extraction (`/10`, `/100`)
     - Partial fill reporting when one input is absent
     - Verification that Post / Return buttons in fixtures are **never** clicked

### 10.2 Manual Verification Checklist (Live Chrome on Windows)
1. Run `npm run build` and load `dist/` via `chrome://extensions` (Developer Mode → Load unpacked).
2. Open a real Google Classroom assignment grading screen (test both Thai and English UI if available).
3. Verify starter Python comments appear across Global, Subject, and Assignment groups in one view.
4. Select multiple comments, verify hybrid score calculation and manual score override, click **กรอกลง Classroom**, and confirm Google Classroom shows the filled grade draft & enables the Post button **without** posting or returning automatically.
5. Test switching to the next student and verify optional Auto-Reset clears selections cleanly.
6. Test AI Assist with: (a) **แคปหน้าจอแท็บนี้**, (b) uploaded `.py` file, (c) pasted screenshot (`Ctrl+V`), and (d) PDF with Gemini API — verify suggested comments are ticked with `AI` badge and teacher can edit before applying.
7. Test Export JSON (confirm API key is absent) and Import JSON (Merge & Replace).
