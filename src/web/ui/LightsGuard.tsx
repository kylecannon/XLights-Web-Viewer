// Send to lights' two guards, on the dev server only (app.tsx hands this in
// as LightsControls.Guard under import.meta.hot, so no build holds it, nor
// its styles, which come in as a string and render with it):
//
// - The confirmation, every time the switch goes on: another player sending
//   to the same controllers (FPP, xLights, another tab) fights this one, so
//   it says that, lists the controllers that will get data, any reached
//   through a router (a send there tells nothing of the lights getting it),
//   any whose sends were refused when last switched on and why, and what
//   each FPP is doing, and sends nothing until Send to lights. A modal dialog: focus
//   starts on Cancel, Tab stays inside, Esc and a press outside cancel, and
//   focus goes back to the switch. No key reaches the player while it is open.
// - While this page sends (showsSending): a red frame around the whole view
//   and a red label at its top centre that says so, why it matters, and Stop.
//   A DOM layer over the canvas, so recordings and the faithful look never
//   hold it. Everything else along the top moves down below the label.

import { useId, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { routedText, showsConfirm, showsSending } from '../live.ts';
import type { LiveView } from '../live.ts';
import type { FppCheck } from '../live-protocol.ts';
import { useModalFocus, wrapTab } from './hooks.ts';
import type { LightsControls } from './PlayerChrome.tsx';
import css from './lights-guard.css?inline';

export function LightsGuard({ lights }: { lights: LightsControls }) {
  const v = lights.view;
  return (
    <>
      <style>{css}</style>
      <p className="sr-only" role="status">
        {showsSending(v) ? 'Sending to the lights.' : ''}
      </p>
      {showsSending(v) && <SendingFrame onStop={() => lights.onSwitch(false)} />}
      {showsConfirm(v) && <ConfirmDialog view={v} onConfirm={lights.onConfirm} onCancel={lights.onCancel} />}
    </>
  );
}

function fppLine(f: FppCheck): { text: string; busy: boolean } {
  const who = `${f.controller} (${f.ip})`;
  switch (f.state) {
    case 'playing':
      return { text: `${who} is ${f.detail}. Stop it first, or both reach the lights.`, busy: true };
    case 'idle':
      return { text: `${who} is idle.`, busy: false };
    case 'unreachable':
      return { text: `${who} could not be asked whether it is playing: ${f.detail}.`, busy: false };
    default:
      return { text: `${who} was not asked whether it is playing: ${f.detail}.`, busy: false };
  }
}

function ConfirmDialog({ view, onConfirm, onCancel }: { view: LiveView; onConfirm(): void; onCancel(): void }) {
  const ref = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();

  // Focus on Cancel, and back to where it was (the switch) when the dialog goes.
  useModalFocus(cancelRef);

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    // Nothing behind the dialog hears a key: not the player's shortcuts, not
    // the drawer's Esc. A button's own Enter and Space still press it.
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!e.repeat) onCancel();
      return;
    }
    wrapTab(e, ref.current);
  };

  const fpp = view.confirmCheck === 'answered' ? (view.fpp ?? []) : [];
  // Destinations whose sends were refused when last switched on, and why: the
  // same again is likely unless the cause was fixed.
  const refused = (view.destinations ?? []).filter((d) => d.failed > 0 && d.error);
  return (
    <div
      className="help-veil lights-guard-veil"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <section ref={ref} className="help lights-guard-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={bodyId} tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id={titleId} className="lights-guard-title">
          Send this show to the lights?
        </h2>
        <div className="lights-guard-body">
          <p id={bodyId} className="lights-guard-warning">
            If FPP, xLights or another viewer tab is also sending to these controllers, the lights will flicker as the two fight over them. Stop the other player
            first.
          </p>
          <h3 className="status-title">
            These controllers get data <span className="status-count">{view.targets.length}</span>
          </h3>
          <ul className="status-list">
            {view.targets.map((t, i) => (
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
          {view.override && <p className="drawer-note lights-override">Test setting XLWV_DDP_TARGET: every packet goes to {view.override} instead.</p>}
          {(view.routed ?? []).map((r) => (
            <p key={r.destination} className="drawer-note lights-routed">
              {routedText(r)}
            </p>
          ))}
          {refused.length > 0 && (
            <ul className="lights-guard-fpp lights-guard-refused">
              {refused.map((d) => (
                <li key={d.destination} className="is-busy">
                  When last switched on, sending to {d.destination} ({d.controllers.join(', ')}) failed: {d.error}.{d.hint ? ` ${d.hint}` : ''}
                </li>
              ))}
            </ul>
          )}
          {view.confirmCheck === 'asking' && <p className="lights-guard-fpp">Asking the FPP player whether it is playing…</p>}
          {fpp.length > 0 && (
            <ul className="lights-guard-fpp">
              {fpp.map((f, i) => {
                const line = fppLine(f);
                return (
                  <li key={i} className={line.busy ? 'is-busy' : undefined}>
                    {line.text}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="lights-guard-actions">
          <button ref={cancelRef} type="button" className="btn btn-quiet" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="btn lights-guard-go" onClick={onConfirm}>
            Send to lights
          </button>
        </div>
      </section>
    </div>
  );
}

// The frame and the label. The label's height, with a gap, is --lights-strip
// on the interface's root, the room the top bars move down by (the stylesheet).
function SendingFrame({ onStop }: { onStop(): void }) {
  const labelRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const label = labelRef.current;
    const root = label?.closest<HTMLElement>('.xlwv');
    if (!label || !root) return;
    const measure = (): void => {
      root.style.setProperty('--lights-strip', `${Math.round(label.offsetTop + label.offsetHeight + 6)}px`);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(label);
    measure();
    return () => {
      ro.disconnect();
      root.style.removeProperty('--lights-strip');
    };
  }, []);
  const stop = (): void => {
    // Stop goes with the label: focus moves to the bar's Lights button first.
    if (labelRef.current?.contains(document.activeElement)) document.querySelector<HTMLElement>('.lights-chip')?.focus({ preventScroll: true });
    onStop();
  };
  return (
    <div className="lights-guard-sending">
      <div className="lights-guard-edge" aria-hidden="true" />
      <section ref={labelRef} className="lights-guard-label" data-tour-avoid="" aria-label="Sending to lights">
        <span className="lights-guard-dot" aria-hidden="true" />
        <p className="lights-guard-text">
          <strong>Sending to lights</strong>
          <span>Other players on these controllers will conflict</span>
        </p>
        <button type="button" className="btn btn-small lights-guard-stop" onClick={stop} aria-label="Stop sending to the lights">
          Stop
        </button>
      </section>
    </div>
  );
}
