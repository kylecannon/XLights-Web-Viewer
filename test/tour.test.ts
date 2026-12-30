// The tour (src/web/ui/tour.ts, Tour.tsx): its steps point at controls that
// exist, its captions are short and name only keys that are bound, its card
// lands where it should at every window size, and it never starts by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { SHORTCUTS } from '../src/web/ui/shortcuts.ts';
import { anchorShown, CARD_MAX_WIDTH, EDGE, GAP, isNarrow, otherViews, placeCard, RING_PAD, stepAnnouncement, TOUR_FOCUS_FALLBACK, TOUR_STEPS, tourStarts, tourSteps } from '../src/web/ui/tour.ts';
import { CAMERA_NAMES } from '../src/web/demo/cameras.ts';
import type { TourContext } from '../src/web/ui/tour.ts';

const UI = path.resolve(import.meta.dirname, '../src/web/ui');
const VIEWS = otherViews([...CAMERA_NAMES, 'Default']); // the demo's
const CONTEXTS: TourContext[] = [
  { coarse: false, sections: true, views: VIEWS },
  { coarse: false, sections: false, views: VIEWS },
  { coarse: true, sections: true, views: VIEWS },
  { coarse: true, sections: false, views: VIEWS },
];

function uiSources(): string {
  return fs
    .readdirSync(UI)
    .filter((f) => f.endsWith('.tsx'))
    .map((f) => fs.readFileSync(path.join(UI, f), 'utf8'))
    .join('\n');
}

test('tour: every anchor, and the focus fallback, is a data-tour attribute in the interface', () => {
  const src = uiSources();
  const anchors = [...new Set(TOUR_STEPS.map((s) => s.anchor).filter((a) => a !== undefined)), TOUR_FOCUS_FALLBACK];
  assert.deepEqual(anchors, ['timeline', 'camera', 'look', 'models', 'help', 'sequences', 'play']);
  for (const a of anchors) assert.ok(src.includes(`data-tour="${a}"`), `data-tour="${a}"`);
});

test('tour: seven steps or fewer, each caption 160 characters or fewer in every variant', () => {
  assert.equal(TOUR_STEPS.length, 7);
  for (const c of CONTEXTS) {
    for (const s of TOUR_STEPS) {
      const text = s.text(c);
      assert.ok(text.length <= 160, `${s.title}: ${text.length}`);
      assert.ok(s.title.length > 0 && !/[.!]$/.test(s.title));
    }
  }
  assert.match(TOUR_STEPS[0].text(CONTEXTS[0]), /section of the song/);
  assert.doesNotMatch(TOUR_STEPS[0].text(CONTEXTS[1]), /section/);
  assert.match(TOUR_STEPS[1].text(CONTEXTS[0]), /scroll to zoom/);
  assert.match(TOUR_STEPS[1].text(CONTEXTS[2]), /pinch to zoom/);
  assert.equal(stepAnnouncement(3, CONTEXTS[0]), `Step 4 of 7. Two looks. ${TOUR_STEPS[3].text(CONTEXTS[0])}`);
  // Touch first: no keys, no clicks, no scrolling.
  for (const c of CONTEXTS.filter((x) => x.coarse)) {
    for (const s of TOUR_STEPS) {
      const text = s.text(c);
      assert.doesNotMatch(text, /\bSpace\b|(^|\s)[L/?](\s|\.|,|$)|\bclick|\bscroll/i, `${s.title}: ${text}`);
    }
  }
});

test('tour: the Camera step names two of the show\'s saved cameras, and is left out of a show with one or none', () => {
  const c = CONTEXTS[0];
  assert.equal(stepAnnouncement(2, c), "Step 3 of 7. Saved views. Camera holds this show's saved views. Try Singer or Bells.");
  // Of the Camera menu's list: past the first, without xLights' own at the end.
  assert.deepEqual(otherViews(['Front', 'Default']), []);
  assert.deepEqual(otherViews(['All models', 'Default']), []);
  assert.deepEqual(otherViews(['All models']), [], 'a 2D show');
  assert.deepEqual(otherViews(['Front', 'Roof', 'Street', 'Default']), ['Roof', 'Street']);
  const text = (views: string[]): string | undefined => tourSteps({ ...c, views }).find((s) => s.anchor === 'camera')?.text({ ...c, views });
  assert.equal(text(['Roof']), "Camera holds this show's saved views. Try Roof.");
  assert.equal(text(['A saved camera with a very long name', 'Roof']), "Camera holds this show's saved views. Try Roof.");
  assert.equal(text(['A saved camera with a very long name']), "Camera holds this show's saved views.");
  for (const views of [[], undefined]) {
    const steps = tourSteps({ ...c, views });
    assert.deepEqual(steps, TOUR_STEPS.filter((s) => s.anchor !== 'camera'));
    assert.match(stepAnnouncement(2, { ...c, views }), /^Step 3 of 6\. Two looks\./);
  }
});

