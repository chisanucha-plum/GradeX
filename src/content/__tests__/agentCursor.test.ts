import { describe, expect, it } from 'vitest';
import { createAgentCursor } from '../agentCursor';

describe('agentCursor overlay', () => {
  it('mounts Shadow DOM cursor with pointer-events:none, glides to target rect, pulses on click, and destroys cleanly', async () => {
    const doc = document.implementation.createHTMLDocument('Cursor Test');
    const btn = doc.createElement('button');
    btn.textContent = 'Next student';
    btn.getBoundingClientRect = () =>
      ({
        left: 200,
        top: 60,
        width: 40,
        height: 32,
        right: 240,
        bottom: 92,
        x: 200,
        y: 60,
        toJSON: () => ({}),
      }) as DOMRect;
    doc.body.appendChild(btn);

    const cursor = createAgentCursor(doc);
    await cursor.moveTo(btn, 'AGY · ไปคนถัดไป', { click: true, settleMs: 1 });

    const host = doc.getElementById('cgh-agent-cursor-host');
    expect(host).not.toBeNull();
    expect(host?.getAttribute('aria-hidden')).toBe('true');
    expect(host?.style.pointerEvents).toBe('none');

    const root = host?.shadowRoot ?? host;
    const label = root?.querySelector('.label');
    const pointer = root?.querySelector('.pointer') as HTMLElement | null;
    const reticle = root?.querySelector('.reticle') as HTMLElement | null;
    expect(label?.textContent).toBe('AGY · ไปคนถัดไป');
    expect(pointer?.style.transform).toMatch(/translate3d\(220px,\s*76px,\s*0(?:px)?\)/);
    expect(reticle?.classList.contains('active')).toBe(true);

    cursor.destroy();
    expect(doc.getElementById('cgh-agent-cursor-host')).toBeNull();
  });

  it('is a no-op for zero-size elements without mounting DOM', async () => {
    const doc = document.implementation.createHTMLDocument('Zero Rect');
    const el = doc.createElement('div');
    doc.body.appendChild(el);

    const cursor = createAgentCursor(doc);
    await cursor.moveTo(el, 'AGY · ทดสอบ', { click: true });
    expect(doc.getElementById('cgh-agent-cursor-host')).toBeNull();
  });

  it('glides across preview waypoints during startScanning and stops cleanly on stopScanning', async () => {
    const doc = document.implementation.createHTMLDocument('Scan Test');
    const main = doc.createElement('main');
    main.getBoundingClientRect = () =>
      ({
        left: 100,
        top: 80,
        width: 500,
        height: 400,
        right: 600,
        bottom: 480,
        x: 100,
        y: 80,
        toJSON: () => ({}),
      }) as DOMRect;
    doc.body.appendChild(main);

    const cursor = createAgentCursor(doc);
    cursor.startScanning('AGY · กำลังตรวจงาน...', 15);

    const host = doc.getElementById('cgh-agent-cursor-host');
    const root = host?.shadowRoot ?? host;
    const pointer = root?.querySelector('.pointer') as HTMLElement | null;
    expect(pointer?.classList.contains('scanning')).toBe(true);
    const firstTransform = pointer?.style.transform;
    expect(firstTransform).toContain('translate3d(');

    await new Promise((r) => setTimeout(r, 35));
    expect(pointer?.style.transform).not.toBe(firstTransform);

    cursor.stopScanning();
    expect(pointer?.classList.contains('scanning')).toBe(false);
    cursor.destroy();
  });
});
