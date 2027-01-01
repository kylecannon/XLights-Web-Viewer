// The drawing scenes (e2e/drawing.ts): each opened through Choose files and
// drawn in the xLights look from the gallery's camera, against its baseline
// in e2e/__screenshots__/<platform>/<renderer>/drawing-<scene>.png, with the
// gallery's tolerance (e2e/gallery.spec.ts). The shows in test/shows too, from
// the camera each opens on, against show-<folder>.png.

import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { chooseFiles, expect, playerState, seek, test, waitReady } from './helpers.ts';
import { GALLERY_CAMERA } from './gallery.ts';
import { BEAMS, BROKEN_MESHES, COPLANAR, OWN_STARTS, SCENES, sceneSlug, SHARED_PICTURE } from './drawing.ts';
import type { Coplanar } from './drawing.ts';
import { DRAWING_DIR, SHOWS_DIR } from './paths.ts';

const MAX_DIFF_PIXELS = 10;
const COLOUR_THRESHOLD = 0.01;
const HIDE_UI = path.join(import.meta.dirname, 'screenshot.css');

// Opens a show folder with this many models skipped, paused in a look.
async function openIn(page: Page, dir: string, look: 'faithful' | 'cinematic', skipped = 0): Promise<void> {
  await page.goto('/');
  await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
  await waitReady(page);
  expect((await playerState(page)).skipped).toHaveLength(skipped);
  await page.getByRole('button', { name: look === 'faithful' ? 'xLights' : 'Cinematic', exact: true }).click();
  await expect.poll(async () => (await playerState(page)).look).toBe(look);
  expect((await playerState(page)).playing).toBe(false);
}

// The sweep: the camera at these distances, straight on to (0, 200), from the
// scene filling the frame to a tenth of it.
const NEAR = 560;
const FAR = 9000;
const STEPS = 240;

// Draws the open show at each distance, evenly spaced as a zoom moves, and
// counts the pixels of one colour in each frame, read back before the page
// shows it.
async function sweep(page: Page, colour: Coplanar['top']): Promise<number[]> {
  return page.evaluate(
    ([near, far, steps, want]) => {
      interface Mats {
        view: Float64Array;
        proj: Float64Array;
      }
      interface Handle {
        player: {
          camera: { current(): object; set(c: object): void };
          matrices(): Mats;
          renderer: { render(view: Float64Array, proj: Float64Array): void; gl: WebGL2RenderingContext };
        };
      }
      const { player } = (window as unknown as { __xlwv: Handle }).__xlwv;
      const gl = player.renderer.gl;
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const px = new Uint8Array(w * h * 4);
      const from = player.camera.current();
      const counts: number[] = [];
      for (let k = 0; k < steps; k++) {
        const distance = -near * (far / near) ** (k / (steps - 1));
        player.camera.set({ ...from, posX: 0, posY: -200, posZ: 0, panX: 0, panY: 0, panZ: 0, zoom: 1, distance });
        const { view, proj } = player.matrices();
        player.renderer.render(view, proj);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
        let n = 0;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i];
          const g = px[i + 1];
          const b = px[i + 2];
          if (want === 'white' ? Math.min(r, g, b) > 170 : want === 'green' ? g > 60 && g > 2 * Math.max(r, b) : r > 60 && r > 2 * Math.max(g, b)) n++;
        }
        counts.push(n);
      }
      player.camera.set(from);
      return counts;
    },
    [NEAR, FAR, STEPS, colour] as const,
  );
}

// Every model of a 2D layout lies in one plane, which xLights' preview draws
// at one depth, so the later draw is on top at every zoom, all but the DMX
// shapes that stand in front of it (e2e/drawing.ts COPLANAR). These fail too
// when the renderer stops fitting its depth range to the layout
// (src/web/camera.ts flatDepthProjection).
for (const scene of COPLANAR) {
  test(`2D ${scene.name} at every zoom`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the sweep is measured in Chromium');
    const dir = path.join(DRAWING_DIR, sceneSlug(scene.name));
    await openIn(page, `${dir}-alone`, scene.look);
    const alone = await sweep(page, scene.top);
    await openIn(page, dir, scene.look);
    const got = await sweep(page, scene.top);
    // The model on top fills some of the frame at every distance, and no less
    // of it over the others than alone, but for its edges, which blend with
    // what is under them.
    expect(Math.min(...alone)).toBeGreaterThan(0);
    const lost = got.flatMap((n, k) => (n >= alone[k] * 0.9 - 2 ? [] : [`${k}: ${n} of ${alone[k]}`]));
    expect(lost, `${lost.length} of ${STEPS} distances`).toEqual([]);
  });
}

