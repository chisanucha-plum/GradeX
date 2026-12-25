import { describe, expect, it } from 'vitest';
import {
  ATTACHMENT_LIMITS,
  bytesToAttachment,
  classifyFileKind,
  dataUrlToImageAttachment,
  readFileToAttachment,
} from '../fileReader';

function makeFile(content: string | Uint8Array, name: string, type: string): File {
  const part = typeof content === 'string' ? content : new Uint8Array(content);
  return new File([part], name, { type });
}

describe('classifyFileKind', () => {
  it('classifies supported image, PDF document, and text/code files', () => {
    expect(classifyFileKind('shot.png', 'image/png')).toBe('image');
    expect(classifyFileKind('photo.jpg', 'image/jpeg')).toBe('image');
    expect(classifyFileKind('pic.webp', 'image/webp')).toBe('image');

    expect(classifyFileKind('work.pdf', 'application/pdf')).toBe('document');
    expect(classifyFileKind('work.pdf', '')).toBe('document');

    for (const ext of [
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
    ]) {
      expect(classifyFileKind(`sample${ext}`, '')).toBe('text');
    }
    expect(classifyFileKind('notes.custom', 'text/plain')).toBe('text');
    expect(classifyFileKind('colab_file', 'application/vnd.google.colaboratory')).toBe('text');
    expect(classifyFileKind('nb', 'application/x-ipynb+json')).toBe('text');
  });

  it('returns null for unsupported file types', () => {
    expect(classifyFileKind('program.exe', 'application/x-msdownload')).toBeNull();
    expect(classifyFileKind('archive.zip', 'application/zip')).toBeNull();
    expect(classifyFileKind('anim.gif', 'image/gif')).toBeNull();
  });
});

describe('readFileToAttachment', () => {
  it('accepts .py, .txt, and .c files as text attachments with UTF-8 content', async () => {
    const pyFile = makeFile('print("สวัสดี")\nfor i in range(3):\n  print(i)\n', 'hw1.py', 'text/x-python');
    const txtFile = makeFile('หมายเหตุการส่งงาน', 'readme.txt', 'text/plain');
    const cFile = makeFile('#include <stdio.h>\nint main() { return 0; }', 'main.c', '');

    const pyAtt = await readFileToAttachment(pyFile, 0);
    expect(pyAtt.kind).toBe('text');
    expect(pyAtt.name).toBe('hw1.py');
    expect(pyAtt.textContent).toContain('print("สวัสดี")');
    expect(pyAtt.base64Data).toBeUndefined();
    expect(pyAtt.id).toBeTruthy();

    const txtAtt = await readFileToAttachment(txtFile, 1);
    expect(txtAtt.kind).toBe('text');
    expect(txtAtt.textContent).toBe('หมายเหตุการส่งงาน');

    const cAtt = await readFileToAttachment(cFile, 2);
    expect(cAtt.kind).toBe('text');
    expect(cAtt.textContent).toContain('#include <stdio.h>');
  });

  it('rejects text files larger than 200 KB with a Thai error message', async () => {
    const oversized = new Uint8Array(ATTACHMENT_LIMITS.MAX_TEXT_BYTES + 1).fill(65);
    const bigTextFile = makeFile(oversized, 'huge.py', 'text/x-python');

    await expect(readFileToAttachment(bigTextFile, 0)).rejects.toThrow(/200\s*KB|ใหญ่เกิน/i);
  });

  it('accepts PNG, JPEG, and WEBP images with raw base64 data (no data-URL prefix)', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const jpgBytes = new Uint8Array([255, 216, 255, 224]);
    const webpBytes = new Uint8Array([82, 73, 70, 70]);

    const pngAtt = await readFileToAttachment(makeFile(pngBytes, 'a.png', 'image/png'), 0);
    expect(pngAtt.kind).toBe('image');
    expect(pngAtt.mimeType).toBe('image/png');
    expect(pngAtt.base64Data).toBe('iVBORw0KGgo=');
    expect(pngAtt.base64Data).not.toContain('data:');

    const jpgAtt = await readFileToAttachment(makeFile(jpgBytes, 'b.jpg', 'image/jpeg'), 0);
    expect(jpgAtt.kind).toBe('image');
    expect(jpgAtt.mimeType).toBe('image/jpeg');
    expect(jpgAtt.base64Data).toBe('/9j/4A==');

    const webpAtt = await readFileToAttachment(makeFile(webpBytes, 'c.webp', 'image/webp'), 0);
    expect(webpAtt.kind).toBe('image');
    expect(webpAtt.mimeType).toBe('image/webp');
    expect(webpAtt.base64Data).toBe('UklGRg==');
  });

  it('rejects binary image/PDF files larger than 4 MB', async () => {
    const oversized = new Uint8Array(ATTACHMENT_LIMITS.MAX_BINARY_BYTES + 1);
    const bigImg = makeFile(oversized, 'huge.png', 'image/png');
    const bigPdf = makeFile(oversized, 'huge.pdf', 'application/pdf');

    await expect(readFileToAttachment(bigImg, 0)).rejects.toThrow(/4\s*MB|ใหญ่เกิน/i);
    await expect(readFileToAttachment(bigPdf, 0)).rejects.toThrow(/4\s*MB|ใหญ่เกิน/i);
  });

  it('accepts application/pdf as document and rejects .exe / .zip', async () => {
    const pdfBytes = new TextEncoder().encode('%PDF-1.4');
    const pdfAtt = await readFileToAttachment(makeFile(pdfBytes, 'report.pdf', 'application/pdf'), 0);
    expect(pdfAtt.kind).toBe('document');
    expect(pdfAtt.mimeType).toBe('application/pdf');
    expect(pdfAtt.base64Data).toBe(btoa('%PDF-1.4'));

    const exeFile = makeFile(new Uint8Array([77, 90]), 'malware.exe', 'application/x-msdownload');
    const zipFile = makeFile(new Uint8Array([80, 75]), 'bundle.zip', 'application/zip');

    await expect(readFileToAttachment(exeFile, 0)).rejects.toThrow(/ไม่รองรับ/);
    await expect(readFileToAttachment(zipFile, 0)).rejects.toThrow(/ไม่รองรับ/);
  });

  it('rejects when existingCount >= 10 with a clear Thai count-limit message', async () => {
    const file = makeFile('print(1)', 'a.py', 'text/x-python');
    await expect(readFileToAttachment(file, 10)).rejects.toThrow(/สูงสุด\s*10/);
  });
});

