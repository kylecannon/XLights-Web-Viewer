// The viewer on the dev server (playwright.config.ts, project chromium; the
// tests tagged @smoke also run in Firefox and WebKit when installed): the
// render gate, the demo show, opening a show both ways, an Image whose
// picture is missing, and the keys.
// Every test also fails on a console error or exception (helpers.ts).

import path from 'node:path';
import fs from 'node:fs';
import type { Page } from '@playwright/test';
import { chooseFiles, expect, liveTime, playerState, test, waitFirstFrame, waitReady } from './helpers.ts';
import { GALLERY_DIR, SERVER_SHOW } from './paths.ts';
import { GALLERY_PICTURE, gallerySlug } from './gallery.ts';

const SHOW_NAME = 'E2E Fake Show';
const SHOW_MODELS = 24; // tools/fake-show.ts at 2,000 nodes, seed 7 (e2e/shows.ts)

test('the render gate passes exactly', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'the gate is measured in Chromium');
  await page.goto('/dev/gate.html');
  // 252 lights in each of three pixel styles
  await expect(page.locator('#result')).toHaveText(/^PASS\s+exact 756\/756\s/, { timeout: 30_000 });
});

test('the demo show plays with its sections, volume and credit @smoke', async ({ page }) => {
  // GitHub's runners draw it in software, on some a frame in over ten seconds:
  // a small window, since nothing here looks at the picture, and long waits.
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 640, height: 400 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  // From the first frame, not once the Skull is here: the bar hides 3 s into
  // the show.
  await waitFirstFrame(page, 80_000);
  expect((await playerState(page)).playing).toBe(true);

  // The clock moves.
  const t0 = await liveTime(page);
  await expect.poll(() => liveTime(page), { timeout: 40_000 }).toBeGreaterThan(t0 + 0.5);

  // Section names: the title bar's current one and the timeline's bands.
  await expect(page.locator('.show-section')).not.toBeEmpty();
  await expect(page.locator('.tl-band-label').first()).not.toBeEmpty();

  // Paused, the bar stays up (it hides while playing).
  await page.locator('body').press('Space');
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();

  // The volume slider and M.
  await page.getByRole('slider', { name: 'Volume' }).fill('40');
  await expect.poll(async () => (await playerState(page)).volume.level).toBe(40);
  const mute = page.getByRole('button', { name: 'Mute', exact: true });
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await page.locator('body').press('m');
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  expect((await playerState(page)).volume).toEqual({ level: 40, muted: true });
  await page.locator('body').press('m');
  await expect(mute).toHaveAttribute('aria-pressed', 'false');

  // The song's credit in Status.
  await page.getByRole('button', { name: /^Status/ }).click();
  const status = page.getByRole('complementary', { name: 'Status' });
  await expect(status).toContainText('"Jingle Bells" Kevin MacLeod (incompetech.com)');
  await expect(status.getByRole('link', { name: 'https://creativecommons.org/licenses/by/4.0/' })).toBeVisible();
});

// One of everything the viewer draws (test/demo-yard.test.ts), and nothing to
// say about any of it: no model skipped, no picture, mesh, font or lamp missing.
test('the demo show draws all of its yard, the Skull too, with nothing to report', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  await waitReady(page, 45_000);
  expect((await playerState(page)).skipped).toEqual([]);
  const report = await page.evaluate(() => (window as unknown as { __xlwv: { state(): { report?: { summary: string[]; notes: string[] } } } }).__xlwv.state().report);
  expect(report?.summary[1]).toMatch(/^157 models drawn, .*, 2 meshes, 5 other view objects$/);
  expect(report?.notes).toEqual([]);
});

// The demo takes longer to make than the bar waits before it hides, so the
// wait starts with the show (src/web/ui/hooks.ts useIdle).
test('the demo opens with its controls on screen, and they hide 3 s later', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  await page.waitForFunction(() => document.querySelector('.bar') !== null, undefined, { timeout: 45_000 });
  await page.waitForFunction(() => (window as unknown as { __xlwv: { state(): { playing: boolean } } }).__xlwv.state().playing);
  const from = Date.now();
  await expect(page.locator('.bar')).not.toHaveClass(/is-hidden/);
  await expect(page.locator('.bar')).toHaveClass(/is-hidden/, { timeout: 10_000 });
  expect(Date.now() - from).toBeGreaterThan(2000);
});

