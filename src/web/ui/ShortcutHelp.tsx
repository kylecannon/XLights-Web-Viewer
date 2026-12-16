// The shortcut sheet: every key, mouse, trackpad and touch control, grouped,
// from the list the key handler uses (shortcuts.ts). Opened with ? or the
// keyboard button in the bar; Esc, ?, Close or a click outside closes it. A
// link under the wheel line opens the Scene drawer at its gesture speeds, and
// one beside it closes the sheet and starts the tour (tour.ts). The licence
// line (Notices.tsx) closes it.
//
// A modal dialog: focus moves into it when it opens, Tab stays inside it, and
// focus goes back to where it was when it closes. App.tsx lets no other key
// act while it is open.

import { useId, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { WheelDevice } from '../camera.ts';
import { useModalFocus, wrapTab } from './hooks.ts';
import { Notices } from './Notices.tsx';
import { formatCombo, formatGesture, SHORTCUT_GROUPS, sheetKey, shownShortcuts, wheelLine } from './shortcuts.ts';
import type { Device, Shortcut, ShortcutGroup } from './shortcuts.ts';

const DEVICE_ORDER: Device[] = ['Mouse', 'Trackpad', 'Touch'];

// Keys first, then mouse, trackpad and touch, each in list order; for a 2D
// show (flat) as they work there.
function rowsOf(group: ShortcutGroup, flat: boolean): Shortcut[] {
  const rows = shownShortcuts(flat).filter((s) => s.group === group);
  const rank = (s: Shortcut): number => (s.kind === 'key' ? 0 : 1 + DEVICE_ORDER.indexOf(s.device));
  return rows.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map((x) => x.s);
}

export function ShortcutHelp({
  mac,
  wheel,
  notchPercent,
  flat = false,
  onOpenControls,
  onStartTour,
  onClose,
}: {
  mac: boolean;
  wheel: WheelDevice | null;
  notchPercent: number; // how far a wheel notch zooms now
  flat?: boolean; // a 2D show: nothing turns the view
  onOpenControls(): void; // closes the sheet and opens the Scene drawer at Controls
  onStartTour?(): void; // closes the sheet and starts the tour; absent, no link
  onClose(): void;
}) {
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();

  // Focus in, and back to where it was (the keyboard button, or the page)
  // when the sheet goes.
  useModalFocus(ref);

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    const act = sheetKey(e);
    if (act) {
      e.preventDefault();
      e.stopPropagation();
      if (act === 'close') onClose();
      return;
    }
    wrapTab(e, ref.current);
  };

  return (
    <div
      className="help-veil"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section ref={ref} className="help" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown}>
        <header className="help-head">
          <h2 id={titleId} className="help-title">
            Keys and gestures
          </h2>
          <button type="button" className="btn btn-quiet" onClick={onClose} aria-label="Close keys and gestures">
            Close
          </button>
        </header>
        <p className="help-wheel" role="status">
          {wheelLine(wheel, notchPercent, flat)}
        </p>
        <p className="help-controls">
          <button type="button" className="help-link" onClick={onOpenControls}>
            Adjust gesture speeds in Scene &gt; Controls
          </button>
          {onStartTour && (
            <button type="button" className="help-link" onClick={onStartTour}>
              Take the tour
            </button>
          )}
        </p>
        <div className="help-body" tabIndex={0} aria-label="Shortcuts">
          {SHORTCUT_GROUPS.map((g) => (
            <section key={g} className="help-group" aria-label={g}>
              <h3 className="help-group-title">{g}</h3>
              <ul className="help-list">
                {rowsOf(g, flat).map((s, i) => (
                  <li key={i} className="help-row">
                    <span className="help-how">
                      {s.kind === 'key' ? (
                        s.combos.map((c, j) => (
                          <span key={j}>
                            {j > 0 && <span className="help-or"> or </span>}
                            <kbd className="help-key">{formatCombo(c, mac)}</kbd>
                          </span>
                        ))
                      ) : (
                        <>
                          <span className="help-device">{s.device}</span> {formatGesture(s, mac)}
                        </>
                      )}
                    </span>
                    <span className="help-what">{s.what}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <Notices className="help-notices" />
      </section>
    </div>
  );
}
