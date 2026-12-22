// A world box grown point by point: what the renderer keeps of where the
// things it draws are, to put the near plane in front of them all
// (camera.ts fittedDepthProjection). A point that is not finite is left out:
// the GPU draws nothing of it.

export interface Box {
  readonly min: ArrayLike<number>;
  readonly max: ArrayLike<number>;
}

export class Extent implements Box {
  readonly min: [number, number, number] = [Infinity, Infinity, Infinity];
  readonly max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  clear(): void {
    this.min.fill(Infinity);
    this.max.fill(-Infinity);
  }

  get empty(): boolean {
    return this.min[0] > this.max[0];
  }

  // The point, and everything within r of it.
  add(x: number, y: number, z: number, r = 0): void {
    if (!Number.isFinite(x + y + z + r)) return;
    const { min, max } = this;
    if (x - r < min[0]) min[0] = x - r;
    if (y - r < min[1]) min[1] = y - r;
    if (z - r < min[2]) min[2] = z - r;
    if (x + r > max[0]) max[0] = x + r;
    if (y + r > max[1]) max[1] = y + r;
    if (z + r > max[2]) max[2] = z + r;
  }

  // Points of xyz each, one after another: `count` of them from number `first`.
  addPoints(p: ArrayLike<number>, first = 0, count = Math.floor(p.length / 3) - first): void {
    for (let i = first * 3; i < (first + count) * 3; i += 3) this.add(p[i], p[i + 1], p[i + 2]);
  }

  // A box's corners, through a column-major matrix when one is given.
  addBox({ min, max }: Box, m?: ArrayLike<number>): void {
    for (let k = 0; k < 8; k++) {
      const x = k & 1 ? max[0] : min[0];
      const y = k & 2 ? max[1] : min[1];
      const z = k & 4 ? max[2] : min[2];
      if (m) this.add(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
      else this.add(x, y, z);
    }
  }
}