// Firefox holds the audio clock still for a whole task, so a song started in
// the task that put the show on screen starts as late as that task had run by
// then: 0.1 s, which a song still downloading skips when more of it takes over
// (src/web/app.tsx openDemo).
test('the demo starts its song in a task after the one that loads the show', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const w = window as unknown as { __xlwv: { player: { subscribe(fn: (s: { status: string }) => void): void } }; __sameTask: boolean[] };
    w.__sameTask = [];
    let loading = false;
    let loaded = false;
    w.__xlwv.player.subscribe((s) => {
      if (loaded || s.status !== 'ready') return;
      loaded = loading = true;
      setTimeout(() => (loading = false));
    });
    const { start } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (...args) {
      w.__sameTask.push(loading);
      start.apply(this, args);
    };
  });
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  await waitFirstFrame(page, 45_000);
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  expect((await page.evaluate(() => (window as unknown as { __sameTask: boolean[] }).__sameTask))[0]).toBe(false);
});

test('on a phone every item of the Camera and Speed menus is inside the window, and the frame-rate chip moves no button', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  await waitFirstFrame(page, 45_000);
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
  await page.locator('body').press('Space'); // paused, the bar stays up
  for (const [width, height] of [[430, 932], [390, 844], [360, 740], [320, 568], [844, 390]]) {
    await page.setViewportSize({ width, height });
    for (const [name, items] of [['Camera', 8], ['Speed', 9]] as const) {
      await page.getByRole('button', { name: new RegExp(`^${name}:`) }).click();
      const menu = page.getByRole('menu', { name });
      await expect(menu.getByRole('menuitemradio')).toHaveCount(items);
      for (const box of await menu.getByRole('menuitemradio').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))) {
        expect(box.left, `${name} at ${width} px`).toBeGreaterThanOrEqual(12);
        expect(box.right, `${name} at ${width} px`).toBeLessThanOrEqual(width - 12);
      }
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
    }
  }

  // The chip as a slow computer brings it up, with the meter that would take
  // it away again held.
  await page.setViewportSize({ width: 390, height: 844 });
  const places = (): Promise<unknown> => page.locator('.bar button').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  const before = await places();
  await page.evaluate(() => {
    const player = (window as unknown as { __xlwv: { player: { readMeter(): void; update(c: object): void } } }).__xlwv.player;
    player.readMeter = () => {};
    player.update({ screenRate: { shownFps: 27, dueFps: 40, refreshHz: 60, capped: false } });
  });
  const chip = page.getByText('Screen 27 of 40 fps');
  await expect(chip).toBeVisible();
  expect(await places()).toEqual(before);
  const at = (await chip.boundingBox())!;
  const bar = (await page.locator('.bar-row').boundingBox())!;
  expect(at.x).toBeGreaterThanOrEqual(0);
  expect(at.x + at.width).toBeLessThanOrEqual(390);
  expect(at.y + at.height, 'over the controls').toBeLessThanOrEqual(bar.y);
});

