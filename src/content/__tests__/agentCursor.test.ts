import { describe, expect, it, vi } from 'vitest';
import { createAgentCursor } from '../agentCursor';

describe('agentCursor overlay', () => {
  it('mounts rainbow Shadow DOM cursor with pointer-events:none, supports setScale clamping, glides without AGY prefix, and destroys cleanly', async () => {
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
    await cursor.moveTo(btn, 'ไปคนถัดไป', { click: true, settleMs: 1 });

    const host = doc.getElementById('cgh-agent-cursor-host');
    expect(host).not.toBeNull();
    expect(host?.getAttribute('aria-hidden')).toBe('true');
    expect(host?.style.pointerEvents).toBe('none');

    const root = host?.shadowRoot ?? host;
    const layer = root?.querySelector('.layer') as HTMLElement | null;
    const label = root?.querySelector('.label');
    const arrowPath = root?.querySelector('.arrow path');
    const styleText = root?.querySelector('style')?.textContent ?? '';
    const pointer = root?.querySelector('.pointer') as HTMLElement | null;
    const reticle = root?.querySelector('.reticle') as HTMLElement | null;
    expect(label?.textContent).toBe('ไปคนถัดไป');
    expect(label?.textContent).not.toContain('AGY');
    expect(arrowPath?.getAttribute('fill')).toBe('url(#cgh-rainbow-grad)');
    expect(styleText).toContain('#4285f4');
    expect(styleText).toContain('#ea4335');
    expect(styleText).toContain('#fbbc04');
    expect(styleText).toContain('#34a853');
    expect(styleText).toContain('#ffffff');
    expect(styleText).toContain('border: 1.5px solid #1e3a8a;');
    expect(styleText).toContain('border: 2px solid #1e3a8a;');
    expect(styleText).not.toContain('border-color: #4285f4 #ea4335 #fbbc04 #34a853;');
    expect(cursor.getScale()).toBe(1.25);
    expect(layer?.style.getPropertyValue('--cursor-scale')).toBe('1.25');

    cursor.setScale(2.1);
    expect(cursor.getScale()).toBe(2.1);
    expect(layer?.style.getPropertyValue('--cursor-scale')).toBe('2.1');
    cursor.setScale(9);
    expect(cursor.getScale()).toBe(2.5);
    cursor.setScale(0.1);
    expect(cursor.getScale()).toBe(0.75);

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
    await cursor.moveTo(el, 'ทดสอบ', { click: true });
    expect(doc.getElementById('cgh-agent-cursor-host')).toBeNull();
  });

  it('sweeps across preview waypoints and clicks back-and-forth across file cards during startScanning', async () => {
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

    const makeCard = (top: number) => {
      const li = doc.createElement('li');
      li.getBoundingClientRect = () =>
        ({
          left: 650,
          top,
          width: 140,
          height: 30,
          right: 790,
          bottom: top + 30,
          x: 650,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;
      doc.body.appendChild(li);
      return li;
    };
    const cards = [makeCard(120), makeCard(160)];
    const clickedCards: HTMLElement[] = [];

    const cursor = createAgentCursor(doc);
    cursor.startScanning('กำลังตรวจงาน...', {
      stepMs: 12,
      getFileCards: () => cards,
      onClickCard: vi.fn((c: HTMLElement) => clickedCards.push(c)),
    });

    const host = doc.getElementById('cgh-agent-cursor-host');
    const root = host?.shadowRoot ?? host;
    const pointer = root?.querySelector('.pointer') as HTMLElement | null;
    expect(pointer?.classList.contains('scanning')).toBe(true);
    const firstTransform = pointer?.style.transform;
    expect(firstTransform).toContain('translate3d(');

    await new Promise((r) => setTimeout(r, 120));
    expect(pointer?.style.transform).not.toBe(firstTransform);
    expect(clickedCards.length).toBeGreaterThanOrEqual(1);

    cursor.stopScanning();
    expect(pointer?.classList.contains('scanning')).toBe(false);
    cursor.destroy();
  });
});
