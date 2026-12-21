// Cinematic look: bulb sizes in world units and the coarse light clusters the
// house and ground are lit by. Pure functions over the PixelBatch arrays, so
// they run under Node too.
//
// A layout carries no physical unit, so a bulb is sized from the spacing of
// its own model's lights: the median distance between consecutive lights of a
// model. A string of pixels at the usual 3-4 inch pitch then gets a bulb of
// roughly a centimetre or two across, whatever unit the layout was drawn in,
// and a model's PixelSize scales it around xLights' common setting of 10.

export const BULB = {
  coreOfSpacing: 0.16, // core radius as a fraction of the model's light spacing
  minCore: 0.05, // world units, after scaling
  maxCore: 12,
  refPixelSize: 10, // PixelSize that keeps the spacing-derived size
  minFactor: 0.5, // PixelSize factor limits
  maxFactor: 2.5,
  fallbackSpacing: 4, // when no model has two distinct lights
};

function median(xs: number[]): number {
  if (xs.length === 0) return NaN;
  xs.sort((a, b) => a - b);
  const m = xs.length >> 1;
  return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
}

// Model ranges [from, to) over the lights, from modelStart (ascending first
// light per model); the whole batch is one model without it.
export function modelRanges(n: number, modelStart?: Uint32Array): [number, number][] {
  const starts: number[] = [];
  if (modelStart && modelStart.length) {
    for (const s of modelStart) if (s < n && (starts.length === 0 || s > starts[starts.length - 1])) starts.push(s);
    if (starts[0] !== 0) starts.unshift(0);
  } else {
    starts.push(0);
  }
  return starts.map((s, i) => [s, i + 1 < starts.length ? starts[i + 1] : n]);
}

// The median distance between consecutive distinct lights of each model, or NaN.
export function modelSpacings(positions: Float32Array, ranges: [number, number][]): number[] {
  return ranges.map(([from, to]) => {
    const d: number[] = [];
    for (let i = from; i + 1 < to; i++) {
      const dx = positions[(i + 1) * 3] - positions[i * 3];
      const dy = positions[(i + 1) * 3 + 1] - positions[i * 3 + 1];
      const dz = positions[(i + 1) * 3 + 2] - positions[i * 3 + 2];
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (l > 1e-4) d.push(l);
    }
    return median(d);
  });
}

export function pixelSizeFactor(pixelSize: number): number {
  const f = Math.sqrt(Math.max(pixelSize, 1) / BULB.refPixelSize);
  return Math.min(BULB.maxFactor, Math.max(BULB.minFactor, f));
}

export interface BulbInput {
  positions: Float32Array;
  sizePx: Float32Array;
  nodeIndex: Uint32Array;
  modelStart?: Uint32Array;
}

// World-space core radius per light. A model whose lights are all skipped
// (skip[i] 1: a DMX model's nodes, drawn as its shape) has no bulbs and
// leaves the spacing to the others.
export function bulbRadii(b: BulbInput, skip?: Uint8Array): { radii: Float32Array; spacing: number } {
  const n = b.nodeIndex.length;
  const ranges = modelRanges(n, b.modelStart);
  const spacings = modelSpacings(b.positions, ranges).map((s, m) => {
    if (!skip) return s;
    const [from, to] = ranges[m];
    for (let i = from; i < to; i++) if (!skip[i]) return s;
    return NaN;
  });
  const known = spacings.filter((s) => Number.isFinite(s));
  const global = known.length ? median(known.slice()) : BULB.fallbackSpacing;
  const radii = new Float32Array(n);
  ranges.forEach(([from, to], m) => {
    const s = Number.isFinite(spacings[m]) ? spacings[m] : global;
    const base = s * BULB.coreOfSpacing;
    for (let i = from; i < to; i++) {
      const r = base * pixelSizeFactor(b.sizePx[i]);
      radii[i] = Math.min(BULB.maxCore, Math.max(BULB.minCore, r));
    }
  });
  return { radii, spacing: global };
}

// ------------------------------------------------------------------ clusters

export const MAX_CLUSTERS = 32;

