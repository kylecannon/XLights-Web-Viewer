// The controls over the canvas: transport, record, timeline, camera menu, look
// toggle, and the models, scene and status drawers.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import type { TimingMark } from '../../core/timing.ts';
import { msOf, sectionIndexAt } from '../../core/timing.ts';
import type { Look, ModelInfo, PlayerState } from '../types.ts';
import { DEFAULT_SCENE, SCENE_CONTROLS, sameScene } from '../scene.ts';
import type { SceneSettings } from '../scene.ts';
import { clock } from './format.ts';
import { Timeline } from './Timeline.tsx';

export type Panel = 'none' | 'camera' | 'models' | 'scene' | 'status' | 'sequences';
export const FREE_CAMERA = 'Free';

// ------------------------------------------------------------------ icons

function Icon({ d }: { d: string }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} fill="currentColor" />
    </svg>
  );
}

const PLAY = 'M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z';
const PAUSE = 'M6 4h4v16H6zM14 4h4v16h-4z';
const PREV = 'M5 4h2.5v16H5zM20 5.2v13.6a.8.8 0 0 1-1.25.66L9 12.66a.8.8 0 0 1 0-1.32l9.75-6.8A.8.8 0 0 1 20 5.2z';
const NEXT = 'M16.5 4H19v16h-2.5zM4 5.2v13.6a.8.8 0 0 0 1.25.66L15 12.66a.8.8 0 0 0 0-1.32L5.25 4.54A.8.8 0 0 0 4 5.2z';

// ------------------------------------------------------------------ record

// The Record button and, while recording, a red dot with the time recorded.
// The dot pulses while recording and holds still while paused with playback.
function RecordControl({ state, onRecord }: { state: PlayerState; onRecord(): void }) {
  const r = state.recording;
  const blocked = r.unavailable ?? (state.status === 'loading' && !r.active ? 'Wait for the sequence to open.' : undefined);
  return (
    <div className="record">
      {/* aria-disabled, not disabled: the title saying why stays readable on hover. */}
      <button
        type="button"
        className={r.active ? 'btn record-btn is-recording' : 'btn record-btn'}
        aria-disabled={blocked !== undefined}
        aria-label={r.active ? 'Stop recording' : 'Record'}
        title={blocked ?? (r.active ? 'Stop recording and save the video (R)' : 'Record the view and the song to a video file (R)')}
        onClick={() => {
          if (blocked === undefined) onRecord();
        }}
      >
        <span className="record-mark" aria-hidden="true" />
        <span className="record-text">{r.active ? 'Stop' : 'Record'}</span>
      </button>
      {r.active && <RecordStatus state={state} />}
    </div>
  );
}

// The red dot and the time recorded, in the bar or, while the bar is hidden,
// floating on its own (extra) so a recording never looks idle. The video is
// taken from the canvas copy, so neither shows in the file.
function RecordStatus({ state, extra }: { state: PlayerState; extra?: string }) {
  const r = state.recording;
  return (
    <p className={`record-status${r.paused ? ' is-paused' : ''}${extra ? ` ${extra}` : ''}`} aria-label={`${r.paused ? 'Recording paused' : 'Recording'}, ${clock(r.elapsed)}`}>
      <span className="record-dot" aria-hidden="true" />
      <span className="record-time">{clock(r.elapsed)}</span>
    </p>
  );
}

// ------------------------------------------------------------------ camera menu

interface CameraMenuProps {
  cameras: string[];
  current: string; // the saved camera last chosen
  free: boolean; // the view has moved off it
  open: boolean;
  onOpen(open: boolean): void;
  onChoose(name: string | null): void; // null: Free
}

