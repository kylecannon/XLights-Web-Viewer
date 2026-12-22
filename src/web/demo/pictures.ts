// The demo's pictures, drawn here in code and written as PNGs into its folder:
//
//   demo-sign.png     the roof sign's board, its words a Label over it (yard.ts)
//   demo-room.png     the living room through its window
//   demo-santa.png    a shadow on the blind upstairs
//   demo-snowman.png  a DMX Servo's still picture
//   demo-arm.png      its waving arm, whose shoulder is the picture's middle
//   demo-candles.png  behind the lights of the arch of candles upstairs
//   demo-deer.png     an Image view object on the lawn
//   demo-snow.png     the Terrain's, seen from above, the street at the bottom
//
// Pure, for a web worker (build.ts): no canvas. A picture is painted shape by
// shape, each a signed distance (negative inside) with the box it lies in, so
// a small shape costs its own box and not the whole picture. All of them take
// about 0.3 s.

import { candleAt, CANDLES, DRIVE, PATH, SNOW, STREET } from './places.ts';

type Rgb = readonly [number, number, number];
type Point = readonly [number, number];

interface Shape {
  box: readonly [number, number, number, number]; // x0, y0, x1, y1
  d(x: number, y: number): number;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const oval = (cx: number, cy: number, rx: number, ry: number): Shape => ({
  box: [cx - rx, cy - ry, cx + rx, cy + ry],
  d: (x, y) => (Math.hypot((x - cx) / rx, (y - cy) / ry) - 1) * Math.min(rx, ry),
});
const disc = (cx: number, cy: number, r: number): Shape => ({ box: [cx - r, cy - r, cx + r, cy + r], d: (x, y) => Math.hypot(x - cx, y - cy) - r });

// A box with corners of radius r.
const slab = (x0: number, y0: number, x1: number, y1: number, r = 0): Shape => ({
  box: [x0, y0, x1, y1],
  d: (x, y) => {
    const qx = Math.abs(x - (x0 + x1) / 2) - (x1 - x0) / 2 + r;
    const qy = Math.abs(y - (y0 + y1) / 2) - (y1 - y0) / 2 + r;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  },
});

// How far (x, y) is from the line a to b, and where along it, 0 to 1.
function toLine(x: number, y: number, [ax, ay]: Point, [bx, by]: Point): [number, number] {
  const dx = bx - ax;
  const dy = by - ay;
  const t = clamp01(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy));
  return [Math.hypot(x - ax - t * dx, y - ay - t * dy), t];
}

// A round-ended bar, radius r.
const bar = (a: Point, b: Point, r: number): Shape => ({
  box: [Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r],
  d: (x, y) => toLine(x, y, a, b)[0] - r,
});

const polygon = (p: readonly Point[]): Shape => ({
  box: [Math.min(...p.map((v) => v[0])), Math.min(...p.map((v) => v[1])), Math.max(...p.map((v) => v[0])), Math.max(...p.map((v) => v[1]))],
  d: (x, y) => {
    let inside = false;
    let d = Infinity;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i];
      const [xj, yj] = p[j];
      d = Math.min(d, toLine(x, y, p[j], p[i])[0]);
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside ? -d : d;
  },
});

// Of several shapes as one, and one only where another is.
const together = (...s: Shape[]): Shape => ({
  box: [Math.min(...s.map((v) => v.box[0])), Math.min(...s.map((v) => v.box[1])), Math.max(...s.map((v) => v.box[2])), Math.max(...s.map((v) => v.box[3]))],
  d: (x, y) => s.reduce((d, v) => Math.min(d, v.d(x, y)), Infinity),
});
// A shape grown by r, or shrunk by a negative one.
const grown = (s: Shape, r: number): Shape => ({ box: [s.box[0] - r, s.box[1] - r, s.box[2] + r, s.box[3] + r], d: (x, y) => s.d(x, y) - r });

// The same numbers everywhere: no Math.random.
const hash = (x: number, y: number): number => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const noise = (x: number, y: number): number => {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const u = x - xi;
  const v = y - yi;
  const a = u * u * (3 - 2 * u);
  const b = v * v * (3 - 2 * v);
  return (hash(xi, yi) * (1 - a) + hash(xi + 1, yi) * a) * (1 - b) + (hash(xi, yi + 1) * (1 - a) + hash(xi + 1, yi + 1) * a) * b;
};

export interface Picture {
  file: string;
  width: number;
  height: number;
  rgba: Uint8Array; // the top row first
}

