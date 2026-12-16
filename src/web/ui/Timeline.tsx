// The timeline: the sections track as labelled bands, beat ticks, a playhead
// moved every animation frame, hover read-out, and click or drag to scrub.
// Seeks while dragging are throttled to one per animation frame.

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { TimingMark } from '../../core/timing.ts';
import { msOf, sectionIndexAt } from '../../core/timing.ts';
import type { PlayerState } from '../types.ts';
import { clockTenths, spokenTime } from './format.ts';
import { useLiveTime } from './hooks.ts';
import { bandColours } from './bands.ts';

interface BandsProps {
  sections: TimingMark[];
  durationMs: number;
  current: number;
}

const Bands = memo(function Bands({ sections, durationMs, current }: BandsProps) {
  const colours = useMemo(() => bandColours(sections), [sections]);
  if (durationMs <= 0) return null;
  return (
    <div className="tl-bands" aria-hidden="true">
      {sections.map((m, i) => {
        const left = (Math.max(0, m.startMs) / durationMs) * 100;
        const width = ((Math.min(durationMs, m.endMs) - Math.max(0, m.startMs)) / durationMs) * 100;
        if (width <= 0) return null;
        return (
          <div
            key={i}
            className={i === current ? 'tl-band is-current' : 'tl-band'}
            style={{ left: `${left}%`, width: `${width}%`, ['--band' as string]: colours[i] }}
          >
            <span className="tl-band-label">{m.label}</span>
          </div>
        );
      })}
    </div>
  );
});

// Beat ticks on a canvas: thousands of marks would be thousands of nodes.
function BeatTicks({ beats, durationMs, width }: { beats: TimingMark[]; durationMs: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || width <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const h = c.clientHeight;
    c.width = Math.round(width * dpr);
    c.height = Math.round(h * dpr);
    const g = c.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, c.width, c.height);
    if (durationMs <= 0 || beats.length === 0) return;
    g.fillStyle = 'rgba(244, 236, 220, 0.34)';
    const minGap = 3 * dpr; // closer ticks merge into a smear; skip them
    let last = -Infinity;
    for (const b of beats) {
      const x = Math.round((b.startMs / durationMs) * c.width);
      if (x - last < minGap) continue;
      g.fillRect(x, 0, Math.max(1, Math.round(dpr)), c.height);
      last = x;
    }
  }, [beats, durationMs, width]);
  return <canvas ref={ref} className="tl-beats" aria-hidden="true" />;
}

export interface TimelineProps {
  state: PlayerState;
  sections: TimingMark[];
  beats: TimingMark[];
  onSeek(seconds: number): void;
  onScrubbing(active: boolean): void;
}

interface Hover {
  x: number;
  t: number;
}

export function Timeline({ state, sections, beats, onSeek, onScrubbing }: TimelineProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const futureRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<Hover | null>(null);
  const [scrubT, setScrubT] = useState<number | null>(null);
  const scrub = useRef<{ t: number; raf: number; sent: number } | null>(null);
  const duration = state.duration;
  const durationMs = duration * 1000;

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Playhead and the dimmed future, every animation frame.
  const widthRef = useRef(width);
  widthRef.current = width;
  useLiveTime(state, (t) => {
    const s = scrub.current;
    const shown = s ? s.t : t;
    const w = widthRef.current;
    const x = duration > 0 ? Math.max(0, Math.min(1, shown / duration)) * w : 0;
    if (headRef.current) headRef.current.style.transform = `translateX(${x}px)`;
    if (futureRef.current) futureRef.current.style.left = `${x}px`;
  });

  const timeAt = useCallback(
    (clientX: number): number => {
      const el = trackRef.current;
      if (!el || duration <= 0) return 0;
      const r = el.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
      return f * duration;
    },
    [duration],
  );

  const flush = useCallback((): void => {
    const s = scrub.current;
    if (!s) return;
    s.raf = 0;
    if (s.t !== s.sent) {
      s.sent = s.t;
      onSeek(s.t);
    }
  }, [onSeek]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || duration <= 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus({ preventScroll: true });
    const t = timeAt(e.clientX);
    scrub.current = { t, raf: 0, sent: Number.NaN };
    setScrubT(t);
    onScrubbing(true);
    flush();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const r = trackRef.current?.getBoundingClientRect();
    const t = timeAt(e.clientX);
    if (r) setHover({ x: Math.max(0, Math.min(r.width, e.clientX - r.left)), t });
    const s = scrub.current;
    if (!s) return;
    s.t = t;
    setScrubT(t);
    if (!s.raf) s.raf = requestAnimationFrame(flush);
  };

  const endScrub = (): void => {
    const s = scrub.current;
    if (!s) return;
    if (s.raf) cancelAnimationFrame(s.raf);
    s.raf = 0;
    flush();
    scrub.current = null;
    setScrubT(null);
    onScrubbing(false);
  };

  useEffect(
    () => () => {
      if (scrub.current?.raf) cancelAnimationFrame(scrub.current.raf);
    },
    [],
  );

  const shownT = scrubT ?? state.time;
  const current = sectionIndexAt(sections, msOf(shownT));
  const currentLabel = current >= 0 ? sections[current].label : '';
  const hoverIdx = hover ? sectionIndexAt(sections, msOf(hover.t)) : -1;
  const readout = scrubT !== null ? { x: duration > 0 ? (scrubT / duration) * width : 0, t: scrubT } : hover;
  const readoutIdx = scrubT !== null ? current : hoverIdx;

  return (
    <div className="timeline" data-tour="timeline">
      <div
        ref={trackRef}
        className={scrubT !== null ? 'tl-track is-scrubbing' : 'tl-track'}
        role="slider"
        tabIndex={0}
        aria-label="Position in the song"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(shownT)}
        aria-valuetext={`${spokenTime(shownT)} of ${spokenTime(duration)}${currentLabel ? `, ${currentLabel}` : ''}`}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onLostPointerCapture={endScrub}
        onPointerLeave={() => setHover(null)}
      >
        {sections.length > 0 ? <Bands sections={sections} durationMs={durationMs} current={current} /> : <div className="tl-empty" aria-hidden="true" />}
        <BeatTicks beats={beats} durationMs={durationMs} width={width} />
        <div ref={futureRef} className="tl-future" aria-hidden="true" />
        <div ref={headRef} className="tl-head" aria-hidden="true" />
        {readout && (
          <div className="tl-readout" style={{ left: `${Math.max(48, Math.min(width - 48, readout.x))}px` }} aria-hidden="true">
            <span className="tl-readout-time">{clockTenths(readout.t)}</span>
            {readoutIdx >= 0 && sections[readoutIdx].label && <span className="tl-readout-label">{sections[readoutIdx].label}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