function CameraMenu({ cameras, current, free, open, onOpen, onChoose }: CameraMenuProps) {
  // The Free item is the last one, told apart by position: a saved camera may
  // itself be called "Free".
  const items = useMemo(() => [...cameras, FREE_CAMERA], [cameras]);
  const checked = free ? cameras.length : cameras.indexOf(current);
  const shown = free ? FREE_CAMERA : current;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [focusAt, setFocusAt] = useState(0);

  useEffect(() => {
    if (!open) return;
    setFocusAt(Math.max(0, checked));
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node;
      if (!menuRef.current?.contains(t) && !buttonRef.current?.contains(t)) onOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
    // Runs when the menu opens; the highlight starts on the current camera.
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const el = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[focusAt];
    el?.focus();
  }, [open, focusAt]);

  const close = (): void => {
    onOpen(false);
    buttonRef.current?.focus();
  };

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    let next = focusAt;
    if (e.key === 'ArrowDown') next = (focusAt + 1) % items.length;
    else if (e.key === 'ArrowUp') next = (focusAt - 1 + items.length) % items.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = items.length - 1;
    else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    } else if (e.key === 'Tab') {
      onOpen(false);
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
    setFocusAt(next);
  };

  return (
    <div className="menu-wrap">
      <button
        ref={buttonRef}
        type="button"
        className={open ? 'btn chip is-open' : 'btn chip'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Camera: ${shown}`}
        title="Camera (C cycles)"
        onClick={() => onOpen(!open)}
      >
        <span className="chip-key">Camera</span>
        <span className="chip-value">{shown}</span>
      </button>
      {open && (
        <div ref={menuRef} className="menu" role="menu" aria-label="Camera" onKeyDown={onKeyDown}>
          {items.map((name, i) => {
            const isFree = i === cameras.length;
            return (
              <button
                key={`${i}:${name}`}
                type="button"
                role="menuitemradio"
                aria-checked={i === checked}
                tabIndex={i === focusAt ? 0 : -1}
                className={isFree ? 'menu-item is-free' : 'menu-item'}
                onClick={() => {
                  onChoose(isFree ? null : name);
                  close();
                }}
              >
                {isFree ? 'Free (drag to move)' : name}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ look toggle

function LookToggle({ look, onLook }: { look: Look; onLook(l: Look): void }) {
  const options: { value: Look; text: string }[] = [
    { value: 'cinematic', text: 'Cinematic' },
    { value: 'faithful', text: 'xLights' },
  ];
  return (
    <div className="seg" role="group" aria-label="Look (L toggles)">
      {options.map((o) => (
        <button key={o.value} type="button" className="seg-btn" aria-pressed={look === o.value} onClick={() => onLook(o.value)}>
          {o.text}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ drawers

function Drawer({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <aside
      ref={ref}
      className="drawer"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header className="drawer-head">
        <h2 className="drawer-title">{title}</h2>
        <button type="button" className="btn btn-quiet" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`}>
          Close
        </button>
      </header>
      <div className="drawer-body">{children}</div>
    </aside>
  );
}

function ModelsDrawer({ models, selected, onPick, onClose }: { models: ModelInfo[]; selected?: string; onPick(name: string): void; onClose(): void }) {
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return models.filter((m) => words.every((w) => `${m.name} ${m.displayAs}`.toLowerCase().includes(w)));
  }, [models, q]);
  return (
    <Drawer title="Models" onClose={onClose}>
      <input
        className="drawer-search"
        type="search"
        placeholder="Filter models"
        aria-label="Filter models"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && q !== '') {
            e.preventDefault();
            e.stopPropagation();
            setQ('');
          }
        }}
      />
      <p className="drawer-note">Pick a model to fly to it. F flies to the picked model again, Esc goes back to the camera.</p>
      <ul className="models">
        {shown.map((m) => (
          <li key={m.name}>
            <button
              type="button"
              className={m.name === selected ? 'model is-selected' : 'model'}
              aria-current={m.name === selected ? 'true' : undefined}
              onClick={() => onPick(m.name)}
            >
              <span className="model-name">{m.name}</span>
              <span className="model-meta">
                {m.displayAs}, {m.nodeCount} {m.nodeCount === 1 ? 'node' : 'nodes'}
              </span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="drawer-empty">{models.length === 0 ? 'No models are drawn.' : 'No model matches.'}</li>}
      </ul>
    </Drawer>
  );
}

