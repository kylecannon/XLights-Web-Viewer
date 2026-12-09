// GPU frame timing with EXT_disjoint_timer_query_webgl2: wrap the draws of a
// frame in begin()/end(), then poll() on later frames for the results.
// Results from a disjoint period (the GPU was interrupted) are dropped.

const TIME_ELAPSED_EXT = 0x88bf;
const GPU_DISJOINT_EXT = 0x8fbb;

export class GpuTimer {
  private readonly gl: WebGL2RenderingContext;
  private readonly ext: unknown;
  private pending: WebGLQuery[] = [];
  private active: WebGLQuery | null = null;

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  }

  get available(): boolean {
    return this.ext !== null;
  }

  begin(): void {
    if (!this.ext || this.active) return;
    const q = this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(TIME_ELAPSED_EXT, q);
    this.active = q;
  }

  end(): void {
    if (!this.ext || !this.active) return;
    this.gl.endQuery(TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }

  // Milliseconds of every query that has finished since the last poll, oldest first.
  poll(): number[] {
    const gl = this.gl;
    const out: number[] = [];
    if (!this.ext) return out;
    const disjoint = gl.getParameter(GPU_DISJOINT_EXT) as boolean;
    while (this.pending.length) {
      const q = this.pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
      if (!disjoint) out.push(ns / 1e6);
      gl.deleteQuery(q);
      this.pending.shift();
    }
    return out;
  }

  get waiting(): number {
    return this.pending.length;
  }

  dispose(): void {
    for (const q of this.pending) this.gl.deleteQuery(q);
    this.pending = [];
    if (this.active) this.gl.deleteQuery(this.active);
    this.active = null;
  }
}