test('strings with start channels of their own draw as they do end to end', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'one browser is enough to compare in');
  const dir = path.join(DRAWING_DIR, sceneSlug(OWN_STARTS.name));
  const drawn: Buffer[] = [];
  for (const from of [dir, `${dir}-end-to-end`]) {
    await openIn(page, from, 'faithful');
    await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 2');
    drawn.push(await page.screenshot({ style: fs.readFileSync(HIDE_UI, 'utf8') }));
  }
  expect(drawn[0].equals(drawn[1]), 'the two pictures are the same').toBe(true);
});

// One picture file named by every kind of thing that draws one
// (e2e/drawing.ts SHARED_PICTURE): decoded once, one texture for each way it
// is drawn, and both gone when another show opens or the player closes.
test('a picture many things name is decoded once and shares its textures', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'one browser is enough to count in');
  interface Seen {
    bitmaps: ImageBitmap[];
    live: Set<WebGLTexture>;
  }
  // Counts the bitmaps decoded, and the textures of the picture's size alive.
  await page.addInitScript((size) => {
    const seen: Seen = { bitmaps: [], live: new Set() };
    (window as unknown as { __seen: Seen }).__seen = seen;
    const decode = window.createImageBitmap.bind(window) as (...a: unknown[]) => Promise<ImageBitmap>;
    (window as unknown as { createImageBitmap: unknown }).createImageBitmap = async (...a: unknown[]) => {
      const b = await decode(...a);
      seen.bitmaps.push(b);
      return b;
    };
    const gl = WebGL2RenderingContext.prototype;
    const upload = gl.texImage2D as (...a: unknown[]) => void;
    (gl as unknown as { texImage2D: unknown }).texImage2D = function (this: WebGL2RenderingContext, ...a: unknown[]) {
      upload.apply(this, a);
      const w = a.length === 6 ? (a[5] as { width: number }).width : a[3];
      if (w === size) seen.live.add(this.getParameter(this.TEXTURE_BINDING_2D) as WebGLTexture);
    };
    const free = gl.deleteTexture;
    gl.deleteTexture = function (this: WebGL2RenderingContext, t) {
      if (t) seen.live.delete(t);
      free.call(this, t);
    };
  }, SHARED_PICTURE.size);
  const seen = (): Promise<{ decoded: number; open: number; textures: number }> =>
    page.evaluate(() => {
      const s = (window as unknown as { __seen: Seen }).__seen;
      return { decoded: s.bitmaps.length, open: s.bitmaps.filter((b) => b.width > 0).length, textures: s.live.size };
    });

  const files = (slug: string): string[] => fs.readdirSync(path.join(DRAWING_DIR, slug)).map((f) => path.join(DRAWING_DIR, slug, f));
  await page.goto('/');
  await chooseFiles(page, files(sceneSlug(SHARED_PICTURE.name)));
  await waitReady(page);
  const notes = await page.evaluate(() => (window as unknown as { __xlwv: { state(): { report?: { notes: string[] } } } }).__xlwv.state().report?.notes);
  expect(notes).toEqual([]);
  // One texture for the Custom backgrounds, one for the two view objects, one
  // for the servos, one for the plain Images, and the grey picture and its
  // tint for the two Images in their node's colour.
  expect(await seen()).toEqual({ decoded: 1, open: 1, textures: 6 });

  await page.getByRole('button', { name: 'Sequences', exact: true }).click();
  await chooseFiles(page, files('transparency'));
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText('Models 2');
  await waitReady(page);
  expect(await seen()).toEqual({ decoded: 1, open: 0, textures: 0 });

  await page.getByRole('button', { name: 'Sequences', exact: true }).click();
  await chooseFiles(page, files(sceneSlug(SHARED_PICTURE.name)));
  await expect(page.getByRole('button', { name: /^Models/ })).toHaveText(`Models ${SHARED_PICTURE.models().length}`);
  await waitReady(page);
  expect(await seen()).toEqual({ decoded: 2, open: 1, textures: 6 });
  await page.evaluate(() => (window as unknown as { __xlwv: { player: { dispose(): void } } }).__xlwv.player.dispose());
  expect(await seen()).toEqual({ decoded: 2, open: 0, textures: 0 });
});

