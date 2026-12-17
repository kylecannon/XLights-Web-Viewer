// Models that follow a moving part of another model (MotionParent and
// MotionParentPart): in the house preview such a model is drawn moved by
// that part's motion on each frame, and by the motion of whatever its
// parent follows in turn, ahead of its own placement. Every kind of model
// can follow: its lights, an Image's picture, a Label's text, a Custom
// model's background and a DMX model's shapes all move. The parts are a DMX
// Servo's, a Servo 3D's and a Skull's (src/core/dmx/motion-parts.ts).
//
// resolveMotionChains works out, once per show, which models each follower
// follows; composeMotion turns the parts' motions on one frame into the
// follower's. Every walk is bounded: a chain is followed for at most
// MAX_MOTION_DEPTH links, as xLights does, and a chain that comes back to a
// model already in it (a model following itself through others) is
// refused, where xLights follows the loop round until that limit: the model
// is drawn at its saved position and Status says why.
//
// Browser-safe: no node: imports.

import { xlTrim } from './layout.ts';
import type { Mat4 } from './math.ts';
import { mat4Multiply } from './math.ts';

// port of src-core/models/Model.cpp:4720 Model::GetMotionTransform
// (MAX_MOTION_DEPTH): "a skull on an arm on a body is three levels; the cap
// also stops cycles".
export const MAX_MOTION_DEPTH = 8;

// One step of a follower's chain: the model followed (an index into the
// models given) and the part of it.
export interface MotionLink {
  parent: number;
  part: string;
}

export interface MotionModel {
  name: string;
  motionParent: string; // '' for none
  motionParentPart: string;
  // MotionParent as the file writes it, to tell a model that names itself
  // (which xLights ignores, so motionParent is '') from one that names none.
  written: string;
}

// Per model, its chain, the model it follows first: null for a model that
// follows nothing, or whose chain loops. models are the house preview's
// first (followers of them), then the models outside it that those follow
// (Layout.motionParents), which are links of a chain only: their chains are
// null and they get no warnings. partsOf gives a model's moving parts ([]
// for a model with none). warnings name the followers the viewer leaves
// where they are, and the links that move nothing.
export function resolveMotionChains(
  models: readonly MotionModel[],
  partsOf: (index: number) => readonly string[],
  followers = models.length,
): { chains: (MotionLink[] | null)[]; warnings: string[] } {
  const byName = new Map<string, number>();
  models.forEach((m, i) => {
    if (!byName.has(m.name)) byName.set(m.name, i);
  });
  // port of src-core/models/ModelManager.cpp:257 ModelManager::GetModel:
  // the exact name, then the name trimmed of spaces and tabs.
  const find = (name: string): number => byName.get(name) ?? byName.get(xlTrim(name)) ?? -1;
  // Each model's parent, -1 for none or none found. One found only by
  // trimming can be the model itself, which moves nothing and ends the
  // chain there (port of Model.cpp:4728, parent == this).
  const parentOf = Int32Array.from(models, (m, i) => {
    if (m.motionParent === '') return -1;
    const p = find(m.motionParent);
    return p === i ? -1 : p;
  });
  const length = chainLengths(parentOf);
  const warnings: string[] = [];
  const chains = models.map((m, i): MotionLink[] | null => {
    if (i >= followers) return null;
    if (m.motionParent === '') {
      if (m.written !== '' && m.written === m.name) {
        warnings.push(`${m.name}: MotionParent names the model itself, which xLights ignores: it stays at its saved position`);
      }
      return null;
    }
    const first = parentOf[i];
    if (first < 0) {
      warnings.push(
        find(m.motionParent) === i
          ? `${m.name}: MotionParent "${m.motionParent}" names the model itself, which xLights ignores: it stays at its saved position`
          : `${m.name}: MotionParent "${m.motionParent}" is not a model of the layout: it stays at its saved position`,
      );
      return null;
    }
    if (length[i] === LOOPS) {
      // Name the models up to where the walk comes back, a few at most.
      const path = [m.name];
      const seen = new Set<number>([i]);
      let cur = first;
      while (path.length < 10 && !seen.has(cur)) {
        seen.add(cur);
        path.push(models[cur].name);
        cur = parentOf[cur];
      }
      path.push(seen.has(cur) ? models[cur].name : '…');
      warnings.push(`${m.name}: its MotionParent chain comes back round (${path.join(' → ')}), which the viewer does not follow: it stays at its saved position`);
      return null;
    }
    const links: MotionLink[] = [];
    for (let cur = i; links.length < MAX_MOTION_DEPTH && parentOf[cur] >= 0; cur = parentOf[cur]) {
      links.push({ parent: parentOf[cur], part: models[cur].motionParentPart });
    }
    const parts = partsOf(first);
    if (!parts.includes(m.motionParentPart)) {
      const known = parts.length === 0 ? `${m.motionParent} has no moving parts` : `${m.motionParent}'s parts are ${parts.join(', ')}`;
      warnings.push(`${m.name}: MotionParentPart "${m.motionParentPart}" is not a moving part (${known}), so it moves only as ${m.motionParent} itself follows another model`);
    }
    if (length[i] > MAX_MOTION_DEPTH) {
      warnings.push(`${m.name}: its MotionParent chain is ${length[i]} models long; xLights follows the first ${MAX_MOTION_DEPTH}, and so does the viewer`);
    }
    return links;
  });
  return { chains, warnings };
}

const UNKNOWN = -1;
const LOOPS = -2;

// Per model, how many parents its chain goes up before it ends, or LOOPS
// when it comes back to a model it has passed. Every model is walked
// through once, so this is linear in the model count whatever the parents.
function chainLengths(parentOf: Int32Array): Int32Array {
  const length = new Int32Array(parentOf.length).fill(UNKNOWN);
  for (let s = 0; s < parentOf.length; s++) {
    if (length[s] !== UNKNOWN) continue;
    const path: number[] = [];
    const onPath = new Set<number>();
    let cur = s;
    let end: number;
    for (;;) {
      if (cur < 0) {
        end = -1; // the last model on the path has no parent: length 0
        break;
      }
      if (length[cur] !== UNKNOWN) {
        end = length[cur];
        break;
      }
      if (onPath.has(cur)) {
        end = LOOPS;
        break;
      }
      onPath.add(cur);
      path.push(cur);
      cur = parentOf[cur];
    }
    for (let k = path.length - 1; k >= 0; k--) {
      if (end !== LOOPS) end++;
      length[path[k]] = end;
    }
  }
  return length;
}

// A follower's preview motion on one frame: each link's part motion, the
// last link's outermost (a part moves in its model's rest frame, then
// whatever that model follows carries it). partMotion gives a link's part
// motion (the link and its place in links), null when the part does not
// move. Null when no link moves, which leaves the follower where it is saved
// (ClearPreviewMotion).
// port of src-core/models/Model.cpp:4720 Model::GetMotionTransform
export function composeMotion(links: readonly MotionLink[], partMotion: (link: MotionLink, index: number) => Mat4 | null): Mat4 | null {
  let motion: Mat4 | null = null;
  for (let k = Math.min(links.length, MAX_MOTION_DEPTH) - 1; k >= 0; k--) {
    const part = partMotion(links[k], k);
    if (part === null) continue;
    motion = motion === null ? part : mat4Multiply(motion, part);
  }
  return motion;
}
