// A Custom model's background image from the layout to the renderer: buildShow
// carries each one with its model's index and its quad (z dropped in 2D), and
// the player looks the file up in the show folder and says so in Status when
// it is not there. The quad itself is checked against xLights by the oracle
// test (layouts/custom-background*.xml).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Player, resolveFirst } from '../src/web/player.ts';
import { ShowPictures } from '../src/web/show-pictures.ts';
import { buildShow, loadShowLayout } from '../src/core/show.ts';
import type { Show } from '../src/core/show.ts';
import type { BackgroundQuad } from '../src/web/renderer.ts';
import type { FileResolver } from '../src/web/types.ts';

function layout(mode: number): string {
  return (
    `<xrgb><models type="rgb_effects">` +
    `<model name="A Plain" DisplayAs="Custom" StringType="RGB Nodes" StartChannel="1" CustomWidth="2" CustomHeight="2" CustomModel="1,2;3,4" WorldPosZ="40" ScaleX="10" ScaleY="10" ScaleZ="10" LayoutGroup="Default"/>` +
    `<model name="B Panel" DisplayAs="Custom" StringType="RGB Nodes" StartChannel="13" CustomWidth="2" CustomHeight="1" CustomModel="1,2" CustomBkgImage="C:\\Shows\\Props\\panel.png" CustomBkgBrightness="70" CustomBkgTransparency="25" WorldPosZ="40" ScaleX="10" ScaleY="10" ScaleZ="10" LayoutGroup="Default"/>` +
    `</models><settings><LayoutMode3D value="${mode}"/></settings></xrgb>`
  );
}

test('buildShow hands on each background with its model, settings and quad', () => {
  for (const mode of [1, 0]) {
    const show = buildShow(loadShowLayout(layout(mode)), { storedOffset: (c) => c });
    assert.equal(show.backgrounds.length, 1);
    const b = show.backgrounds[0];
    assert.equal(b.model, 1);
    assert.equal(b.name, 'B Panel');
    assert.equal(b.file, 'C:\\Shows\\Props\\panel.png');
    assert.equal(b.brightness, 70);
    assert.equal(b.alpha, 191); // lround(75 * 2.55)
    // 2 x 1 cells of 10 units, centred half a cell down and left, half a layer behind
    assert.deepEqual(Array.from(b.vertices.subarray(0, 5)), [-15, -10, mode === 1 ? 35 : 0, 0, 1]);
    assert.deepEqual(Array.from(b.vertices.subarray(25, 30)), [5, 0, mode === 1 ? 35 : 0, 1, 0]);
  }
});

test('an inactive Custom model draws no lights but keeps its background, ordered by its place in the list', () => {
  const xml =
    `<xrgb><models type="rgb_effects">` +
    `<model name="A Plain" DisplayAs="Custom" StringType="RGB Nodes" StartChannel="1" CustomWidth="2" CustomHeight="2" CustomModel="1,2;3,4" ScaleX="10" ScaleY="10" ScaleZ="10" LayoutGroup="Default"/>` +
    `<model name="B Off" DisplayAs="Custom" Active="0" StringType="RGB Nodes" StartChannel="13" CustomWidth="2" CustomHeight="2" CustomModel="1,;,2" CustomBkgImage="/layouts/custom-background.png" CustomBkgBrightness="20" WorldPosX="30" WorldPosZ="-5" ScaleX="10" ScaleY="10" ScaleZ="10" LayoutGroup="Default"/>` +
    `<model name="C Plain" DisplayAs="Custom" StringType="RGB Nodes" StartChannel="25" CustomWidth="2" CustomHeight="2" CustomModel="1,2;3,4" ScaleX="10" ScaleY="10" ScaleZ="10" LayoutGroup="Default"/>` +
    `</models><settings><LayoutMode3D value="1"/></settings></xrgb>`;
  const show = buildShow(loadShowLayout(xml), { storedOffset: (c) => c });
  assert.deepEqual(show.inactive, ['B Off']);
  assert.deepEqual(
    show.models.map((m) => m.name),
    ['A Plain', 'C Plain'],
  );
  assert.equal(show.backgrounds.length, 1);
  const b = show.backgrounds[0];
  assert.equal(b.name, 'B Off');
  assert.equal(b.model, -1);
  assert.equal(b.rank, 1);
  assert.deepEqual(b.centre, [30, 0, -5]);
  assert.equal(b.brightness, 20);
  assert.deepEqual(Array.from(show.pixels.modelRank), [0, 2]);
});

test('the player looks the image up as xLights does and notes one the folder does not hold', async () => {
  const show = buildShow(loadShowLayout(layout(1)), { storedOffset: (c) => c });
  const asked: string[] = [];
  const resolve: FileResolver = async (p) => {
    asked.push(p);
    return undefined;
  };
  const notes: string[] = [];
  const load = (Player.prototype as unknown as { backgroundImages(s: Show, f: ShowPictures, n: string[]): Promise<BackgroundQuad[]> }).backgroundImages;
  const out = await load.call({}, show, new ShowPictures((p) => resolveFirst(resolve, p)), notes);
  assert.deepEqual(out, []);
  assert.deepEqual(asked, ['Shows/Props/panel.png', 'Props/panel.png', 'panel.png']);
  assert.deepEqual(notes, ['Custom model "B Panel" has the background image panel.png, which is not in the show folder; it is not drawn.']);
});
