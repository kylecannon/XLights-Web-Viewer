// The first screen, when nothing is loaded and no show folder is open.

import { Notices } from './Notices.tsx';

export interface OpenScreenProps {
  dragging: boolean;
  devShowAvailable: boolean;
  busy?: string; // what is loading
  error?: string;
  onRetry?(): void; // Try again, beside the error
  onPickFolder(): void;
  onPickFiles(): void;
  onOpenDevShow(): void;
}

export function OpenScreen(p: OpenScreenProps) {
  return (
    <main className={p.dragging ? 'open is-dragging' : 'open'} aria-labelledby="open-title">
      <div className="open-drop">
        <h1 id="open-title" className="open-title">
          Drop your xLights show folder or a .fseq here
        </h1>
        <p className="open-lede">
          The viewer plays sequences xLights has already rendered, in your own layout, with the song. Nothing leaves this computer.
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
        {p.busy && (
          <p className="open-status" role="status">
            {p.busy}
          </p>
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
