import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseXml, child, children, attrStr } from '../src/core/xml.ts';
import {
  makeNodeDecoder,
  buildReverseCurve,
  reverseInPlace,
  applyTransparency,
  makeNodeColourPipeline,
  strobeLitStandIn,
  parseXlColor,
  fmaf,
} from '../src/core/color.ts';
import type { NodeColourSpec, ReverseCurve } from '../src/core/color.ts';

function spec(stringType: string, extra: Partial<NodeColourSpec> = {}): NodeColourSpec {
  return { stringType, rgbwHandling: '', customColor: '#000000', superStringColours: [], ...extra };
}

function decode(s: NodeColourSpec, bytes: number[], offset = 0): number[] {
  const d = makeNodeDecoder(s);
  const out = new Uint8Array(3);
  d.decode(Uint8Array.from(bytes), offset, out);
  return Array.from(out);
}

// ---------------------------------------------------------------------------
// Node classes

test('RGB node orderings map bytes through rgbOrder.find()', () => {
  // NodeBaseClass offsets[0]=find('R'), [1]=find('G'), [2]=find('B'); c[x] = buf[offsets[x]]
  const b = [10, 20, 30];
  assert.deepEqual(decode(spec('RGB Nodes'), b), [10, 20, 30]); // R=0 G=1 B=2
  assert.deepEqual(decode(spec('RBG Nodes'), b), [10, 30, 20]); // R=0 B=1 G=2
  assert.deepEqual(decode(spec('GRB Nodes'), b), [20, 10, 30]); // G=0 R=1 B=2
  assert.deepEqual(decode(spec('GBR Nodes'), b), [30, 10, 20]); // G=0 B=1 R=2
  assert.deepEqual(decode(spec('BRG Nodes'), b), [20, 30, 10]); // B=0 R=1 G=2
  assert.deepEqual(decode(spec('BGR Nodes'), b), [30, 20, 10]); // B=0 G=1 R=2
  assert.equal(makeNodeDecoder(spec('GRB Nodes')).channelsPerNode, 3);
});

test('decoder reads at the given offset and treats bytes past the end as 0', () => {
  assert.deepEqual(decode(spec('RGB Nodes'), [1, 2, 3, 4, 5, 6], 3), [4, 5, 6]);
  assert.deepEqual(decode(spec('RGB Nodes'), [1, 2, 3, 4], 2), [3, 4, 0]);
});

test('3 Channel RGB is a single-node NodeBaseClass with order RGB', () => {
  assert.deepEqual(decode(spec('3 Channel RGB'), [7, 8, 9]), [7, 8, 9]);
  assert.equal(makeNodeDecoder(spec('3 Channel RGB')).channelsPerNode, 3);
});

test('Single Color Red/Green/Blue read one byte into their own component', () => {
  assert.deepEqual(decode(spec('Single Color Red'), [200, 99]), [200, 0, 0]);
  assert.deepEqual(decode(spec('Single Color Green'), [200, 99]), [0, 200, 0]);
  assert.deepEqual(decode(spec('Single Color Blue'), [200, 99]), [0, 0, 200]);
  assert.equal(makeNodeDecoder(spec('Single Color Red')).channelsPerNode, 1);
});

test('Single Color White and Strobes give grey from one byte', () => {
  // NodeClassWhite: c[0]=c[1]=c[2]=buf[0]; GetColor = min of the three
  assert.deepEqual(decode(spec('Single Color White'), [77, 1, 2]), [77, 77, 77]);
  assert.deepEqual(decode(spec('Strobes'), [150]), [150, 150, 150]);
  assert.deepEqual(decode(spec('Strobes White 3fps'), [150]), [150, 150, 150]);
  assert.equal(makeNodeDecoder(spec('Strobes')).strobe, true);
  assert.equal(makeNodeDecoder(spec('Single Color White')).strobe, false);
});

test('a bare "Single Color" falls through to a 3-channel NodeBaseClass, as SetNodeCount does', () => {
  // HasSingleNode -> true; no named branch matches -> NodeBaseClass(.., "RGB"), chanCnt 3,
  // while Model::GetNodeChannelCount gives the node 1 channel.
  const d = makeNodeDecoder(spec('Single Color'));
  assert.equal(d.channelsPerNode, 1);
  assert.equal(d.readSpan, 3);
  assert.deepEqual(decode(spec('Single Color'), [5, 6, 7]), [5, 6, 7]);
});

