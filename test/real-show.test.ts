// The channel oracle: the owner's layout through the real builders and
// loadLayout, checked against the node counts the start channels imply and the
// sparse ranges the rendered sequence stores. Runs only when XLWV_SHOW names
// the show folder. No model names or positions from the show are written here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildShow, embeddedText, loadShowLayout } from '../src/core/show.ts';
import { openFseq } from '../src/core/fseq.ts';
import { child, children, parseXml } from '../src/core/xml.ts';
import { boxedWorldMatrix, readBoxedLocation } from '../src/core/geometry/boxed.ts';
import { meshModelMatrix } from '../src/web/mesh.ts';
import { openFileAccess } from '../src/node/file.ts';
import { nodeDecoder, decompressEmbedded } from '../src/node/decoder.ts';

// [DisplayAs, nodes] in start-channel order; three channels per node.
const EXPECTED: [string, number][] = [
  ['Custom', 90],
  ['Arches', 150],
  ['Arches', 150],
  ['Arches', 150],
  ['Custom', 99],
  ['Custom', 99],
  ['Custom', 99],
  ['Custom', 99],
  ['Arches', 150],
  ['Arches', 150],
  ['Single Line', 4],
  ['Poly Line', 71],
  ['Poly Line', 33],
  ['Poly Line', 46],
  ['Single Line', 4],
  ['Custom', 48],
  ['Single Line', 2],
  ['Custom', 96],
  ['Single Line', 4],
  ['Custom', 48],
  ['Single Line', 2],
  ['Single Line', 57],
  ['Poly Line', 112],
  ['Tree', 800],
  ['Window Frame', 50],
  ['Window Frame', 50],
  ['Window Frame', 50],
];
const LAST_CHANNEL = 8138;

function showDir(): string | undefined {
  return process.env.XLWV_SHOW;
}

function listSequences(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'Backup' || e.name === 'RenderCache') continue;
      out.push(...listSequences(p));
    } else if (e.isFile() && e.name.toLowerCase().endsWith('.fseq')) {
      out.push(p);
    }
  }
  return out.sort();
}

// The first sequence (in path order) rendered against the current layout,
// judged by its last stored channel alone: older renders of a smaller layout
// stop earlier. The embedded layout is not used to choose, so the check below
// that it matches the show folder's layout still means something.
async function currentSequence(show: string): Promise<string | undefined> {
  for (const file of listSequences(path.join(show, 'Sequences'))) {
    const access = await openFileAccess(file);
    try {
      const info = (await openFseq(access, nodeDecoder)).info;
      const r = info.sparseRanges;
      const last = r.length ? r[r.length - 1].start + r[r.length - 1].count - 1 : info.channelCount - 1;
      if (last === LAST_CHANNEL) return file;
    } finally {
      await access.close();
    }
  }
  return undefined;
}

function readLayout(show: string) {
  return loadShowLayout(
    fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'),
    fs.readFileSync(path.join(show, 'xlights_networks.xml'), 'utf8'),
  );
}

