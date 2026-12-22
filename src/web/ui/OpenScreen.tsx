// The first screen, when nothing is loaded and no show folder is open. The
// drop zone and the pickers are the main action; under the hint, a quiet row
// offers the demo show and the tour, for a visitor with no show at hand.
// Nothing here opens by itself.

import { Notices } from './Notices.tsx';

export interface OpenScreenProps {
  dragging: boolean;
  devShowAvailable: boolean;
  busy?: string; // what is loading
  // How far it has got, 0 to 1, as a bar under busy; null while that is not
  // known yet. Absent, no bar.
  progress?: number | null;
  error?: string;
  onRetry?(): void; // Try again, beside the error
  onPickFolder(): void;
  onPickFiles(): void;
  onOpenDevShow(): void;
  // The demo row shows only when both are given.
  onOpenDemo?(): void;
  onTakeTour?(): void;
  // The demo is being made: its button stops it (onOpenDemo again).
  demoBuilding?: boolean;
}

export function OpenScreen(p: OpenScreenProps) {
  return (
    <main className={p.dragging ? 'open is-dragging' : 'open'} aria-labelledby="open-title">
      <div className="open-drop">
        <h1 id="open-title" className="open-title">
          Drop your xLights show folder or a .fseq here
        </h1>
        <p className="open-lede">
          Plays the sequences xLights has rendered, in your own layout, with the song. See them as xLights draws them or as a night photograph of
          the house. Your files never leave this browser.
        </p>
        <div className="open-actions">
          <button type="button" className="btn btn-primary" onClick={p.onPickFolder}>
            Choose show folder
          </button>
          <button type="button" className="btn" onClick={p.onPickFiles}>
            Choose files
          </button>
          {p.devShowAvailable && (
            <button type="button" className="btn btn-quiet" onClick={p.onOpenDevShow}>
              Open the show this server was started with
            </button>
          )}
        </div>
        <p className="open-hint">
          A show folder holds <code>xlights_rgbeffects.xml</code>. With files, pick the <code>.fseq</code>, and add the layout, the song and the
          house <code>.obj</code> if you have them.
        </p>
        {p.onOpenDemo && p.onTakeTour && (
          <div className="open-demo">
            <span className="open-demo-lead">No show at hand?</span>
            <span className="open-demo-actions">
              <button type="button" className="btn" onClick={p.onOpenDemo}>
                {p.demoBuilding ? 'Stop building the demo' : 'Try the demo show'}
              </button>
              <button type="button" className="open-link" onClick={p.onTakeTour}>
                Take the tour
              </button>
            </span>
          </div>
        )}
        {p.busy && (
          <p className="open-status" role="status">
            {p.busy}
          </p>
        )}
        {p.busy && p.progress !== undefined && (
          <span
            className={p.progress === null ? 'open-progress is-unknown' : 'open-progress'}
            role="progressbar"
            aria-label="The demo show"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={p.progress === null ? undefined : Math.round(p.progress * 100)}
          >
            <span style={p.progress === null ? undefined : { width: `${p.progress * 100}%` }} />
          </span>
        )}
        {p.error && (
          <div className="open-error" role="alert">
            <p>{p.error}</p>
            {p.onRetry && (
              <button type="button" className="btn" onClick={p.onRetry}>
                Try again
              </button>
            )}
          </div>
        )}
        <Notices className="open-notices" />
      </div>
    </main>
  );
}