test('Single Color Custom: value from the byte, hue and saturation from the custom colour', () => {
  // #FF8000: toHSV (shipped build multiplies by 1/255.0f) r=1, g=128*(1/255)=0.50196, b=0;
  //   chroma=1; hue = (0.50196 - 0) / fma(1, 6, 1e-20) = 0.083660, saturation = 1/(1+1e-20) = 1
  // byte 255: value = 255 * (1/255.0 double) = 1; hue*6 = 0.50196 -> sector 0, f = 0.50196
  //   red = 1, green = up = v + v*(f*s - s) = 1 - 0.49804 = 0.50196 -> *255 = 128.0 -> 128, blue = p = v - s*v = 0
  const s = spec('Single Color Custom', { customColor: '#FF8000' });
  assert.deepEqual(decode(s, [255]), [255, 128, 0]);
  // byte 128: value = 128/255 = 0.50196
  //   red = 0.50196*255 = 128.0 -> 128; green = 0.50196 * 0.50196 = 0.25196 -> *255 = 64.25 -> 64
  assert.deepEqual(decode(s, [128]), [128, 64, 0]);
  assert.deepEqual(decode(s, [0]), [0, 0, 0]);
  // Single Color Intensity shares NodeClassCustom::GetColor
  assert.deepEqual(decode(spec('Single Color Intensity', { customColor: '#FF8000' }), [128]), [128, 64, 0]);
});

test('Single Color Custom follows the shipped build on an exact .5 tie', () => {
  // #0019b4: g = 25/255, b = 180/255 -> hue 0.6435 (sector 3, f = 0.8611), saturation 1
  // byte 18: green = v * (1 - s*f) = (18/255) * 0.138889 = 0.0098039 -> *255 = 2.5 exactly in reals.
  // The shipped arm64 build (r = R * (1/255.0f), fmsub for v - (f*s)*v, double 1/255 for the
  // value) lands just above 2.5 -> 3. Literal float32 source arithmetic lands just below -> 2.
  // clang -O3 -ffast-math on the source and an instruction-level mirror both give 3.
  assert.deepEqual(decode(spec('Single Color Custom', { customColor: '#0019b4' }), [18]), [0, 3, 18]);
});

test('fmaf rounds once, including a double-rounding midpoint', () => {
  // 0.1f * 10 = 1.0000000149011612 exactly; minus 1 keeps 1.49e-8 (two roundings would give 0)
  assert.equal(fmaf(Math.fround(0.1), 10, -1), 1.4901161193847656e-8);
  // (1+2^-12)^2 + 2^-60 = 1 + 2^-11 + 2^-24 + 2^-60: the double sum drops 2^-60 and sits on a
  // float midpoint; the exact value is above it, so it rounds up to 1 + 2^-11 + 2^-23
  const a = 1 + 2 ** -12;
  assert.equal(fmaf(a, a, 2 ** -60), 1 + 2 ** -11 + 2 ** -23);
  assert.equal(fmaf(a, a, -(2 ** -60)), 1 + 2 ** -11);
});

test('Single Color Custom with a black custom colour displays grey', () => {
  // toHSV(#000000): chroma 0, saturation 0/(0+1e-20) = 0 -> fromHSV grey branch
  // byte 100: value = 100 * (1/255.0) = 0.39215687 -> *255 = 100.0 -> 100
  assert.deepEqual(decode(spec('Single Color Custom', { customColor: '#000000' }), [100]), [100, 100, 100]);
});

test('Node Single Color #0000FF lands just below sector 4 and still gives pure blue', () => {
  // toHSV(0,0,1): g<b swap (g=1,b=0,K=-1); r<g swap (r=1,g=0), K = f(-2/6) - (-1)
  //   = 1 - 0.33333334 = 0.666666657 exactly halfway between floats -> ties to even 0.66666663
  // hue*6 = 3.9999998 -> sector 3, f = 0.9999998
  // byte 51: value 0.2; red = p = 0; green = 0.2*(1 - 0.9999998) = 4.8e-8 -> *255 ~ 1.2e-5 -> 0; blue = 51
  const s = spec('Node Single Color', { customColor: '#0000FF' });
  assert.deepEqual(decode(s, [51]), [0, 0, 51]);
  assert.equal(makeNodeDecoder(s).channelsPerNode, 1);
});