test('tour: every key a caption names is bound in shortcuts.ts', () => {
  const bound = (key: string): boolean => SHORTCUTS.some((s) => s.kind === 'key' && s.id !== undefined && s.combos.some((c) => c.key.toLowerCase() === key.toLowerCase()));
  const names: Record<string, string> = { Space: ' ', L: 'l', '/': '/', '?': '?' };
  const named = new Set<string>();
  for (const c of CONTEXTS) {
    for (const s of TOUR_STEPS) {
      const text = s.text(c);
      if (/\bSpace\b/.test(text)) named.add('Space');
      if (/(^|\s)L(\s|\.|,)/.test(text)) named.add('L');
      if (/(^|\s)\/(\s|\.|,)/.test(text)) named.add('/');
      if (/(^|\s)\?(\s|\.|,)/.test(text)) named.add('?');
    }
  }
  assert.deepEqual([...named].sort(), ['/', '?', 'L', 'Space']);
  for (const n of named) assert.ok(bound(names[n]), `${n} is bound`);
});

test('placeCard: wide, above the anchor and centred on it, kept inside the window', () => {
  const vp = { width: 1400, height: 900 };
  const card = { width: 360, height: 150 };
  const a = { top: 800, left: 600, width: 100, height: 36 };
  const p = placeCard(a, card, vp);
  assert.equal(p.docked, false);
  assert.equal(p.left, 600 + 50 - 180);
  assert.equal(p.top, 800 - RING_PAD - GAP - 150);
  // Near the right edge: pulled in.
  const r = placeCard({ top: 800, left: 1370, width: 24, height: 24 }, card, vp);
  assert.equal(r.left, 1400 - EDGE - CARD_MAX_WIDTH);
  const l = placeCard({ top: 800, left: 2, width: 24, height: 24 }, card, vp);
  assert.equal(l.left, EDGE);
});

test('placeCard: an anchor among the controls puts the card above all of them', () => {
  const vp = { width: 1400, height: 900 };
  const card = { width: 360, height: 180 };
  const a = { top: 838, left: 28, width: 1344, height: 38 }; // the timeline
  assert.equal(placeCard(a, card, vp, 716).top, 716 - GAP - 180);
  // An anchor above the controls' top is placed by its own top.
  assert.equal(placeCard({ top: 400, left: 600, width: 40, height: 40 }, card, vp, 716).top, 400 - RING_PAD - GAP - 180);
});

test('placeCard: no room above goes below; no anchor goes to the top third', () => {
  const vp = { width: 1400, height: 900 };
  const card = { width: 360, height: 150 };
  const below = placeCard({ top: 40, left: 600, width: 100, height: 30 }, card, vp);
  assert.equal(below.top, 40 + 30 + RING_PAD + GAP);
  const none = placeCard(null, card, vp);
  assert.equal(none.docked, false);
  assert.equal(none.top, 300 - 75);
  assert.equal(none.left, (1400 - 360) / 2);
});

test('placeCard: narrow or short windows dock the card at the top, clear of the controls and of a bar at the top', () => {
  assert.ok(isNarrow({ width: 390, height: 844 }));
  assert.ok(isNarrow({ width: 720, height: 900 }));
  assert.ok(isNarrow({ width: 1400, height: 520 }));
  assert.ok(!isNarrow({ width: 721, height: 521 }));
  for (const vp of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    assert.deepEqual(placeCard({ top: 700, left: 20, width: 300, height: 30 }, { width: 366, height: 170 }, vp), { top: 12, left: 12, docked: true });
    assert.deepEqual(placeCard(null, { width: 366, height: 170 }, vp), { top: 12, left: 12, docked: true });
  }
  const tall = { width: 390, height: 844 };
  const card = { width: 366, height: 204 };
  // The phone upright: the controls start at 466; the selection bar ends at 94.
  assert.equal(placeCard(null, card, tall, 466).top, 12);
  assert.equal(placeCard(null, card, tall, 466, 94).top, 94 + GAP, 'below the selection bar');
  // A bar too low to go under and stay clear of the controls: as high as fits.
  assert.equal(placeCard(null, card, tall, 466, 300).top, 466 - GAP - 204);
  // The phone sideways: the compact card fits above the controls at 150.
  const wide = { width: 844, height: 390 };
  assert.equal(placeCard(null, { width: 820, height: 100 }, wide, 150).top, 12);
  assert.equal(placeCard(null, { width: 820, height: 100 }, wide, 150, 90).top, 150 - GAP - 100, 'between the bar and the controls');
  // Nothing fits: the top.
  assert.equal(placeCard(null, { width: 820, height: 170 }, wide, 150).top, 12);
});

