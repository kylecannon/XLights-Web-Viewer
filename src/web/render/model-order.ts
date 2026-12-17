// The order the faithful look draws its models in, as the house preview does:
// sorted far to near from the camera every frame, each model then adding its
// lights (and an Image's picture or a Label's text) to its xLights program in
// that order. GL-free, and allocation-free per frame, so the renderer can run
// it every frame and the tests can run it alone.
//
// port of src-ui-wx/layout/ModelPreview.cpp:1306 ModelPreview::Render: per
// model, p = ProjViewMatrix * (GetHcenterPos, GetVcenterPos, GetDcenterPos, 1),
// key std::round(p.z * 100) into a std::map<int32_t, std::list<Model*>>,
// walked from the largest key down; models with one key stay in list order.

const f = Math.fround;

// std::round on a float: halves away from zero.
function roundHalfAway(x: number): number {
  return x < 0 ? -Math.floor(-x + 0.5) : Math.floor(x + 0.5);
}

// Each model's sort key into keys[m]. projView is proj * view (column major).
// centres holds xyz per model, never flattened. flat: a 2D layout. xLights
// draws it through glm::ortho(0, w, 0, h) (near -1, far 1) and a view matrix
// that leaves z alone (ModelPreview.cpp:1814-1823), so p.z is -z there; the
// viewer's 2D camera is a perspective one and is not used for the key.
export function modelSortKeys(projView: Float64Array, centres: Float32Array, count: number, flat: boolean, keys: Int32Array): void {
  const m2 = f(projView[2]);
  const m6 = f(projView[6]);
  const m10 = f(projView[10]);
  const m14 = f(projView[14]);
  for (let m = 0; m < count; m++) {
    const x = centres[m * 3];
    const y = centres[m * 3 + 1];
    const z = centres[m * 3 + 2];
    const pz = flat ? f(-z) : f(f(f(f(m2 * x) + f(m6 * y)) + f(m10 * z)) + m14);
    const k = roundHalfAway(f(pz * 100));
    keys[m] = Number.isFinite(k) ? Math.max(-0x80000000, Math.min(0x7fffffff, k)) : 0;
  }
}

// Sorts rank[0..count) (model indices) into draw order: largest key first,
// equal keys by model index. Insertion sort, in place: the order of the frame
// before is nearly sorted already. Returns whether anything moved.
export function sortModels(keys: Int32Array, rank: Uint32Array, count: number): boolean {
  let moved = false;
  for (let i = 1; i < count; i++) {
    const m = rank[i];
    const k = keys[m];
    let j = i - 1;
    while (j >= 0) {
      const o = rank[j];
      const ko = keys[o];
      if (ko > k || (ko === k && o < m)) break;
      rank[j + 1] = o;
      j--;
    }
    if (j !== i - 1) {
      rank[j + 1] = m;
      moved = true;
    }
  }
  return moved;
}

// Where each model's lights sit in the layout-ordered instance array: the
// solid program's lights of every model in model order, then the
// transparent program's (Renderer.setPixels). from[p][m]..to[p][m] for
// program p (0 solid, 1 transparent); from === to for none.
export interface ModelRuns {
  from: [Uint32Array, Uint32Array];
  to: [Uint32Array, Uint32Array];
}

// The draw plan of one frame, filled by planDraws.
export interface DrawPlan {
  // Per program, the Image and Label items in draw order, and where each goes
  // among that program's lights: before instance at[i] of the drawn order.
  items: [Int32Array, Int32Array];
  at: [Int32Array, Int32Array];
  itemCount: [number, number];
}

export function newDrawPlan(items: number): DrawPlan {
  return {
    items: [new Int32Array(items), new Int32Array(items)],
    at: [new Int32Array(items), new Int32Array(items)],
    itemCount: [0, 0],
  };
}

// Writes the drawn instance order into dst from src (the layout-ordered
// instances, each model's run already depth sorted within itself) by walking
// the models in rank order, program by program, and fills plan with where
// each model's item goes. itemOf[m] is model m's item (an Image or Label), -1
// for none; itemProgram[i] is item i's program.
export function planDraws(
  rank: Uint32Array,
  count: number,
  runs: ModelRuns,
  src: Uint32Array,
  dst: Uint32Array,
  itemOf: Int32Array,
  itemProgram: Uint8Array,
  plan: DrawPlan,
): void {
  let k = 0;
  for (let p = 0; p < 2; p++) {
    const from = runs.from[p];
    const to = runs.to[p];
    let n = 0;
    for (let r = 0; r < count; r++) {
      const m = rank[r];
      const item = itemOf[m];
      if (item >= 0 && itemProgram[item] === p) {
        plan.items[p][n] = item;
        plan.at[p][n] = k;
        n++;
      }
      for (let i = from[m]; i < to[m]; i++) dst[k++] = src[i];
    }
    plan.itemCount[p] = n;
  }
}