test('RGBW Nodes under every RGBWHandling mode', () => {
  // NodeClassRGBW, rgbOrder "RGB", wLast: wOffset 0, wIndex 3
  const noW = [10, 20, 30, 0];
  const withW = [10, 20, 30, 40];
  const h = (m: string) => spec('RGBW Nodes', { rgbwHandling: m });
  // R=G=B -> W (NORMAL): W != 0 -> grey W, else RGB
  assert.deepEqual(decode(h('R=G=B -> W'), noW), [10, 20, 30]);
  assert.deepEqual(decode(h('R=G=B -> W'), withW), [40, 40, 40]);
  // RGB Only: W ignored
  assert.deepEqual(decode(h('RGB Only'), withW), [10, 20, 30]);
  // White Only: grey W, RGB ignored
  assert.deepEqual(decode(h('White Only'), noW), [0, 0, 0]);
  assert.deepEqual(decode(h('White Only'), withW), [40, 40, 40]);
  // Advanced: min(255, c + w)  10+40, 20+40, 30+40 ; 250+40 -> 255
  assert.deepEqual(decode(h('Advanced'), withW), [50, 60, 70]);
  assert.deepEqual(decode(h('Advanced'), [250, 20, 30, 40]), [255, 60, 70]);
  // missing or unknown handling leaves rgbwHandlingType at 0 = NORMAL
  assert.deepEqual(decode(h(''), withW), [40, 40, 40]);
  assert.deepEqual(decode(h('nonsense'), withW), [40, 40, 40]);
  assert.equal(makeNodeDecoder(h('')).channelsPerNode, 4);
});

test('RGBW "White On All" decodes like RGB Only, so a white-only value shows black', () => {
  // SetFromChannels: case RGB_HANDLING_RGB: case RGB_HANDLING_ALL: read RGB only
  const s = spec('RGBW Nodes', { rgbwHandling: 'White On All' });
  assert.deepEqual(decode(s, [0, 0, 0, 200]), [0, 0, 0]);
  assert.deepEqual(decode(s, [100, 100, 100, 100]), [100, 100, 100]);
  assert.deepEqual(decode(s, [10, 20, 30, 40]), [10, 20, 30]);
});

test('W-first and reordered RGBW nodes', () => {
  // "WRGB Nodes": ncc 4 and [0]=='W' -> rgbOrder substr(1,4) = "RGB "; [3]='B' -> wOffset 1, wIndex 0
  assert.deepEqual(decode(spec('WRGB Nodes', { rgbwHandling: 'RGB Only' }), [40, 10, 20, 30]), [10, 20, 30]);
  assert.deepEqual(decode(spec('WRGB Nodes'), [40, 10, 20, 30]), [40, 40, 40]);
  // "GRBW Nodes": rgbOrder "GRB" -> R=1 G=0 B=2, wLast
  assert.deepEqual(decode(spec('GRBW Nodes', { rgbwHandling: 'RGB Only' }), [10, 20, 30, 0]), [20, 10, 30]);
  // "WGRB Nodes": rgbOrder "GRB " -> R=1 G=0 B=2, +1 for the leading W
  assert.deepEqual(decode(spec('WGRB Nodes', { rgbwHandling: 'RGB Only' }), [40, 10, 20, 30]), [20, 10, 30]);
  // "4 Channel RGBW" / "4 Channel WRGB": single node, rgbOrder "RGB"
  assert.deepEqual(decode(spec('4 Channel RGBW', { rgbwHandling: 'Advanced' }), [10, 20, 30, 5]), [15, 25, 35]);
  assert.deepEqual(decode(spec('4 Channel WRGB', { rgbwHandling: 'Advanced' }), [5, 10, 20, 30]), [15, 25, 35]);
});

test('RGBWW Nodes: five channels, the second white is ignored', () => {
  // NodeClassRGBWW: rgbOrder "RGB", wOffset 0, wIndex 3, chanCnt 5
  const b = [10, 20, 30, 40, 99];
  assert.deepEqual(decode(spec('RGBWW Nodes'), b), [40, 40, 40]);
  assert.deepEqual(decode(spec('RGBWW Nodes', { rgbwHandling: 'RGB Only' }), b), [10, 20, 30]);
  assert.deepEqual(decode(spec('RGBWW Nodes', { rgbwHandling: 'Advanced' }), b), [50, 60, 70]);
  assert.deepEqual(decode(spec('RGBWW Nodes'), [10, 20, 30, 0, 99]), [10, 20, 30]);
  assert.equal(makeNodeDecoder(spec('RGBWW Nodes')).channelsPerNode, 5);
});

