// A readout of raw wheel and Safari gesture events, for tuning trackpad and
// mouse input on a real device nobody can drive from a test. The page loads it
// only with ?debug=input in the address. Each row: the event, its deltas as the
// browser reported them, the ctrl key, Safari's gesture scale, and how much the
// camera zoom changed in answer (1.000 = no zoom).

interface Row {
  t: number;
  text: string;
}

const MAX_ROWS = 18;

export function startInputLog(zoom: () => number): () => void {
  const box = document.createElement('pre');
  box.setAttribute('aria-hidden', 'true');
  Object.assign(box.style, {
    position: 'fixed',
    right: '8px',
    top: '8px',
    zIndex: '50',
    margin: '0',
    padding: '8px 10px',
    maxWidth: '46em',
    font: '11px/1.35 ui-monospace, Menlo, monospace',
    color: '#e8e2d4',
    background: 'rgba(8, 10, 16, 0.85)',
    border: '1px solid rgba(255, 255, 255, 0.15)',
    borderRadius: '6px',
    pointerEvents: 'none',
    whiteSpace: 'pre',
  });
  document.body.appendChild(box);
  const rows: Row[] = [];
  const t0 = performance.now();
  const fmt = (v: unknown): string => (typeof v === 'number' && Number.isFinite(v) ? (Math.round(v * 1000) / 1000).toString() : '-');
  const render = (): void => {
    box.textContent = [`input log (?debug=input)  ${navigator.userAgent.match(/(Firefox|Edg|Chrome|Safari)\/[\d.]+/)?.[0] ?? ''}`, 'ms     event         mode  dX      dY      wdY    ctrl scale  zoom x', ...rows.map((r) => r.text)].join('\n');
  };
  const push = (text: string): void => {
    rows.push({ t: performance.now(), text });
    while (rows.length > MAX_ROWS) rows.shift();
    render();
  };
  // Capture, so the row is read before the camera's own listener runs; the
  // zoom change is read after the event has been handled.
  const onWheel = (e: WheelEvent): void => {
    const before = zoom();
    const legacy = e as WheelEvent & { wheelDeltaY?: number };
    const ms = Math.round(e.timeStamp - t0);
    queueMicrotask(() => {
      push(
        `${String(ms).padEnd(6)} wheel         ${String(e.deltaMode).padEnd(5)} ${fmt(e.deltaX).padEnd(7)} ${fmt(e.deltaY).padEnd(7)} ${fmt(legacy.wheelDeltaY).padEnd(6)} ${(e.ctrlKey ? 'yes' : '-').padEnd(4)} -      ${(zoom() / before).toFixed(4)}`,
      );
    });
  };
  const onGesture = (e: Event): void => {
    const before = zoom();
    const g = e as Event & { scale?: number };
    const ms = Math.round(e.timeStamp - t0);
    queueMicrotask(() => {
      push(`${String(ms).padEnd(6)} ${e.type.padEnd(13)} -     -       -       -      -    ${fmt(g.scale).padEnd(6)} ${(zoom() / before).toFixed(4)}`);
    });
  };
  window.addEventListener('wheel', onWheel, { capture: true, passive: true });
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) window.addEventListener(type, onGesture, { capture: true, passive: true });
  render();
  return () => {
    window.removeEventListener('wheel', onWheel, { capture: true });
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) window.removeEventListener(type, onGesture, { capture: true });
    box.remove();
  };
}