describe('dataUrlToImageAttachment', () => {
  it('parses data:image/png;base64,AAAA into a valid EvaluationAttachment', () => {
    const att = dataUrlToImageAttachment('data:image/png;base64,AAAA', 'tab.png', 0);

    expect(att.id).toBeTruthy();
    expect(att.name).toBe('tab.png');
    expect(att.kind).toBe('image');
    expect(att.mimeType).toBe('image/png');
    expect(att.base64Data).toBe('AAAA');
    expect(att.sizeBytes).toBe(3);
  });

  it('rejects when existingCount >= 10 or dataUrl is invalid', () => {
    expect(() => dataUrlToImageAttachment('data:image/png;base64,AAAA', 'tab.png', 10)).toThrow(
      /สูงสุด\s*10/,
    );
    expect(() => dataUrlToImageAttachment('not-a-data-url')).toThrow(/ไม่ถูกต้อง/);
  });
});

describe('bytesToAttachment', () => {
  it('converts raw PNG bytes and UTF-8 Python bytes into EvaluationAttachment enforcing limits', () => {
    const img = bytesToAttachment({
      name: 'code.png',
      mimeType: 'image/png',
      bytes: new Uint8Array([137, 80, 78, 71]),
      existingCount: 0,
    });
    expect(img).toMatchObject({
      name: 'code.png',
      kind: 'image',
      mimeType: 'image/png',
      base64Data: 'iVBORw==',
      sizeBytes: 4,
    });

    const pyBytes = new TextEncoder().encode('print("สวัสดี")');
    const py = bytesToAttachment({
      name: 'midterm.py',
      mimeType: 'application/octet-stream',
      bytes: pyBytes,
      existingCount: 1,
    });
    expect(py).toMatchObject({
      name: 'midterm.py',
      kind: 'text',
      textContent: 'print("สวัสดี")',
      sizeBytes: pyBytes.byteLength,
    });
  });

  it('extracts code cells, outputs, errors, and unrun status from .ipynb notebooks while stripping huge base64 images', () => {
    const bigBase64 = 'A'.repeat(ATTACHMENT_LIMITS.MAX_TEXT_BYTES + 1024);
    const notebookJson = JSON.stringify({
      nbformat: 4,
      cells: [
        {
          cell_type: 'code',
          source: ['total = 100 + 200\n', 'print("Total:", total)'],
          outputs: [
            { output_type: 'stream', text: ['Total: 300\n'] },
            { output_type: 'display_data', data: { 'image/png': bigBase64 } },
          ],
        },
        {
          cell_type: 'code',
          source: 'x = 1 / 0',
          outputs: [{ output_type: 'error', ename: 'ZeroDivisionError', evalue: 'division by zero' }],
        },
        {
          cell_type: 'code',
          source: 'print("not run")',
          outputs: [],
        },
      ],
    });

    const att = bytesToAttachment({
      name: 'midterm.ipynb',
      mimeType: 'application/vnd.google.colaboratory',
      bytes: new TextEncoder().encode(notebookJson),
      existingCount: 0,
    });

    expect(att.kind).toBe('text');
    expect(att.textContent).toContain('# Cell 1 [code]');
    expect(att.textContent).toContain('print("Total:", total)');
    expect(att.textContent).toContain('Total: 300');
    expect(att.textContent).toContain('[image output]');
    expect(att.textContent).not.toContain('AAAAAAAAAA');
    expect(att.textContent).toContain('ZeroDivisionError: division by zero');
    expect(att.textContent).toContain('# Output: (ไม่มีผลลัพธ์ / ยังไม่ได้รัน)');
  });

  it('sniffs Jupyter notebook JSON even when filename lacks a dot extension (e.g. เงื่อนไขipynb)', () => {
    const notebookJson = JSON.stringify({
      nbformat: 4,
      cells: [{ cell_type: 'code', source: 'print(123)', outputs: [{ output_type: 'stream', text: '123\n' }] }],
    });
    const att = bytesToAttachment({
      name: 'เงื่อนไขipynb',
      mimeType: 'application/octet-stream',
      bytes: new TextEncoder().encode(notebookJson),
      existingCount: 0,
    });
    expect(att.kind).toBe('text');
    expect(att.mimeType).toBe('application/x-ipynb+json');
    expect(att.textContent).toContain('print(123)');
    expect(att.textContent).toContain('123');
  });
});