test('Superstring combines its colours by per-component maximum', () => {
  // colours red, green, white; bytes 200, 100, 50
  //   red   -> (255*200/255, 0, 0) = (200,0,0)
  //   green -> (0, 255*100/255, 0) = (0,100,0)
  //   white -> (50,50,50)
  //   max   -> (200,100,50)
  const s = spec('Superstring', { superStringColours: ['#FF0000', '#00FF00', '#FFFFFF'] });
  assert.deepEqual(decode(s, [200, 100, 50]), [200, 100, 50]);
  assert.equal(makeNodeDecoder(s).channelsPerNode, 3);
  // orange (255,128,0) at 100 -> (100, 12800/255 = 50.19 -> 50, 0); white at 60 -> (60,60,60)
  //   max -> (100, 60, 60)
  const s2 = spec('Superstring', { superStringColours: ['#FF8000', '#FFFFFF'] });
  assert.deepEqual(decode(s2, [100, 60]), [100, 60, 60]);
  // no colours: chanCnt 0, black; the layout still gives the node 1 channel
  const s3 = spec('Superstring');
  assert.deepEqual(decode(s3, [255]), [0, 0, 0]);
  assert.equal(makeNodeDecoder(s3).channelsPerNode, 1);
});

test('parseXlColor reads the forms xlColor::SetFromString reads', () => {
  assert.deepEqual(parseXlColor('#FF8001'), { r: 255, g: 128, b: 1 });
  assert.deepEqual(parseXlColor('#80FF8001'), { r: 255, g: 128, b: 1 });
  assert.deepEqual(parseXlColor('0x102030'), { r: 16, g: 32, b: 48 });
  assert.deepEqual(parseXlColor('rgb(1,2,3)'), { r: 1, g: 2, b: 3 });
  assert.deepEqual(parseXlColor(''), { r: 0, g: 0, b: 0 });
});

test('parseXlColor looks a name up as xlColor::SetFromString does, and reads anything else as black', () => {
  // NAME_MAP, exact case
  assert.deepEqual(parseXlColor('Red'), { r: 255, g: 0, b: 0 });
  assert.deepEqual(parseXlColor('ORANGE'), { r: 204, g: 50, b: 50 });
  assert.deepEqual(parseXlColor('LIGHT MAGENTA'), { r: 255, g: 119, b: 255 });
  // namedColours, any ASCII case, first match
  assert.deepEqual(parseXlColor('red'), { r: 255, g: 0, b: 0 });
  assert.deepEqual(parseXlColor('orange'), { r: 255, g: 165, b: 0 });
  assert.deepEqual(parseXlColor('Orange'), { r: 255, g: 165, b: 0 });
  assert.deepEqual(parseXlColor('white'), { r: 255, g: 255, b: 255 });
  assert.deepEqual(parseXlColor('dark slate GRAY'), { r: 47, g: 79, b: 79 });
  // commented out in xLights' table
  assert.deepEqual(parseXlColor('Fuchsia'), { r: 0, g: 0, b: 0 });
  // no case folding beyond ASCII: U+212A KELVIN SIGN lowers to k in JS
  assert.deepEqual(parseXlColor('Khaki'), { r: 0, g: 0, b: 0 });
  // short hex and unknown names
  assert.deepEqual(parseXlColor('#f00'), { r: 0, g: 0, b: 0 });
  assert.deepEqual(parseXlColor('Bogus'), { r: 0, g: 0, b: 0 });
});

// ---------------------------------------------------------------------------
// Dimming curves

// Independent re-implementation of BasicDimmingCurve::init + fixupReverseData,
// written from the C++ source expressions (true divisions, no fused operations)
// separately from src/core/color.ts, which follows the shipped build's
// reciprocals and fmadd. Float rounding goes through a Float32Array instead of
// Math.fround. For the curves tested here both arithmetics give the same tables.
function referenceBasic(brightness: number, gamma: number): { data: number[]; rev: number[] } {
  const F = new Float32Array(1);
  const fl = (v: number): number => {
    F[0] = v;
    return F[0];
  };
  const g = fl(gamma) > 50 ? 50 : fl(gamma);
  let maxB = fl(brightness + 100);
  maxB = fl(maxB / 100.0);
  maxB = fl(maxB * 255.0);
  const data: number[] = [];
  const rev: number[] = [];
  const done: boolean[] = [];
  for (let k = 0; k < 256; k++) {
    data.push(k);
    rev.push(0);
    done.push(false);
  }
  const order: number[] = [];
  for (let x = 128; x <= 255; x++) order.push(x);
  for (let x = 127; x >= 0; x--) order.push(x);
  for (const x of order) {
    let v = maxB === 0 ? 0 : fl(maxB * fl(Math.pow(fl(x / 255), g)));
    v = Math.min(255, Math.max(0, v));
    const iv = Math.trunc(v);
    data[x] = iv;
    rev[iv] = x;
    done[iv] = true;
  }
  let last = 0;
  let x = 1;
  while (x < 256) {
    if (done[x]) {
      last = x;
      x++;
      continue;
    }
    const start = x;
    let end = x;
    while (end < 256 && !done[end]) end++;
    if (end < 256) {
      const target = rev[end];
      for (let k = start; k < end; k++) {
        const delta = fl(fl(target - rev[last]) * fl(k - start));
        rev[k] = Math.trunc(fl(rev[last] + fl(delta / fl(end - start))));
      }
      last = end;
    } else {
      for (let k = start; k < end; k++) rev[k] = rev[last];
    }
    // the C++ for loop's x++ skips the done index that ended the run
    x = end + 1;
  }
  return { data, rev };
}