test('placeCard: an open panel moves a wide card to its free side, else sends it away; a docked card always goes away', () => {
  const vp = { width: 1024, height: 700 };
  const card = { width: 360, height: 183 };
  const models = { top: 600, left: 450, width: 120, height: 40 }; // centred: the card lands at 330..690
  const drawer = { top: 16, left: 626, width: 382, height: 484 };
  assert.equal(placeCard(models, card, vp, 520).left, 330);
  const moved = placeCard(models, card, vp, 520, undefined, drawer);
  assert.equal(moved.away, undefined);
  assert.equal(moved.left, 626 - GAP - 360, 'left of the drawer');
  // A drawer on the left: to its right.
  const right = placeCard(models, card, vp, 520, undefined, { top: 16, left: 16, width: 382, height: 484 });
  assert.equal(right.left, 16 + 382 + GAP);
  // Nowhere to go: away.
  assert.equal(placeCard(models, card, vp, 520, undefined, { top: 16, left: 200, width: 640, height: 484 }).away, true);
  // Not in its way: left alone.
  assert.equal(placeCard(models, card, vp, 520, undefined, { top: 16, left: 626, width: 382, height: 100 }).left, 330);
  // Docked: away whenever a panel is open.
  assert.equal(placeCard(null, card, { width: 390, height: 844 }, 466, undefined, { top: 16, left: 14, width: 360, height: 442 }).away, true);
});

test('anchorShown: an anchor with no size or off the window gets no ring', () => {
  const vp = { width: 1000, height: 800 };
  assert.equal(anchorShown(null, vp), false);
  assert.equal(anchorShown({ top: 10, left: 10, width: 0, height: 20 }, vp), false);
  assert.equal(anchorShown({ top: 900, left: 10, width: 40, height: 20 }, vp), false);
  assert.equal(anchorShown({ top: 10, left: -60, width: 40, height: 20 }, vp), false);
  assert.equal(anchorShown({ top: 10, left: 10, width: 40, height: 20 }, vp), true);
});

test('tour start: only a new tourRequest starts it, never the value present at mount or the same value again', () => {
  // What App does: the value at mount is seen; each later value is checked.
  const run = (atMount: number | undefined, later: (number | undefined)[]): number => {
    let seen = atMount;
    let starts = 0;
    for (const v of [atMount, ...later]) {
      if (tourStarts(seen, v)) {
        seen = v;
        starts++;
      }
    }
    return starts;
  };
  assert.equal(run(undefined, []), 0, 'a first visit');
  assert.equal(run(undefined, [undefined, undefined]), 0, 're-renders');
  assert.equal(run(3, [3, 3]), 0, 'a value present at mount');
  assert.equal(run(undefined, [1]), 1, 'Take the tour');
  assert.equal(run(undefined, [1, 1, 1]), 1, 'the same request again');
  assert.equal(run(undefined, [1, 2]), 2, 'Take the tour twice');
});

test('tour start: nothing about the tour is stored, and only two places start it', () => {
  for (const f of ['tour.ts', 'Tour.tsx']) {
    const src = fs.readFileSync(path.join(UI, f), 'utf8');
    assert.doesNotMatch(src, /localStorage|sessionStorage|indexedDB|document\.cookie|keepStored|browserStore/, f);
  }
  const app = fs.readFileSync(path.join(UI, 'App.tsx'), 'utf8');
  assert.equal(app.match(/setTour\(0\)/g)?.length, 1, 'startTour alone sets step 0');
  assert.equal(app.match(/startTour\b/g)?.length, 4, 'declared, used by the tourRequest effect (twice) and passed to the sheet');
  const page = fs.readFileSync(path.join(UI, '../app.tsx'), 'utf8');
  assert.equal(page.match(/\{ tourRequest:/g)?.length, 1, 'the page sends tourRequest in one place');
  // build.tour: asked for when the demo opened, or by Take the tour while it was made.
  assert.match(page, /if \(build\.tour\) ui\.update\(\{ tourRequest: \+\+tourRequests \}\)/);
  assert.match(page, /onOpenDemo: \(\) => openDemo\(false\)/);
  assert.match(page, /onTakeTour: \(\) => openDemo\(true\)/);
});