export interface LightClusters {
  count: number;
  // Per cluster: centre xyz and a softening radius (half the cluster's extent,
  // at least two light spacings), so a wall right next to a string is not lit
  // as if by a point.
  centre: Float32Array; // 4 per cluster
  ranges: [number, number][]; // light ranges per cluster
  counts: number[]; // per cluster, the lights in its range that are not skipped
  lights: number; // lights in the batch
  // Per light, 1 for a light that lights the house some other way (a flood
  // lamp, render/floods.ts) and is left out of every cluster. Absent: none.
  skip?: Uint8Array;
}

function rangeBox(p: Float32Array, from: number, to: number, skip?: Uint8Array): { min: number[]; max: number[]; diag: number } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = from; i < to; i++) {
    if (skip && skip[i]) continue;
    for (let k = 0; k < 3; k++) {
      const v = p[i * 3 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  const diag = to > from && min[0] <= max[0] ? Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) : 0;
  return { min, max, diag };
}

// The runs of lights in [from, to) that skip leaves in.
function keptRuns(from: number, to: number, skip: Uint8Array): [number, number][] {
  const out: [number, number][] = [];
  let start = -1;
  for (let i = from; i <= to; i++) {
    const kept = i < to && !skip[i];
    if (kept && start < 0) start = i;
    else if (!kept && start >= 0) {
      out.push([start, i]);
      start = -1;
    }
  }
  return out;
}

function keptCount(from: number, to: number, skip?: Uint8Array): number {
  if (!skip) return to - from;
  let k = 0;
  for (let i = from; i < to; i++) if (!skip[i]) k++;
  return k;
}

// Splits the lights into at most MAX_CLUSTERS ranges: whole models, merged in
// batch order when there are more models than clusters, then the widest range
// halved until the clusters run out or every range is small. Lights marked in
// skip are in no cluster: a range never starts or ends on one, and one a
// merged range spans is passed over in its centre and its colour. Nor is a
// model whose lights are at no finite position (a Sphere with one node per
// strand): a cluster centred on NaN draws the house and the ground black.
export function buildClusters(positions: Float32Array, n: number, modelStart: Uint32Array | undefined, spacing: number, skip?: Uint8Array): LightClusters {
  let ranges = modelRanges(n, modelStart).filter(([a, b]) => b > a);
  if (skip) ranges = ranges.flatMap(([a, b]) => keptRuns(a, b, skip));
  ranges = ranges.filter(([a, b]) => {
    const box = rangeBox(positions, a, b, skip);
    return box.min.every(Number.isFinite) && box.max.every(Number.isFinite);
  });
  if (ranges.length > MAX_CLUSTERS) {
    const per = Math.ceil(ranges.length / MAX_CLUSTERS);
    const merged: [number, number][] = [];
    for (let i = 0; i < ranges.length; i += per) merged.push([ranges[i][0], ranges[Math.min(ranges.length, i + per) - 1][1]]);
    ranges = merged;
  }
  const diags = ranges.map(([a, b]) => rangeBox(positions, a, b, skip).diag);
  while (ranges.length < MAX_CLUSTERS) {
    let best = -1;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges[i][1] - ranges[i][0] < 2) continue;
      if (best < 0 || diags[i] > diags[best]) best = i;
    }
    if (best < 0 || diags[best] < spacing * 16) break;
    const [a, b] = ranges[best];
    const mid = (a + b) >> 1;
    // A range starts and ends on a kept light, so each half holds one; the
    // halves are trimmed to start and end on one too.
    let leftEnd = mid;
    let rightStart = mid;
    if (skip) {
      while (skip[leftEnd - 1]) leftEnd--;
      while (skip[rightStart]) rightStart++;
    }
    ranges.splice(best, 1, [a, leftEnd], [rightStart, b]);
    diags.splice(best, 1, rangeBox(positions, a, leftEnd, skip).diag, rangeBox(positions, rightStart, b, skip).diag);
  }
  const centre = new Float32Array(ranges.length * 4);
  ranges.forEach(([a, b], c) => {
    const box = rangeBox(positions, a, b, skip);
    for (let k = 0; k < 3; k++) centre[c * 4 + k] = (box.min[k] + box.max[k]) / 2;
    centre[c * 4 + 3] = Math.max(box.diag * 0.35, spacing * 2, 1e-3);
  });
  return { count: ranges.length, centre, ranges, counts: ranges.map(([a, b]) => keptCount(a, b, skip)), lights: n, skip };
}