function curveEl(xml: string) {
  return parseXml(xml);
}

function assertTables(curve: ReverseCurve | null, r: number[], g: number[], b: number[]) {
  assert.ok(curve);
  assert.deepEqual(Array.from(curve.r), r);
  assert.deepEqual(Array.from(curve.g), g);
  assert.deepEqual(Array.from(curve.b), b);
}

const IDENTITY = Array.from({ length: 256 }, (_, i) => i);

test('gamma 2.2 brightness 0: all 256 reverse entries match an independent port', () => {
  const ref = referenceBasic(0, 2.2);
  const curve = buildReverseCurve(curveEl('<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>'), undefined);
  assertTables(curve, ref.rev, ref.rev, ref.rev);
});

test('gamma 2.2 brightness 0: values worked by hand', () => {
  const c = buildReverseCurve(curveEl('<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>'), undefined);
  assert.ok(c);
  // forward: 255*(20/255)^2.2 = 0.943 -> 0 ; 255*(21/255)^2.2 = 1.050 -> 1 ; ... 255*(28/255)^2.2 -> 1
  // the descending loop over 127..0 writes reverse[1] last at x=21
  assert.equal(c.r[1], 21);
  assert.equal(c.r[0], 0);
  // 255*(82/255)^2.2 = 21.02 -> 21 and 255*(83/255)^2.2 = 21.58 -> 21; descending loop ends at 82
  assert.equal(c.r[21], 82);
  // 255*(254/255)^2.2 = 252.8 -> 252: reverse[252] = 254; 253 and 254 are never hit, fixup
  // interpolates between reverse[252] = 254 and reverse[255] = 255:
  //   253: 254 + 1*0/2 = 254 ; 254: 254 + 1*1/2 = 254.5 -> 254
  assert.deepEqual(Array.from(c.r.slice(251)), [253, 254, 254, 254, 255]);
});

test('brightness +50 and -50 match the independent port and hand values', () => {
  const plus = buildReverseCurve(curveEl('<dimmingCurve><all brightness="50" gamma="2.2"/></dimmingCurve>'), undefined);
  const refPlus = referenceBasic(50, 2.2);
  assertTables(plus, refPlus.rev, refPlus.rev, refPlus.rev);
  assert.ok(plus);
  // maxB = 150/100*255 = 382.5
  // 382.5*(200/255)^2.2 = 224.1 -> 224 ; 382.5*(201/255)^2.2 = 226.6 -> 226 ; 225 interpolated:
  //   200 + (201-200)*1/2 = 200.5 -> 200
  assert.equal(plus.r[224], 200);
  assert.equal(plus.r[225], 200);
  assert.equal(plus.r[226], 201);
  // everything from x ~ 228 up clamps to 255; ascending loop leaves reverse[255] = 255
  assert.equal(plus.r[255], 255);

  const minus = buildReverseCurve(curveEl('<dimmingCurve><all brightness="-50" gamma="2.2"/></dimmingCurve>'), undefined);
  const refMinus = referenceBasic(-50, 2.2);
  assertTables(minus, refMinus.rev, refMinus.rev, refMinus.rev);
  assert.ok(minus);
  // maxB = 127.5: forward tops out at 127 (x = 255); nothing reaches 128..255, so the fixup
  // copies reverse[127] = 255 to every entry above it
  assert.equal(minus.r[127], 255);
  assert.equal(minus.r[128], 255);
  assert.equal(minus.r[200], 255);
});

test('brightness -100 makes maxB 0: every value reverses to 0', () => {
  const c = buildReverseCurve(curveEl('<dimmingCurve><all brightness="-100" gamma="2.2"/></dimmingCurve>'), undefined);
  assertTables(c, new Array(256).fill(0), new Array(256).fill(0), new Array(256).fill(0));
});

