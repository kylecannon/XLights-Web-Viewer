import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  radians,
  degrees,
  vec3Cross,
  vec3Normalize,
  mat4Identity,
  mat4Multiply,
  mat4MulVec4,
  mat4Translate,
  mat4Scale,
  mat4Rotate,
  mat4Perspective,
  mat4Ortho,
  mat4Ortho2D,
  mat4ShearY,
  mat4Inverse,
  transformPoint,
  quatFromEuler,
  quatAngleAxis,
  quatMultiply,
  quatRotateVec3,
  quatLength,
  mat4FromQuat,
  quatFromMat4,
  rotationMatrixFromXAxisToVector,
  rotationMatrixFromXAxisToVector2,
  rotationMatrixToEulerAngles,
} from '../src/core/math.ts';
import type { Mat4, Vec3, Quat } from '../src/core/math.ts';

const EPS = 1e-9;

function close(actual: number, expected: number, eps = EPS, msg = ''): void {
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} expected ${expected}, got ${actual}`);
}

function closeVec(actual: ArrayLike<number>, expected: ArrayLike<number>, eps = EPS): void {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) close(actual[i], expected[i], eps, `[${i}]`);
}

// Builds a column-major Mat4 from rows as written on paper.
function fromRows(rows: number[][]): Mat4 {
  const m = new Float64Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) m[c * 4 + r] = rows[r][c];
  return m;
}

// Right-handed rotation matrices written out by hand (glm rotate convention).
function rx(a: number): Mat4 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return fromRows([[1, 0, 0, 0], [0, c, -s, 0], [0, s, c, 0], [0, 0, 0, 1]]);
}
function ry(a: number): Mat4 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return fromRows([[c, 0, s, 0], [0, 1, 0, 0], [-s, 0, c, 0], [0, 0, 0, 1]]);
}
function rz(a: number): Mat4 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return fromRows([[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]);
}

function closeQuat(a: Quat, b: Quat, eps = EPS): void {
  closeVec([a.w, a.x, a.y, a.z], [b.w, b.x, b.y, b.z], eps);
}

test('radians and degrees', () => {
  close(radians(180), Math.PI);
  close(degrees(Math.PI / 2), 90);
});

test('identity is column-major with ones on the diagonal', () => {
  assert.deepEqual(Array.from(mat4Identity()), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
});

test('multiply is a * b in column-major storage', () => {
  const a = fromRows([[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16]]);
  const b = fromRows([[2, 0, 0, 1], [0, 3, 0, 0], [0, 0, 4, 0], [1, 0, 0, 5]]);
  // Row 0 of a*b: [1*2+4*1, 2*3, 3*4, 1*1+4*5] = [6, 6, 12, 21]
  const expected = fromRows([
    [6, 6, 12, 21],
    [18, 18, 28, 45],
    [30, 30, 44, 69],
    [42, 42, 60, 93],
  ]);
  closeVec(mat4Multiply(a, b), expected);
});

test('translate then rotate 90 degrees about Y applied to (1,0,0)', () => {
  // glm: m = translate(I, (10,0,0)); m = rotate(m, 90deg, Y) gives T * R.
  // R(+90 about Y) takes (1,0,0) to (0,0,-1) (glm Rotate[0] = (c, 0, -s)); T adds (10,0,0).
  let m = mat4Translate(mat4Identity(), [10, 0, 0]);
  m = mat4Rotate(m, radians(90), [0, 1, 0]);
  closeVec(transformPoint(m, [1, 0, 0]), [10, 0, -1]);
  // The other order, rotate then translate, gives R * T: (1+10,0,0) rotated = (0,0,-11).
  let n = mat4Rotate(mat4Identity(), radians(90), [0, 1, 0]);
  n = mat4Translate(n, [10, 0, 0]);
  closeVec(transformPoint(n, [1, 0, 0]), [0, 0, -11]);
});

test('rotate normalises its axis and matches the hand-written matrices', () => {
  const a = radians(37);
  closeVec(mat4Rotate(mat4Identity(), a, [5, 0, 0]), rx(a));
  closeVec(mat4Rotate(mat4Identity(), a, [0, 2, 0]), ry(a));
  closeVec(mat4Rotate(mat4Identity(), a, [0, 0, 3]), rz(a));
  // About (1,1,1)/sqrt3 by 120 degrees cycles the axes: x -> y.
  closeVec(transformPoint(mat4Rotate(mat4Identity(), radians(120), [1, 1, 1]), [1, 0, 0]), [0, 1, 0]);
  // rotate(m, ...) post-multiplies.
  const base = fromRows([[1, 2, 0, 3], [0, 1, 0, 4], [0, 0, 2, 5], [0, 0, 0, 1]]);
  closeVec(mat4Rotate(base, a, [0, 0, 1]), mat4Multiply(base, rz(a)));
  // Zero axis gives NaN, as glm.
  assert.ok(Number.isNaN(mat4Rotate(mat4Identity(), a, [0, 0, 0])[0]));
});

test('scale post-multiplies', () => {
  const m = mat4Scale(mat4Translate(mat4Identity(), [1, 2, 3]), [2, 3, 4]);
  closeVec(m, fromRows([[2, 0, 0, 1], [0, 3, 0, 2], [0, 0, 4, 3], [0, 0, 0, 1]]));
  closeVec(transformPoint(m, [1, 1, 1]), [3, 5, 7]);
});

test('perspective(45deg, 16/9, 1, 200000) element values', () => {
  const p = mat4Perspective(radians(45), 16 / 9, 1, 200000);
  // f = 1 / tan(22.5deg) = 1 + sqrt(2)
  const f = 1 + Math.SQRT2;
  close(p[0], f * 9 / 16, 1e-12); // [0][0] = 1.357995128834866
  close(p[0], 1.357995128834866, 1e-12);
  close(p[5], 2.414213562373095, 1e-12); // [1][1]
  close(p[10], -200001 / 199999, 1e-12); // [2][2] = -1.00001000005
  close(p[11], -1); // [2][3]
  close(p[14], -400000 / 199999, 1e-12); // [3][2] = -2.00001000005
  for (const i of [1, 2, 3, 4, 6, 7, 8, 9, 12, 13, 15]) close(p[i], 0, 0, `[${i}]`);
  // A point on the near plane maps to depth -1, on the far plane to +1.
  const near = mat4MulVec4(p, [0, 0, -1, 1]);
  close(near[2] / near[3], -1, 1e-9);
  const far = mat4MulVec4(p, [0, 0, -200000, 1]);
  close(far[2] / far[3], 1, 1e-9);
});

test('ortho, six and four arguments', () => {
  const o = mat4Ortho(0, 800, 0, 600, -1, 1);
  closeVec(o, fromRows([[2 / 800, 0, 0, -1], [0, 2 / 600, 0, -1], [0, 0, -1, 0], [0, 0, 0, 1]]));
  closeVec(mat4Ortho2D(0, 800, 0, 600), o);
  const o2 = mat4Ortho(-10, 10, -5, 5, 1, 101);
  closeVec(o2, fromRows([[0.1, 0, 0, 0], [0, 0.2, 0, 0], [0, 0, -0.02, -1.02], [0, 0, 0, 1]]));
});

test('shearY puts s at [1][0]: x gains s*y', () => {
  const m = mat4ShearY(0.5);
  assert.equal(m[4], 0.5);
  closeVec(transformPoint(m, [1, 2, 3]), [2, 2, 3]);
});

test('transformPoint divides by w only when w is not 1', () => {
  const m = fromRows([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 2]]);
  closeVec(transformPoint(m, [2, 4, 6]), [1, 2, 3]);
  closeVec(transformPoint(mat4Identity(), [2, 4, 6]), [2, 4, 6]);
});

test('inverse', () => {
  let m = mat4Translate(mat4Identity(), [3, -4, 5]);
  m = mat4Rotate(m, radians(30), [1, 2, 3]);
  m = mat4Scale(m, [2, 0.5, 4]);
  closeVec(mat4Multiply(m, mat4Inverse(m)), mat4Identity(), 1e-12);
  closeVec(mat4Inverse(mat4Translate(mat4Identity(), [1, 2, 3])), mat4Translate(mat4Identity(), [-1, -2, -3]));
});

test('quaternion from Euler (30,45,60 deg) equals quat_cast(Rz * Ry * Rx)', () => {
  const e: Vec3 = [radians(30), radians(45), radians(60)];
  const q = quatFromEuler(e);
  close(quatLength(q), 1);
  const product = mat4Multiply(mat4Multiply(rz(e[2]), ry(e[1])), rx(e[0]));
  // mat4_cast of the Euler quaternion is the rotation-matrix product.
  closeVec(mat4FromQuat(q), product, 1e-12);
  // quat_cast of the product recovers the same quaternion (w > 0 here).
  closeQuat(quatFromMat4(product), q, 1e-12);
  // Hand values: half angles 15, 22.5, 30 deg.
  const [c1, c2, c3] = [Math.cos(radians(15)), Math.cos(radians(22.5)), Math.cos(radians(30))];
  const [s1, s2, s3] = [Math.sin(radians(15)), Math.sin(radians(22.5)), Math.sin(radians(30))];
  close(q.w, c1 * c2 * c3 + s1 * s2 * s3);
  close(q.w, 0.8223631719059994, 1e-12);
  close(q.x, 0.022260026714733844, 1e-12);
  close(q.y, 0.43967973954090955, 1e-12);
  close(q.z, 0.3604234056503559, 1e-12);
});

test('quat_cast takes each branch correctly', () => {
  // 180 about X (biggest x), Y, Z, and a small rotation (biggest w).
  for (const [angle, axis] of [[Math.PI, [1, 0, 0]], [Math.PI, [0, 1, 0]], [Math.PI, [0, 0, 1]], [0.3, [1, 2, 3]], [2.9, [-1, 0.5, 0.2]]] as [number, Vec3][]) {
    const m = mat4Rotate(mat4Identity(), angle, axis);
    const q = quatFromMat4(m);
    closeVec(mat4FromQuat(q), m, 1e-12);
  }
  const qx = quatFromMat4(rx(Math.PI));
  closeQuat(qx, { w: 0, x: 1, y: 0, z: 0 }, 1e-12);
});

test('angleAxis, quaternion product and vector rotation', () => {
  const a = radians(90);
  const qz = quatAngleAxis(a, [0, 0, 1]);
  closeQuat(qz, { w: Math.SQRT1_2, x: 0, y: 0, z: Math.SQRT1_2 });
  closeVec(quatRotateVec3(qz, [1, 0, 0]), [0, 1, 0]);
  // q * v matches mat4_cast(q) * v for an arbitrary rotation.
  const q = quatFromEuler([0.4, -1.1, 2.2]);
  const v: Vec3 = [3, -2, 7];
  closeVec(quatRotateVec3(q, v), transformPoint(mat4FromQuat(q), v), 1e-12);
  // p * q applies q first: X then Z.
  const qx = quatAngleAxis(a, [1, 0, 0]);
  const pq = quatMultiply(qz, qx);
  closeVec(quatRotateVec3(pq, [0, 1, 0]), quatRotateVec3(qz, quatRotateVec3(qx, [0, 1, 0])), 1e-12);
  closeVec(mat4FromQuat(pq), mat4Multiply(rz(a), rx(a)), 1e-12);
  // angleAxis does not normalise its axis (glm behaviour).
  const unnorm = quatAngleAxis(a, [0, 0, 2]);
  close(unnorm.z, 2 * Math.SQRT1_2);
});

test('vector helpers', () => {
  closeVec(vec3Cross([1, 0, 0], [0, 1, 0]), [0, 0, 1]);
  closeVec(vec3Normalize([3, 0, 4]), [0.6, 0, 0.8]);
});

test('rotationMatrixFromXAxisToVector takes +X onto the direction', () => {
  for (const a of [[1, 2, 3], [0, 0, 5], [-3, 1, 0], [2, -7, 1]] as Vec3[]) {
    const len = Math.hypot(a[0], a[1], a[2]);
    closeVec(transformPoint(rotationMatrixFromXAxisToVector(a), [len, 0, 0]), a, 1e-9);
  }
  closeVec(rotationMatrixFromXAxisToVector([5, 0, 0]), mat4Identity());
  // Opposite direction: 180 about Y.
  closeVec(rotationMatrixFromXAxisToVector([-5, 0, 0]), ry(Math.PI), 1e-12);
});

test('rotationMatrixFromXAxisToVector2 takes +X onto p - o', () => {
  const o: Vec3 = [1, 1, 1];
  for (const p of [[4, 5, 1], [1, 1, 9], [-2, 0, 3]] as Vec3[]) {
    const a: Vec3 = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
    const len = Math.hypot(a[0], a[1], a[2]);
    closeVec(transformPoint(rotationMatrixFromXAxisToVector2(o, p), [len, 0, 0]), a, 1e-9);
  }
  closeVec(rotationMatrixFromXAxisToVector2(o, [5, 1, 1]), mat4Identity());
  // Same y and z, pointing back: 180 about Z (not Y).
  closeVec(rotationMatrixFromXAxisToVector2(o, [-5, 1, 1]), rz(Math.PI), 1e-12);
});

test('rotationMatrixToEulerAngles inverts Rz * Ry * Rx', () => {
  const e: Vec3 = [radians(30), radians(-45), radians(60)];
  const m = mat4Multiply(mat4Multiply(rz(e[2]), ry(e[1])), rx(e[0]));
  closeVec(rotationMatrixToEulerAngles(m), e, 1e-12);
  // Gimbal case: y = 90 deg, z reported as 0.
  const g = mat4Multiply(ry(radians(90)), rx(radians(20)));
  const out = rotationMatrixToEulerAngles(g);
  close(out[1], radians(90), 1e-9);
  close(out[2], 0);
});
