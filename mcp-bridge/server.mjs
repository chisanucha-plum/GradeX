import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const DEFAULT_PORT = 18765;
const MAX_BODY_BYTES = 25 * 1024 * 1024;
const MAX_EVENT_BODY_BYTES = 8 * 1024;
const MAX_EVENT_FIELD_LEN = 500;
const MAX_JOBS = 10;
const MAX_EVENTS = 30;
const ALLOWED_ORIGIN_RE =
  /^(?:chrome-extension:\/\/[a-z]{32}|https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)$/i;
const ALLOWED_HOST_RE = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i;

function resolvePort(override) {
  if (override !== undefined) return override;
  const raw = process.env.CLASSROOM_MCP_PORT;
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535) {
      return parsed;
    }
  }
  return DEFAULT_PORT;
}

function sanitizeFilename(raw, index, mimeType) {
  const base = path.basename(String(raw || 'file')).replace(/[^A-Za-z0-9._-]/g, '_');
  const safe = base.replace(/^\.+/, '') || `attachment-${index + 1}`;
  if (path.extname(safe)) return `${index + 1}-${safe}`;
  const ext =
    mimeType === 'image/jpeg' ? '.jpg' : mimeType === 'image/webp' ? '.webp' : '.png';
  return `${index + 1}-${safe}${ext}`;
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.startsWith('application/json')) {
    return Promise.reject(
      Object.assign(new Error('Content-Type must be application/json'), { statusCode: 415 }),
    );
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error('Invalid JSON body'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function decodePathSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw Object.assign(new Error('Invalid URL encoding'), { statusCode: 400 });
  }
}

function trimEventField(value) {
  return typeof value === 'string' ? value.slice(0, MAX_EVENT_FIELD_LEN) : null;
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && ALLOWED_ORIGIN_RE.test(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
}

function sendJson(res, statusCode, body) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function removeDirSafe(dirPath) {
  if (!dirPath) return;
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // Ignore temp cleanup errors.
  }
}