class Painting {
  readonly w: number;
  readonly h: number;
  private readonly px: Float32Array; // r, g, b 0..255 and alpha 0..1
  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.px = new Float32Array(w * h * 4);
  }

  // Lays a colour over what is there. soft: half the width of its edge.
  put(s: Shape, colour: Rgb | ((x: number, y: number) => Rgb), alpha = 1, soft = 0.7): void {
    const [x0, y0, x1, y1] = s.box;
    const px = this.px;
    const toX = Math.min(this.w, Math.ceil(x1 + soft));
    const toY = Math.min(this.h, Math.ceil(y1 + soft));
    for (let j = Math.max(0, Math.floor(y0 - soft)); j < toY; j++) {
      for (let i = Math.max(0, Math.floor(x0 - soft)); i < toX; i++) {
        const k = clamp01(0.5 - s.d(i + 0.5, j + 0.5) / (2 * soft)) * alpha;
        if (k <= 0) continue;
        const c = typeof colour === 'function' ? colour(i + 0.5, j + 0.5) : colour;
        const o = (j * this.w + i) * 4;
        const under = px[o + 3] * (1 - k);
        const a = k + under;
        for (let q = 0; q < 3; q++) px[o + q] = (c[q] * k + px[o + q] * under) / a;
        px[o + 3] = a;
      }
    }
  }

  get everywhere(): Shape {
    return { box: [0, 0, this.w, this.h], d: () => -9 };
  }

  done(file: string): Picture {
    const rgba = new Uint8ClampedArray(this.px.length);
    for (let i = 0; i < rgba.length; i++) rgba[i] = i % 4 === 3 ? this.px[i] * 255 : this.px[i];
    return { file, width: this.w, height: this.h, rgba: new Uint8Array(rgba.buffer) };
  }
}

// ------------------------------------------------------------------ the pictures

const WOOD: Rgb = [96, 58, 30];
const SCARLET: Rgb = [200, 26, 34];

function sign(): Picture {
  const p = new Painting(672, 180);
  const { w, h } = p;
  const board = slab(8, 26, w - 8, h - 6, 26);
  p.put(board, [232, 178, 72]);
  p.put(grown(board, -7), (_x, y) => [126, 14, 22].map((c) => c * (1 - (0.15 * (y - 26)) / (h - 32))) as unknown as Rgb);
  p.put({ box: board.box, d: (x, y) => Math.abs(board.d(x, y) + 15) - 1.6 }, [232, 178, 72]);
  // Holly at both ends, clear of the words: three leaves and three berries.
  for (const side of [-1, 1]) {
    const at: Point = [side < 0 ? 54 : w - 54, 108];
    for (const [turn, long] of [[-0.5, 40], [0.55, 40], [2.6, 34]]) {
      const a = side < 0 ? turn : Math.PI - turn;
      const tip: Point = [at[0] + Math.cos(a) * long, at[1] + Math.sin(a) * long];
      // Widest in its middle, with points along its edge.
      const leaf = (x: number, y: number): number => {
        const [d, t] = toLine(x, y, at, tip);
        return d - 11 * Math.sin(Math.PI * Math.min(1, t * 0.92 + 0.08)) * (0.82 + 0.18 * Math.cos(t * 6 * Math.PI));
      };
      p.put({ box: grown(bar(at, tip, 0), 12).box, d: leaf }, [24, 104, 44]);
      p.put(bar(at, tip, 0.8), [80, 170, 90]);
    }
    for (const [dx, dy] of [[-8, -4], [7, -7], [1, 8]]) {
      p.put(disc(at[0] + dx, at[1] + dy, 8), [220, 22, 30]);
      p.put(disc(at[0] + dx - 2.4, at[1] + dy - 2.6, 2), [255, 190, 190]);
    }
  }
  // Snow along the top, dripping.
  const snowTop = (x: number): number => 10 + 4 * Math.sin(x * 0.02 + 1);
  const snowFoot = (x: number): number => 38 + 5 * Math.sin(x * 0.045) + 7 * Math.max(0, Math.sin(x * 0.11 + 1)) ** 2 + 4 * noise(x * 0.09, 3);
  p.put({ box: [0, 0, w, 60], d: (x, y) => Math.max(y - snowFoot(x), snowTop(x) - y, 14 - x + (y - 18) * 0.4, x - (w - 14) + (y - 18) * 0.4) }, [236, 244, 255], 1, 1.2);
  return p.done('demo-sign.png');
}

