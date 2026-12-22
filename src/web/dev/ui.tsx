// The interface on FakePlayer: a 400 s stand-in song with 24 sections and a
// beat track, so the app can be seen and screenshotted without a show.
// Open at /dev/ui.html under `pnpm dev`.
//
// Query:
//   ?screen=player (default) | list | open   which screen to start on
//   &dev=1                                   offer "Open the show this server was started with"
//   &play=0                                  start paused (it plays by default)
//   &t=<seconds>                             start at a time
//   &sections=<n>                            how many sections (default 24; 0 for none)
//   &duration=<seconds>                      the song's length (default 400)
//   &wheel=trackpad | mouse                  the wheel device the shortcut sheet reports
//   &tour=<1-6>                              start the tour at that step
//   &arriving=loading | failed | held        a Skull's meshes on their way, or not
//
// While playing, the chrome hides after 3 s without input: move the pointer
// before a screenshot, or load with ?play=0&t=<seconds> to keep it up.
//
// window.__ui: { player, ui } for browser checks; player.calls lists every
// command the app sent.

import { msOf, sectionIndexAt } from '../../core/timing.ts';
import { FakePlayer } from '../ui/fake-player.ts';
import { mountApp } from '../ui/mount.tsx';
import type { CatalogueEntry } from '../ui/player-like.ts';
import { bandColours } from '../ui/bands.ts';

const params = new URLSearchParams(location.search);
const screen = params.get('screen') ?? 'player';
const wheel = params.get('wheel');
const player = new FakePlayer({
  loaded: screen === 'player',
  label: 'Demo sequence 3',
  sections: params.has('sections') ? Number(params.get('sections')) : undefined,
  duration: params.has('duration') ? Number(params.get('duration')) : undefined,
  wheel: wheel === 'trackpad' || wheel === 'mouse' ? wheel : null,
});

const catalogue: CatalogueEntry[] =
  screen === 'open'
    ? []
    : Array.from({ length: 14 }, (_, i) => ({
        id: `seq-${i + 1}`,
        name: `Demo sequence ${i + 1}`,
        folder: i < 9 ? 'Sequences' : 'Sequences/Older',
        size: 2_000_000 + ((i * 7_654_321) % 90_000_000),
        hasAudio: i % 5 !== 4,
      }));

const root = document.getElementById('ui');
if (!root) throw new Error('missing #ui');

let currentId = screen === 'player' ? 'seq-3' : undefined;
const ui = mountApp(root, {
  player,
  catalogue,
  currentId,
  devShowAvailable: params.get('dev') === '1',
  onPickFolder: () => console.info('[dev] pick folder'),
  onPickFiles: () => console.info('[dev] pick files'),
  onDrop: (dt) => console.info(`[dev] drop: ${dt.items.length} item(s)`),
  onOpenDevShow: () => console.info('[dev] open the dev show'),
  onOpenDemo: () => console.info('[dev] open the demo show'),
  onTakeTour: () => console.info('[dev] take the tour'),
  onChooseSequence: (entry) => {
    currentId = entry.id;
    ui.update({ currentId });
    void player.loadLabel(entry.name);
  },
});
(window as unknown as { __ui: unknown }).__ui = { player, ui };

const arriving = params.get('arriving');
if (arriving === 'loading' || arriving === 'failed' || arriving === 'held') {
  player.setArriving([{ what: 'meshes', label: 'the skull', got: 213_000, total: 533_485, state: arriving, ...(arriving === 'failed' ? { error: 'HTTP 503' } : {}) }]);
}
if (params.has('t')) player.seek(Number(params.get('t')));
if (screen === 'player' && params.get('play') !== '0') player.play();

// The tour, started as app.tsx starts it (a new tourRequest once the app has
// mounted; one sent before is the value at mount, which never starts it),
// then moved on to the step asked for with its own Next button.
const tourAt = Number(params.get('tour'));
if (screen === 'player' && Number.isInteger(tourAt) && tourAt >= 1) {
  const start = (): void => {
    if (!document.querySelector('[data-tour="play"]')) {
      setTimeout(start, 50);
      return;
    }
    ui.update({ tourRequest: 1 });
    let left = tourAt - 1;
    const next = (): void => {
      if (left-- <= 0) return;
      document.querySelector<HTMLButtonElement>('[data-tour-card] .btn-primary')?.click();
      setTimeout(next, 50);
    };
    setTimeout(next, 100);
  };
  start();
}

// A row of stand-in lights coloured by the section playing, pulsing on the
// beat, so a screenshot has something under the chrome.
const canvas = document.getElementById('view') as HTMLCanvasElement;
const g = canvas.getContext('2d');
const draw = (): void => {
  requestAnimationFrame(draw);
  if (!g) return;
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr);
  const h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  g.fillStyle = '#060912';
  g.fillRect(0, 0, w, h);
  const s = player.getState();
  if (s.frameCount === 0) return;
  const t = player.liveTime();
  const sections = player.timing()[0]?.layers[0] ?? [];
  const colours = bandColours(sections);
  const i = sectionIndexAt(sections, msOf(t));
  const colour = i >= 0 ? colours[i] : '#f3ead9';
  const beat = 1 - ((t * 2) % 1); // 120 bpm
  const count = 48;
  for (let k = 0; k < count; k++) {
    const x = ((k + 0.5) / count) * w;
    const y = h * 0.42 + Math.sin(k / 3 + t) * h * 0.04;
    const on = (k + Math.floor(t * 4)) % 3 !== 0;
    g.globalAlpha = on ? 0.35 + 0.65 * beat : 0.12;
    g.fillStyle = colour;
    g.beginPath();
    g.arc(x, y, 6 * dpr, 0, Math.PI * 2);
    g.fill();
  }
  g.globalAlpha = 1;
};
requestAnimationFrame(draw);