// An upright window sees the yard from about 10,900 away, where a panel 3 units
// in front of a wall needs the near plane moved out to be told from it
// (src/web/camera.ts fittedDepthProjection): else the walls come out in
// stripes and the sign's posts show through it.
test('on a phone held upright the demo\'s sign hides its posts and its walls have no stripes', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the demo show' }).click();
  await waitReady(page, 45_000);
  await page.locator('body').press('Space');
  await page.getByRole('button', { name: 'xLights', exact: true }).click();
  await expect.poll(async () => (await playerState(page)).look).toBe('faithful');
  const png = (await canvasShot(page)).toString('base64');
  // Runs of points along things that are all one colour, by the yard's own
  // coordinates (src/web/demo/places.ts, yard.ts): the board under its words,
  // the dark metal over the upper left window, and the timber.
  const colours = await page.evaluate(
    async ([b64, runs]) => {
      const { view, proj } = (window as unknown as { __xlwv: { player: { matrices(): { view: Float64Array; proj: Float64Array } } } }).__xlwv.player.matrices();
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
      const c = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      c.drawImage(image, 0, 0);
      const px = c.getImageData(0, 0, image.width, image.height).data;
      const through = (m: Float64Array, p: number[]): number[] => [0, 1, 2, 3].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r] * p[3]);
      return runs.map(([a, b]) =>
        Array.from({ length: 200 }, (_, k) => {
          const v = through(proj, through(view, [...a.map((q, i) => q + ((b[i] - q) * k) / 199), 1]));
          const x = Math.floor(((v[0] / v[3] + 1) / 2) * image.width);
          const y = Math.floor(((1 - v[1] / v[3]) / 2) * image.height);
          return Array.from(px.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 3));
        }),
      );
    },
    [
      png,
      [
        [[-645, 657, 118], [-175, 657, 118]],
        [[-920, 589, 143], [-590, 589, 143]],
        [[-230, 330, 146], [-230, 570, 146]],
      ],
    ] as [string, [number[], number[]][]],
  );
  await page.close();
  const [board, metal, timber] = colours;
  expect(board.filter(([r, g, b]) => !(r > 40 && r > 2 * Math.max(g, b))), 'the board is red all along').toEqual([]);
  expect(metal.filter((c) => Math.max(...c) > 90), 'the metal is dark all along').toEqual([]);
  expect(timber.filter(([r, , b]) => !(r > 1.3 * b)), 'the timber is brown all the way up').toEqual([]);
});

// On a slow connection the demo plays the start of its song while the rest
// downloads (src/web/audio.ts grow): this browser must decode an MP3 cut off
// anywhere to the same samples as the whole file, but for the last few, which
// PARTIAL_CUT_S leaves out. A browser that fails this would be heard to blip
// each time the song grows.
const demoSong = `/@fs${path.resolve(import.meta.dirname, '../src/web/demo/jingle-bells.mp3')}`;
const audioModule = `/@fs${path.resolve(import.meta.dirname, '../src/web/audio.ts')}`;

test('the start of the demo\'s song decodes to the samples the whole song has there @smoke', async ({ page }) => {
  await page.goto('/');
  const found = await page.evaluate(
    async ([song, module]) => {
      const { PARTIAL_CUT_S } = (await import(module)) as typeof import('../src/web/audio.ts');
      const file = await (await fetch(song)).arrayBuffer();
      const out: { rate: number; cut: number; seconds: number; differ: number; from: number }[] = [];
      for (const rate of [44100, 48000]) {
        const ctx = new OfflineAudioContext(2, 1, rate);
        const whole = await ctx.decodeAudioData(file.slice(0));
        for (const cut of [160_055, 200_000, 733_333]) {
          const part = await ctx.decodeAudioData(file.slice(0, cut));
          const n = Math.floor((part.duration - PARTIAL_CUT_S) * rate);
          let differ = 0;
          let from = -1;
          for (let c = 0; c < 2; c++) {
            const a = whole.getChannelData(c);
            const b = part.getChannelData(c);
            for (let i = 0; i < n; i++) {
              const d = Math.abs(a[i] - b[i]);
              if (d > 1e-4 && from < 0) from = i;
              if (d > differ) differ = d;
            }
          }
          out.push({ rate, cut, seconds: n / rate, differ, from });
        }
      }
      return out;
    },
    [demoSong, audioModule] as const,
  );
  for (const f of found) {
    // 20,014 bytes a second.
    expect(f.seconds, `${f.cut} bytes at ${f.rate} Hz`).toBeGreaterThan(f.cut / 20_014 - 0.2);
    expect(f.differ, `${f.cut} bytes at ${f.rate} Hz, from sample ${f.from}`).toBeLessThan(1e-4);
  }
});

