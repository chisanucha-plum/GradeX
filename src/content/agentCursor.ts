const HOST_ID = 'cgh-agent-cursor-host';
const AUTO_HIDE_MS = 1200;
const GLIDE_MS = 220;
const CLICK_WAIT_MS = 120;
const SCAN_STEP_MS = 650;
// Horizontal reading/scrubbing sweep across the student's work preview.
const SCAN_WAYPOINTS: ReadonlyArray<readonly [number, number]> = [
  [0.22, 0.26],
  [0.7, 0.28],
  [0.24, 0.46],
  [0.72, 0.48],
  [0.26, 0.66],
  [0.68, 0.68],
];

const CURSOR_STYLES = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  z-index: 2147483647;
  pointer-events: none;
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Thai", Roboto, sans-serif;
}
.layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  opacity: 0;
  transition: opacity 160ms ease-out;
}
.layer.visible {
  opacity: 1;
}
.reticle {
  position: fixed;
  top: 0;
  left: 0;
  box-sizing: border-box;
  border: 1.5px solid #1e3a8a;
  border-radius: 8px;
  background: rgba(30, 58, 138, 0.08);
  box-shadow: 0 4px 14px -4px rgba(15, 36, 84, 0.32);
  opacity: 0;
  transition:
    transform 220ms cubic-bezier(0.16, 1, 0.3, 1),
    width 220ms cubic-bezier(0.16, 1, 0.3, 1),
    height 220ms cubic-bezier(0.16, 1, 0.3, 1),
    opacity 150ms ease-out;
}
.reticle.active {
  opacity: 1;
}
.pointer {
  position: fixed;
  top: 0;
  left: 0;
  display: inline-flex;
  align-items: flex-start;
  gap: 4px;
  will-change: transform;
  transition: transform 220ms cubic-bezier(0.16, 1, 0.3, 1);
}
.pointer.scanning {
  transition: transform 580ms cubic-bezier(0.22, 1, 0.36, 1);
}
.arrow {
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  filter: drop-shadow(0 3px 6px rgba(15, 36, 84, 0.36));
  transition: transform 110ms ease-out;
}
.pointer.clicking .arrow {
  transform: scale(0.86);
}
.tag {
  margin-top: 12px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  background: #0f2454;
  color: #f8fafc;
  border: 1px solid rgba(191, 219, 254, 0.24);
  box-shadow: 0 8px 20px -4px rgba(15, 36, 84, 0.4);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #60a5fa;
  flex-shrink: 0;
}
.pointer.scanning .dot {
  animation: cgh-pulse 1.1s ease-in-out infinite;
}
@keyframes cgh-pulse {
  0%, 100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.4;
    transform: scale(0.75);
  }
}
.ripple {
  position: fixed;
  top: 0;
  left: 0;
  width: 24px;
  height: 24px;
  margin-left: -12px;
  margin-top: -12px;
  border-radius: 50%;
  border: 2px solid #1e3a8a;
  opacity: 0;
  pointer-events: none;
}
.ripple.pulse {
  animation: cgh-ripple 280ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
}
@keyframes cgh-ripple {
  0% {
    opacity: 0.72;
    transform: translate3d(var(--rx), var(--ry), 0) scale(0.45);
  }
  100% {
    opacity: 0;
    transform: translate3d(var(--rx), var(--ry), 0) scale(1.85);
  }
}
@media (prefers-reduced-motion: reduce) {
  .pointer,
  .pointer.scanning,
  .reticle {
    transition: opacity 120ms ease-out;
  }
  .pointer.scanning .dot,
  .ripple.pulse {
    animation: none;
  }
  .ripple.pulse {
    opacity: 0;
  }
}
`;

export interface ScanOptions {
  stepMs?: number;
  getFileCards?: () => HTMLElement[];
  onClickCard?: (card: HTMLElement) => void;
}

export interface AgentCursorController {
  moveTo(
    el: Element | null | undefined,
    label: string,
    options?: { click?: boolean; settleMs?: number },
  ): Promise<void>;
  startScanning(label?: string, options?: ScanOptions): void;
  stopScanning(): void;
  hide(): void;
  destroy(): void;
}

function prefersReducedMotion(doc: Document): boolean {
  try {
    return Boolean(doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function waitMs(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export function createAgentCursor(doc: Document): AgentCursorController {
  let host: HTMLDivElement | null = null;
  let layer: HTMLDivElement | null = null;
  let reticle: HTMLDivElement | null = null;
  let pointer: HTMLDivElement | null = null;
  let tagText: HTMLSpanElement | null = null;
  let ripple: HTMLDivElement | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  let scanTimer: ReturnType<typeof setInterval> | null = null;
  let scanIndex = 0;
  let hasMoved = false;

  const stopScanLoop = () => {
    if (scanTimer !== null) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    pointer?.classList.remove('scanning');
  };

  const clearTimers = () => {
    stopScanLoop();
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
    if (clickTimer !== null) {
      clearTimeout(clickTimer);
      clickTimer = null;
    }
  };

  const getScanBounds = (): { left: number; top: number; width: number; height: number } | null => {
    const preview = doc.querySelector(
      'iframe[src*="drive.google.com"], iframe[src*="docs.google.com"], main',
    );
    if (preview && typeof preview.getBoundingClientRect === 'function') {
      const rect = preview.getBoundingClientRect();
      if (rect.width >= 80 && rect.height >= 80) {
        return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
      }
    }
    const win = doc.defaultView;
    if (win && win.innerWidth >= 320 && win.innerHeight >= 240) {
      return {
        left: Math.round(win.innerWidth * 0.12),
        top: Math.round(win.innerHeight * 0.16),
        width: Math.round(win.innerWidth * 0.56),
        height: Math.round(win.innerHeight * 0.68),
      };
    }
    return null;
  };

  const ensureMounted = (): boolean => {
    if (host && host.isConnected) return true;
    const mountParent = doc.documentElement ?? doc.body;
    if (!mountParent) return false;

    const existing = doc.getElementById(HOST_ID);
    existing?.remove();

    host = doc.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('aria-hidden', 'true');
    host.style.pointerEvents = 'none';

    const shadow = typeof host.attachShadow === 'function' ? host.attachShadow({ mode: 'open' }) : host;

    const style = doc.createElement('style');
    style.textContent = CURSOR_STYLES;
    shadow.appendChild(style);

    layer = doc.createElement('div');
    layer.className = 'layer';

    reticle = doc.createElement('div');
    reticle.className = 'reticle';

    ripple = doc.createElement('div');
    ripple.className = 'ripple';

    pointer = doc.createElement('div');
    pointer.className = 'pointer';
    pointer.innerHTML =
      '<svg class="arrow" viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
      '<path d="M4.5 3.5L19.5 11.2L12.6 13.4L9.8 20.5L4.5 3.5Z" fill="#1e3a8a" stroke="#ffffff" stroke-width="1.75" stroke-linejoin="round"/>' +
      '</svg>' +
      '<span class="tag"><span class="dot"></span><span class="label"></span></span>';

    tagText = pointer.querySelector('.label');
    layer.appendChild(reticle);
    layer.appendChild(ripple);
    layer.appendChild(pointer);
    shadow.appendChild(layer);
    mountParent.appendChild(host);
    return true;
  };

  const scheduleAutoHide = () => {
    if (hideTimer !== null) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      hideTimer = null;
      layer?.classList.remove('visible');
      reticle?.classList.remove('active');
    }, AUTO_HIDE_MS);
  };

  return {
    async moveTo(el, label, options = {}) {
      stopScanLoop();
      if (!el || typeof el.getBoundingClientRect !== 'function') return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return;
      if (!ensureMounted() || !layer || !reticle || !pointer || !tagText || !ripple) return;

      const x = Math.round(rect.left + Math.min(rect.width * 0.5, 48));
      const y = Math.round(rect.top + rect.height * 0.5);

      if (!hasMoved) {
        hasMoved = true;
        pointer.style.transform = `translate3d(${Math.max(12, x - 36)}px, ${Math.max(12, y - 24)}px, 0)`;
      }

      tagText.textContent = label;
      layer.classList.add('visible');

      const pad = 3;
      reticle.style.width = `${Math.round(rect.width + pad * 2)}px`;
      reticle.style.height = `${Math.round(rect.height + pad * 2)}px`;
      reticle.style.transform = `translate3d(${Math.round(rect.left - pad)}px, ${Math.round(rect.top - pad)}px, 0)`;
      reticle.classList.add('active');

      pointer.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      scheduleAutoHide();

      const reduced = prefersReducedMotion(doc);
      const glideWait = options.settleMs ?? (reduced ? 30 : GLIDE_MS);
      await waitMs(glideWait);

      if (options.click && pointer && ripple) {
        pointer.classList.add('clicking');
        ripple.style.setProperty('--rx', `${x}px`);
        ripple.style.setProperty('--ry', `${y}px`);
        ripple.classList.remove('pulse');
        void ripple.offsetWidth;
        ripple.classList.add('pulse');
        if (clickTimer !== null) clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          clickTimer = null;
          pointer?.classList.remove('clicking');
        }, CLICK_WAIT_MS);
        await waitMs(reduced ? 20 : CLICK_WAIT_MS);
      }
    },

    startScanning(label = 'กำลังตรวจงาน...', options: ScanOptions = {}) {
      const bounds = getScanBounds();
      if (!bounds || !ensureMounted() || !layer || !reticle || !pointer || !tagText) return;

      clearTimers();
      tagText.textContent = label;
      reticle.classList.remove('active');
      layer.classList.add('visible');
      pointer.classList.add('scanning');

      const stepMs = options.stepMs ?? SCAN_STEP_MS;
      let tickCount = 0;
      let cardCursor = 0;

      const pulseAt = (x: number, y: number) => {
        if (!pointer || !ripple) return;
        pointer.classList.add('clicking');
        ripple.style.setProperty('--rx', `${x}px`);
        ripple.style.setProperty('--ry', `${y}px`);
        ripple.classList.remove('pulse');
        void ripple.offsetWidth;
        ripple.classList.add('pulse');
        if (clickTimer !== null) clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          clickTimer = null;
          pointer?.classList.remove('clicking');
        }, CLICK_WAIT_MS);
      };

      const stepToWaypoint = () => {
        if (doc.defaultView && doc.hidden) return;
        tickCount += 1;

        // Every 4th tick, glide over to click the next student file card so all chunks stay visible while grading.
        const cards = options.getFileCards?.() ?? [];
        if (tickCount > 1 && tickCount % 4 === 0 && cards.length >= 2) {
          const card = cards[cardCursor % cards.length];
          cardCursor += 1;
          const rect = card.getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) {
            const cx = Math.round(rect.left + Math.min(rect.width * 0.5, 48));
            const cy = Math.round(rect.top + rect.height * 0.5);
            hasMoved = true;
            reticle?.classList.add('active');
            reticle?.style.setProperty('width', `${Math.round(rect.width + 6)}px`);
            reticle?.style.setProperty('height', `${Math.round(rect.height + 6)}px`);
            reticle?.style.setProperty(
              'transform',
              `translate3d(${Math.round(rect.left - 3)}px, ${Math.round(rect.top - 3)}px, 0)`,
            );
            pointer?.style.setProperty('transform', `translate3d(${cx}px, ${cy}px, 0)`);
            pulseAt(cx, cy);
            options.onClickCard ? options.onClickCard(card) : card.click();
            return;
          }
        }

        reticle?.classList.remove('active');
        const liveBounds = getScanBounds() ?? bounds;
        const [fx, fy] = SCAN_WAYPOINTS[scanIndex % SCAN_WAYPOINTS.length];
        scanIndex += 1;
        const x = Math.round(liveBounds.left + liveBounds.width * fx);
        const y = Math.round(liveBounds.top + liveBounds.height * fy);
        hasMoved = true;
        pointer?.style.setProperty('transform', `translate3d(${x}px, ${y}px, 0)`);
      };

      stepToWaypoint();
      if (prefersReducedMotion(doc)) return;

      scanTimer = setInterval(stepToWaypoint, stepMs);
    },

    stopScanning() {
      if (scanTimer === null && !pointer?.classList.contains('scanning')) return;
      stopScanLoop();
      scheduleAutoHide();
    },

    hide() {
      clearTimers();
      layer?.classList.remove('visible');
      reticle?.classList.remove('active');
    },

    destroy() {
      clearTimers();
      host?.remove();
      host = null;
      layer = null;
      reticle = null;
      pointer = null;
      tagText = null;
      ripple = null;
      hasMoved = false;
    },
  };
}

const cursorByDoc = new WeakMap<Document, AgentCursorController>();

export function getAgentCursor(doc: Document): AgentCursorController {
  let controller = cursorByDoc.get(doc);
  if (!controller) {
    controller = createAgentCursor(doc);
    cursorByDoc.set(doc, controller);
  }
  return controller;
}
