// Mounts the app into an element over the canvas. The page keeps the player,
// the canvas and the file handling, and pushes catalogue changes with update().
//
//   const ui = mountApp(document.getElementById('ui')!, { player, ... });
//   ui.update({ catalogue, currentId });   // after a folder is opened
//   ui.unmount();

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import type { AppDeps } from './App.tsx';
import './app.css';

export type { AppDeps } from './App.tsx';
export type { CatalogueEntry, PlayerLike } from './player-like.ts';

export interface MountedApp {
  update(changes: Partial<AppDeps>): void;
  unmount(): void;
}

export function mountApp(root: HTMLElement, deps: AppDeps): MountedApp {
  const reactRoot = createRoot(root);
  let current: AppDeps = { ...deps };
  let mounted = true;
  const render = (): void => {
    reactRoot.render(
      <StrictMode>
        <App {...current} />
      </StrictMode>,
    );
  };
  render();
  return {
    update(changes) {
      if (!mounted) return;
      current = { ...current, ...changes };
      render();
    },
    unmount() {
      if (!mounted) return;
      mounted = false;
      reactRoot.unmount();
    },
  };
}