test('channel oracle: every model builds and tiles channels 0..8138 exactly once (XLWV_SHOW)', async (t) => {
  const show = showDir();
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const layout = readLayout(show);
  assert.deepEqual(layout.skipped, [], 'no model is skipped');
  assert.equal(layout.models.length, 27);

  const ordered = [...layout.models].sort((a, b) => a.startChannel - b.startChannel);
  assert.deepEqual(
    ordered.map((m) => [m.displayAs, m.built.nodes.length]),
    EXPECTED,
  );
  const totalNodes = EXPECTED.reduce((s, e) => s + e[1], 0);
  assert.equal(totalNodes, 2713);

  // Every channel covered by a node, counted.
  const hits = new Uint8Array(LAST_CHANNEL + 1 + 64);
  let outside = 0;
  for (const m of layout.models) {
    assert.equal(m.channelsPerNode, 3);
    for (const n of m.built.nodes) {
      for (let k = 0; k < m.channelsPerNode; k++) {
        const c = m.startChannel + n.offset + k;
        if (c < 0 || c >= hits.length) outside++;
        else hits[c]++;
      }
    }
  }
  assert.equal(outside, 0);
  const gaps: number[] = [];
  const overlaps: number[] = [];
  for (let c = 0; c < hits.length; c++) {
    if (c <= LAST_CHANNEL && hits[c] === 0) gaps.push(c);
    if (hits[c] > 1) overlaps.push(c);
    if (c > LAST_CHANNEL) assert.equal(hits[c], 0, `channel ${c} is past the last channel`);
  }
  assert.deepEqual(gaps, [], 'no gap in 0..8138');
  assert.deepEqual(overlaps, [], 'no channel used twice');

  // The channels the sequence does not store are exactly those of three small Single Line models.
  const sequence = await currentSequence(show);
  assert.ok(sequence, `a sequence under Sequences/ stores channels up to ${LAST_CHANNEL}`);
  const access = await openFileAccess(sequence);
  try {
    const fseq = await openFseq(access, nodeDecoder);
    const unstored = new Set<number>();
    for (let c = 0; c <= LAST_CHANNEL; c++) if (fseq.storedOffset(c) < 0) unstored.add(c);

    const s = buildShow(layout, fseq);
    assert.equal(s.nodeCount, 2713);
    assert.deepEqual(s.inactive, []);
    assert.deepEqual(s.partlyStored, []);
    assert.deepEqual(
      s.notStored.map((m) => [m.displayAs, m.nodeCount]).sort((a, b) => (a[1] as number) - (b[1] as number)),
      [
        ['Single Line', 2],
        ['Single Line', 2],
        ['Single Line', 4],
      ],
    );
    const npChannels = new Set<number>();
    for (const sm of s.notStored) {
      const lm = layout.models.find((m) => m.name === sm.name);
      assert.ok(lm);
      for (const n of lm.built.nodes) for (let k = 0; k < 3; k++) npChannels.add(lm.startChannel + n.offset + k);
    }
    assert.equal(unstored.size, 24);
    assert.deepEqual([...unstored].sort((a, b) => a - b), [...npChannels].sort((a, b) => a - b));

    // Frames through the song colour the nodes; the unstored models stay black.
    const out = new Uint8Array(s.nodeCount * 4);
    let mostLit = 0;
    for (const at of [1 / 3, 1 / 2, 2 / 3]) {
      const index = Math.floor(fseq.info.frameCount * at);
      s.fillColours(await fseq.readFrame(index), index, out);
      let lit = 0;
      for (let n = 0; n < s.nodeCount; n++) {
        assert.equal(out[n * 4 + 3], 255, 'transparency 0 gives alpha 255');
        if (out[n * 4] || out[n * 4 + 1] || out[n * 4 + 2]) lit++;
      }
      for (const sm of s.notStored) {
        for (let n = sm.firstNode; n < sm.firstNode + sm.nodeCount; n++) {
          assert.deepEqual([...out.subarray(n * 4, n * 4 + 3)], [0, 0, 0]);
        }
      }
      t.diagnostic(`nodes lit at frame ${index}: ${lit} of ${s.nodeCount}`);
      mostLit = Math.max(mostLit, lit);
    }
    assert.ok(mostLit > 0, 'some node is lit at a third, half or two thirds of the way through');
    t.diagnostic(`lights ${s.pixels.positions.length / 3}`);

    // The layout embedded in the sequence loads to the same channel map.
    const xr = await embeddedText(fseq, 'XR', decompressEmbedded);
    const xn = await embeddedText(fseq, 'XN', decompressEmbedded);
    assert.equal(xr.kind, 'text');
    assert.equal(xn.kind, 'text');
    assert.equal((await embeddedText(fseq, 'XR')).kind, 'compressed', 'the browser path sees a zstd blob');
    if (xr.kind === 'text' && xn.kind === 'text') {
      const emb = loadShowLayout(xr.text, xn.text);
      assert.deepEqual(
        emb.models.map((m) => [m.name, m.startChannel, m.built.nodes.length]),
        layout.models.map((m) => [m.name, m.startChannel, m.built.nodes.length]),
      );
    }
  } finally {
    await access.close();
  }
});

test('house mesh: boxedWorldMatrix agrees with MeshObject::Draw placement (XLWV_SHOW)', (t) => {
  const show = showDir();
  if (!show) {
    t.skip('XLWV_SHOW is not set');
    return;
  }
  const root = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  const vo = child(root, 'view_objects');
  assert.ok(vo);
  const meshes = children(vo, 'view_object').filter((e) => e.attrs.DisplayAs === 'Mesh');
  assert.equal(meshes.length, 1);
  const el = meshes[0];
  const loc = readBoxedLocation(el);
  const a = boxedWorldMatrix(el, true);
  const b = meshModelMatrix(loc.worldPos, loc.rotate, loc.scale);
  let maxDiff = 0;
  for (let i = 0; i < 16; i++) maxDiff = Math.max(maxDiff, Math.abs(a[i] - b[i]));
  t.diagnostic(`max element difference ${maxDiff.toExponential(3)}`);
  assert.ok(maxDiff < 1e-5);
});
