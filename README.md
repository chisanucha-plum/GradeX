# ClassGrade Extension

A local Chrome Side Panel extension for grading Google Classroom submissions without using the Google Classroom API. Pick reusable comments, calculate scores, and fill the Grade and Private Comment boxes directly in the browser.

![Side Panel preview](docs/images/sidepanel-preview.png)

## What it does

- Groups reusable comments into three levels (assignment, subject, and global) so you can use the same bank structure across different courses.
- Calculates scores from comment deductions (`-x`), additions (`+x`), fixed overrides (`=x`), quick-score buttons, or manual edits.
- Fills Google Classroom's Grade and Private Comment boxes in Thai or English UIs, and copies the comment to your clipboard if the comment box is missing.
- Optional auto-post clicks the Private Comment Post button after filling. It never clicks Return.
- Detects `Done late` (and Thai equivalents such as `ส่งช้า` and `เสร็จสิ้นล่าช้า`) on the grading header and subtracts a configurable late penalty from the score without adding text to the comment. You can exempt a student in one click.
- Optional AI review checks a tab screenshot, pasted image, code file, or PDF against your active comment list using either your own Gemini API key or a local server (Ollama or LM Studio). Suggested comments are only checked in the panel for you to review first.
- Stores data locally in `chrome.storage.local` with JSON export and import. Export files exclude AI API keys.

## Install in Chrome

Requirements: Node.js 20+ and Google Chrome.

```bash
git clone https://github.com/chisanucha-plum/classegrade-extension.git
cd classegrade-extension
npm install
npm run build
```

Load the built extension from disk:

1. Open `chrome://extensions` in Google Chrome.
2. Turn on Developer mode in the top-right corner.
3. Click Load unpacked and select the `dist` folder inside this repository.
4. Pin the extension icon in Chrome's toolbar, open a Google Classroom grading page, and click the icon to open the Side Panel.

If a Google Classroom tab was already open before you installed or reloaded the extension, refresh that tab once.

## Usage guide

1. Pick a subject and optional assignment at the top of the Grade tab. A sample Python comment bank is loaded on first run so you can test right away.
2. Check any comments that apply to the student's submission, or use `+ เพิ่มด่วน` to save and select a new comment while grading.
3. Review the score and editable comment preview in the bottom dock. If Classroom shows `Done late`, an amber bar deducts the late penalty automatically and gives you a one-click exempt button.
4. Click `กรอกลง Classroom` to fill the Grade and Private Comment boxes. Turn on the auto-post checkbox above the button if you want it to click Post for the comment right away. You always click Return yourself.
5. Move to the next student in Classroom. When auto-reset is enabled in settings, the panel clears the previous selection for the next submission.

Use the Manage & Settings tab (`จัดการ & ตั้งค่า`) to edit subjects, assignments, comment banks, late penalty points, quick-score buttons, and JSON backups.

## AI grading setup (optional)

Open the Manage & Settings tab and select AI Settings (`ตั้งค่า AI`).

For Gemini API, enter your API key and keep the default model (`gemini-4-hydrogen`) or pick another supported model, then click Test Connection. Requests send `store: false` and support images, code files, and PDFs.

For Local AI (Ollama or LM Studio), set the base URL (default `http://localhost:11434`), choose OpenAI-compatible (`/v1/chat/completions`) or Ollama (`/api/chat`), and enter a vision-capable model such as `qwen2.5vl` or `gemma3`. On Windows, Ollama requires `OLLAMA_ORIGINS=*` in your environment variables so Chrome extensions can reach localhost. Local vision servers do not accept raw PDF files directly; open the PDF in Classroom and use the tab screenshot button instead.

## Development

```bash
npm test          # Run Vitest unit, DOM fixture, and React component tests
npm run typecheck # Run TypeScript type checks
npm run build     # Typecheck and build dist/ (Side Panel, Service Worker, IIFE content script)
npm run dev       # Preview sidepanel.html locally in a browser
```
