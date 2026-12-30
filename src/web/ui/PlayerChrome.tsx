// The controls over the canvas: transport, record, timeline, volume, speed
// menu, camera menu, look toggle, the selected model's bar, and the models,
// scene and status drawers. The scene drawer also holds the gesture speeds
// (Controls).

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ComponentType, KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from 'react';
import type { TimingMark } from '../../core/timing.ts';
import { msOf, sectionIndexAt } from '../../core/timing.ts';
import type { AimingState, Arriving, FloodCount, Look, ModelInfo, PlayerState } from '../types.ts';
import { arrivingLine, arrivingNote, recordWait } from '../arriving.ts';
import type { ArrivingLine } from '../arriving.ts';
import type { Lamp } from '../prop-settings.ts';
import { aimingText, LAMP_OPTIONS, lampNote, lampOf, lampRow, NO_FLOODS } from './lamps.ts';
import type { PropSettingsView } from './lamps.ts';
import { DEFAULT_SCENE, SCENE_CONTROLS, SCENE_SWITCHES, TIME_OF_DAY, sameScene } from '../scene.ts';
import { browserStore } from '../stored.ts';
import type { SceneSettings } from '../scene.ts';
import { CONTROL_SLIDERS, DEFAULT_CONTROLS, sameControls } from '../controls.ts';
import type { ControlSettings } from '../controls.ts';
import { SPEEDS, speedLabel } from '../speed.ts';
import { isSilent, setLevel, toggleMute, volumeText } from '../volume.ts';
import type { VolumeSettings } from '../volume.ts';
import { clock, clockReadout } from './format.ts';
import { menuShift } from './menu-place.ts';
import { frameStepBlocked } from '../frame-step.ts';
import { filterModels, groupModels, isGroupOpen, loadModelListPrefs, revealGroup, saveModelListPrefs } from './model-list.ts';
import type { ModelListPrefs, ModelSort } from './model-list.ts';
import { Timeline } from './Timeline.tsx';
import { ShortcutHelp } from './ShortcutHelp.tsx';
import { ariaKeys, keyHint, platformIsMac } from './shortcuts.ts';
import type { KeyId } from './shortcuts.ts';
import type { WheelDevice } from '../camera.ts';
import { fpsText } from '../frame-rate.ts';
import type { ScreenRate } from '../frame-rate.ts';
import { lightsChipText, OFFSET_LIMIT_MS, routedText } from '../live.ts';
import type { LiveView } from '../live.ts';

export type Panel = 'none' | 'camera' | 'speed' | 'models' | 'scene' | 'status' | 'sequences' | 'help' | 'lights';
export const FREE_CAMERA = 'Free';

// Key names in labels and tooltips: Mac glyphs on a Mac, words elsewhere.
const MAC = platformIsMac();
const keys = (id: KeyId): string => keyHint(id, MAC);

// ------------------------------------------------------------------ icons

function Icon({ d, evenOdd }: { d: string; evenOdd?: boolean }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={d} fill="currentColor" fillRule={evenOdd ? 'evenodd' : undefined} />
    </svg>
  );
}

const PLAY = 'M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z';
const PAUSE = 'M6 4h4v16H6zM14 4h4v16h-4z';
// Back to the start: a bar and a triangle.
const START = 'M5 4h2.5v16H5zM20 5.2v13.6a.8.8 0 0 1-1.25.66L9 12.66a.8.8 0 0 1 0-1.32l9.75-6.8A.8.8 0 0 1 20 5.2z';
// Previous and next section: two triangles.
const PREV_SECTION = 'M11.5 6v12L3 12zM21 6v12l-8.5-6z';
const NEXT_SECTION = 'M12.5 6v12L21 12zM3 6v12l8.5-6z';
// One frame back and forward: a small triangle beside a film frame (an outlined
// box, even-odd fill), the triangle on the side the step goes.
const FRAME_BACK = 'M10 7.5v9L3.5 12zM12.5 6h8v12h-8zM14.3 7.8v8.4h4.4V7.8z';
const FRAME_FORWARD = 'M14 7.5v9l6.5-4.5zM3.5 6h8v12h-8zM5.3 7.8v8.4h4.4V7.8z';
// A keyboard: its outline, two rows of keys and a space bar (even-odd fill).
const KEYBOARD =
  'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM4 6.6a.5.5 0 0 0-.5.5v9.8a.5.5 0 0 0 .5.5h16a.5.5 0 0 0 .5-.5V7.1a.5.5 0 0 0-.5-.5zM5.5 8.2h2v2h-2zM8.6 8.2h2v2h-2zM11.7 8.2h2v2h-2zM14.8 8.2h2v2h-2zM17.9 8.2h1.6v2h-1.6zM5.5 11.3h2v2h-2zM8.6 11.3h2v2h-2zM11.7 11.3h2v2h-2zM14.8 11.3h2v2h-2zM17.9 11.3h1.6v2h-1.6zM7.5 14.4h9v1.6h-9z';

// ------------------------------------------------------------------ record