function SceneDrawer({
  scene,
  look,
  onScene,
  onLook,
  onClose,
}: {
  scene: SceneSettings;
  look: Look;
  onScene(changes: Partial<SceneSettings>): void;
  onLook(look: Look): void;
  onClose(): void;
}) {
  const isDefault = sameScene(scene, DEFAULT_SCENE);
  const firstSlider = useRef<HTMLInputElement>(null);
  // Switch to Cinematic leaves the page once pressed: keep keyboard focus in
  // the drawer, on the first slider.
  const switchToCinematic = (): void => {
    onLook('cinematic');
    requestAnimationFrame(() => firstSlider.current?.focus({ preventScroll: true }));
  };
  return (
    <Drawer title="Scene" onClose={onClose}>
      {look === 'cinematic' ? (
        <p className="drawer-note">These settings change the Cinematic look and are kept for every sequence.</p>
      ) : (
        <div className="scene-note">
          <p className="drawer-note">These settings change the Cinematic look. The xLights look draws exactly what xLights does and has none.</p>
          <button type="button" className="btn" onClick={switchToCinematic}>
            Switch to Cinematic
          </button>
        </div>
      )}
      <ul className="scene-list">
        {SCENE_CONTROLS.map((c, i) => {
          const id = `scene-${c.key}`;
          const v = scene[c.key];
          return (
            <li key={c.key} className="scene-row">
              <div className="scene-head">
                <label className="scene-label" htmlFor={id}>
                  {c.label}
                </label>
                <output className="scene-value" htmlFor={id}>
                  {c.format(v)}
                </output>
              </div>
              <input
                ref={i === 0 ? firstSlider : undefined}
                id={id}
                className="scene-range"
                type="range"
                min={c.min}
                max={c.max}
                step={c.step}
                value={v}
                aria-valuetext={c.format(v)}
                aria-describedby={`${id}-hint`}
                onChange={(e) => onScene({ [c.key]: Number(e.currentTarget.value) })}
                onDoubleClick={() => onScene({ [c.key]: DEFAULT_SCENE[c.key] })}
              />
              <p className="scene-hint" id={`${id}-hint`}>
                {c.hint}
              </p>
            </li>
          );
        })}
      </ul>
      <div className="scene-actions">
        {/* aria-disabled, not disabled: a disabled button drops keyboard focus
            the moment pressing it brings the defaults back. */}
        <button
          type="button"
          className="btn"
          aria-disabled={isDefault}
          onClick={() => {
            if (!isDefault) onScene(DEFAULT_SCENE);
          }}
        >
          Reset to defaults
        </button>
        <p className="drawer-note">Double-click a slider to reset just that one.</p>
      </div>
    </Drawer>
  );
}

