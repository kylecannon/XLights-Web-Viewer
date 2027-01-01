// The Circle nodes no layer reaches, and models with no lights at all. The
// oracle test checks the lights of both; this checks what the Status drawer is
// told of the first, and where the model after one of the second starts.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { XmlElement } from '../src/core/xml.ts';
import type { BuildContext } from '../src/core/geometry/types.ts';
import { buildCircle } from '../src/core/geometry/circle.ts';
import { loadShowLayout } from '../src/core/show.ts';

const CTX: BuildContext = { channelsPerNode: 3, nodeChannels: 3, is3d: true, xlightsVersion: '2026.21' };

function model(attrs: Record<string, string>): XmlElement {
  return { name: 'model', attrs, children: [], text: '' };
}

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

// The one node of a model with no lights has the channels Model::SetNodeCount
// gives a Custom model's node, by what the string type's name contains.
test('a Window Frame or Poly Line with no lights ends after the channels its string type gives one node on its own', () => {
  const frame = (n: number): string => `DisplayAs="Window Frame" TopNodes="${n}" SideNodes="0" BottomNodes="0"`;
  const path = (n: number): string => `DisplayAs="Poly Line" NodesPerString="${n}" NumPoints="2" PointData="0,0,0,10,0,0"`;
  const after = (shape: string, stringType: string): [number, boolean] => {
    const { models } = loadShowLayout(
      `<xrgb><models><model name="Bare" LayoutGroup="Default" StringType="${stringType}" StartChannel="1" ${shape}/>` +
        '<model name="Tail" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel=">Bare:1" NumStrings="1" NodesPerString="2" X2="10"/></models></xrgb>',
      '<Networks/>',
    );
    return [models[1].startChannel, models[0].oneByOne];
  };
  for (const shape of [frame, path]) {
    assert.deepEqual(after(shape(0), 'RGB Nodes'), [3, true]);
    assert.deepEqual(after(shape(0), 'Mixed Nodes'), [3, true]);
    assert.deepEqual(after(shape(0), 'Dim WRGB Nodes'), [4, true]);
    assert.deepEqual(after(shape(0), 'RGBWW Pixel Nodes'), [5, true]);
    // with lights, by the fourth letter of the name
    assert.deepEqual(after(shape(1), 'Mixed Nodes'), [4, false]);
    assert.deepEqual(after(shape(1), 'Dim WRGB Nodes'), [3, false]);
  }
});
