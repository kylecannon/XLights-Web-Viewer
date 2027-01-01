// "Send to lights" (src/web/live.ts) in the controls: the Lights drawer, the
// bar's Lights button, the sending figures in Status, and the chip that says
// the lights fall behind. On the dev server only, as LightsGuard.tsx is:
// app.tsx hands these in as LightsControls.parts under import.meta.hot, so no
// build holds them. Their styles are in lights-guard.css, which the guard
// renders.

import { useEffect, useState } from 'react';
import { fpsText } from '../frame-rate.ts';
import { lightsChipText, OFFSET_LIMIT_MS, routedText } from '../live.ts';
import type { LiveView } from '../live.ts';
import { Drawer, StatusList } from './PlayerChrome.tsx';
import type { LightsControls } from './PlayerChrome.tsx';

export function LightsButton({ view, open, onClick }: { view: LiveView; open: boolean; onClick(): void }) {
  return (
    <button
      type="button"
      className={view.on ? 'btn chip lights-chip is-on' : 'btn chip lights-chip'}
      aria-expanded={open}
      aria-label={view.on ? 'Lights, sending' : 'Lights'}
      title={view.on ? 'Sending to the lights' : 'Send this sequence to the lights'}
      onClick={onClick}
    >
      {view.on && <span className="lights-dot" aria-hidden="true" />}
      Lights
    </button>
  );
}

// The amber chip, while the lights fall behind (view.behind).
export function LightsRate({ view }: { view: LiveView }) {
  const w = view.behind;
  if (!w) return null;
  const title = `The lights got ${fpsText(w.achievedFps)} frames a second over ${Math.round(w.windowMs / 1000)} s, of ${fpsText(w.targetFps)}: ${w.late} late, ${w.skipped} skipped. The computer was too busy to send every frame on time. This clears after 3 s of full rate.`;
  return (
    <span className="rate-chip" role="status" title={title}>
      {lightsChipText(w)}
    </span>
  );
}

function ms(n: number): string {
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ms`;
}

// The sending figures, in the Lights drawer and in Status while the switch is on.
export function LightsNumbers({ view, title }: { view: LiveView; title: string }) {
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

export function LightsDrawer({ lights, onClose }: { lights: LightsControls; onClose(): void }) {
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