function StatusList({ title, items, empty }: { title: string; items: { text: string; reason?: string }[]; empty?: string }) {
  if (items.length === 0 && empty === undefined) return null;
  return (
    <section className="status-group">
      <h3 className="status-title">
        {title} <span className="status-count">{items.length}</span>
      </h3>
      {items.length === 0 ? (
        <p className="drawer-empty">{empty}</p>
      ) : (
        <ul className="status-list">
          {items.map((it, i) => (
            <li key={i}>
              <span className="status-name">{it.text}</span>
              {it.reason && <span className="status-reason">{it.reason}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function StatusDrawer({ state, onClose }: { state: PlayerState; onClose(): void }) {
  const r = state.report;
  const notStored = r ? [...r.notStored, ...r.partlyStored].map((m) => ({ text: m.name, reason: m.reason })) : state.notStored.map((n) => ({ text: n }));
  return (
    <Drawer title="Status" onClose={onClose}>
      {r && (
        <section className="status-group">
          <h3 className="status-title">Sequence</h3>
          <ul className="status-list">
            {r.summary.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </section>
      )}
      <StatusList title="Skipped models" items={state.skipped.map((m) => ({ text: m.name, reason: m.reason }))} empty="None: every model is drawn." />
      <StatusList title="Not stored in this sequence, drawn dark" items={notStored} empty="None." />
      {r && <StatusList title="Inactive models, not drawn" items={r.inactive.map((n) => ({ text: n }))} />}
      {r && <StatusList title="Notes" items={r.notes.map((n) => ({ text: n }))} />}
    </Drawer>
  );
}

// ------------------------------------------------------------------ chrome

export interface PlayerChromeProps {
  state: PlayerState;
  sections: TimingMark[];
  beats: TimingMark[];
  models: ModelInfo[];
  freeCamera: boolean; // the view has moved off s.cameraName
  panel: Panel;
  hidden: boolean;
  hasCatalogue: boolean;
  onPanel(p: Panel): void;
  onToggle(): void;
  onRecord(): void; // starts or stops recording
  onSeek(seconds: number): void;
  onPrevSection(): void;
  onNextSection(): void;
  onScrubbing(active: boolean): void;
  onCamera(name: string | null): void; // null: Free
  onLook(look: Look): void;
  onScene(changes: Partial<SceneSettings>): void;
  onPickModel(name: string): void;
  onHover(inside: boolean): void;
}

export function PlayerChrome(p: PlayerChromeProps) {
  const s = p.state;
  const idx = sectionIndexAt(p.sections, msOf(s.time));
  const sectionLabel = idx >= 0 ? p.sections[idx].label : '';
  const hasSections = p.sections.length > 0;
  const toggle = (panel: Panel): void => p.onPanel(p.panel === panel ? 'none' : panel);
  const skippedCount = s.skipped.length + s.notStored.length;

  return (
    <>
      <header className={p.hidden ? 'title-bar is-hidden' : 'title-bar'}>
        <h1 className="show-title">{s.label}</h1>
        {sectionLabel && (
          <p className="show-section" aria-live="polite">
            {sectionLabel}
          </p>
        )}
      </header>

      <div
        className={p.hidden ? 'bar is-hidden' : 'bar'}
        role="region"
        aria-label="Player controls"
        onPointerEnter={() => p.onHover(true)}
        onPointerLeave={() => p.onHover(false)}
      >
        <div className="bar-row">
          <div className="transport">
            <button
              type="button"
              className="btn icon-btn"
              onClick={p.onPrevSection}
              aria-label={hasSections ? 'Previous section' : 'Back to the start'}
              title={hasSections ? 'Previous section (Shift+Left)' : 'Back to the start (Home)'}
            >
              <Icon d={PREV} />
            </button>
            <button
              type="button"
              className="btn icon-btn play-btn"
              onClick={p.onToggle}
              aria-label={s.playing ? 'Pause' : 'Play'}
              title={s.playing ? 'Pause (Space)' : 'Play (Space)'}
            >
              <Icon d={s.playing ? PAUSE : PLAY} />
            </button>
            <button
              type="button"
              className="btn icon-btn"
              onClick={p.onNextSection}
              disabled={!hasSections}
              aria-label="Next section"
              title="Next section (Shift+Right)"
            >
              <Icon d={NEXT} />
            </button>
            <p className="clock" aria-label={`${clock(s.time)} of ${clock(s.duration)}`}>
              <span className="clock-now">{clock(s.time)}</span>
              <span className="clock-sep" aria-hidden="true">
                /
              </span>
              <span className="clock-total">{clock(s.duration)}</span>
            </p>
            <RecordControl state={s} onRecord={p.onRecord} />
          </div>

          <div className="view-controls">
            <LookToggle look={s.look} onLook={p.onLook} />
            <CameraMenu cameras={s.cameras} current={s.cameraName} free={p.freeCamera} open={p.panel === 'camera'} onOpen={(o) => p.onPanel(o ? 'camera' : 'none')} onChoose={p.onCamera} />
            <button type="button" className="btn chip" aria-expanded={p.panel === 'models'} onClick={() => toggle('models')}>
              Models <span className="chip-count">{p.models.length}</span>
            </button>
            <button type="button" className="btn chip" aria-expanded={p.panel === 'scene'} onClick={() => toggle('scene')}>
              Scene
            </button>
            <button
              type="button"
              className={skippedCount > 0 ? 'btn chip has-notice' : 'btn chip'}
              aria-expanded={p.panel === 'status'}
              aria-label={skippedCount > 0 ? `Status, ${skippedCount} models not shown or dark` : 'Status'}
              onClick={() => toggle('status')}
            >
              Status {skippedCount > 0 && <span className="chip-count">{skippedCount}</span>}
            </button>
            {p.hasCatalogue && (
              <button type="button" className="btn chip" aria-expanded={p.panel === 'sequences'} onClick={() => toggle('sequences')}>
                Sequences
              </button>
            )}
          </div>
        </div>
        <Timeline state={s} sections={p.sections} beats={p.beats} onSeek={p.onSeek} onScrubbing={p.onScrubbing} />
      </div>

      {/* The bar hides while playing; the recording indicator stays. Stop comes back with the bar on any pointer move, and R works throughout. */}
      {p.hidden && s.recording.active && <RecordStatus state={s} extra="record-float" />}

      {p.panel === 'models' && <ModelsDrawer models={p.models} selected={s.selectedModel} onPick={p.onPickModel} onClose={() => p.onPanel('none')} />}
      {p.panel === 'scene' && <SceneDrawer scene={s.scene} look={s.look} onScene={p.onScene} onLook={p.onLook} onClose={() => p.onPanel('none')} />}
      {p.panel === 'status' && <StatusDrawer state={s} onClose={() => p.onPanel('none')} />}
    </>
  );
}