// The real AudioClock on the real AudioContext, heard at the song bus sample by
// sample while the song grows twice: what comes out is the song, with no
// sample missing, repeated or out of place.
test('the demo\'s song grows while it plays with every sample in its place', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'read through a ScriptProcessorNode, checked in Chromium');
  await page.goto('/');
  await page.mouse.click(5, 5); // sound needs a gesture
  const got = await page.evaluate(
    async ([song, module]) => {
      const { AudioClock, sharedAudioContext, songBus } = (await import(module)) as typeof import('../src/web/audio.ts');
      const file = new Uint8Array(await (await fetch(song)).arrayBuffer());
      const ctx = sharedAudioContext();
      await ctx.resume();
      const whole = (await ctx.decodeAudioData(file.slice().buffer)).getChannelData(0);
      const clock = new AudioClock();
      await clock.load(new Blob([file.slice(0, 160_055)]), false);
      const heard: Float32Array[] = [];
      const ear = ctx.createScriptProcessor(4096, 2, 1);
      ear.onaudioprocess = (e): void => void heard.push(e.inputBuffer.getChannelData(0).slice());
      songBus(ctx).connect(ear);
      ear.connect(ctx.destination);
      const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
      clock.seek(3);
      clock.play();
      const drift: number[] = [];
      for (const cut of [240_000, file.length]) {
        await wait(700);
        const before = clock.time;
        const at = performance.now();
        await clock.grow(new Blob([file.slice(0, cut)]), cut === file.length);
        drift.push(clock.time - before - (performance.now() - at) / 1000);
      }
      await wait(700);
      clock.dispose();
      ear.disconnect();
      // Where in the song the first loud stretch is from, then sample by sample.
      const all = new Float32Array(heard.length * 4096);
      heard.forEach((h, i) => all.set(h, i * 4096));
      const first = all.findIndex((x) => Math.abs(x) > 1e-3) + 2000;
      let from = -1;
      for (let s = Math.floor(2.9 * ctx.sampleRate); s < 3.2 * ctx.sampleRate && from < 0; s++) {
        let same = true;
        for (let k = 0; same && k < 400; k++) same = Math.abs(whole[s + k] - all[first + k]) < 1e-5;
        if (same) from = s;
      }
      let n = 0;
      while (from >= 0 && first + n < all.length && Math.abs(whole[from + n] - all[first + n]) < 1e-5) n++;
      return { from, seconds: n / ctx.sampleRate, drift };
    },
    [demoSong, audioModule] as const,
  );
  expect(got.from, 'the song found in what was heard').toBeGreaterThan(0);
  expect(got.seconds, 'the same samples, past both changes').toBeGreaterThan(1.8);
  for (const d of got.drift) expect(Math.abs(d)).toBeLessThan(0.02);
});

// What a loaded copy of the server's show must show: its name, every model
// in the Models drawer, and nothing skipped in Status.
async function expectShowLoaded(page: import('@playwright/test').Page): Promise<void> {
  await waitReady(page);
  await expect(page.locator('.show-title')).toHaveText(SHOW_NAME);
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText(`Models ${SHOW_MODELS}`);
  await page.getByRole('button', { name: /^Models/ }).click();
  await expect(page.getByRole('complementary', { name: 'Models' })).toContainText('FS ');
  await page.getByRole('button', { name: 'Close models' }).click();
  await page.getByRole('button', { name: /^Status/ }).click();
  const status = page.getByRole('complementary', { name: 'Status' });
  await expect(status).toContainText('None: every model is drawn.');
  expect((await playerState(page)).skipped).toEqual([]);
}

test('a show opens from Choose files @smoke', async ({ page }) => {
  await page.goto('/');
  const seq = path.join(SERVER_SHOW, 'Sequences');
  await chooseFiles(page, [
    path.join(SERVER_SHOW, 'xlights_rgbeffects.xml'),
    path.join(SERVER_SHOW, 'xlights_networks.xml'),
    ...fs.readdirSync(seq).map((f) => path.join(seq, f)),
  ]);
  await expectShowLoaded(page);
});

// xLights draws a red box with a cross for an Image whose picture is not
// there; the viewer does too, and names the file in Status.
test('an Image whose picture is missing is named in Status', async ({ page }) => {
  await page.goto('/');
  const dir = path.join(GALLERY_DIR, gallerySlug('Image'));
  await chooseFiles(
    page,
    fs
      .readdirSync(dir)
      .filter((f) => f !== GALLERY_PICTURE.file)
      .map((f) => path.join(dir, f)),
  );
  await waitReady(page);
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 1');
  await page.getByRole('button', { name: /^Status/ }).click();
  await expect(page.getByRole('complementary', { name: 'Status' })).toContainText(`Image "E2E Image" needs ${GALLERY_PICTURE.file}, which is not in the show`);
});

