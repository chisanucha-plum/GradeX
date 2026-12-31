<p align="center">
  <img src="public/icons/logo.svg" alt="GradeX logo" width="56" height="56" />
</p>

<h1 align="center">GradeX</h1>

<p align="center">
  Local Chrome Side Panel assistant for grading Google Classroom submissions.<br />
  No Google Classroom API. Never clicks Return.
</p>

<p align="center">
  <strong>English</strong> · <a href="README.th.md">ภาษาไทย</a>
</p>

---

## Features

- **3-Tier Comment Bank & Hybrid Scoring:** Group reusable comments by assignment, subject, or global scope; combine deductions (`-x`), bonuses (`+x`), fixed overrides (`=x`), quick-score chips, and manual edits. Duplicate assignments with rubrics and comments in one click.
- **Direct Classroom DOM Fill:** Fills Grade and Private Comment fields in Thai and English Classroom UIs with automatic clipboard fallback. Supports optional auto-post, auto-advance to next student, auto-skip for already-graded students, and automatic room/assignment matching.
- **Late Submission Penalty:** Detects `Done late` (and Thai equivalents), deducts configurable points without polluting the comment text, and provides a one-click exempt toggle.
- **Optional AI Evaluation:** Fetches student Drive attachments or captures the active tab, evaluates against your rubric and active comments, and checks matching items for review before applying. Supports images, source code, Jupyter notebooks (`.ipynb` / Google Colab), Google Docs/Sheets/Slides, and PDFs.
- **Grading History & Export:** Tracks graded students per room/assignment, flags low or failed fills for review, jumps back to a student's submission, and exports as TSV (Google Sheets/Excel) or CSV.
- **Local-First Storage:** Everything lives in `chrome.storage.local` with isolated keys for the comment bank, AI settings, and logs. JSON exports exclude API keys and bridge URLs.

## Quick Start

Requires **Node.js 20+** and **Google Chrome**.

```bash
git clone https://github.com/chisanucha-plum/GradeX.git
cd GradeX
npm install
npm run build
```

Load the extension in Chrome:

1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the `dist/` folder.
3. Pin **GradeX**, open a Google Classroom grading page, and click the toolbar icon to open the Side Panel.
4. Refresh any Classroom tab that was already open before installing or reloading.

## AI Providers (Optional)

Configure in **Manage & Settings (`จัดการ & ตั้งค่า`) -> AI Settings (`ตั้งค่า AI`)**:

| Provider | Default Endpoint / Model | Supported Files | Notes |
| --- | --- | --- | --- |
| **Gemini API** | `gemini-3.5-flash-lite` | Images, code, `.ipynb`, PDF | Uses `store: false` and structured JSON output; bring your own API key. |
| **Local AI** | `http://localhost:11434` (Ollama / OpenAI-compatible) | Images, code, `.ipynb` | Set `OLLAMA_ORIGINS=*` on Windows and restart Ollama to allow extension requests. Use tab capture for PDFs. |
| **Antigravity MCP** | `http://127.0.0.1:18765` (`mcp-bridge/server.mjs`) | Images, code, `.ipynb`, PDF | Runs via local stdio+HTTP MCP bridge (`node mcp-bridge/server.mjs`); no API key needed. |

## Project Structure

```text
src/
  models/       Domain interfaces, constants, and enums
  core/         Scoring engine, prompt/comment formatter, schema validation, storage, logs
  ai/           File reader (.ipynb/code/image/PDF) and Gemini, Local, MCP providers
  content/      Classroom DOM selectors, field filler, and visual agent cursor overlay
  background/   MV3 service worker (tab status, Drive file fetch, screenshot capture)
  sidepanel/
    pages/      Top-level tab views (GradeTab, ManageTab)
    components/ Reusable UI sections (AiAssistBar, HistoryDrawer, BankManager, AiSettings, GeneralBackup)
mcp-bridge/     Localhost MCP bridge server (stdio JSON-RPC + loopback HTTP)
```

## Privacy & Safety

- **Zero Google Classroom API calls:** Reads the open tab DOM and fetches student attachments using your existing Chrome session.
- **Never clicks Return (`ส่งคืน`):** Filling and optional comment posting stop strictly before returning work; teachers always confirm Return manually.
- **Strict key isolation:** API keys stay in `chrome.storage.local` under a dedicated key and are never written to exported JSON backups.

## Development

```bash
npm test          # Run Vitest unit, DOM fixture, and React component tests
npm run typecheck # Run TypeScript strict type checks
npm run build     # Typecheck and build dist/ (sidepanel, background, IIFE content script)
npm run dev       # Preview sidepanel.html locally
```