export function createBridgeServer(options = {}) {
  const host = options.host ?? '127.0.0.1';
  const port = resolvePort(options.port);
  const stagingRoot =
    options.stagingRoot ?? path.join(os.tmpdir(), 'classroom-grader-mcp', crypto.randomUUID());

  /** @type {Map<string, any>} */
  const jobs = new Map();
  /** @type {string[]} */
  const jobOrder = [];
  /** @type {Array<(job: any) => void>} */
  const waiters = [];
  /** @type {Array<Record<string, unknown>>} */
  const events = [];

  function cleanupJobPayloads(job) {
    if (!job) return;
    if (job.jobDir) {
      removeDirSafe(job.jobDir);
      job.jobDir = null;
    }
    job.images = [];
    job.imagePaths = [];
    job.textAttachments = [];
  }

  function pruneOldJobs() {
    while (jobOrder.length > MAX_JOBS) {
      const oldestId = jobOrder.shift();
      if (!oldestId) break;
      cleanupJobPayloads(jobs.get(oldestId));
      jobs.delete(oldestId);
    }
  }

  function createJob(payload) {
    const attachments = Array.isArray(payload?.attachments) ? payload.attachments : [];
    const activeComments = Array.isArray(payload?.activeComments) ? payload.activeComments : [];
    if (attachments.length === 0) {
      throw Object.assign(new Error('attachments must not be empty'), { statusCode: 400 });
    }

    const jobId = `job-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
    const jobDir = path.join(stagingRoot, jobId);
    const images = [];
    const imagePaths = [];
    const textAttachments = [];

    const stageBinary = (rawName, index, mimeType, base64Data) => {
      fs.mkdirSync(jobDir, { recursive: true });
      const fileName = sanitizeFilename(rawName, index, mimeType);
      const filePath = path.join(jobDir, fileName);
      fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
      imagePaths.push(filePath);
      return { fileName, filePath };
    };

    attachments.forEach((att, index) => {
      if (!att || typeof att !== 'object') return;
      if (att.kind === 'image' && typeof att.base64Data === 'string' && att.base64Data) {
        const { fileName, filePath } = stageBinary(att.name, index, att.mimeType, att.base64Data);
        images.push({
          name: String(att.name || fileName),
          mimeType: String(att.mimeType || 'image/png'),
          base64Data: att.base64Data,
          filePath,
        });
      } else if (att.kind === 'text' && typeof att.textContent === 'string') {
        textAttachments.push({
          name: String(att.name || `code-${index + 1}.txt`),
          mimeType: String(att.mimeType || 'text/plain'),
          textContent: att.textContent,
        });
      } else if (att.kind === 'document' && typeof att.base64Data === 'string' && att.base64Data) {
        stageBinary(att.name || 'document.pdf', index, 'application/pdf', att.base64Data);
      }
    });

    const job = {
      jobId,
      status: 'pending',
      createdAt: Date.now(),
      subject: payload.subject ?? null,
      assignment: payload.assignment ?? null,
      activeComments,
      images,
      imagePaths,
      textAttachments,
      jobDir: fs.existsSync(jobDir) ? jobDir : null,
      result: null,
    };

    jobs.set(jobId, job);
    jobOrder.push(jobId);
    pruneOldJobs();

    while (waiters.length > 0) {
      const resolve = waiters.shift();
      resolve?.(job);
    }

    return job;
  }

  function findLatestPendingJob() {
    for (let i = jobOrder.length - 1; i >= 0; i -= 1) {
      const job = jobs.get(jobOrder[i]);
      if (job && job.status === 'pending') {
        return job;
      }
    }
    return null;
  }

  function getPendingSubmission(waitSeconds = 0) {
    const existing = findLatestPendingJob();
    if (existing) {
      return Promise.resolve(existing);
    }
    const clampedSec = Math.max(0, Math.min(30, Number(waitSeconds) || 0));
    if (clampedSec === 0) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = waiters.indexOf(onJob);
        if (idx >= 0) waiters.splice(idx, 1);
        resolve(null);
      }, clampedSec * 1000);
      const onJob = (job) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(job);
      };
      waiters.push(onJob);
    });
  }

  function submitGradingResult(jobId, input) {
    const job = jobs.get(jobId);
    if (!job) {
      return { ok: false, error: `Unknown jobId: ${jobId}` };
    }
    if (job.status === 'cancelled') {
      return { ok: false, error: `Job ${jobId} was cancelled by the teacher` };
    }
    const validIds = new Set(job.activeComments.map((c) => c.id));
    const rawIds = Array.isArray(input?.selectedCommentIds) ? input.selectedCommentIds : [];
    const selectedCommentIds = [];
    for (const id of rawIds) {
      if (typeof id === 'string' && validIds.has(id) && !selectedCommentIds.includes(id)) {
        selectedCommentIds.push(id);
      }
    }
    const summary = typeof input?.summary === 'string' ? input.summary.trim() : '';
    const extraNote =
      typeof input?.suggestedExtraNote === 'string' ? input.suggestedExtraNote.trim() : '';

    job.result = {
      selectedCommentIds,
      summary: summary || 'ประเมินโดย Antigravity MCP เรียบร้อย',
      ...(extraNote ? { suggestedExtraNote: extraNote } : {}),
    };
    job.status = 'done';
    cleanupJobPayloads(job);
    return { ok: true, result: job.result };
  }

  function cancelJob(jobId) {
    const job = jobs.get(jobId);
    if (!job) return false;
    job.status = 'cancelled';
    cleanupJobPayloads(job);
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const reqHost = req.headers.host;
    if (typeof reqHost === 'string' && !ALLOWED_HOST_RE.test(reqHost)) {
      sendJson(res, 403, { error: 'Forbidden host' });
      return;
    }

    const reqUrl = new URL(req.url || '/', `http://${host}`);
    const pathname = reqUrl.pathname;
    const origin = req.headers.origin;
    const isInternalBridgeRoute = pathname.startsWith('/bridge/');

    if (typeof origin === 'string') {
      if (isInternalBridgeRoute || !ALLOWED_ORIGIN_RE.test(origin)) {
        sendJson(res, 403, { error: 'Forbidden origin' });
        return;
      }
      setCorsHeaders(req, res);
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (req.method === 'GET' && pathname === '/health') {
        const latest = findLatestPendingJob();
        const pendingCount = Array.from(jobs.values()).filter((j) => j.status === 'pending').length;
        sendJson(res, 200, {
          ok: true,
          pendingCount,
          latestJobId: latest?.jobId ?? null,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/events') {
        sendJson(res, 200, { events });
        return;
      }

      if (req.method === 'POST' && pathname === '/events') {
        const body = await readJsonBody(req, MAX_EVENT_BODY_BYTES);
        events.push({
          at: new Date().toISOString(),
          reason: trimEventField(body?.reason) ?? 'unknown',
          notice: trimEventField(body?.notice),
          tone: trimEventField(body?.tone),
          studentKey: trimEventField(body?.studentKey),
        });
        while (events.length > MAX_EVENTS) events.shift();
        sendJson(res, 201, { ok: true });
        return;
      }

      if (req.method === 'POST' && pathname === '/submissions') {
        const body = await readJsonBody(req);
        const job = createJob(body);
        sendJson(res, 201, { jobId: job.jobId });
        return;
      }

      const subMatch = pathname.match(/^\/submissions\/([^/]+)$/);
      if (subMatch) {
        const jobId = decodePathSegment(subMatch[1]);
        if (req.method === 'GET') {
          const job = jobs.get(jobId);
          if (!job) {
            sendJson(res, 404, { error: 'Job not found' });
            return;
          }
          sendJson(
            res,
            200,
            job.status === 'done'
              ? { status: 'done', result: job.result }
              : { status: job.status },
          );
          return;
        }
        if (req.method === 'DELETE') {
          cancelJob(jobId);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      // Loopback proxy routes used when a secondary Antigravity window spawns server.mjs on EADDRINUSE.
      if (req.method === 'GET' && pathname === '/bridge/pending') {
        const waitSec = Number(reqUrl.searchParams.get('waitSeconds') || '0');
        const job = await getPendingSubmission(waitSec);
        sendJson(res, 200, { job });
        return;
      }

      const resultMatch = pathname.match(/^\/bridge\/submissions\/([^/]+)\/result$/);
      if (req.method === 'POST' && resultMatch) {
        const jobId = decodePathSegment(resultMatch[1]);
        const body = await readJsonBody(req);
        const submitted = submitGradingResult(jobId, body);
        sendJson(res, submitted.ok ? 200 : 400, submitted);
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const code = err?.statusCode || 500;
      sendJson(res, code, { error: err?.message || 'Internal server error' });
    }
  });

  let actualPort = port;

  return {
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          const addr = server.address();
          actualPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve({ host, port: actualPort, url: `http://${host}:${actualPort}` });
        });
      });
    },
    stop() {
      for (const job of jobs.values()) {
        cleanupJobPayloads(job);
      }
      removeDirSafe(stagingRoot);
      return new Promise((resolve) => {
        server.close(() => resolve());
      });
    },
    getPendingSubmission,
    submitGradingResult,
    cancelJob,
  };
}