function room(): Picture {
  const p = new Painting(424, 264);
  const { w, h } = p;
  // The wall, lit from the fire, and the floor.
  p.put(p.everywhere, (x, y) => {
    const glow = Math.max(0, 1 - Math.hypot(x - 300, (y - 170) * 1.1) / 330);
    return [120 + 135 * glow, 64 + 96 * glow, 24 + 44 * glow];
  });
  p.put(slab(-9, 226, w + 9, h + 9), [86, 42, 20]);
  // The fireplace, its fire and three stockings.
  p.put(slab(244, 104, 356, 230, 3), [122, 52, 34]);
  for (let k = 0; k < 9; k++) p.put(slab(244, 111.4 + k * 14, 356, 112.6 + k * 14), [90, 36, 24], 0.8);
  p.put(slab(234, 94, 366, 106, 2), [74, 34, 18]);
  p.put(slab(270, 150, 330, 230, 26), [22, 8, 6]);
  p.put(oval(300, 214, 25, 16), [255, 120, 20], 1, 3);
  p.put(polygon([[284, 224], [290, 186], [297, 206], [302, 172], [308, 204], [314, 190], [318, 224]]), [255, 196, 60], 1, 2);
  for (const [x, colour] of [[262, SCARLET], [300, [30, 130, 60]], [338, SCARLET]] as [number, Rgb][]) {
    p.put(together(slab(x - 6, 106, x + 6, 132, 2), slab(x - 6, 126, x + 14, 138, 6)), colour);
    p.put(slab(x - 7, 104, x + 7, 111, 2), [246, 246, 246]);
  }
  // The tree, its lights and its star.
  p.put(slab(108, 222, 122, 236, 1), [60, 32, 16]);
  for (const [top, wide, tall] of [[52, 34, 60], [88, 50, 70], [128, 66, 98]]) p.put(polygon([[115, top], [115 + wide, top + tall], [115 - wide, top + tall]]), [22, 84, 40]);
  const bulbs: Rgb[] = [[255, 210, 90], [255, 80, 60], [90, 190, 255], [120, 255, 120]];
  for (let k = 0; k < 34; k++) {
    const y = 84 + hash(k, 1) * 132;
    p.put(disc(115 + (hash(k, 2) - 0.5) * 2 * (6 + (y - 60) * 0.32), y, 3), bulbs[k % 4]);
  }
  p.put(polygon(Array.from({ length: 10 }, (_, k): Point => {
    const a = -Math.PI / 2 + (k * Math.PI) / 5;
    const r = k % 2 ? 6 : 14;
    return [115 + r * Math.cos(a), 44 + r * Math.sin(a)];
  })), [255, 226, 110]);
  // Curtains, a cat on the sill, the window's frame.
  for (const mirrored of [false, true]) {
    const u = (x: number): number => (mirrored ? w - x : x);
    p.put({ box: [u(mirrored ? 60 : 0), 0, u(mirrored ? 0 : 60), h], d: (x, y) => u(x) - 34 - 16 * (y / h) ** 2 - 3 * Math.sin(y * 0.03) }, (x) => [150 + 30 * Math.sin(u(x) * 0.7), 24, 30]);
  }
  p.put(together(oval(196, 238, 17, 25), disc(196, 208, 12), polygon([[185, 204], [187, 189], [194, 199]]), polygon([[198, 199], [205, 189], [207, 204]]), bar([210, 252], [232, 236], 4), bar([232, 236], [236, 218], 4)), [20, 12, 12]);
  p.put(slab(-9, h - 8, w + 9, h + 9), [24, 18, 18]);
  for (const x of [w / 3, (2 * w) / 3]) p.put(slab(x - 4, -9, x + 4, h + 9), [18, 18, 20]);
  return p.done('demo-room.png');
}