// The Record button and, while recording, a red dot with the time recorded.
// The dot pulses while recording and holds still while paused with playback.
function RecordControl({ state, onRecord }: { state: PlayerState; onRecord(): void }) {
  const r = state.recording;
  const blocked = r.unavailable ?? (r.active ? undefined : state.status === 'loading' ? 'Wait for the sequence to open.' : recordWait(state.arriving));
  return (
    <div className="record">
      {/* aria-disabled, not disabled: the title saying why stays readable on hover. */}
      <button
        type="button"
        className={r.active ? 'btn record-btn is-recording' : 'btn record-btn'}
        aria-disabled={blocked !== undefined}
        aria-label={r.active ? 'Stop recording' : 'Record'}
        aria-keyshortcuts={ariaKeys('record')}
        title={blocked ?? (r.active ? `Stop recording and save the video (${keys('record')})` : `Record the view and the song to a video file (${keys('record')})`)}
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

// ------------------------------------------------------------------ frame step

// One frame back or forward. aria-disabled while recording, not disabled, so
// the title saying why stays readable on hover.
function FrameStepButton({ state, direction, onStep }: { state: PlayerState; direction: 1 | -1; onStep(direction: 1 | -1): void }) {
  const blocked = frameStepBlocked(state);
  const id: KeyId = direction === 1 ? 'frameForward' : 'frameBack';
  const label = direction === 1 ? 'Forward one frame' : 'Back one frame';
  return (
    <button
      type="button"
      className="btn icon-btn frame-btn"
      aria-disabled={blocked !== undefined}
      aria-label={`${label} (${keys(id)})`}
      aria-keyshortcuts={ariaKeys(id)}
      title={blocked ?? `${label}, with its sound (key “${keys(id)}”, hold to keep stepping)`}
      onClick={() => {
        if (blocked === undefined) onStep(direction);
      }}
    >
      <Icon d={direction === 1 ? FRAME_FORWARD : FRAME_BACK} evenOdd />
    </button>
  );
}

// ------------------------------------------------------------------ clock

// "2:05 / 6:40". `reserve`: laid out unseen under the one shown, at the widest
// the readout gets (clockReadout's `wide`), so it never changes size.
function ClockLine({ now, total, reserve }: { now: string; total: string; reserve?: boolean }) {
  return (
    <span className={reserve ? 'clock-line clock-reserve' : 'clock-line'} aria-hidden={reserve}>
      <span className="clock-now">{now}</span>
      <span className="clock-sep" aria-hidden="true">
        /
      </span>
      <span className="clock-total">{total}</span>
    </span>
  );
}

// ------------------------------------------------------------------ chip menus

// What a chip and its menu of radio items share: a pointer down outside closes
// it; the highlight starts on the checked item (index `checked`, or the first)
// and moves with ArrowUp/Down, Home and End; Escape closes it back to the chip,
// Tab closes it and moves on. The menu's items are its [role=menuitemradio]
// elements, `count` of them. It stays inside the window (menuShift).
function useChipMenu(open: boolean, onOpen: (open: boolean) => void, count: number, checked: number) {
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
    // Runs when the menu opens; the highlight starts on the checked item.
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = (): void => {
      const menu = menuRef.current;
      if (!menu) return;
      menu.style.translate = 'none';
      const r = menu.getBoundingClientRect();
      menu.style.translate = `${menuShift(r.left, r.width, innerWidth)}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]')[focusAt]?.focus();
  }, [open, focusAt]);

  const close = (): void => {
    onOpen(false);
    buttonRef.current?.focus();
  };

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    let next = focusAt;
    if (e.key === 'ArrowDown') next = (focusAt + 1) % count;
    else if (e.key === 'ArrowUp') next = (focusAt - 1 + count) % count;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = count - 1;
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

  return { buttonRef, menuRef, focusAt, close, onKeyDown };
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
  const { buttonRef, menuRef, focusAt, close, onKeyDown } = useChipMenu(open, onOpen, items.length, checked);

  return (
    <div className="menu-wrap">
      <button
        ref={buttonRef}
        type="button"
        className={open ? 'btn chip is-open' : 'btn chip'}
        data-tour="camera"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Camera: ${shown}`}
        title={`Camera (${keys('camera')} cycles)`}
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

// ------------------------------------------------------------------ speed menu

// The speed chip, lit when not at 1x, and its menu of SPEEDS.
function SpeedMenu({ speed, open, onOpen, onChoose }: { speed: number; open: boolean; onOpen(open: boolean): void; onChoose(speed: number): void }) {
  const checked = SPEEDS.indexOf(speed);
  const { buttonRef, menuRef, focusAt, close, onKeyDown } = useChipMenu(open, onOpen, SPEEDS.length, checked);

  const label = speedLabel(speed);
  const changed = speed !== 1;
  return (
    <div className="menu-wrap">
      <button
        ref={buttonRef}
        type="button"
        className={`btn chip speed-chip${changed ? ' is-changed' : ''}${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Speed: ${label}`}
        title={`Speed (${keys('slower')} slower, ${keys('faster')} faster)`}
        onClick={() => onOpen(!open)}
      >
        <span className="chip-value">{label}</span>
      </button>
      {open && (
        <div ref={menuRef} className="menu speed-menu" role="menu" aria-label="Speed" onKeyDown={onKeyDown}>
          {SPEEDS.map((s, i) => (
            <button
              key={s}
              type="button"
              role="menuitemradio"
              aria-checked={i === checked}
              tabIndex={i === focusAt ? 0 : -1}
              className="menu-item"
              onClick={() => {
                onChoose(s);
                close();
              }}
            >
              {speedLabel(s)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ volume

// A speaker, and its waves or a cross.
const SPEAKER = 'M3.5 9h4l5.5-4.8v15.6L7.5 15h-4z';
const WAVE_NEAR = 'M15.6 8.4a5.1 5.1 0 0 1 0 7.2l-1.2-1.2a3.4 3.4 0 0 0 0-4.8z';
const WAVE_FAR = 'M18.4 5.6a9 9 0 0 1 0 12.8l-1.2-1.2a7.3 7.3 0 0 0 0-10.4z';
const SPEAKER_CROSS = 'M15.4 10.3l1.1-1.1 1.7 1.7 1.7-1.7 1.1 1.1-1.7 1.7 1.7 1.7-1.1 1.1-1.7-1.7-1.7 1.7-1.1-1.1 1.7-1.7z';

// The speaker button (mute, pressed while silent: muted or at 0, where a
// press brings the sound back) and the level slider. A
// slider let go after a drag gives the arrows back to seeking; one reached
// with Tab keeps them.
function VolumeControl({ volume, onVolume }: { volume: VolumeSettings; onVolume(v: VolumeSettings): void }) {
  const silent = isSilent(volume);
  const icon = silent ? SPEAKER + SPEAKER_CROSS : volume.level < 50 ? SPEAKER + WAVE_NEAR : SPEAKER + WAVE_NEAR + WAVE_FAR;
  const text = volumeText(volume);
  return (
    <div className={silent ? 'volume is-silent' : 'volume'}>
      <button
        type="button"
        className="btn icon-btn volume-btn"
        aria-label="Mute"
        aria-pressed={silent}
        aria-keyshortcuts={ariaKeys('mute')}
        title={`${silent ? 'Unmute' : 'Mute'} the song (${keys('mute')}); a recording keeps it`}
        onClick={() => onVolume(toggleMute(volume))}
      >
        <Icon d={icon} />
      </button>
      <input
        type="range"
        className="volume-range"
        min={0}
        max={100}
        step={1}
        value={volume.level}
        aria-label="Volume"
        aria-valuetext={text}
        title={text}
        onChange={(e) => onVolume(setLevel(volume, Number(e.currentTarget.value)))}
        onPointerDown={(e) => {
          const el = e.currentTarget;
          window.addEventListener(
            'pointerup',
            () => {
              if (document.activeElement === el) el.blur();
            },
            { once: true },
          );
        }}
      />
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
    <div className="seg" role="group" aria-label={`Look (${keys('look')} toggles)`} data-tour="look">
      {options.map((o) => (
        <button key={o.value} type="button" className="seg-btn" aria-pressed={look === o.value} onClick={() => onLook(o.value)}>
          {o.text}
        </button>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ drawers

// top: kept above the scrolling body, always in view (the Models filter).
function Drawer({ title, onClose, top, children }: { title: string; onClose(): void; top?: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  // Focus comes into the drawer, unless it is already inside (the / key puts
  // it on the Models filter; React's dev mode runs this effect twice).
  useEffect(() => {
    const el = ref.current;
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, []);
  return (
    <aside
      ref={ref}
      className="drawer"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={(e) => {
        // A held Esc acts once: its repeats after stopping an aim do not close the drawer.
        if (e.key === 'Escape' && !e.defaultPrevented && !e.repeat) {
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
      {top !== undefined && <div className="drawer-top">{top}</div>}
      <div className="drawer-body">{children}</div>
    </aside>
  );
}

const CHEVRON = 'M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z';
const CROSS = 'M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6 10.6 12 5 6.4z';

const SORT_OPTIONS: { value: ModelSort; text: string }[] = [
  { value: 'name', text: 'Name' },
  { value: 'nodes', text: 'Nodes' },
];

function nodes(n: number): string {
  return `${n} ${n === 1 ? 'node' : 'nodes'}`;
}

// What the Models drawer needs for each prop's Lamp choice and Aim; absent,
// the drawer has none (no show folder's settings to keep them in).
export interface LampControls {
  props: PropSettingsView;
  look: Look;
  flat?: boolean; // a 2D layout: nothing for a flood to light (lampRow)
  aiming?: AimingState;
  floodLampCount(name: string): FloodCount; // PlayerLike.floodLampCount
  onLamp(model: ModelInfo, lamp: Lamp): void;
  onAim(name: string): void;
  onStopAim(): void;
  onAutoAim(model: ModelInfo): void;
  onLook(look: Look): void;
}

interface ModelsDrawerProps {
  models: ModelInfo[];
  selected?: string;
  canReset: boolean; // the view is off the chosen camera
  filterRef: RefObject<HTMLInputElement | null>;
  lamps?: LampControls;
  onPick(name: string): void; // selects and flies to it
  onResetView(): void;
  onClose(): void;
}

// A prop's Lamp choice, and for a flood its Aim and Auto-aim with a line
// saying how it is aimed or why it cannot be. Beside and under the row's
// own button, never inside it.
function LampTools({ model, c }: { model: ModelInfo; c: LampControls }) {
  const id = useId();
  const settings = c.props.get(model.xlId);
  const row = lampRow(model, settings, c.look, lampOf(settings) === 'flood' ? c.floodLampCount(model.name) : NO_FLOODS, c.aiming, c.flat);
  const blocked = row.blocked;
  const aim = row.aim;
  const aiming = aim?.status === 'aiming';
  const canAim = aim?.status === 'ready' || aiming;
  // Switch to Cinematic goes once pressed: keyboard focus moves to Aim.
  const aimRef = useRef<HTMLButtonElement>(null);
  const switchToCinematic = (): void => {
    c.onLook('cinematic');
    requestAnimationFrame(() => aimRef.current?.focus({ preventScroll: true }));
  };
  return (
    <>
      <div className="seg seg-small lamp-seg" role="group" aria-label={`Lamp for ${model.name}`} aria-describedby={blocked ? `${id}-why` : undefined} title={blocked}>
        {LAMP_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            className="seg-btn"
            aria-pressed={row.lamp === o.value}
            aria-disabled={blocked !== undefined}
            onClick={() => {
              if (blocked === undefined && row.lamp !== o.value) c.onLamp(model, o.value);
            }}
          >
            {o.text}
          </button>
        ))}
      </div>
      {blocked && (
        <p className="sr-only" id={`${id}-why`}>
          {blocked}
        </p>
      )}
      {aim && (
        <div className="lamp-tools">
          {/* aria-disabled, not disabled: the line saying why stays reachable. */}
          <button
            ref={aimRef}
            type="button"
            data-aim-for={model.name}
            className={aiming ? 'btn btn-small is-aiming' : 'btn btn-small'}
            aria-label={aiming ? `Stop aiming ${model.name}` : `Aim ${model.name}`}
            aria-disabled={!canAim}
            aria-describedby={`${id}-aim`}
            onClick={() => {
              if (aiming) c.onStopAim();
              else if (canAim) c.onAim(model.name);
            }}
          >
            {aiming ? 'Stop aiming' : 'Aim'}
          </button>
          <button
            type="button"
            className="btn btn-small"
            aria-label={`Auto-aim ${model.name}`}
            aria-disabled={!aim.byHand}
            title={aim.byHand ? 'Drop the aim set by hand; the viewer aims each light up the wall it faces' : 'Already auto-aimed'}
            onClick={() => {
              if (aim.byHand) c.onAutoAim(model);
            }}
          >
            Auto-aim
          </button>
          {aim.status === 'faithful' && (
            <button type="button" className="btn btn-small" onClick={switchToCinematic}>
              Switch to Cinematic
            </button>
          )}
          <p className="lamp-hint" id={`${id}-aim`}>
            {aim.hint}
          </p>
        </div>
      )}
    </>
  );
}

// The models, filtered by name and type, grouped by type under headers that
// fold, sorted by name (natural order) or node count. The sort and the folded
// groups are kept between visits (model-list.ts). A typed filter shows every
// group with a match, and the selected model's group shows even when folded,
// without changing what is kept.
//
// Keys: in the filter, Down and Up pick the next and previous model shown and
// Enter picks the highlighted (selected) model or the first one shown. On a
// model, Down, Up, Home and End move and pick; on a group header, Right and
// Left open and fold it. None of them reach the timeline.
function ModelsDrawer({ models, selected, canReset, filterRef, lamps, onPick, onResetView, onClose }: ModelsDrawerProps) {
  const [q, setQ] = useState('');
  const [prefs, setPrefs] = useState<ModelListPrefs>(() => loadModelListPrefs(browserStore()));
  // Groups folded while a filter is typed; forgotten when the filter changes.
  const [filterFolded, setFilterFolded] = useState<ReadonlySet<string>>(() => new Set());
  const selectedType = selected === undefined ? undefined : models.find((m) => m.name === selected)?.displayAs;
  // The groups opened for a selection while the drawer is open, shown even
  // when folded until folded again by hand (model-list.ts isGroupOpen).
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => revealGroup(new Set(), selectedType));
  const listRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    setRevealed((r) => revealGroup(r, selectedType));
  }, [selected, selectedType]);

  const savedPrefs = useRef(prefs);
  useEffect(() => {
    if (savedPrefs.current === prefs) return;
    savedPrefs.current = prefs;
    saveModelListPrefs(browserStore(), prefs);
  }, [prefs]);

  const filtering = q.trim() !== '';
  const groups = useMemo(() => groupModels(filterModels(models, q), prefs.sort), [models, q, prefs.sort]);
  const folded = useMemo(() => new Set(prefs.collapsed), [prefs.collapsed]);
  const isOpen = (type: string): boolean => isGroupOpen(type, { filtering, folded, filterFolded, revealed });
  const rows = groups.flatMap((g) => (isOpen(g.type) ? g.models : []));
  const at = rows.findIndex((m) => m.name === selected);

  const setOpen = (type: string, open: boolean): void => {
    if (!open && revealed.has(type)) {
      setRevealed((r) => {
        const n = new Set(r);
        n.delete(type);
        return n;
      });
    }
    if (filtering) {
      setFilterFolded((s) => {
        const n = new Set(s);
        if (open) n.delete(type);
        else n.add(type);
        return n;
      });
    } else {
      setPrefs((p) => ({ ...p, collapsed: open ? p.collapsed.filter((t) => t !== type) : p.collapsed.includes(type) ? p.collapsed : [...p.collapsed, type] }));
    }
  };

  // The selected model's row, kept in view when the drawer opens and when the
  // selection changes.
  const selectedShown = at >= 0;
  useEffect(() => {
    if (!selectedShown) return;
    listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [selected, selectedShown]);

  const onFilterKey = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    // Text being composed (IME) and the field's own caret shortcuts are the input's.
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === 'Escape' && q !== '') {
      e.preventDefault();
      e.stopPropagation();
      setQ('');
      setFilterFolded(new Set());
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (rows.length === 0) return;
      let next: number;
      if (e.key === 'ArrowDown') next = at < 0 ? 0 : Math.min(at + 1, rows.length - 1);
      else next = at < 0 ? rows.length - 1 : Math.max(at - 1, 0);
      if (next !== at) onPick(rows[next].name);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const m = at >= 0 ? rows[at] : rows[0];
      if (m) onPick(m.name);
    }
  };

  const onListKey = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    const list = listRef.current;
    const t = e.target;
    if (!list || !(t instanceof HTMLElement) || e.altKey || e.ctrlKey || e.metaKey) return;
    const head = t.closest<HTMLElement>('[data-group]');
    if (head && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const type = head.dataset.group ?? '';
      setOpen(type, e.key === 'ArrowRight');
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const buttons = Array.from(list.querySelectorAll<HTMLButtonElement>('button[data-model]'));
    if (buttons.length === 0) return;
    let next: HTMLButtonElement | undefined;
    if (e.key === 'Home') next = buttons[0];
    else if (e.key === 'End') next = buttons[buttons.length - 1];
    else {
      const i = buttons.indexOf(t as HTMLButtonElement);
      const down = e.key === 'ArrowDown';
      if (i >= 0) next = buttons[down ? Math.min(i + 1, buttons.length - 1) : Math.max(i - 1, 0)];
      else if (down) next = buttons.find((b) => t.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      else next = buttons.findLast((b) => t.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING);
    }
    if (!next || next === t) return;
    next.focus();
    const name = next.dataset.model;
    if (name !== undefined && name !== selected) onPick(name);
  };

  // The filter and the tools sit above the scrolling list, so focusing the
  // filter (the / key) never scrolls the selected row out of view.
  const top = (
    <>
      <input
        ref={filterRef}
        className="drawer-search"
        type="search"
        placeholder={`Filter models (${keys('filter')})`}
        aria-label="Filter models"
        aria-keyshortcuts={ariaKeys('filter')}
        aria-controls={`${id}-list`}
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setFilterFolded(new Set());
        }}
        onKeyDown={onFilterKey}
      />
      <div className="models-tools">
        <div className="seg seg-small" role="group" aria-label="Sort models by">
          {SORT_OPTIONS.map((o) => (
            <button key={o.value} type="button" className="seg-btn" aria-pressed={prefs.sort === o.value} onClick={() => setPrefs((p) => ({ ...p, sort: o.value }))}>
              {o.text}
            </button>
          ))}
        </div>
        {/* aria-disabled, not disabled: pressing it must not drop keyboard focus. */}
        <button
          type="button"
          className="btn btn-small"
          aria-disabled={!canReset}
          title={`Fly back to the chosen camera (${keys('escape')} with the drawer closed)`}
          onClick={() => {
            if (canReset) onResetView();
          }}
        >
          Back to camera
        </button>
      </div>
    </>
  );

  return (
    <Drawer title="Models" onClose={onClose} top={top}>
      <p className="drawer-note">
        Pick a model, or double-click one in the scene, to select it and fly to it. {keys('filter')} jumps to the filter; ↑, ↓ and {MAC ? 'Return' : 'Enter'} pick from the list.{' '}
        {keys('flyTo')} flies to the selected model again.
      </p>
      {lamps && <p className="drawer-note lamp-note">{lampNote(lamps.props.visitOnly)}</p>}
      <p className="sr-only" aria-live="polite">
        {selected !== undefined ? `${selected} selected` : ''}
      </p>
      <div ref={listRef} id={`${id}-list`} className="models" data-own-keys="" onKeyDown={onListKey}>
        {groups.map((g, gi) => {
          const open = isOpen(g.type);
          const listId = `${id}-g${gi}`;
          return (
            <section key={g.type} className="model-group">
              <h3 className="model-group-head">
                <button type="button" className="model-group-toggle" data-group={g.type} aria-expanded={open} aria-controls={listId} onClick={() => setOpen(g.type, !open)}>
                  <Icon d={CHEVRON} />
                  <span className="model-group-type">{g.type}</span>
                  <span className="model-group-count" aria-label={`${g.models.length} ${g.models.length === 1 ? 'model' : 'models'}`}>
                    {g.models.length}
                  </span>
                </button>
              </h3>
              {open && (
                <ul id={listId} className="model-group-list">
                  {g.models.map((m) => {
                    const flood = lamps !== undefined && lampOf(lamps.props.get(m.xlId)) === 'flood';
                    return (
                      <li key={m.name} className={lamps ? `model-row${flood ? ' is-flood' : ''}` : undefined}>
                        <button
                          type="button"
                          data-model={m.name}
                          className={m.name === selected ? 'model is-selected' : 'model'}
                          aria-current={m.name === selected ? 'true' : undefined}
                          onClick={() => onPick(m.name)}
                        >
                          <span className="model-name">{m.name}</span>
                          <span className="model-meta">
                            {nodes(m.nodeCount)}
                            {flood && <span className="model-flood">, flood lamps</span>}
                          </span>
                        </button>
                        {lamps && <LampTools model={m} c={lamps} />}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
        {groups.length === 0 && <p className="drawer-empty">{models.length === 0 ? 'No models are drawn.' : 'No model matches.'}</p>}
      </div>
    </Drawer>
  );
}

// ------------------------------------------------------------------ selection bar

// While a model is selected: its name, Back to camera and Clear, top left under
// the title. It hides with the rest of the chrome.
//
// It goes away under the pointer when Clear is clicked (or a load clears the
// selection), and no pointerleave follows, so it takes back its hover when it
// goes. Clear with focus in the bar hands focus to focusAfterClear first.
function SelectionBar({
  model,
  hidden,
  canReset,
  onResetView,
  onClear,
  onHover,
  focusAfterClear,
}: {
  model: { name: string; displayAs?: string; nodeCount?: number };
  hidden: boolean;
  canReset: boolean;
  onResetView(): void;
  onClear(): void;
  onHover(inside: boolean): void;
  focusAfterClear(): HTMLElement | null | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  const onHoverRef = useRef(onHover);
  onHoverRef.current = onHover;
  useEffect(
    () => () => {
      if (inside.current) {
        inside.current = false;
        onHoverRef.current(false);
      }
    },
    [],
  );
  const hover = (on: boolean): void => {
    inside.current = on;
    onHover(on);
  };
  const clear = (): void => {
    const el = ref.current;
    if (el && el.contains(document.activeElement)) focusAfterClear()?.focus({ preventScroll: true });
    onClear();
  };
  return (
    <div
      ref={ref}
      className={hidden ? 'selection-bar is-hidden' : 'selection-bar'}
      data-tour-avoid=""
      role="group"
      aria-label="Selected model"
      onPointerEnter={() => hover(true)}
      onPointerLeave={() => hover(false)}
    >
      <span className="selection-mark" aria-hidden="true" />
      <p className="selection-text">
        <span className="selection-name">{model.name}</span>
        {model.displayAs && <span className="selection-meta">{model.displayAs}</span>}
      </p>
      <button
        type="button"
        className="btn btn-small"
        aria-disabled={!canReset}
        title={`Fly back to the chosen camera (${keys('escape')})`}
        onClick={() => {
          if (canReset) onResetView();
        }}
      >
        Back to camera
      </button>
      <button type="button" className="btn icon-btn selection-clear" aria-label="Clear selection" title="Clear selection" onClick={clear}>
        <Icon d={CROSS} />
      </button>
    </div>
  );
}

// One slider row of the Scene drawer: the label and value over the range, its
// hint under it. Double-click resets it.
function SliderRow({
  id,
  label,
  hint,
  text,
  min,
  max,
  step,
  position,
  inputRef,
  onPosition,
  onReset,
}: {
  id: string;
  label: string;
  hint: string;
  text: string; // the value as shown
  min: number;
  max: number;
  step: number;
  position: number; // the range input's value
  inputRef?: RefObject<HTMLInputElement | null>;
  onPosition(p: number): void;
  onReset(): void;
}) {
  return (
    <li className="scene-row">
      <div className="scene-head">
        <label className="scene-label" htmlFor={id}>
          {label}
        </label>
        <output className="scene-value" htmlFor={id}>
          {text}
        </output>
      </div>
      <input
        ref={inputRef}
        id={id}
        className="scene-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={position}
        aria-valuetext={text}
        aria-describedby={`${id}-hint`}
        onChange={(e) => onPosition(Number(e.currentTarget.value))}
        onDoubleClick={onReset}
      />
      <p className="scene-hint" id={`${id}-hint`}>
        {hint}
      </p>
    </li>
  );
}

// The time of day: a slider with Night, Dusk and Day marked under it, each
// mark a button that moves the slider there.
function TimeOfDayRow({
  value,
  inputRef,
  onChange,
  onReset,
}: {
  value: number;
  inputRef: RefObject<HTMLInputElement | null>;
  onChange(v: number): void;
  onReset(): void;
}) {
  const c = TIME_OF_DAY;
  const id = `scene-${c.key}`;
  const text = c.format(value);
  return (
    <li className="scene-row">
      <div className="scene-head">
        <label className="scene-label" htmlFor={id}>
          {c.label}
        </label>
        <output className="scene-value" htmlFor={id}>
          {text}
        </output>
      </div>
      <input
        ref={inputRef}
        id={id}
        className="scene-range"
        type="range"
        min={c.min}
        max={c.max}
        step={c.step}
        value={value}
        list={`${id}-marks`}
        aria-valuetext={text}
        aria-describedby={`${id}-hint`}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
        onDoubleClick={onReset}
      />
      <datalist id={`${id}-marks`}>
        {c.marks.map((m) => (
          <option key={m.value} value={m.value} label={m.label} />
        ))}
      </datalist>
      <div className="scene-marks">
        {c.marks.map((m) => (
          <button
            key={m.value}
            type="button"
            className="scene-mark"
            aria-pressed={Math.abs(value - m.value) < 1e-6}
            onClick={() => onChange(m.value)}
          >
            {m.label}
          </button>
        ))}
      </div>
      <p className="scene-hint" id={`${id}-hint`}>
        {c.hint}
      </p>
    </li>
  );
}

// The gesture speeds, for both looks, with their own Reset.
// A 2D layout (flat) has no turn speeds: its drag and swipe pan, following the
// pointer.
function ControlsSection({
  controls,
  flat,
  onControls,
  sectionRef,
}: {
  controls: ControlSettings;
  flat: boolean;
  onControls(changes: Partial<ControlSettings>): void;
  sectionRef: RefObject<HTMLElement | null>;
}) {
  const isDefault = sameControls(controls, DEFAULT_CONTROLS);
  return (
    <section ref={sectionRef} className="scene-section" aria-labelledby="controls-title" tabIndex={-1}>
      <h3 className="scene-section-title" id="controls-title">
        Controls
      </h3>
      <p className="drawer-note">How fast the view answers each gesture, in both looks. Kept in this browser.</p>
      {flat && <p className="drawer-note">This show is laid out in 2D: a drag or swipe pans, following the pointer, so it has no turn speeds.</p>}
      <ul className="scene-list">
        {CONTROL_SLIDERS.filter((c) => !(flat && c.turn)).map((c) => (
          <SliderRow
            key={c.key}
            id={`controls-${c.key}`}
            label={c.label}
            hint={c.hint}
            text={c.format(controls[c.key])}
            min={c.slider.min}
            max={c.slider.max}
            step={c.slider.step}
            position={c.toSlider(controls[c.key])}
            onPosition={(p) => onControls({ [c.key]: c.fromSlider(p) })}
            onReset={() => onControls({ [c.key]: c.def })}
          />
        ))}
      </ul>
      <div className="scene-actions">
        <button
          type="button"
          className="btn"
          aria-disabled={isDefault}
          onClick={() => {
            if (!isDefault) onControls(DEFAULT_CONTROLS);
          }}
        >
          Reset controls to defaults
        </button>
        <p className="drawer-note">Double-click a slider to reset just that one.</p>
      </div>
    </section>
  );
}

// Reloading the open sequence when xLights saves or renders it (app.tsx,
// hot-reload.ts), in both looks.
function FilesSection({ reload }: { reload: ReloadSwitch }) {
  return (
    <section className="scene-section" aria-labelledby="files-title">
      <h3 className="scene-section-title" id="files-title">
        Files
      </h3>
      <ul className="scene-list">
        <li className="scene-row">
          <div className="scene-head scene-head-switch">
            <span className="scene-label" id="reload-switch-label">
              Reload when files change
            </span>
            <button
              type="button"
              id="reload-switch"
              className="scene-switch"
              role="switch"
              aria-checked={reload.on}
              aria-labelledby="reload-switch-label"
              aria-describedby="reload-switch-hint"
              onClick={() => reload.onChange(!reload.on)}
            >
              <span className="scene-switch-knob" aria-hidden="true" />
            </button>
          </div>
          <p className="scene-hint" id="reload-switch-hint">
            When xLights saves or renders this sequence, or saves the layout, it opens again where you were. Works for a folder chosen with Choose show
            folder or dropped on the page in Chrome or Edge{reload.devShow ? <>, and for the dev server&apos;s show</> : null}; not for picked files.
            Kept in this browser.
          </p>
          {reload.watchable === false && (
            <p className="scene-hint" id="reload-switch-unavailable">
              Not for the sequence open now: the browser gave the page copies of its files, not the folder, so it cannot see them change.
            </p>
          )}
        </li>
      </ul>
    </section>
  );
}

function SceneDrawer({
  scene,
  controls,
  look,
  flat,
  atControls,
  onScene,
  onControls,
  onLook,
  reload,
  onClose,
}: {
  scene: SceneSettings;
  controls: ControlSettings;
  look: Look;
  flat: boolean; // a 2D layout (ControlsSection)
  atControls: boolean; // opened at the Controls section (the shortcut sheet's link)
  onScene(changes: Partial<SceneSettings>): void;
  onControls(changes: Partial<ControlSettings>): void;
  onLook(look: Look): void;
  reload?: ReloadSwitch;
  onClose(): void;
}) {
  // Reset sits under the night settings and resets those: the time of day
  // stays where it is.
  const nightDefaults: SceneSettings = { ...DEFAULT_SCENE, timeOfDay: scene.timeOfDay };
  const isDefault = sameScene(scene, nightDefaults);
  const firstSlider = useRef<HTMLInputElement>(null);
  const controlsRef = useRef<HTMLElement>(null);
  // Opened from the shortcut sheet: Controls at the top of the drawer, with
  // focus. Runs after Drawer's own focus effect and the sheet's focus return.
  useEffect(() => {
    if (!atControls) return;
    const el = controlsRef.current;
    if (!el) return;
    el.scrollIntoView({ block: 'start' });
    el.focus({ preventScroll: true });
  }, []); // once, on opening
  // Switch to Cinematic leaves the page once pressed: keep keyboard focus in
  // the drawer, on the first slider.
  const switchToCinematic = (): void => {
    onLook('cinematic');
    requestAnimationFrame(() => firstSlider.current?.focus({ preventScroll: true }));
  };
  return (
    <Drawer title="Scene" onClose={onClose}>
      {look === 'cinematic' ? (
        <p className="drawer-note">These settings change the Cinematic look and are kept for every sequence. The Controls below work in both looks.</p>
      ) : (
        <div className="scene-note">
          <p className="drawer-note">
            These settings change the Cinematic look. The xLights look draws exactly what xLights does and has none. The Controls below work in both looks.
          </p>
          <button type="button" className="btn" onClick={switchToCinematic}>
            Switch to Cinematic
          </button>
        </div>
      )}
      <ul className="scene-list">
        <TimeOfDayRow
          value={scene.timeOfDay}
          inputRef={firstSlider}
          onChange={(v) => onScene({ timeOfDay: v })}
          onReset={() => onScene({ timeOfDay: DEFAULT_SCENE.timeOfDay })}
        />
      </ul>
      <p className="drawer-note scene-night-note">The settings below tune the night; toward Day they give way to daylight.</p>
      <ul className="scene-list">
        {SCENE_SWITCHES.map((c) => {
          const id = `scene-${c.key}`;
          const on = scene[c.key];
          return (
            <li key={c.key} className="scene-row">
              <div className="scene-head scene-head-switch">
                <span className="scene-label" id={`${id}-label`}>
                  {c.label}
                </span>
                <button
                  type="button"
                  id={id}
                  className="scene-switch"
                  role="switch"
                  aria-checked={on}
                  aria-labelledby={`${id}-label`}
                  aria-describedby={`${id}-hint`}
                  onClick={() => onScene({ [c.key]: !on })}
                >
                  <span className="scene-switch-knob" aria-hidden="true" />
                </button>
              </div>
              <p className="scene-hint" id={`${id}-hint`}>
                {c.hint}
              </p>
            </li>
          );
        })}
        {SCENE_CONTROLS.map((c) => (
          <SliderRow
            key={c.key}
            id={`scene-${c.key}`}
            label={c.label}
            hint={c.hint}
            text={c.format(scene[c.key])}
            min={c.min}
            max={c.max}
            step={c.step}
            position={scene[c.key]}
            onPosition={(p) => onScene({ [c.key]: p })}
            onReset={() => onScene({ [c.key]: DEFAULT_SCENE[c.key] })}
          />
        ))}
      </ul>
      <div className="scene-actions">
        {/* aria-disabled, not disabled: a disabled button drops keyboard focus
            the moment pressing it brings the defaults back. */}
        <button
          type="button"
          className="btn"
          aria-disabled={isDefault}
          onClick={() => {
            if (!isDefault) onScene(nightDefaults);
          }}
        >
          Reset look to defaults
        </button>
        <p className="drawer-note">Double-click a slider to reset just that one.</p>
      </div>
      <ControlsSection controls={controls} flat={flat} onControls={onControls} sectionRef={controlsRef} />
      {reload && <FilesSection reload={reload} />}
    </Drawer>
  );
}

function StatusList({ title, items, empty, counted = true }: { title: string; items: { text: string; reason?: string }[]; empty?: string; counted?: boolean }) {
  if (items.length === 0 && empty === undefined) return null;
  return (
    <section className="status-group">
      <h3 className="status-title">
        {title} {counted && <span className="status-count">{items.length}</span>}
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

// ------------------------------------------------------------------ lights

// "Send to lights" (src/web/live.ts): the Lights drawer, the bar's Lights
// button, and the chips that say the lights or the screen fall behind.
export interface LightsControls {
  view: LiveView;
  onSwitch(on: boolean): void; // on: opens the confirmation; off: stops at once
  onConfirm(): void; // the confirmation's Send to lights
  onCancel(): void; // the confirmation's Cancel, Esc or a click outside it
  onSendAnyway(): void; // an FPP is playing and the person goes on
  onOffset(ms: number): void;
  onDismissNotice(): void;
  onOpen(): void; // the drawer opened: ask the server again
  // The confirmation and the red frame while sending (LightsGuard.tsx),
  // rendered by App over everything. The page hands it in on the dev server
  // only, so no build holds either.
  Guard?: ComponentType<{ lights: LightsControls }>;
}

// "Screen 48 of 60 fps", with why in its title.
function screenChipText(r: ScreenRate): string {
  return `Screen ${Math.floor(Math.min(r.shownFps, r.dueFps - 0.01))} of ${fpsText(r.dueFps)} fps`;
}

function screenChipTitle(r: ScreenRate): string {
  if (r.capped) {
    return `Your screen refreshes at ${r.refreshHz} Hz, fewer times a second than the sequence has frames at this speed, so some frames are never drawn. The lights are not affected.`;
  }
  return 'The page draws fewer frames than the sequence has: the computer or the browser is busy. The lights are not affected.';
}

function lightsChipTitle(v: LiveView): string {
  const w = v.behind;
  if (!w) return '';
  return `The lights got ${fpsText(w.achievedFps)} frames a second over ${Math.round(w.windowMs / 1000)} s, of ${fpsText(w.targetFps)}: ${w.late} late, ${w.skipped} skipped. The computer was too busy to send every frame on time. This clears after 3 s of full rate.`;
}

// The amber chips, only while playing and falling behind. They float over the
// right end of the bar, or where it was while it hides, and never among its
// buttons, which would move under the hand reaching for them.
function RateChips({ lights, screen, hidden }: { lights?: LiveView; screen?: ScreenRate; hidden: boolean }) {
  if (!lights?.behind && !screen) return null;
  return (
    <div className={hidden ? 'rate-float is-low' : 'rate-float'}>
      {lights?.behind && (
        <span className="rate-chip" role="status" title={lightsChipTitle(lights)}>
          {lightsChipText(lights.behind)}
        </span>
      )}
      {screen && (
        <span className="rate-chip" role="status" title={screenChipTitle(screen)}>
          {screenChipText(screen)}
        </span>
      )}
    </div>
  );
}

function ms(n: number): string {
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`;
}

// The sending figures, in the Lights drawer and in Status while the switch is on.
function LightsNumbers({ view, title }: { view: LiveView; title: string }) {
  const st = view.stats;
  const w = st?.window;
  const rows: { text: string; reason?: string }[] = [];
  if (!st) {
    rows.push({ text: 'Starting…' });
  } else if (st.paused || !w) {
    rows.push({ text: 'Paused', reason: 'The paused frame goes out twice a second so the controllers keep it.' });
  } else {
    rows.push({ text: `${fpsText(w.achievedFps)} of ${fpsText(w.targetFps)} frames a second`, reason: `Over the last ${(w.windowMs / 1000).toFixed(1)} s` });
    rows.push({ text: `${w.late} late, ${w.skipped} skipped`, reason: 'Late: sent more than half a frame after its time. Skipped: never sent, a later one was due.' });
    rows.push({ text: `Timing within ${ms(w.jitterP95Ms)}`, reason: '95 of 100 frames left at most this long after their time' });
  }
  if (st) rows.push({ text: `${st.totals.sent} frames sent since switched on`, reason: `${st.totals.late} late, ${st.totals.skipped} skipped` });
  if (st?.syncErrorMs) rows.push({ text: `Song clock and lights within ${ms(st.syncErrorMs.p95)}`, reason: 'How far the lights’ clock was from the song’s, 95 of 100 times' });
  return <StatusList title={title} items={rows} counted={false} />;
}

// Per destination, since the last switch-on: packets the computer sent and
// sends refused, with the last refusal and its fix. Kept after a stop, so
// sending with nothing going out never passes for success.
function LightsDestinations({ view }: { view: LiveView }) {
  const ds = view.destinations;
  if (!ds || ds.length === 0) return null;
  return (
    <section className="status-group lights-destinations">
      <h3 className="status-title">{view.on ? 'Packets' : 'Packets when last switched on'}</h3>
      <ul className="status-list">
        {ds.map((d) => (
          <li key={d.destination} className={d.failed > 0 ? 'lights-failed' : undefined}>
            <span className="status-name">
              {d.destination} <span className="lights-ip">{d.controllers.join(', ')}</span>
            </span>
            <span className="status-reason">
              {d.sent} sent, {d.failed} refused{d.error ? `: ${d.error}.` : ''}
              {/* The fix, unless the notice below says it already. */}
              {d.hint && !view.notice ? ` ${d.hint}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function LightsDrawer({ lights, onClose }: { lights: LightsControls; onClose(): void }) {
  const v = lights.view;
  const onOpen = lights.onOpen;
  useEffect(() => onOpen(), [onOpen]);
  const [offsetText, setOffsetText] = useState(String(v.offsetMs));
  useEffect(() => setOffsetText(String(v.offsetMs)), [v.offsetMs]);
  const checked = v.on || v.pending;
  const blocked = !v.available ? v.reason : v.otherPage ? 'Another tab is sending to the lights. Switch it off there first.' : undefined;
  const fppNotes = (v.fpp ?? []).filter((f) => f.state !== 'idle');
  return (
    <Drawer title="Lights" onClose={onClose}>
      <p className="drawer-note">
        Sends this sequence to your controllers over DDP as it plays here: play, pause, scrubbing, stepping, speed and section jumps all show on the real lights.
        It starts off every time the page opens.
      </p>
      <section className="status-group">
        <h3 className="status-title">
          Sends to <span className="status-count">{v.targets.length}</span>
        </h3>
        {v.targets.length === 0 ? (
          <p className="drawer-empty">{v.reason ?? 'Asking the dev server…'}</p>
        ) : (
          <ul className="status-list">
            {v.targets.map((t, i) => (
              <li key={i}>
                <span className="status-name">
                  {t.controller} <span className="lights-ip">{t.ip}</span>
                </span>
                <span className="status-reason">
                  DDP, channels {t.start1}–{t.start1 + t.channels - 1}
                </span>
              </li>
            ))}
          </ul>
        )}
        {v.override && <p className="drawer-note lights-override">Test setting XLWV_DDP_TARGET: every packet goes to {v.override} instead.</p>}
        {v.available &&
          (v.routed ?? []).map((r) => (
            <p key={r.destination} className="drawer-note lights-routed">
              {routedText(r)}
            </p>
          ))}
      </section>
      <LightsDestinations view={v} />
      {v.notSent.length > 0 && (
        <StatusList title="Not sent" items={v.notSent.map((n) => ({ text: `${n.controller}${n.ip ? ` ${n.ip}` : ''}`, reason: n.reason }))} />
      )}
      <ul className="scene-list lights-switch-list">
        <li className="scene-row">
          <div className="scene-head scene-head-switch">
            <span className="scene-label" id="lights-switch-label">
              Send to lights
            </span>
            <button
              type="button"
              id="lights-switch"
              className="scene-switch"
              role="switch"
              aria-checked={checked}
              aria-disabled={blocked !== undefined && !checked}
              aria-labelledby="lights-switch-label"
              aria-describedby="lights-switch-hint"
              title={blocked}
              onClick={() => {
                if (checked) lights.onSwitch(false);
                else if (blocked === undefined) lights.onSwitch(true);
              }}
            >
              <span className="scene-switch-knob" aria-hidden="true" />
            </button>
          </div>
          <p className="scene-hint" id="lights-switch-hint">
            {blocked ??
              (v.pending
                ? 'Asking the FPP player whether it is playing…'
                : v.sequence === null
                  ? 'Open a sequence from the dev server’s show folder to send it.'
                  : (v.sequenceProblem ?? (v.on ? 'Sending. Switching off blacks the lights out.' : 'Off. The lights stay as the FPP player or the controller leaves them.')))}
          </p>
        </li>
      </ul>
      {v.needsConfirm && (
        <div className="lights-confirm" role="alert">
          {fppNotes.map((f, i) => (
            <p key={i}>
              {f.controller} ({f.ip}) is {f.detail}. Its output and this page’s would both reach the lights.
            </p>
          ))}
          <div className="lights-confirm-actions">
            <button type="button" className="btn" onClick={lights.onSendAnyway}>
              Send anyway
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => lights.onSwitch(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {!v.needsConfirm && fppNotes.length > 0 && (
        <ul className="status-list lights-fpp">
          {fppNotes.map((f, i) => (
            <li key={i}>
              <span className="status-name">
                {f.controller} <span className="lights-ip">{f.ip}</span>
              </span>
              <span className="status-reason">{f.state === 'playing' ? `Was ${f.detail} when last asked.` : f.state === 'unreachable' ? `Could not check whether it is playing: ${f.detail}.` : `Not checked: ${f.detail}.`}</span>
            </li>
          ))}
        </ul>
      )}
      {v.notice && (
        <div className="lights-notice" role="status">
          <p>{v.notice}</p>
          <button type="button" className="btn btn-quiet" onClick={lights.onDismissNotice}>
            Dismiss
          </button>
        </div>
      )}
      <ul className="scene-list">
        <li className="scene-row">
          <div className="scene-head">
            <label className="scene-label" htmlFor="lights-offset">
              Lights offset
            </label>
            <span className="lights-offset">
              <input
                id="lights-offset"
                type="number"
                inputMode="numeric"
                step={5}
                min={-OFFSET_LIMIT_MS}
                max={OFFSET_LIMIT_MS}
                value={offsetText}
                aria-describedby="lights-offset-hint"
                onChange={(e) => {
                  setOffsetText(e.target.value);
                  const n = Number(e.target.value);
                  if (e.target.value.trim() !== '' && Number.isFinite(n)) lights.onOffset(n);
                }}
                onBlur={() => setOffsetText(String(v.offsetMs))}
              />
              ms
            </span>
          </div>
          <p className="scene-hint" id="lights-offset-hint">
            Moves the lights against the sound while playing: a positive number makes them later, a negative one earlier. Paused, the lights show the frame on screen. Kept in this browser.
          </p>
        </li>
      </ul>
      {v.on && <LightsNumbers view={v} title="Sending" />}
    </Drawer>
  );
}

// A credit the show on screen asks for (the demo's song, CC BY 4.0): text, and
// links shown as their address.
export type Credit = readonly (string | { href: string })[];

function CreditText({ credit }: { credit: Credit }) {
  return (
    <p className="status-credit">
      {credit.map((part, i) =>
        typeof part === 'string' ? (
          part
        ) : (
          <a key={i} href={part.href} target="_blank" rel="noopener noreferrer">
            {part.href}
          </a>
        ),
      )}
    </p>
  );
}

// ------------------------------------------------------------------ what is still on its way

// "Loading the skull 40%", bottom left, above the bar or, while it hides, where
// it was: the show plays on, so this is all it says of it.
function ArrivingLineView({ line, hidden }: { line: ArrivingLine; hidden: boolean }) {
  return (
    <div className={hidden ? 'arriving is-low' : 'arriving'}>
      {/* The percent is the bar's value, so a screen reader is not told of each one. */}
      <span aria-hidden="true">{line.text}</span>
      <span className="arriving-bar" role="progressbar" aria-label={line.begun} aria-valuemin={0} aria-valuemax={100} aria-valuenow={line.percent}>
        <span style={{ width: `${line.percent}%` }} />
      </span>
    </div>
  );
}

// Says when a part of the show starts to load and when it is here, in a live
// region that is there before either. One that failed has a note of its own.
function ArrivingAnnouncer({ arriving }: { arriving: readonly Arriving[] }) {
  const line = arrivingLine(arriving);
  const stopped = arriving.some((a) => a.state !== 'loading');
  const [said, setSaid] = useState('');
  const last = useRef<string | undefined>(undefined);
  const begun = line?.begun;
  const over = useRef('');
  if (line) over.current = line.over;
  useEffect(() => {
    if (begun !== undefined) setSaid(begun);
    else if (last.current !== undefined) setSaid(stopped ? '' : over.current);
    last.current = begun;
  }, [begun, stopped]);
  return (
    <p className="sr-only" role="status" aria-live="polite">
      {said}
    </p>
  );
}

// What failed to download, or is held back, with the button that downloads it:
// the note over the scene can be dismissed, and this stays.
function ArrivingStatus({ arriving, onFetch }: { arriving: readonly Arriving[]; onFetch(what: Arriving['what']): void }) {
  if (arriving.length === 0) return null;
  const line = arrivingLine(arriving);
  return (
    <section className="status-group">
      <h3 className="status-title">Downloads</h3>
      <ul className="status-list">
        {line && <li>{line.text}</li>}
        {arriving.map((a) => {
          const note = arrivingNote(a);
          return (
            note && (
              <li key={a.what} className="status-download">
                <span>{note.text}</span>
                <button type="button" className="btn" onClick={() => onFetch(a.what)}>
                  {note.action}
                </button>
              </li>
            )
          );
        })}
      </ul>
    </section>
  );
}

function StatusDrawer({ state, lights, credit, onFetch, onClose }: { state: PlayerState; lights?: LiveView; credit?: Credit; onFetch(what: Arriving['what']): void; onClose(): void }) {
  const r = state.report;
  const notStored = r ? [...r.notStored, ...r.partlyStored].map((m) => ({ text: m.name, reason: m.reason })) : state.notStored.map((n) => ({ text: n }));
  return (
    <Drawer title="Status" onClose={onClose}>
      <ArrivingStatus arriving={state.arriving} onFetch={onFetch} />
      {lights?.on && <LightsNumbers view={lights} title="Sending to lights" />}
      {credit && (
        <section className="status-group">
          <h3 className="status-title">Music</h3>
          <CreditText credit={credit} />
        </section>
      )}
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
      {r && <StatusList title="Inactive models, lights not drawn" items={r.inactive.map((n) => ({ text: n }))} />}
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
  onStepFrame(direction: 1 | -1): void; // one frame forward or back
  onRecord(): void; // starts or stops recording
  onSeek(seconds: number): void;
  // The buttons that seek as their keys do: 'start', 'prevSection', 'nextSection'.
  onSeekKey(id: KeyId): void;
  // The wheel device the camera last detected, for the shortcut sheet.
  wheelDevice(): WheelDevice | null;
  onScrubbing(active: boolean): void;
  onSpeed(speed: number): void;
  onVolume(volume: VolumeSettings): void;
  onCamera(name: string | null): void; // null: Free
  onLook(look: Look): void;
  onScene(changes: Partial<SceneSettings>): void;
  onControls(changes: Partial<ControlSettings>): void; // the gesture speeds
  onPickModel(name: string): void; // selects and flies to it
  onClearSelection(): void;
  onResetView(): void; // flies back to the chosen camera
  // The Models drawer's filter, for the / key.
  filterRef: RefObject<HTMLInputElement | null>;
  onHover(inside: boolean): void;
  // Each prop's Lamp choice and Aim in the Models drawer; absent, none.
  lamps?: Omit<LampControls, 'look' | 'aiming' | 'onLook'>;
  // The Scene drawer's "Reload when files change" switch; absent, none.
  reload?: ReloadSwitch;
  // Send to lights, on the dev server only; absent, no Lights button.
  lights?: LightsControls;
  // The shortcut sheet's "Take the tour": closes the sheet and starts the tour.
  onStartTour?(): void;
  // A credit for the show on screen, in the Status drawer; absent, none.
  credit?: Credit;
  // Downloads a part of the show that failed to come, or was held back.
  onFetch(what: Arriving['what']): void;
}

export interface ReloadSwitch {
  on: boolean;
  onChange(on: boolean): void;
  // False: what is on screen cannot reload (picked files). Absent, not known.
  watchable?: boolean;
  // The dev server's show can reload as well; the hint says so only then.
  devShow?: boolean;
}

// While a flood prop is being aimed: which light the next click aims, over
// the scene whatever drawer is open, with Stop. Esc stops it ahead of the
// drawer closing or the view flying back (a capture listener), but what sits
// inside those keeps its own Esc: the shortcut sheet and a menu close first,
// and a search or filter with text clears first.
//
// The bar goes when aiming ends: with focus in it, focus moves first to the
// prop's Aim button in the Models drawer, else to the Models button. What a
// screen reader hears comes from AimingAnnouncer, which is always there.
function AimingBar({ aiming, onStop, focusAfter }: { aiming: AimingState; onStop(): void; focusAfter(model: string): HTMLElement | null | undefined }) {
  const ref = useRef<HTMLDivElement>(null);
  const stop = (): void => {
    if (ref.current?.contains(document.activeElement)) focusAfter(aiming.model)?.focus({ preventScroll: true });
    onStop();
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (escTakenInside(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      stopRef.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div ref={ref} className={aiming.missed ? 'aiming-bar is-missed' : 'aiming-bar'} data-tour-avoid="" role="group" aria-label="Aiming flood lamps">
      <p className="aiming-text">{aimingText(aiming)}</p>
      <button type="button" className="btn btn-small" onClick={stop} aria-keyshortcuts="Escape">
        Stop
      </button>
    </div>
  );
}

// Whether Esc belongs to something open inside the page before aiming: a
// modal dialog (the shortcut sheet, wherever focus is), a menu, or a text
// field with text to clear.
export function escTakenInside(target: EventTarget | null): boolean {
  if (document.querySelector('[role="dialog"][aria-modal="true"]')) return true;
  const t = target instanceof Element ? target : null;
  if (t?.closest('[role="menu"]')) return true;
  if (t instanceof HTMLTextAreaElement) return t.value !== '';
  return t instanceof HTMLInputElement && t.type !== 'range' && t.type !== 'checkbox' && t.type !== 'radio' && t.value !== '';
}

// Says each step of aiming, and its end, in a live region that is there
// before aiming starts, so the first line is read too.
function AimingAnnouncer({ aiming }: { aiming: AimingState | undefined }) {
  const [said, setSaid] = useState('');
  const last = useRef<AimingState | undefined>(undefined);
  useEffect(() => {
    if (aiming) setSaid(aimingText(aiming));
    else if (last.current) setSaid(`Done aiming ${last.current.model}.`);
    last.current = aiming;
  }, [aiming]);
  return (
    <p className="sr-only" role="status" aria-live="polite">
      {said}
    </p>
  );
}

export function PlayerChrome(p: PlayerChromeProps) {
  const s = p.state;
  const idx = sectionIndexAt(p.sections, msOf(s.time));
  const sectionLabel = idx >= 0 ? p.sections[idx].label : '';
  const hasSections = p.sections.length > 0;
  const toggle = (panel: Panel): void => p.onPanel(p.panel === panel ? 'none' : panel);
  // The Scene drawer opens at its top from the Scene button, at Controls from
  // the shortcut sheet's link.
  const [sceneAtControls, setSceneAtControls] = useState(false);
  const openControls = (): void => {
    setSceneAtControls(true);
    p.onPanel('scene');
  };
  const skippedCount = s.skipped.length + s.notStored.length;
  const selected = s.selectedModel === undefined ? undefined : (p.models.find((m) => m.name === s.selectedModel) ?? { name: s.selectedModel });
  // Where focus goes when Clear takes the selection bar away under it.
  const modelsButton = useRef<HTMLButtonElement>(null);
  const readout = clockReadout(s);
  const arriving = arrivingLine(s.arriving, s.speed);
  // How far the bar's controls reach up from the bottom (its height less the
  // faded top padding), as --bar-controls on the element holding the bar and
  // the drawers, so a drawer ends just above the controls however many rows
  // they wrap to (a phone held either way, sections or none).
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = barRef.current;
    const host = bar?.parentElement;
    if (!bar || !host) return;
    const measure = (): void => {
      const reach = bar.offsetHeight - parseFloat(getComputedStyle(bar).paddingTop);
      host.style.setProperty('--bar-controls', `${Math.round(reach)}px`);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(bar, { box: 'border-box' });
    measure();
    return () => {
      ro.disconnect();
      host.style.removeProperty('--bar-controls');
    };
  }, []);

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

      {selected && (
        <SelectionBar
          model={selected}
          hidden={p.hidden}
          canReset
          onResetView={p.onResetView}
          onClear={p.onClearSelection}
          onHover={p.onHover}
          focusAfterClear={() => (p.panel === 'models' ? p.filterRef.current : modelsButton.current)}
        />
      )}

      <div
        ref={barRef}
        className={p.hidden ? 'bar is-hidden' : 'bar'}
        role="region"
        aria-label="Player controls"
        onPointerEnter={() => p.onHover(true)}
        onPointerLeave={() => p.onHover(false)}
      >
        <div className="bar-row" data-tour-clear="">
          <div className="transport">
            <button
              type="button"
              className="btn icon-btn"
              onClick={() => p.onSeekKey('start')}
              aria-label="Back to the start"
              aria-keyshortcuts={ariaKeys('start')}
              title={`Back to the start (${keys('start')})`}
            >
              <Icon d={START} />
            </button>
            {hasSections && (
              <button
                type="button"
                className="btn icon-btn"
                onClick={() => p.onSeekKey('prevSection')}
                aria-label="Previous section"
                aria-keyshortcuts={ariaKeys('prevSection')}
                title={`Previous section (${keys('prevSection')})`}
              >
                <Icon d={PREV_SECTION} />
              </button>
            )}
            <FrameStepButton state={s} direction={-1} onStep={p.onStepFrame} />
            <button
              type="button"
              className="btn icon-btn play-btn"
              data-tour="play"
              onClick={p.onToggle}
              aria-label={s.playing ? 'Pause' : 'Play'}
              aria-keyshortcuts={ariaKeys('play')}
              title={`${s.playing ? 'Pause' : 'Play'} (${keys('play')})`}
            >
              <Icon d={s.playing ? PAUSE : PLAY} />
            </button>
            <FrameStepButton state={s} direction={1} onStep={p.onStepFrame} />
            {hasSections && (
              <button
                type="button"
                className="btn icon-btn"
                onClick={() => p.onSeekKey('nextSection')}
                aria-label="Next section"
                aria-keyshortcuts={ariaKeys('nextSection')}
                title={`Next section (${keys('nextSection')})`}
              >
                <Icon d={NEXT_SECTION} />
              </button>
            )}
            <p className="clock" aria-label={readout.label}>
              <ClockLine now={readout.now} total={readout.total} />
              {readout.wide && (
                <>
                  <span className="clock-frame">{readout.frame}</span>
                  <ClockLine now={readout.wide.now} total={readout.total} reserve />
                  <span className="clock-frame clock-reserve" aria-hidden="true">
                    {readout.wide.frame}
                  </span>
                </>
              )}
            </p>
            <RecordControl state={s} onRecord={p.onRecord} />
          </div>

          <div className="view-controls">
            <VolumeControl volume={s.volume} onVolume={p.onVolume} />
            <SpeedMenu speed={s.speed} open={p.panel === 'speed'} onOpen={(o) => p.onPanel(o ? 'speed' : 'none')} onChoose={p.onSpeed} />
            <LookToggle look={s.look} onLook={p.onLook} />
            <CameraMenu cameras={s.cameras} current={s.cameraName} free={p.freeCamera} open={p.panel === 'camera'} onOpen={(o) => p.onPanel(o ? 'camera' : 'none')} onChoose={p.onCamera} />
            <button ref={modelsButton} type="button" className="btn chip" data-tour="models" aria-expanded={p.panel === 'models'} onClick={() => toggle('models')}>
              Models <span className="chip-count">{p.models.length}</span>
            </button>
            <button
              type="button"
              className="btn chip"
              aria-expanded={p.panel === 'scene'}
              onClick={() => {
                setSceneAtControls(false);
                toggle('scene');
              }}
            >
              Scene
            </button>
            {p.lights && (
              <button
                type="button"
                className={p.lights.view.on ? 'btn chip lights-chip is-on' : 'btn chip lights-chip'}
                aria-expanded={p.panel === 'lights'}
                aria-label={p.lights.view.on ? 'Lights, sending' : 'Lights'}
                title={p.lights.view.on ? 'Sending to the lights' : 'Send this sequence to the lights'}
                onClick={() => toggle('lights')}
              >
                {p.lights.view.on && <span className="lights-dot" aria-hidden="true" />}
                Lights
              </button>
            )}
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
              <button type="button" className="btn chip" data-tour="sequences" aria-expanded={p.panel === 'sequences'} onClick={() => toggle('sequences')}>
                Sequences
              </button>
            )}
            <button
              type="button"
              className="btn icon-btn help-btn"
              data-tour="help"
              aria-haspopup="dialog"
              aria-expanded={p.panel === 'help'}
              aria-label="Keys and gestures"
              aria-keyshortcuts={ariaKeys('help')}
              title={`Keys and gestures (${keys('help')})`}
              onClick={() => toggle('help')}
            >
              <Icon d={KEYBOARD} evenOdd />
            </button>
          </div>
        </div>
        <Timeline state={s} sections={p.sections} beats={p.beats} onSeek={p.onSeek} onScrubbing={p.onScrubbing} />
      </div>

      {/* The bar hides while playing; the recording indicator stays. Stop comes back with the bar on any pointer move, and R works throughout. */}
      {p.hidden && s.recording.active && <RecordStatus state={s} extra="record-float" />}
      {/* Not over an open menu, which on a phone reaches the chips' place. */}
      {p.panel !== 'camera' && p.panel !== 'speed' && <RateChips lights={p.lights?.view} screen={s.screenRate} hidden={p.hidden} />}

      {arriving && <ArrivingLineView line={arriving} hidden={p.hidden} />}
      <ArrivingAnnouncer arriving={s.arriving} />

      {p.lamps && <AimingAnnouncer aiming={s.aiming} />}
      {s.aiming && p.lamps && (
        <AimingBar
          aiming={s.aiming}
          onStop={p.lamps.onStopAim}
          focusAfter={(model) =>
            Array.from(document.querySelectorAll<HTMLElement>('[data-aim-for]')).find((b) => b.dataset.aimFor === model) ?? modelsButton.current
          }
        />
      )}

      {p.panel === 'models' && (
        <ModelsDrawer
          models={p.models}
          selected={s.selectedModel}
          canReset={p.freeCamera || s.selectedModel !== undefined}
          filterRef={p.filterRef}
          lamps={p.lamps && { ...p.lamps, look: s.look, flat: s.layout2d, aiming: s.aiming, onLook: p.onLook }}
          onPick={p.onPickModel}
          onResetView={p.onResetView}
          onClose={() => p.onPanel('none')}
        />
      )}
      {p.panel === 'scene' && (
        <SceneDrawer
          scene={s.scene}
          controls={s.controls}
          look={s.look}
          flat={s.layout2d}
          atControls={sceneAtControls}
          onScene={p.onScene}
          onControls={p.onControls}
          onLook={p.onLook}
          reload={p.reload}
          onClose={() => p.onPanel('none')}
        />
      )}
      {p.panel === 'status' && <StatusDrawer state={s} lights={p.lights?.view} credit={p.credit} onFetch={p.onFetch} onClose={() => p.onPanel('none')} />}
      {p.panel === 'lights' && p.lights && <LightsDrawer lights={p.lights} onClose={() => p.onPanel('none')} />}
      {p.panel === 'help' && (
        <ShortcutHelp
          mac={MAC}
          wheel={p.wheelDevice()}
          notchPercent={s.controls.wheelPercent}
          flat={s.layout2d}
          onOpenControls={openControls}
          onStartTour={p.onStartTour}
          onClose={() => p.onPanel('none')}
        />
      )}
    </>
  );
}