function createProxyBridge(baseUrl) {
  return {
    async getPendingSubmission(waitSeconds = 0) {
      const res = await fetch(
        `${baseUrl}/bridge/pending?waitSeconds=${encodeURIComponent(String(waitSeconds || 0))}`,
      );
      if (!res.ok) return null;
      const data = await res.json();
      return data.job ?? null;
    },
    async submitGradingResult(jobId, input) {
      const res = await fetch(`${baseUrl}/bridge/submissions/${encodeURIComponent(jobId)}/result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      return res.json();
    },
  };
}

const MCP_TOOLS = [
  {
    name: 'get_pending_submission',
    description:
      'Fetch the latest student submission queued from the GradeX Chrome Side Panel (includes screenshot images, file paths, code text, rubric, and active comment bank IDs).',
    inputSchema: {
      type: 'object',
      properties: {
        waitSeconds: {
          type: 'number',
          description: 'Optional seconds to wait (0-30) if no submission is queued yet.',
        },
      },
    },
  },
  {
    name: 'submit_grading_result',
    description:
      'Send evaluated comment IDs, Thai summary, and optional extra note back to the Chrome Side Panel so it automatically checks the matching comments and updates the score (never clicks Return).',
    inputSchema: {
      type: 'object',
      required: ['jobId', 'selectedCommentIds', 'summary'],
      properties: {
        jobId: { type: 'string', description: 'The jobId returned by get_pending_submission.' },
        selectedCommentIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Exact comment IDs from activeComments to tick in the Side Panel.',
        },
        summary: {
          type: 'string',
          description: 'Concise Thai summary (1-3 sentences) of what was found in the submission.',
        },
        suggestedExtraNote: {
          type: 'string',
          description: 'Optional short 1-line Thai note if not covered by activeComments.',
        },
      },
    },
  },
];

export async function handleMcpJsonRpc(message, bridge) {
  if (!message || typeof message !== 'object') {
    return null;
  }
  const { id, method, params } = message;

  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return null;
  }

  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion:
          typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'classroom-grader', version: '0.1.0' },
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments ?? {};

    if (toolName === 'get_pending_submission') {
      const job = await bridge.getPendingSubmission(args.waitSeconds ?? 0);
      if (!job) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: 'ยังไม่มีงานที่รอตรวจ กดปุ่ม "ส่งให้ Antigravity ประเมิน" ใน Side Panel ของ Chrome ก่อน',
              },
            ],
          },
        };
      }

      const meta = {
        jobId: job.jobId,
        subject: job.subject,
        assignment: job.assignment,
        activeComments: job.activeComments,
        textAttachments: job.textAttachments,
        imagePaths: job.imagePaths,
        instructions:
          'Inspect all attached images/files against the subject/assignment rubric and activeComments, then call submit_grading_result with exact comment IDs from activeComments.',
      };

      const content = [{ type: 'text', text: JSON.stringify(meta, null, 2) }];
      for (const img of job.images ?? []) {
        content.push({
          type: 'image',
          data: img.base64Data,
          mimeType: img.mimeType || 'image/png',
        });
      }
      return { jsonrpc: '2.0', id, result: { content } };
    }

    if (toolName === 'submit_grading_result') {
      const submitted = await bridge.submitGradingResult(String(args.jobId || ''), {
        selectedCommentIds: args.selectedCommentIds,
        summary: args.summary,
        suggestedExtraNote: args.suggestedExtraNote,
      });
      if (!submitted.ok) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: submitted.error || 'Failed to submit result' }],
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: `ส่งผลกลับเข้า Side Panel เรียบร้อย (ติ๊ก ${submitted.result.selectedCommentIds.length} รายการ)`,
            },
          ],
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown tool: ${String(toolName)}` },
    };
  }

  if (id === undefined) {
    return null;
  }
  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${String(method)}` },
  };
}

async function runStdioMain() {
  const port = resolvePort();
  const primary = createBridgeServer({ host: '127.0.0.1', port });
  let activeBridge = primary;
  let ownsHttp = false;

  try {
    await primary.start();
    ownsHttp = true;
  } catch (err) {
    if (err?.code === 'EADDRINUSE') {
      activeBridge = createProxyBridge(`http://127.0.0.1:${port}`);
    } else {
      process.stderr.write(`[classroom-grader] bridge error: ${err?.message || err}\n`);
      process.exit(1);
    }
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    void handleMcpJsonRpc(parsed, activeBridge)
      .then((response) => {
        if (response) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      })
      .catch((err) => {
        if (parsed?.id !== undefined) {
          process.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: parsed.id,
              error: { code: -32603, message: err?.message || 'Internal error' },
            })}\n`,
          );
        }
      });
  });

  const shutdown = () => {
    if (ownsHttp) {
      void primary.stop().finally(() => process.exit(0));
    } else {
      process.exit(0);
    }
  };
  rl.on('close', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  void runStdioMain();
}