// Puts each cluster holding a light of moved (first light, light count, in
// pairs) where its lights are now in positions: centre and softening radius
// worked out over the same lights as buildClusters does. The clusters keep
// their lights; only where they are changes.
export function moveClusters(cl: LightClusters, positions: Float32Array, spacing: number, moved: Uint32Array): void {
  cl.ranges.forEach(([a, b], c) => {
    let hit = false;
    for (let r = 0; r + 1 < moved.length && !hit; r += 2) hit = moved[r] < b && moved[r] + moved[r + 1] > a;
    if (!hit) return;
    const box = rangeBox(positions, a, b, cl.skip);
    if (!(box.min[0] <= box.max[0])) return; // every light skipped
    for (let k = 0; k < 3; k++) cl.centre[c * 4 + k] = (box.min[k] + box.max[k]) / 2;
    cl.centre[c * 4 + 3] = Math.max(box.diag * 0.35, spacing * 2, 1e-3);
  });
}

// sRGB byte -> linear, for the CPU side.
const SRGB_LUT = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_LUT[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

// The controller's output per light (src/core/show.ts ShowPixels.outputRow and
// outputTable): when given, a light's colour is read through its row of the
// table, as the glow shader does with the switch on.
export interface OutputLookup {
  row: Uint32Array; // per light
  table: Float32Array; // 256 * 4 floats per row
}

// Sums the linear light colour of each cluster from the node colours (RGBA
// bytes, alpha scaling the light), sampling at most about maxSamples lights in
// all and scaling up, so a 300k-light show costs the same as a small one.
// out: 4 floats per cluster (rgb sum, lights counted).
export function clusterColours(
  cl: LightClusters,
  nodeIndex: Uint32Array,
  colours: Uint8Array,
  out: Float32Array,
  maxSamples = 40000,
  output?: OutputLookup,
): void {
  const stride = Math.max(1, Math.ceil(cl.lights / maxSamples));
  const skip = cl.skip;
  for (let c = 0; c < cl.count; c++) {
    const [a, b] = cl.ranges[c];
    let r = 0;
    let g = 0;
    let bl = 0;
    let k = 0;
    for (let i = a; i < b; i += stride) {
      if (skip && skip[i]) continue;
      if (!lightColour(nodeIndex[i], i, colours, one, 0, output)) continue;
      r += one[0];
      g += one[1];
      bl += one[2];
      k++;
    }
    const lights = cl.counts[c];
    const scale = k > 0 ? lights / k : 0;
    out[c * 4] = r * scale;
    out[c * 4 + 1] = g * scale;
    out[c * 4 + 2] = bl * scale;
    out[c * 4 + 3] = lights;
  }
}

// One light's linear colour, as clusterColours sums it (a double each, so the
// sum is what it was before it went through lightColour).
const one = new Float64Array(3);

// The linear light of one light: its node's colour (RGBA bytes, alpha scaling
// the light), through its row of the output table when output is given. The
// house spill (clusterColours) and the flood washes read it here; the glow
// and lamp-head shaders read it as glow.ts GLSL_NODE_LIGHT does. Written to
// out[at .. at + 2]; false, with black written, for a node past the colours.
export function lightColour(node: number, light: number, colours: Uint8Array, out: Float32Array | Float64Array, at: number, output?: OutputLookup): boolean {
  const o = node * 4;
  if (o + 3 >= colours.length) {
    out[at] = out[at + 1] = out[at + 2] = 0;
    return false;
  }
  const al = colours[o + 3] / 255;
  if (output) {
    const t = output.table;
    const base = output.row[light] * 1024;
    out[at] = t[base + colours[o] * 4] * al;
    out[at + 1] = t[base + colours[o + 1] * 4 + 1] * al;
    out[at + 2] = t[base + colours[o + 2] * 4 + 2] * al;
  } else {
    out[at] = SRGB_LUT[colours[o]] * al;
    out[at + 1] = SRGB_LUT[colours[o + 1]] * al;
    out[at + 2] = SRGB_LUT[colours[o + 2]] * al;
  }
  return true;
}