function santa(): Picture {
  const p = new Painting(284, 229);
  const { w, h } = p;
  // A lamp behind the blind.
  p.put(p.everywhere, (x, y) => {
    const glow = Math.max(0, 1 - Math.hypot(x - 150, y - 120) / 240);
    const slat = y % 13 < 1.6 ? 0.72 : 1;
    return [(110 + 145 * glow) * slat, (74 + 116 * glow) * slat, (34 + 62 * glow) * slat];
  });
  const dark: Rgb = [34, 14, 16];
  // His sack and the hand on it, his body, head, beard and hat, and a wave.
  p.put(together(oval(78, 150, 48, 56), bar([104, 108], [138, 118], 9), oval(158, 196, 58, 72), disc(164, 100, 25), disc(191, 101, 6), disc(110, 52, 10), bar([200, 160], [236, 122], 13), disc(239, 114, 14)), dark);
  p.put(together(polygon([[142, 104], [190, 104], [196, 132], [176, 152], [150, 138]]), polygon([[137, 88], [190, 84], [168, 44], [134, 30], [114, 46], [130, 56]])), dark, 1, 2);
  p.put(slab(w / 2 - 4, -9, w / 2 + 4, h + 9), [18, 18, 20]);
  return p.done('demo-santa.png');
}

function snowman(): Picture {
  const p = new Painting(256, 256);
  p.put(together(bar([90, 128], [44, 160], 3), bar([58, 150], [46, 142], 2)), WOOD);
  // Three balls, lit from the upper left.
  for (const [y, r] of [[200, 54], [128, 41], [72, 30]]) {
    p.put(disc(128, y, r), (px, py) => {
      const l = 1 - (0.55 * Math.hypot(px - 128 + r * 0.35, py - y + r * 0.4)) / (1.7 * r);
      return [238 * l, 246 * l, 255 * Math.min(1, l * 1.04)];
    });
  }
  const scarf = together(slab(101, 92, 155, 106, 7), slab(138, 96, 153, 142, 5));
  p.put(scarf, (x, y) => (Math.floor((x + y) / 7) % 3 === 0 ? [245, 245, 245] : SCARLET));
  for (const y of [124, 142, 184, 206]) p.put(disc(124, y, 3.6), [26, 26, 30]);
  for (const x of [117, 139]) p.put(disc(x, 66, 3.8), [20, 20, 24]);
  p.put(polygon([[126, 71], [128, 79], [156, 80]]), [255, 134, 30]);
  for (let k = -3; k <= 3; k++) p.put(disc(128 + k * 5, 90 - k * k * 0.7, 1.7), [20, 20, 24]);
  p.put(together(slab(92, 42, 164, 50, 3), slab(106, 6, 150, 46, 4)), [24, 24, 30]);
  p.put(slab(106, 34, 150, 43), [190, 24, 32]);
  return p.done('demo-snowman.png');
}

function arm(): Picture {
  const p = new Painting(160, 160);
  p.put(together(bar([80, 80], [146, 80], 4), bar([126, 80], [144, 64], 3)), [110, 66, 34]);
  p.put(together(disc(148, 82, 10), disc(142, 73, 5)), SCARLET);
  return p.done('demo-arm.png');
}

// Half an oval of wood on a board, a lit candle at each place round it.
function candles(): Picture {
  const s = 256;
  const p = new Painting(s, s);
  const at = (u: number, v: number): Point => [u * s, (1 - v) * s];
  const { board, wide, high, tall } = CANDLES;
  const [cx, cy] = at(0.5, board);
  const foot = slab(cx - (wide + 0.06) * s, cy - 2, cx + (wide + 0.06) * s, cy + 14, 4);
  const oval2 = oval(cx, cy, wide * s, high * s);
  p.put({ box: grown(oval2, 6).box, d: (x, y) => Math.max(Math.abs(oval2.d(x, y)) - 5, y - cy) }, WOOD);
  p.put(foot, WOOD);
  for (let k = 0; k < CANDLES.count; k++) {
    const [x, y] = at(...candleAt(k));
    const top = y - tall * s;
    p.put(oval(x, top - 9, 26, 28), [255, 176, 60], 0.28, 9);
    p.put(slab(x - 4, top, x + 4, y, 1), [246, 238, 214]);
    p.put(oval(x, top - 8, 3.6, 9), [255, 214, 110], 1, 1);
  }
  return p.done('demo-candles.png');
}