// A broken .obj on a DMX model (e2e/drawing.ts BROKEN_MESHES) is the one thing
// missing: the show opens on its lights, over its ground, and Status names the
// file. One such file used to open the show on a black view.
for (const mode of ['3D', '2D']) {
  test(`broken DMX meshes leave the show in view (${mode})`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'one browser is enough to measure in');
    const dir = path.join(DRAWING_DIR, `${sceneSlug(BROKEN_MESHES.name)}${mode === '2D' ? '-2d' : ''}`);
    await page.goto('/');
    await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    await waitReady(page);
    const got = await page.evaluate(() => {
      interface Handle {
        state(): { cameraName: string; report?: { notes: string[] } };
        player: {
          camera: { current(): { zoom: number } };
          matrices(): { view: Float64Array; proj: Float64Array };
          renderer: { render(view: Float64Array, proj: Float64Array): void; gl: WebGL2RenderingContext; groundPlane(): { y: number; radius: number } | null };
          pick(x: number, y: number): string | undefined;
        };
      }
      const x = (window as unknown as { __xlwv: Handle }).__xlwv;
      const { gl } = x.player.renderer;
      const { view, proj } = x.player.matrices();
      x.player.renderer.render(view, proj);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const px = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let white = 0;
      for (let i = 0; i < px.length; i += 4) if (Math.min(px[i], px[i + 1], px[i + 2]) > 170) white++;
      return {
        camera: x.state().cameraName,
        notes: x.state().report?.notes,
        zoom: x.player.camera.current().zoom,
        ground: x.player.renderer.groundPlane(),
        white,
        sky: x.player.pick(80, 80),
      };
    });
    expect(got.camera).toBe('All models');
    // A 2D layout has a note of its own.
    expect(got.notes?.filter((n) => n.startsWith('DMX'))).toEqual(BROKEN_MESHES.notes);
    // The lights and models are 640 units across and stand on about y -60.
    expect(got.zoom).toBeLessThan(1);
    if (mode === '2D') {
      expect(got.ground).toBeNull();
    } else {
      expect(got.ground?.radius).toBeLessThan(500);
      expect(got.ground?.y).toBeGreaterThan(-200);
    }
    expect(got.white).toBeGreaterThan(1000);
    expect(got.sky).toBeUndefined();
  });
}

// Over each lamp of a show of e2e/drawing.ts BEAMS, lit and dark, in the
// Cinematic look: how many pixels of the beam's middle are green light, and the
// mean red of the beam's middle, of the wall before it and of where the nearer
// pictures are; and that of the sign between the lamps.
interface OverLamp {
  green: number;
  beam: number;
  wall: number;
  front: number;
  glass: number;
  sign: number;
}
async function overLamps(page: Page, name: string): Promise<{ lit: OverLamp; dark: OverLamp; which: string }[]> {
  const dir = path.join(DRAWING_DIR, sceneSlug(name));
  const seen = async (from: string): Promise<OverLamp[]> => {
    await openIn(page, from, 'cinematic');
    // A moving head turns to its channels on the frame after the first.
    // No glow round the beams, which would reach what hides them.
    await page.evaluate(() => {
      const { player } = (window as unknown as { __xlwv: { player: { seek(s: number): void; setScene(s: object): void } } }).__xlwv;
      player.setScene({ bloomStrength: 0 });
      player.seek(0.5);
    });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __xlwv: { live(): { frame: number } } }).__xlwv.live().frame)).toBe(20);
    return page.evaluate(
      ([at, wall, front, glass, sign]) => {
        interface Handle {
          player: {
            matrices(): { view: Float64Array; proj: Float64Array };
            renderer: { render(view: Float64Array, proj: Float64Array): void; gl: WebGL2RenderingContext };
          };
        }
        const { player } = (window as unknown as { __xlwv: Handle }).__xlwv;
        const { gl } = player.renderer;
        const { view, proj } = player.matrices();
        player.renderer.render(view, proj);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        const times = (m: Float64Array, v: number[]): number[] => [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3]);
        const place = (x: number, y: number, z: number): [number, number] => {
          const c = times(proj, times(view, [x, y, z, 1]));
          return [Math.round((c[0] / c[3] / 2 + 0.5) * gl.drawingBufferWidth), Math.round((c[1] / c[3] / 2 + 0.5) * gl.drawingBufferHeight)];
        };
        const pixels = (a: [number, number], b: [number, number]): Uint8Array => {
          const px = new Uint8Array((b[0] - a[0]) * (b[1] - a[1]) * 4);
          gl.readPixels(a[0], a[1], b[0] - a[0], b[1] - a[1], gl.RGBA, gl.UNSIGNED_BYTE, px);
          return px;
        };
        const mean = (px: Uint8Array): number => px.reduce((s, v, i) => (i % 4 === 0 ? s + v : s), 0) / (px.length / 4);
        // The mean red of a strip across lamp x, less its edges.
        const across = (x: number, { y, z }: { y: number[]; z: number }): number => mean(pixels(place(x - 25, y[0] + 15, z), place(x + 25, y[1] - 15, z)));
        return at.map((x) => {
          const beam = pixels(place(x - 25, 220, 0), place(x + 25, 330, 0));
          let green = 0;
          for (let i = 0; i < beam.length; i += 4) if (beam[i + 1] > 120) green++;
          return { green, beam: mean(beam), wall: across(x, wall), front: across(x, front), glass: across(x, glass), sign: across(sign.x, sign) };
        });
      },
      [BEAMS.at, BEAMS.wall, BEAMS.front, BEAMS.glass, BEAMS.sign] as const,
    );
  };
  const lit = await seen(dir);
  const dark = await seen(`${dir}-dark`);
  return lit.map((l, i) => ({ lit: l, dark: dark[i], which: `lamp ${i + 1}: ${JSON.stringify({ lit: l, dark: dark[i] })}` }));
}