// xLights' stb_image ignores EXIF; the browser turns a picture by it, JPEG and
// PNG both. A 4 x 2 picture marked Orientation 6 (turn 90 degrees) decodes 2 x 4
// as given and 4 x 2 through pictureAsStored, which the player decodes with
// (src/core/exif-orientation.ts).
test('a picture with an EXIF orientation decodes as stored', async ({ page }) => {
  await page.goto('/');
  // The module through the dev server, from outside its root (src/web).
  const moduleUrl = `/@fs${path.resolve(import.meta.dirname, '../src/core/exif-orientation.ts')}`;
  const sizes = await page.evaluate(async (url) => {
    const { pictureAsStored } = (await import(url)) as typeof import('../src/core/exif-orientation.ts');
    const canvas = new OffscreenCanvas(4, 2);
    const g = canvas.getContext('2d');
    if (!g) throw new Error('no 2D context');
    g.fillStyle = '#c04020';
    g.fillRect(0, 0, 4, 2);
    // Big-endian TIFF, one IFD entry: Orientation (0x0112), SHORT, 1, value 6.
    const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    const bytes = async (type: string): Promise<Uint8Array<ArrayBuffer>> => new Uint8Array(await (await canvas.convertToBlob({ type })).arrayBuffer());
    const jpeg = await bytes('image/jpeg');
    const app1 = [0xff, 0xe1, 0, 2 + 6 + tiff.length, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const turnedJpeg = Uint8Array.from([...jpeg.subarray(0, 2), ...app1, ...jpeg.subarray(2)]);
    const png = await bytes('image/png');
    const table = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
    const body = [0x65, 0x58, 0x49, 0x66, ...tiff]; // "eXIf" and its data
    let crc = 0xffffffff;
    for (const v of body) crc = table[(crc ^ v) & 255] ^ (crc >>> 8);
    crc = (crc ^ 0xffffffff) >>> 0;
    const chunk = [0, 0, 0, tiff.length, ...body, crc >>> 24, (crc >>> 16) & 255, (crc >>> 8) & 255, crc & 255];
    const turnedPng = Uint8Array.from([...png.subarray(0, 33), ...chunk, ...png.subarray(33)]); // after IHDR
    const size = async (b: Uint8Array<ArrayBuffer>): Promise<[number, number]> => {
      const bmp = await createImageBitmap(new Blob([b]), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
      const s: [number, number] = [bmp.width, bmp.height];
      bmp.close();
      return s;
    };
    return {
      jpeg: [await size(turnedJpeg), await size(pictureAsStored(turnedJpeg))],
      png: [await size(turnedPng), await size(pictureAsStored(turnedPng))],
    };
  }, moduleUrl);
  expect(sizes).toEqual({
    jpeg: [
      [2, 4],
      [4, 2],
    ],
    png: [
      [2, 4],
      [4, 2],
    ],
  });
});

// The gallery's Image and Label shows (e2e/gallery.ts): each model, which has
// no lights, is picked by its square, and a double-click selects it. Points
// are in the 1280 x 720 page, on the square's middle in each baseline.
for (const [type, x, y] of [
  ['Image', 640, 355],
  ['Label', 640, 355],
] as const) {
  test(`a lone ${type} model is picked and selected by its square`, async ({ page }) => {
    await page.goto('/');
    const dir = path.join(GALLERY_DIR, gallerySlug(type));
    await chooseFiles(
      page,
      fs.readdirSync(dir).map((f) => path.join(dir, f)),
    );
    await waitReady(page);
    const pick = (px: number, py: number): Promise<string | undefined> =>
      page.evaluate(([a, b]) => (window as unknown as { __xlwv: { player: { pick(x: number, y: number): string | undefined } } }).__xlwv.player.pick(a, b), [px, py]);
    expect(await pick(x, y)).toBe(`E2E ${type}`);
    expect(await pick(80, 80)).toBeUndefined();
    await page.mouse.dblclick(x, y);
    await expect
      .poll(async () => (await page.evaluate(() => (window as unknown as { __xlwv: { state(): { selectedModel?: string } } }).__xlwv.state())).selectedModel)
      .toBe(`E2E ${type}`);
  });
}

// The gallery's MotionParent shows (e2e/gallery.ts): the line of lights that
// follows the servo is picked and boxed where it is drawn, at rest and with
// the servo turned, never at the place it rests when it has moved, and its
// lights made flood lamps stand where they are drawn. Every sixth pixel of
// the 1280 x 720 page is tried. Then, in the turned show, the servo goes
// back to rest and turns again, frame by frame as playback draws them
// (Player's frame step: fillDmx, setMotion, followMotion), with the lamps
// set before the frames change: each state comes back exactly.
type MotionSeen = { box: number[][]; hits: string[]; lamps: { at: number[]; aim: number[] }[] };
function motionSeen(page: Page, servo: number[] | null): Promise<MotionSeen> {
  return page.evaluate((values) => {
    type Info = { name: string; xlId: string; displayAs: string; bboxMin: number[]; bboxMax: number[] };
    type Lamp = { position: number[]; direction: number[]; throw: number };
    type ShowLike = { motion: unknown; fillDmx(f: Uint8Array, g: unknown, ready: unknown, ms: number, meshes: unknown): void };
    const p = (
      window as unknown as {
        __xlwv: {
          player: {
            models(): Info[];
            pick(x: number, y: number): string | undefined;
            setPropSettings(s: (xlId: string) => { lamp?: string }): void;
            debug(): { frame: number };
            // the frame step's own parts, reached for this check
            rendererImpl: { floods(): Lamp[]; setDmx(g: unknown): void; setMotion(m: unknown): void };
            frames: { peek(n: number): Uint8Array | undefined };
            loadedShow: ShowLike;
            dmxGeometry: unknown;
            dmxReady: unknown;
            dmxMeshLookup: unknown;
            followMotion(s: ShowLike): void;
            dirty: boolean;
          };
        };
      }
    ).__xlwv.player;
    const line = p.models().find((m) => m.displayAs === 'Single Line');
    if (line === undefined) return { box: [], hits: [], lamps: [] };
    if (values === null) {
      // The line's lights as flood lamps.
      p.setPropSettings((id) => (id === line.xlId ? { lamp: 'flood' } : {}));
    } else {
      const data = (p.frames.peek(p.debug().frame) as Uint8Array).slice();
      data.set(values, 0); // the servo's two channels
      const s = p.loadedShow;
      s.fillDmx(data, p.dmxGeometry, p.dmxReady, 0, p.dmxMeshLookup);
      p.rendererImpl.setDmx(p.dmxGeometry);
      p.rendererImpl.setMotion(s.motion);
      p.followMotion(s);
      p.dirty = true;
    }
    const hits: string[] = [];
    for (let y = 0; y < 720; y += 6) for (let x = 0; x < 1280; x += 6) if (p.pick(x, y) === line.name) hits.push(`${x},${y}`);
    const lamps = p.rendererImpl.floods().map((f) => ({ at: f.position, aim: f.position.map((v, k) => v + f.direction[k] * f.throw) }));
    return { box: [line.bboxMin, line.bboxMax], hits, lamps };
  }, servo);
}

function expectNear(a: MotionSeen, b: MotionSeen): void {
  expect(a.hits).toEqual(b.hits);
  a.box.flat().forEach((v, i) => expect(Math.abs(v - b.box.flat()[i])).toBeLessThan(1e-3));
  expect(a.lamps.length).toBe(b.lamps.length);
  a.lamps.forEach((l, i) => [...l.at, ...l.aim].forEach((v, k) => expect(Math.abs(v - [...b.lamps[i].at, ...b.lamps[i].aim][k])).toBeLessThan(1e-3)));
}

// The view as drawn now, after two more animation frames, without the
// interface over it (the show's name differs between the two shows).
async function canvasShot(page: Page): Promise<Buffer> {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return page.locator('canvas').first().screenshot({ style: fs.readFileSync(path.join(import.meta.dirname, 'screenshot.css'), 'utf8') });
}

test('a follower of a moving part is picked, boxed and lit where the part has moved it', async ({ page }) => {
  const seen: Record<string, MotionSeen> = {};
  const shots: Record<string, Buffer> = {};
  for (const state of ['rest', 'turned']) {
    await page.goto('/');
    const dir = path.join(GALLERY_DIR, gallerySlug(`Motion Parent ${state}`));
    await chooseFiles(
      page,
      fs.readdirSync(dir).map((f) => path.join(dir, f)),
    );
    await waitReady(page);
    seen[state] = await motionSeen(page, null);
    shots[state] = await canvasShot(page);
  }
  const { rest, turned } = seen;
  expect(shots.turned.equals(shots.rest)).toBe(false);
  // In the turned show: back to rest, turned again (e2e/gallery.ts: channel 1
  // the turn, channel 2 its low byte), drawn as the shows' own first frames.
  expectNear(await motionSeen(page, [0, 1]), rest);
  expect((await canvasShot(page)).equals(shots.rest)).toBe(true);
  expectNear(await motionSeen(page, [192, 0]), turned);
  expect((await canvasShot(page)).equals(shots.turned)).toBe(true);
  expectNear(await motionSeen(page, [0, 1]), rest);
  // The lamps stand where the moved lights are, still aimed at the same points.
  expect(rest.lamps.length).toBeGreaterThan(0);
  expect(turned.lamps.length).toBe(rest.lamps.length);
  expect(turned.lamps.map((l) => l.at)).not.toEqual(rest.lamps.map((l) => l.at));
  turned.lamps.forEach((l, i) => l.aim.forEach((v, k) => expect(Math.abs(v - rest.lamps[i].aim[k])).toBeLessThan(1e-3)));
  expect(rest.hits.length).toBeGreaterThan(0);
  expect(turned.hits.length).toBeGreaterThan(0);
  expect(turned.box).not.toEqual(rest.box);
  const restSet = new Set(rest.hits);
  const turnedSet = new Set(turned.hits);
  // The spot the line rests at no longer picks it, and where it is drawn now does.
  expect(rest.hits.filter((h) => !turnedSet.has(h)).length).toBeGreaterThan(0);
  expect(turned.hits.filter((h) => !restSet.has(h)).length).toBeGreaterThan(0);
});

test('the server show opens @smoke', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the show this server was started with' }).click();
  await expectShowLoaded(page);
});

// The Lights parts come from files of their own that only the dev server hands
// the page (src/web/ui/LightsDrawer.tsx). Nothing is sent: the test cancels,
// and this server's destination is a port where nothing listens.
test('the Lights drawer opens with its switch off, and Cancel leaves it off', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the show this server was started with' }).click();
  await waitReady(page);
  await page.getByRole('button', { name: 'Lights', exact: true }).click();
  const drawer = page.getByRole('complementary', { name: 'Lights' });
  await expect(drawer).toContainText('every packet goes to 127.0.0.1:45379 instead');
  const onOff = drawer.getByRole('switch', { name: 'Send to lights' });
  await expect(onOff).toHaveAttribute('aria-checked', 'false');
  // Its styles came with it.
  expect(await drawer.locator('.lights-offset').evaluate((el) => getComputedStyle(el).display)).toBe('flex');
  await onOff.click();
  const ask = page.getByRole('dialog', { name: 'Send this show to the lights?' });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  await expect(onOff).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
});

test('the keys play, switch look, mute and seek @smoke', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the show this server was started with' }).click();
  await waitReady(page);
  const body = page.locator('body');

  expect((await playerState(page)).playing).toBe(false);
  await body.press('Space');
  await expect.poll(async () => (await playerState(page)).playing).toBe(true);
  await body.press('Space');
  await expect.poll(async () => (await playerState(page)).playing).toBe(false);

  const look = (await playerState(page)).look;
  await body.press('l');
  await expect.poll(async () => (await playerState(page)).look).not.toBe(look);
  await body.press('l');
  await expect.poll(async () => (await playerState(page)).look).toBe(look);

  await body.press('m');
  await expect.poll(async () => (await playerState(page)).volume.muted).toBe(true);
  await body.press('m');
  await expect.poll(async () => (await playerState(page)).volume.muted).toBe(false);

  const t0 = await liveTime(page);
  await body.press('ArrowRight');
  await expect.poll(() => liveTime(page)).toBeCloseTo(t0 + 5, 1);
  await body.press('ArrowRight');
  await expect.poll(() => liveTime(page)).toBeCloseTo(t0 + 10, 1);
  await body.press('ArrowLeft');
  await expect.poll(() => liveTime(page)).toBeCloseTo(t0 + 5, 1);
});
