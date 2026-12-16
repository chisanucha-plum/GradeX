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
      `ไม่รองรับไฟล์ประเภทนี้ (${name}) — รองรับเฉพาะรูปภาพ PNG/JPEG/WEBP, PDF และไฟล์โค้ด/ข้อความ`,
    );
  }
  const maxBytes =
    kind === 'text' ? ATTACHMENT_LIMITS.MAX_TEXT_BYTES : ATTACHMENT_LIMITS.MAX_BINARY_BYTES;
  if (sizeBytes > maxBytes) {
    throw new Error(
      kind === 'text'
        ? `ไฟล์ข้อความ "${name}" มีขนาดใหญ่เกินกำหนด (สูงสุด 200 KB)`
        : `ไฟล์ "${name}" มีขนาดใหญ่เกินกำหนด (สูงสุด 4 MB)`,
    );
  }
  return { kind, mimeType: resolveMimeType(name, rawMimeType, kind) };
}

export function bytesToAttachment(input: {
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  existingCount: number;
}): EvaluationAttachment {
  const sizeBytes = input.bytes.byteLength;
  const { kind, mimeType } = assertValidAttachmentMeta(
    input.name,
    input.mimeType,
    sizeBytes,
    input.existingCount,
  );

  return kind === 'text'
    ? {
        id: generateAttachmentId(),
        name: input.name,
        kind: 'text',
        mimeType,
        sizeBytes,
        textContent: new TextDecoder('utf-8').decode(input.bytes),
      }
    : {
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