// A beam is light in the air. The Cinematic look draws the bulbs after it:
// those behind it show through it, and what stands in front of it hides it.
test('a beam hides no light behind it in the Cinematic look, and a wall hides the beam', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'one browser is enough to measure in');
  for (const { lit, dark, which } of await overLamps(page, BEAMS.names[0])) {
    expect(dark.green, which).toBeGreaterThan(100);
    expect(lit.beam, which).toBeGreaterThan(dark.beam + 30);
    expect(lit.green, which).toBeGreaterThanOrEqual(dark.green * 0.9);
    expect(Math.abs(lit.wall - dark.wall), which).toBeLessThan(1);
  }
});

test('a beam shines over a picture behind it in the Cinematic look, a picture in front hides it, and a half clear one lets some through', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'one browser is enough to measure in');
  for (const { lit, dark, which } of await overLamps(page, BEAMS.names[1])) {
    expect(lit.beam, which).toBeGreaterThan(dark.beam + 30);
    expect(Math.abs(lit.front - dark.front), which).toBeLessThan(1);
    expect(lit.glass, which).toBeGreaterThan(dark.glass + 20);
    // The second head stands behind the sign, and its beam is before it.
    expect(lit.sign, which).toBeGreaterThan(dark.sign + 30);
  }
});

// The shows in test/shows: at 16 s every light of the first two is lit, and the
// third is its two good rows, without its two damaged props.
for (const [show, seconds, skipped] of [
  ['port-counts', 16, 0],
  ['string-starts', 16, 0],
  ['damaged', 0, 2],
] as const) {
  test(`show ${show}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
    await openIn(page, path.join(SHOWS_DIR, show), 'faithful', skipped);
    await seek(page, seconds, 50);
    await expect(page).toHaveScreenshot(`show-${show}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: COLOUR_THRESHOLD, stylePath: HIDE_UI });
  });
}

for (const scene of SCENES) {
  test(`drawing ${scene.name}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the baselines are drawn in Chromium');
    const dir = path.join(DRAWING_DIR, sceneSlug(scene.name));
    await page.goto('/');
    await chooseFiles(page, fs.readdirSync(dir).map((f) => path.join(dir, f)));
    await waitReady(page);
    const drawn = scene.models().filter((m) => m.active !== false).length;
    await expect(page.getByRole('button', { name: /^Models/ })).toHaveText(`Models ${drawn}`);
    expect((await playerState(page)).skipped).toEqual([]);
    if (scene.is3d !== false) await expect(page.getByRole('button', { name: `Camera: ${GALLERY_CAMERA}` })).toBeVisible();

    await page.getByRole('button', { name: 'xLights', exact: true }).click();
    await expect.poll(async () => (await playerState(page)).look).toBe('faithful');
    expect((await playerState(page)).playing).toBe(false);

    await expect(page).toHaveScreenshot(`drawing-${sceneSlug(scene.name)}.png`, { maxDiffPixels: MAX_DIFF_PIXELS, threshold: COLOUR_THRESHOLD, stylePath: HIDE_UI });

    // The scene's further cameras, in the same page: what was drawn for the
    // camera before must not carry over.
    for (const cam of scene.cameras ?? []) {
      await page.getByRole('button', { name: /^Camera: / }).click();
      await page.getByRole('menuitemradio', { name: cam.name, exact: true }).click();
      await expect(page.getByRole('button', { name: `Camera: ${cam.name}` })).toBeVisible();
      await expect(page).toHaveScreenshot(`drawing-${sceneSlug(scene.name)}-${sceneSlug(cam.name)}.png`, {
        maxDiffPixels: MAX_DIFF_PIXELS,
        threshold: COLOUR_THRESHOLD,
        stylePath: HIDE_UI,
      });
    }
  });
}