test('identity curves give null', () => {
  assert.equal(buildReverseCurve(curveEl('<dimmingCurve><all brightness="0" gamma="1.0"/></dimmingCurve>'), undefined), null);
  // present but empty values: validate() turns them into "0" and "1.0"
  assert.equal(buildReverseCurve(curveEl('<dimmingCurve><all brightness="" gamma=""/></dimmingCurve>'), undefined), null);
  assert.equal(buildReverseCurve(undefined, undefined), null);
  assert.equal(buildReverseCurve(curveEl('<dimmingCurve/>'), undefined), null);
  // unknown child names are ignored
  assert.equal(buildReverseCurve(curveEl('<dimmingCurve><white brightness="0" gamma="2.2"/></dimmingCurve>'), undefined), null);
});

test('a missing brightness attribute means 100, not 0', () => {
  // DeserializeDimmingCurve: child.attribute("brightness").as_string("100")
  const c = buildReverseCurve(curveEl('<dimmingCurve><all gamma="2.2"/></dimmingCurve>'), undefined);
  const ref = referenceBasic(100, 2.2);
  assertTables(c, ref.rev, ref.rev, ref.rev);
  // gamma missing too: brightness 100 gamma 1.0 -> maxB 510, forward ~2x, not identity
  const c2 = buildReverseCurve(curveEl('<dimmingCurve><all/></dimmingCurve>'), undefined);
  const ref2 = referenceBasic(100, 1.0);
  assertTables(c2, ref2.rev, ref2.rev, ref2.rev);
  assert.ok(c2);
  // forward f(f(x/255)*510): x = 50 -> 100 ; reverse[100] = 50, reverse[101] interpolates to 50
  assert.equal(c2.r[100], 50);
  assert.equal(c2.r[101], 50);
});

test('"all" wins over red/green/blue whatever the XML order', () => {
  const ref = referenceBasic(0, 2.2);
  const c = buildReverseCurve(
    curveEl('<dimmingCurve><red brightness="0" gamma="1.8"/><all brightness="0" gamma="2.2"/><blue brightness="20" gamma="1.0"/></dimmingCurve>'),
    undefined,
  );
  assertTables(c, ref.rev, ref.rev, ref.rev);
  // an identity "all" returns null and discards the per-channel curves
  assert.equal(
    buildReverseCurve(curveEl('<dimmingCurve><red brightness="0" gamma="2.2"/><all brightness="0" gamma="1.0"/></dimmingCurve>'), undefined),
    null,
  );
});

test('red/green/blue children build a composite; channels without a curve stay identity', () => {
  const ref22 = referenceBasic(0, 2.2);
  const ref18 = referenceBasic(-20, 1.8);
  const c = buildReverseCurve(
    curveEl('<dimmingCurve><blue brightness="-20" gamma="1.8"/><red brightness="0" gamma="2.2"/></dimmingCurve>'),
    undefined,
  );
  assertTables(c, ref22.rev, IDENTITY, ref18.rev);
  // CompositeDimmingCurve::reverse: each channel through its own table
  const rgb = Uint8Array.of(21, 21, 21);
  reverseInPlace(c, rgb);
  assert.deepEqual(Array.from(rgb), [ref22.rev[21], 21, ref18.rev[21]]);
});

test('repeated children merge like std::map operator[]', () => {
  // second <red> sets brightness and gamma again (both always written)
  const ref = referenceBasic(0, 2.2);
  const c = buildReverseCurve(curveEl('<dimmingCurve><red brightness="30" gamma="1.5"/><red brightness="0" gamma="2.2"/></dimmingCurve>'), undefined);
  assertTables(c, ref.rev, IDENTITY, IDENTITY);
});

test('gamma above 50 is clamped to 50, and so is nan (fminnm)', () => {
  const a = buildReverseCurve(curveEl('<dimmingCurve><all brightness="0" gamma="80"/></dimmingCurve>'), undefined);
  const b = buildReverseCurve(curveEl('<dimmingCurve><all brightness="0" gamma="50"/></dimmingCurve>'), undefined);
  // strtod("nan") -> NaN; the shipped build clamps with fminnm(gamma, 50), which returns 50
  const n = buildReverseCurve(curveEl('<dimmingCurve><all brightness="0" gamma="nan"/></dimmingCurve>'), undefined);
  assert.ok(a && b && n);
  assert.deepEqual(Array.from(a.r), Array.from(b.r));
  assert.deepEqual(Array.from(n.r), Array.from(b.r));
});

