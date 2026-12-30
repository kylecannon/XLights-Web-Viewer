// Icicles individual start channels and the Circle nodes no layer reaches. The
// oracle test checks the lights of the cases that build; this checks which
// cases build and what the Status drawer is told.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { XmlElement } from '../src/core/xml.ts';
import type { BuildContext } from '../src/core/geometry/types.ts';
import { UnsupportedModelError } from '../src/core/geometry/types.ts';
import { buildIcicles } from '../src/core/geometry/icicles.ts';
import { buildCircle } from '../src/core/geometry/circle.ts';

const CTX: BuildContext = { channelsPerNode: 3, nodeChannels: 3, is3d: true, xlightsVersion: '2026.21' };

function model(attrs: Record<string, string>): XmlElement {
  return { name: 'model', attrs, children: [], text: '' };
}

const ICICLES = { DisplayAs: 'Icicles', StartChannel: '101', NumStrings: '2', NodesPerString: '4', X2: '10', Y2: '0', Z2: '0' };

test('icicles: individual start channels build when String1 is the start channel, whatever String2 says', () => {
  const plain = buildIcicles(model(ICICLES), CTX);
  const advanced = buildIcicles(model({ ...ICICLES, Advanced: '1', String1: '101', String2: '9001' }), CTX);
  assert.deepEqual(advanced, plain);
});

test('icicles: individual start channels with another or an empty String1 throw', () => {
  assert.throws(() => buildIcicles(model({ ...ICICLES, Advanced: '1', String1: '201' }), CTX), UnsupportedModelError);
  assert.throws(() => buildIcicles(model({ ...ICICLES, Advanced: '1', String1: '' }), CTX), UnsupportedModelError);
  assert.throws(() => buildIcicles(model({ ...ICICLES, Advanced: '1' }), CTX), UnsupportedModelError);
});

const CIRCLE = { DisplayAs: 'Circle', StartChannel: '1' };

test('circle: nodes no layer reaches keep channel 0 at the centre, and the warning names the cause', () => {
  const dumb = buildCircle(
    model({ ...CIRCLE, StringType: 'Single Color Red', NumStrings: '3', NodesPerString: '10' }),
    { ...CTX, channelsPerNode: 1, nodeChannels: 1 },
  );
  assert.deepEqual(
    dumb.nodes.map((n) => [n.offset, n.absolute === true]),
    [
      [0, false],
      [0, true],
      [0, true],
    ],
  );
  assert.equal(dumb.channelCount, 1);
  assert.deepEqual(dumb.warnings, [
    "a single-node Circle places one string per layer, and its 1 layer(s) are fewer than its 3 strings; the last 2 node(s) sit at the model's centre on channel 1, as xLights leaves them (ActChan 0)",
  ]);

  const short = buildCircle(model({ ...CIRCLE, NumStrings: '1', NodesPerString: '20', LayerSizes: '4,6' }), CTX);
  assert.equal(short.nodes.length, 20);
  assert.equal(short.nodes.filter((n) => n.absolute === true).length, 10);
  assert.equal(short.channelCount, 30);
  assert.deepEqual(short.warnings, [
    'LayerSizes="4,6" adds up to fewer than the model\'s 20 lights; the last 10 node(s) sit at the model\'s centre on channel 1, as xLights leaves them (ActChan 0)',
  ]);

  const full = buildCircle(model({ ...CIRCLE, NumStrings: '1', NodesPerString: '10', LayerSizes: '4,6' }), CTX);
  assert.equal(full.nodes.filter((n) => n.absolute === true).length, 0);
  assert.deepEqual(full.warnings, []);
});
