// The demo's saved cameras, each fitted to the window: the nearest that has
// all it looks at in view, clear of the controls. The first, the whole yard, is
// the one the show opens on. The page fits them all again whenever the window
// changes shape (Player.fitCameras), so a phone turned on its side still shows
// the singer's whole wreath.

import { mat4MulVec4, mat4Multiply } from '../../core/math.ts';
import type { LayoutCamera } from '../../core/layout.ts';
import { projectionMatrix, viewMatrix } from '../camera.ts';
import { corners } from './places.ts';
import type { Box } from './places.ts';

export const DEMO_CAMERA = 'Yard';

interface View {
  name: string;
  angleX: number; // degrees down from level
  angleY: number; // degrees round
  // What it looks at: across and deep, and the box to hold in view. The yard's
  // is the corners of everything in it (yard.ts yardExtents).
  x: number;
  z: number;
  box: Box | null;
}

const VIEWS: readonly View[] = [
  { name: DEMO_CAMERA, angleX: 14, angleY: 0, x: 0, z: 0, box: null },
  { name: 'Singer', angleX: 3, angleY: -8, x: 590, z: -120, box: [330, 850, 300, 790, -200, -30] },
  { name: 'Bells', angleX: 6, angleY: 12, x: -840, z: 640, box: [-1080, -600, 0, 330, 560, 700] },
  { name: 'Garden', angleX: 8, angleY: 12, x: 1400, z: 520, box: [1060, 1770, 0, 490, 250, 900] },
  // Looking up at the beams, as far as the window lets it (aboveGround).
  { name: 'Rooftop', angleX: -4, angleY: 10, x: -420, z: 90, box: [-960, 140, 600, 1000, 60, 160] },
  // The box that drives it all, the meter under it and the end of the matrix it
  // feeds, from the left and above, over the stars along the drive.
  { name: 'Controller', angleX: 24, angleY: 18, x: 838, z: -34, box: [760, 922, 168, 290, -40, -20] },
];

export const CAMERA_NAMES: readonly string[] = VIEWS.map((v) => v.name);

// The fields of a saved camera that are the demo's to set.
export type CameraFields = Pick<LayoutCamera, 'angleX' | 'angleY' | 'panX' | 'panY' | 'panZ' | 'distance'>;

// Where what it holds goes, in clip space: across within SIDE, and centred up
// and down between BOTTOM and TOP. An upright window's controls take up to its
// lower half, so there it stays above them. In a wide one, where they hide
// while the show plays, the street at the bottom of the picture may go under
// them.
const SIDE = 0.95;
const TOP = 0.92;
const BOTTOM_WIDE = -0.8;
const BOTTOM_UPRIGHT = -0.05;

// The clip-space bounds of the points under this camera, or null when one is
// behind it.
function spread(aspect: number, cam: CameraFields, pts: readonly (readonly number[])[]): { side: number; lo: number; hi: number } | null {
  const mvp = mat4Multiply(projectionMatrix(aspect * 1000, 1000), viewMatrix({ name: '', is3d: true, posX: 0, posY: 0, posZ: 0, angleZ: 0, zoom: 1, zoomCorrX: 0, zoomCorrY: 0, ...cam }));
  let side = 0;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of pts) {
    const v = mat4MulVec4(mvp, [p[0], p[1], p[2], 1]);
    if (v[3] <= 1) return null;
    side = Math.max(side, Math.abs(v[0] / v[3]));
    lo = Math.min(lo, v[1] / v[3]);
    hi = Math.max(hi, v[1] / v[3]);
  }
  return { side, lo, hi };
}

// The nearest camera at the view's angles that has the points inside the area
// above, centred up and down in it. A few milliseconds.
function fitted(view: View, aspect: number, pts: readonly (readonly number[])[]): CameraFields {
  const bottom = aspect >= 1 ? BOTTOM_WIDE : BOTTOM_UPRIGHT;
  const at = (panY: number, distance: number): CameraFields => ({ angleX: view.angleX, angleY: view.angleY, panX: 0 - view.x, panY, panZ: 0 - view.z, distance });
  // The one at this distance whose panY centres the points between bottom and TOP.
  const centred = (distance: number): CameraFields => {
    let a = -4000;
    let b = 4000;
    for (let k = 0; k < 40; k++) {
      const panY = (a + b) / 2;
      const s = spread(aspect, at(panY, distance), pts);
      if (s && s.lo + s.hi > bottom + TOP) b = panY;
      else a = panY;
    }
    return at(Math.round((a + b) / 2), distance);
  };
  const fits = (cam: CameraFields): boolean => {
    const s = spread(aspect, cam, pts);
    return s !== null && s.side <= SIDE && s.lo >= bottom && s.hi <= TOP;
  };
  let near = -100;
  let far = -40000;
  for (let k = 0; k < 30; k++) {
    const d = (near + far) / 2;
    if (fits(centred(d))) far = d;
    else near = d;
  }
  // Whole units, a little farther than the closest fit.
  return centred(Math.floor(far) - 10);
}

// The least the eye may be over the ground. Under it the snow hides the show.
const EYE_MIN = 20;

// How high the eye is: back from what it looks at, up by its angle (viewMatrix).
function eyeHeight(cam: CameraFields): number {
  const tilt = (cam.angleX * Math.PI) / 180;
  return -cam.panY - Math.cos(tilt) - cam.distance * Math.sin(tilt);
}

// The view fitted, looking down a degree more at a time until its eye is over
// the ground: the narrower the window, the farther back it stands, and one that
// looks up goes down as it goes back.
function aboveGround(view: View, aspect: number, pts: readonly (readonly number[])[]): CameraFields {
  let cam = fitted(view, aspect, pts);
  for (let angleX = view.angleX + 1; eyeHeight(cam) <= EYE_MIN && angleX < 45; angleX++) cam = fitted({ ...view, angleX }, aspect, pts);
  return cam;
}

// Every saved camera for a window of this aspect (width / height), by name in
// the menu's order, or null for none known (the player then frames "All
// models"). yard: yardExtents(), or the copy a worker sent.
export function camerasFor(aspect: number, yard: readonly (readonly number[])[]): Map<string, CameraFields> | null {
  if (!(aspect > 0) || !Number.isFinite(aspect)) return null;
  return new Map(VIEWS.map((v) => [v.name, aboveGround(v, aspect, v.box ? corners(v.box) : yard)]));
}