test('ModelBrightness legacy path: gamma 1.0 with that brightness, overridden by any <dimmingCurve>', () => {
  const ref = referenceBasic(50, 1.0);
  const c = buildReverseCurve(undefined, '50');
  assertTables(c, ref.rev, ref.rev, ref.rev);
  // strtol: "50.7" -> 50
  const c2 = buildReverseCurve(undefined, '50.7');
  assertTables(c2, ref.rev, ref.rev, ref.rev);
  // a number is accepted and truncated
  assertTables(buildReverseCurve(undefined, 50), ref.rev, ref.rev, ref.rev);
  assert.equal(buildReverseCurve(undefined, '0'), null);
  assert.equal(buildReverseCurve(undefined, ''), null);
  // a <dimmingCurve> element replaces the ModelBrightness curve, even an empty one
  assert.equal(buildReverseCurve(curveEl('<dimmingCurve/>'), '50'), null);
  const ref22 = referenceBasic(0, 2.2);
  const c3 = buildReverseCurve(curveEl('<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>'), '50');
  assertTables(c3, ref22.rev, ref22.rev, ref22.rev);
});

test('file curves: read by basename, low half keeps first hit, high half keeps last', () => {
  // data: 0..255 halved (x >> 1), so each output value v is hit by 2v and 2v+1
  const lines: string[] = [];
  for (let x = 0; x < 256; x++) lines.push(String(x >> 1));
  const text = lines.join('\r\n') + '\r\n';
  const asked: string[] = [];
  const read = (name: string) => {
    asked.push(name);
    return name === 'half.txt' ? text : undefined;
  };
  const c = buildReverseCurve(curveEl('<dimmingCurve><all filename="C:\\curves\\half.txt"/></dimmingCurve>'), undefined, read);
  assert.deepEqual(asked, ['half.txt']);
  assert.ok(c);
  // count <= 127: first hit kept -> reverse[v] = 2v for v < 64
  assert.equal(c.r[10], 20);
  // count > 127: last hit kept -> reverse[v] = 2v+1 for v >= 64
  assert.equal(c.r[100], 201);
  // 128..255 never hit: fixup copies reverse[127] = 255
  assert.equal(c.r[127], 255);
  assert.equal(c.r[200], 255);

  const warnings: string[] = [];
  assert.equal(buildReverseCurve(curveEl('<dimmingCurve><all filename="missing.txt"/></dimmingCurve>'), undefined, read, warnings), null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /missing\.txt/);
  // identity file -> null
  const ident = IDENTITY.join('\n');
  assert.equal(buildReverseCurve(curveEl('<dimmingCurve><all filename="id.txt"/></dimmingCurve>'), undefined, () => ident), null);
});

// ---------------------------------------------------------------------------
// Transparency

function alpha(rgb: number[], t: number, bt: number): number[] {
  const out = new Uint8Array(4);
  applyTransparency(Uint8Array.from(rgb), t, bt, out, 0);
  return Array.from(out);
}

test('transparency: float32 arithmetic and floor', () => {
  // The shipped build computes (100 - t) * 2.55f as fmadd(t, -2.55f, 255.0f); -2.55f = -2.54999995
  assert.deepEqual(alpha([200, 10, 10], 0, 0), [200, 10, 10, 255]);
  // 255 - 50 * 2.54999995 = 127.5000024 -> float 127.5 -> floor 127
  assert.deepEqual(alpha([200, 10, 10], 50, 0), [200, 10, 10, 127]);
  // 255 - 80 * 2.54999995 = 51.0000038 -> floor 51 (the double (100-80) * 2.55f = 50.99999905 would floor to 50)
  assert.deepEqual(alpha([200, 10, 10], 80, 0), [200, 10, 10, 51]);
  // 100% -> 0
  assert.deepEqual(alpha([200, 10, 10], 100, 0), [200, 10, 10, 0]);
});

test('transparency: black uses only blackTransparency, clamped', () => {
  assert.deepEqual(alpha([0, 0, 0], 50, 0), [0, 0, 0, 255]);
  assert.deepEqual(alpha([0, 0, 0], 50, 80), [0, 0, 0, 51]);
  // 150 -> 255 - 150*2.55 = -127.5 -> floor -128 -> clamped 0
  assert.deepEqual(alpha([0, 0, 0], 0, 150), [0, 0, 0, 0]);
  // -10 -> 255 + 10*2.55 = 280.5 -> clamped 255
  assert.deepEqual(alpha([0, 0, 0], 0, -10), [0, 0, 0, 255]);
});

test('transparency: dark colours blend toward the black transparency', () => {
  // maxCol 32 < 64, transparency 0 -> colorAlpha 255; blackAlpha = floor(0*2.55) = 0
  //   (32*255 + 32*0)/64 = 127.5 -> 127
  assert.deepEqual(alpha([32, 0, 0], 0, 100), [32, 0, 0, 127]);
  // transparency 50 -> 127, black 80 -> 51, maxCol 16: (16*127 + 48*51)/64 = (2032+2448)/64 = 70
  assert.deepEqual(alpha([16, 16, 16], 50, 80), [16, 16, 16, 70]);
  // maxCol 64 is not "dark": no blend
  assert.deepEqual(alpha([64, 0, 0], 50, 80), [64, 0, 0, 127]);
});

