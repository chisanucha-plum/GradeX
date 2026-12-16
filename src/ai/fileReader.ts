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

const TEXT_APPLICATION_MIMES = new Set(['application/json', 'application/xml']);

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

async function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`ไม่สามารถอ่านไฟล์ "${file.name}" ได้`));
    reader.readAsText(file, 'utf-8');
  });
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

/**
 * Classifies a file by its filename extension and MIME type into `'image'`,
 * `'document'` (PDF), `'text'` (source code / plain text), or `null` if unsupported.
 */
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

/**
 * Converts raw downloaded bytes into a validated `EvaluationAttachment` using `ATTACHMENT_LIMITS`.
 */
export function bytesToAttachment(input: {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  existingCount: number;
}): EvaluationAttachment {
  assertAttachmentCountAvailable(input.existingCount);

  const kind = classifyFileKind(input.name, input.mimeType);
  if (kind === null) {
    throw new Error(
      `ไม่รองรับไฟล์ประเภทนี้ (${input.name}) — รองรับเฉพาะรูปภาพ PNG/JPEG/WEBP, PDF และไฟล์โค้ด/ข้อความ`,
    );
  }

  const mimeType = resolveMimeType(input.name, input.mimeType, kind);
  const sizeBytes = input.bytes.byteLength;

  if (kind === 'text') {
    if (sizeBytes > ATTACHMENT_LIMITS.MAX_TEXT_BYTES) {
      throw new Error(`ไฟล์ข้อความ "${input.name}" มีขนาดใหญ่เกินกำหนด (สูงสุด 200 KB)`);
    }
    const textContent = new TextDecoder('utf-8').decode(input.bytes);
    return {
      id: generateAttachmentId(),
      name: input.name,
      kind: 'text',
      mimeType,
      sizeBytes,
      textContent,
    };
  }

  if (sizeBytes > ATTACHMENT_LIMITS.MAX_BINARY_BYTES) {
    throw new Error(`ไฟล์ "${input.name}" มีขนาดใหญ่เกินกำหนด (สูงสุด 4 MB)`);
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

/**
 * Validates file type, attachment count, and byte limits, then reads the `File`
 * into a normalized `EvaluationAttachment`.
 */
export async function readFileToAttachment(
  file: File,
  existingCount: number,
): Promise<EvaluationAttachment> {
  assertAttachmentCountAvailable(existingCount);

  const kind = classifyFileKind(file.name, file.type);
  if (kind === null) {
    throw new Error(
      `ไม่รองรับไฟล์ประเภทนี้ (${file.name}) — รองรับเฉพาะรูปภาพ PNG/JPEG/WEBP, PDF และไฟล์โค้ด/ข้อความ`,
    );
  }

  const mimeType = resolveMimeType(file.name, file.type, kind);

  if (kind === 'text') {
    if (file.size > ATTACHMENT_LIMITS.MAX_TEXT_BYTES) {
      throw new Error(`ไฟล์ข้อความ "${file.name}" มีขนาดใหญ่เกินกำหนด (สูงสุด 200 KB)`);
    }
    const textContent = await readFileText(file);
    return {
      id: generateAttachmentId(),
      name: file.name,
      kind: 'text',
      mimeType,
      sizeBytes: file.size,
      textContent,
    };
  }

  if (file.size > ATTACHMENT_LIMITS.MAX_BINARY_BYTES) {
    throw new Error(`ไฟล์ "${file.name}" มีขนาดใหญ่เกินกำหนด (สูงสุด 4 MB)`);
  }

  const bytes = await readFileBytes(file);
  return {
    id: generateAttachmentId(),
    name: file.name,
    kind,
    mimeType,
    sizeBytes: file.size,
    base64Data: bytesToBase64(bytes),
  };
}

/**
 * Converts a `data:image/(png|jpeg|webp);base64,...` URL into a normalized image attachment.
 */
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
