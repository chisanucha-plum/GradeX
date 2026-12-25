import type { EvaluationAttachment } from '../core/types';

export const ATTACHMENT_LIMITS = {
  MAX_COUNT: 10,
  MAX_BINARY_BYTES: 4 * 1024 * 1024,
  MAX_TEXT_BYTES: 200 * 1024,
} as const;

type AttachmentKind = EvaluationAttachment['kind'];

const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const IMAGE_EXTENSION_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

const SUPPORTED_TEXT_EXTENSIONS = new Set([
  '.py',
  '.ipynb',
  '.c',
  '.cpp',
  '.h',
  '.hpp',
  '.java',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.html',
  '.css',
  '.sql',
  '.json',
  '.md',
  '.txt',
  '.csv',
  '.xml',
  '.yaml',
  '.yml',
]);

const TEXT_APPLICATION_MIMES = new Set([
  'application/json',
  'application/xml',
  'application/vnd.google.colaboratory',
  'application/x-ipynb+json',
]);

function isNotebookFile(name: string, mimeType: string): boolean {
  const mime = normalizeMime(mimeType);
  return (
    extractExtension(name) === '.ipynb' ||
    mime === 'application/vnd.google.colaboratory' ||
    mime === 'application/x-ipynb+json'
  );
}

function joinNotebookLines(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string').join('');
  return '';
}

// shortcut: strips embedded image/html cell outputs to text markers; add image extraction if assignments grade matplotlib charts.
function extractNotebookText(rawJson: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return rawJson.slice(0, ATTACHMENT_LIMITS.MAX_TEXT_BYTES);
  }
  const cells =
    typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as { cells?: unknown }).cells)
      ? ((parsed as { cells: unknown[] }).cells)
      : null;
  if (!cells) {
    return rawJson.slice(0, ATTACHMENT_LIMITS.MAX_TEXT_BYTES);
  }

  const parts: string[] = [];
  cells.forEach((rawCell, idx) => {
    if (typeof rawCell !== 'object' || rawCell === null) return;
    const cell = rawCell as Record<string, unknown>;
    const cellType = typeof cell.cell_type === 'string' ? cell.cell_type : 'cell';
    const source = joinNotebookLines(cell.source).trimEnd();
    const lines = [`# Cell ${idx + 1} [${cellType}]`, source || '(empty)'];

    if (cellType === 'code') {
      const outputs = Array.isArray(cell.outputs) ? cell.outputs : [];
      const outTexts: string[] = [];
      for (const rawOut of outputs) {
        if (typeof rawOut !== 'object' || rawOut === null) continue;
        const out = rawOut as Record<string, unknown>;
        if (out.output_type === 'stream') {
          const text = joinNotebookLines(out.text).trimEnd();
          if (text) outTexts.push(text);
        } else if (out.output_type === 'error') {
          const ename = typeof out.ename === 'string' ? out.ename : 'Error';
          const evalue = typeof out.evalue === 'string' ? out.evalue : '';
          outTexts.push(evalue ? `${ename}: ${evalue}` : ename);
        } else if (typeof out.data === 'object' && out.data !== null) {
          const data = out.data as Record<string, unknown>;
          const plain = joinNotebookLines(data['text/plain']).trimEnd();
          if (plain) outTexts.push(plain);
          if (Object.keys(data).some((k) => k.startsWith('image/'))) {
            outTexts.push('[image output]');
          }
        }
      }
      lines.push(
        outTexts.length > 0
          ? `# Output:\n${outTexts.join('\n')}`
          : '# Output: (ไม่มีผลลัพธ์ / ยังไม่ได้รัน)',
      );
    }

    parts.push(lines.join('\n'));
  });

  const combined = parts.join('\n\n');
  return combined.length > ATTACHMENT_LIMITS.MAX_TEXT_BYTES
    ? `${combined.slice(0, ATTACHMENT_LIMITS.MAX_TEXT_BYTES)}\n... (truncated)`
    : combined;
}

function extractExtension(name: string): string {
  const dotIndex = name.lastIndexOf('.');
  return dotIndex >= 0 ? name.slice(dotIndex).toLowerCase() : '';
}

function normalizeMime(mimeType: string): string {
  return mimeType.split(';')[0].trim().toLowerCase();
}

function generateAttachmentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `att-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function assertAttachmentCountAvailable(existingCount: number): void {
  if (existingCount >= ATTACHMENT_LIMITS.MAX_COUNT) {
    throw new Error(`แนบไฟล์ได้สูงสุด ${ATTACHMENT_LIMITS.MAX_COUNT} ไฟล์ต่อครั้ง`);
  }
}

function resolveMimeType(name: string, mimeType: string, kind: AttachmentKind): string {
  const normalized = normalizeMime(mimeType);
  if (normalized && normalized !== 'application/octet-stream') {
    return normalized;
  }
  if (kind === 'document') {
    return 'application/pdf';
  }
  if (kind === 'image') {
    return IMAGE_EXTENSION_TO_MIME[extractExtension(name)] ?? 'image/png';
  }
  return 'text/plain';
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(''));
}

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') {
    return new Uint8Array(await file.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(new Error(`ไม่สามารถอ่านไฟล์ "${file.name}" ได้`));
    reader.readAsArrayBuffer(file);
  });
}

export function classifyFileKind(name: string, mimeType: string): AttachmentKind | null {
  const rawMime = normalizeMime(mimeType);
  const mime = rawMime === 'application/octet-stream' ? '' : rawMime;
  const ext = extractExtension(name);

  if (SUPPORTED_IMAGE_MIMES.has(mime) || (!mime && ext in IMAGE_EXTENSION_TO_MIME)) {
    return 'image';
  }
  if (mime === 'application/pdf' || ext === '.pdf') {
    return 'document';
  }
  if (
    mime.startsWith('text/') ||
    TEXT_APPLICATION_MIMES.has(mime) ||
    SUPPORTED_TEXT_EXTENSIONS.has(ext)
  ) {
    return 'text';
  }
  return null;
}

function assertValidAttachmentMeta(
  name: string,
  rawMimeType: string,
  sizeBytes: number,
  existingCount: number,
): { kind: AttachmentKind; mimeType: string } {
  assertAttachmentCountAvailable(existingCount);
  const kind = classifyFileKind(name, rawMimeType);
  if (kind === null) {
    throw new Error(
      `ไม่รองรับไฟล์ ${name} (รองรับรูป PNG/JPEG/WEBP, PDF, .ipynb และไฟล์โค้ด/ข้อความ)`,
    );
  }
  const isNotebook = isNotebookFile(name, rawMimeType);
  const maxBytes =
    kind === 'text' && !isNotebook
      ? ATTACHMENT_LIMITS.MAX_TEXT_BYTES
      : ATTACHMENT_LIMITS.MAX_BINARY_BYTES;
  if (sizeBytes > maxBytes) {
    throw new Error(
      kind === 'text' && !isNotebook
        ? `ไฟล์ข้อความ "${name}" มีขนาดใหญ่เกินกำหนด (สูงสุด 200 KB)`
        : `ไฟล์ "${name}" มีขนาดใหญ่เกินกำหนด (สูงสุด 4 MB)`,
    );
  }
  return { kind, mimeType: resolveMimeType(name, rawMimeType, kind) };
}

function sniffNotebookMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength === 0 || bytes.byteLength > ATTACHMENT_LIMITS.MAX_BINARY_BYTES) {
    return null;
  }
  let i = 0;
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) {
    i += 1;
  }
  if (bytes[i] !== 0x7b) return null;
  try {
    const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes)) as { cells?: unknown };
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.cells)) {
      return 'application/x-ipynb+json';
    }
  } catch {
    // Not a JSON notebook.
  }
  return null;
}

export function bytesToAttachment(input: {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  existingCount: number;
}): EvaluationAttachment {
  const sizeBytes = input.bytes.byteLength;
  const effectiveMime =
    classifyFileKind(input.name, input.mimeType) === null
      ? (sniffNotebookMime(input.bytes) ?? input.mimeType)
      : input.mimeType;
  const { kind, mimeType } = assertValidAttachmentMeta(
    input.name,
    effectiveMime,
    sizeBytes,
    input.existingCount,
  );

  if (kind === 'text') {
    const decoded = new TextDecoder('utf-8').decode(input.bytes);
    const textContent = isNotebookFile(input.name, effectiveMime)
      ? extractNotebookText(decoded)
      : decoded;
    return {
      id: generateAttachmentId(),
      name: input.name,
      kind: 'text',
      mimeType,
      sizeBytes,
      textContent,
    };
  }

  return {
    id: generateAttachmentId(),
    name: input.name,
    kind,
    mimeType,
    sizeBytes,
    base64Data: bytesToBase64(input.bytes),
  };
}

export async function readFileToAttachment(
  file: File,
  existingCount: number,
): Promise<EvaluationAttachment> {
  // Validate size/type before reading file bytes into memory.
  assertValidAttachmentMeta(file.name, file.type, file.size, existingCount);
  const bytes = await readFileBytes(file);
  return bytesToAttachment({ name: file.name, mimeType: file.type, bytes, existingCount });
}

export function dataUrlToImageAttachment(
  dataUrl: string,
  name?: string,
  existingCount = 0,
): EvaluationAttachment {
  assertAttachmentCountAvailable(existingCount);

  const match = dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error('ข้อมูลรูปภาพไม่ถูกต้อง หรือไม่รองรับรูปแบบไฟล์นี้ (รองรับ PNG/JPEG/WEBP)');
  }

  const mimeType = match[1].toLowerCase();
  const base64Data = match[2].replace(/\s+/g, '');
  const padding = base64Data.endsWith('==') ? 2 : base64Data.endsWith('=') ? 1 : 0;
  const sizeBytes = Math.max(0, Math.floor((base64Data.length * 3) / 4) - padding);

  if (sizeBytes > ATTACHMENT_LIMITS.MAX_BINARY_BYTES) {
    throw new Error('รูปภาพมีขนาดใหญ่เกินกำหนด (สูงสุด 4 MB)');
  }

  const defaultExt = mimeType === 'image/jpeg' ? 'jpg' : mimeType === 'image/webp' ? 'webp' : 'png';

  return {
    id: generateAttachmentId(),
    name: name?.trim() || `screenshot.${defaultExt}`,
    kind: 'image',
    mimeType,
    sizeBytes,
    base64Data,
  };
}