test('transparency: non-black alpha is not clamped and wraps as uint8', () => {
  // fmadd(150, -2.54999995, 255) = -127.4999928 -> float -127.49999 -> floor -128 -> (uint8_t) 128
  assert.deepEqual(alpha([200, 0, 0], 150, 0), [200, 0, 0, 128]);
});

// ---------------------------------------------------------------------------
// Pipeline order

test('pipeline: decode, then reverse on the combined colour, then transparency', () => {
  const curve = buildReverseCurve(curveEl('<dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve>'), undefined);
  const p = makeNodeColourPipeline(spec('GRB Nodes'), curve, 50, 0);
  const out = new Uint8Array(8);
  // GRB bytes [0, 21, 255] -> r=21 g=0 b=255 -> reverse (82, 0, 255) -> alpha 127
  p.colour(Uint8Array.of(9, 0, 21, 255), 1, out, 4);
  assert.deepEqual(Array.from(out.slice(4)), [82, 0, 255, 127]);

  // RGBW R=G=B->W: W=21 makes grey 21 first, then the curve reverses each component
  const p2 = makeNodeColourPipeline(spec('RGBW Nodes'), curve, 0, 0);
  p2.colour(Uint8Array.of(200, 0, 0, 21), 0, out, 0);
  assert.deepEqual(Array.from(out.slice(0, 4)), [82, 82, 82, 255]);
});

test('pipeline: strobe stand-in blacks out an unlit strobe before transparency', () => {
  const p = makeNodeColourPipeline(spec('Strobes'), null, 0, 80);
  const out = new Uint8Array(4);
  p.colour(Uint8Array.of(200), 0, out, 0, true);
  assert.deepEqual(Array.from(out), [200, 200, 200, 255]);
  // unlit -> xlBLACK -> black branch of ApplyTransparency -> alpha 51
  p.colour(Uint8Array.of(200), 0, out, 0, false);
  assert.deepEqual(Array.from(out), [0, 0, 0, 51]);
  // non-strobe types ignore the flag
  const q = makeNodeColourPipeline(spec('RGB Nodes'), null, 0, 0);
  q.colour(Uint8Array.of(1, 2, 3), 0, out, 0, false);
  assert.deepEqual(Array.from(out), [1, 2, 3, 255]);
  // stand-in is deterministic and lights roughly one in five
  let lit = 0;
  for (let n = 0; n < 1000; n++) if (strobeLitStandIn(7, n)) lit++;
  assert.equal(strobeLitStandIn(7, 3), strobeLitStandIn(7, 3));
  assert.ok(lit > 150 && lit < 250, `lit ${lit}`);
});

// ---------------------------------------------------------------------------
// Owner's show

test("owner's layout: 24 gamma-2.2 models share one reverse table, 3 are identity", (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW not set');
    return;
  }
  const root = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  const modelsEl = child(root, 'models');
  assert.ok(modelsEl);
  const models = children(modelsEl, 'model');
  assert.equal(models.length, 27);
  const ref = referenceBasic(0, 2.2);
  let withCurve = 0;
  let identity = 0;
  let first: ReverseCurve | null = null;
  const warnings: string[] = [];
  const readCurveFile = (name: string) => {
    const p = path.join(show, name);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined;
  };
  for (const m of models) {
    const curve = buildReverseCurve(child(m, 'dimmingCurve'), attrStr(m, 'ModelBrightness'), readCurveFile, warnings);
    if (curve === null) {
      identity++;
      continue;
    }
    withCurve++;
    assert.deepEqual(Array.from(curve.r), ref.rev);
    assert.deepEqual(Array.from(curve.g), ref.rev);
    assert.deepEqual(Array.from(curve.b), ref.rev);
    if (first === null) first = curve;
    else assert.deepEqual(Array.from(curve.r), Array.from(first.r));
    // every model in this show is "RGB Nodes": 3 channels, identity ordering
    const d = makeNodeDecoder({
      stringType: attrStr(m, 'StringType', 'RGB Nodes') as string,
      rgbwHandling: attrStr(m, 'RGBWHandling', '') as string,
      customColor: attrStr(m, 'CustomColor', '#000000') as string,
      superStringColours: [],
    });
    assert.equal(d.channelsPerNode, 3);
  }
  assert.equal(withCurve, 24);
  assert.equal(identity, 3);
  assert.deepEqual(warnings, []);
});