// Cut out of board, with a pale edge: a young one and a grown one.
function deer(): Picture {
  const p = new Painting(256, 200);
  const one = (x: number, scale: number, facing: 1 | -1, colour: Rgb): void => {
    // Drawn facing right, 180 tall, its feet on the picture's foot.
    const at = (u: number, v: number): Point => [x + facing * scale * u, p.h + scale * (v - 180)];
    const limb = (a: Point, b: Point, r: number): Shape => bar(at(...a), at(...b), r * scale);
    const [bx, by] = at(0, 104);
    const body = together(
      oval(bx, by, 40 * scale, 19 * scale),
      limb([30, 96], [48, 60], 9), // neck
      limb([48, 54], [66, 60], 7), // head
      polygon([at(40, 50), at(32, 40), at(48, 48)]), // ear
      ...[[-30, 108, -34], [-20, 112, -18], [26, 110, 24], [34, 106, 38]].map(([u, v, foot]) => limb([u, v], [foot, 178], 4)),
      limb([-38, 96], [-48, 88], 4), // tail
      limb([48, 48], [40, 20], 2.4),
      limb([40, 20], [52, 2], 2.2),
      limb([43, 32], [28, 20], 2.2),
      limb([44, 24], [58, 18], 2),
      limb([54, 48], [62, 22], 2.4),
      limb([62, 22], [76, 8], 2.2),
      limb([60, 32], [76, 28], 2.2),
    );
    p.put(grown(body, 3), [246, 236, 214]);
    p.put(body, colour);
    p.put(disc(...at(72, 61), 4.2 * scale), [226, 30, 34]);
    const [cx, cy] = at(41, 78);
    p.put(slab(cx - 11 * scale, cy - 4 * scale, cx + 11 * scale, cy + 4 * scale, 3 * scale), [196, 28, 34]);
  };
  one(74, 0.72, -1, [126, 82, 48]);
  one(172, 1, 1, [150, 98, 56]);
  return p.done('demo-deer.png');
}

// Drifts, fading out raggedly at the edges, and none on the path, the drive or
// the street.
function snow(): Picture {
  const [x0, x1, z0, z1] = SNOW;
  const w = 576;
  const h = 450;
  const rgba = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = x0 + ((i + 0.5) / w) * (x1 - x0);
      const z = z0 + ((j + 0.5) / h) * (z1 - z0);
      const drift = 0.5 * noise(x * 0.0032, z * 0.006) + 0.3 * noise(x * 0.009 + 7, z * 0.016) + 0.2 * noise(x * 0.03, z * 0.05);
      const l = 0.72 + 0.28 * drift + 0.05 * (hash(i, j) - 0.5);
      const edge = clamp01(Math.min((x - x0) / 420, (x1 - x) / 420, (z - z0) / 260, (z1 - z) / 230) + 0.25 * (noise(x * 0.006, z * 0.006) - 0.5));
      // Swept by hand: the edges wander.
      const wander = 9 * (noise(x * 0.05, z * 0.05) - 0.5) + 4 * (hash(i, j) - 0.5);
      const fromSwept = Math.min(
        ...[PATH, DRIVE].map(([a, b, from]) => Math.max(Math.abs(x - (a + b) / 2) - (b - a) / 2 - 5 + wander, from - 4 - z, z - STREET[2])),
        Math.max(STREET[2] - z, z - STREET[3]) + wander,
      );
      const a = edge * clamp01(fromSwept / 10 + 0.5);
      const o = (j * w + i) * 4;
      rgba[o] = 214 * l;
      rgba[o + 1] = 226 * l;
      rgba[o + 2] = 246 * l;
      rgba[o + 3] = 255 * a * a * (3 - 2 * a);
    }
  }
  return { file: 'demo-snow.png', width: w, height: h, rgba };
}

export const PICTURES: readonly (() => Picture)[] = [sign, room, santa, snowman, arm, candles, deer, snow];

// ------------------------------------------------------------------ PNG

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// RGBA, 8 bits a channel, each row's bytes less those of the pixel to its left
// (the Sub filter), which packs smaller. deflate: zlib, as build.ts has it.
export async function encodePng(p: Picture, deflate: (raw: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const stride = p.width * 4;
  const raw = new Uint8Array(p.height * (stride + 1));
  for (let y = 0; y < p.height; y++) {
    const o = y * (stride + 1);
    raw[o] = 1;
    for (let x = 0; x < stride; x++) raw[o + 1 + x] = p.rgba[y * stride + x] - (x >= 4 ? p.rgba[y * stride + x - 4] : 0);
  }
  const chunk = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + body.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, body.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(body, 8);
    dv.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));
    return out;
  };
  const head = new Uint8Array(13);
  new DataView(head.buffer).setUint32(0, p.width);
  new DataView(head.buffer).setUint32(4, p.height);
  head.set([8, 6], 8); // 8 bits, RGBA
  const parts = [Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk('IHDR', head), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((s, q) => s + q.length, 0));
  let at = 0;
  for (const q of parts) {
    out.set(q, at);
    at += q.length;
  }
  return out;
}
