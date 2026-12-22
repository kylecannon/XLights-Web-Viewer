// Vector, matrix and quaternion helpers with the semantics of the glm 0.9.9.8
// bundled with xLights (include/glm), plus the xLights VectorMath helpers the
// screen-location classes build their matrices from.
//
// Conventions, all as glm:
// - Mat4 is column-major: m[col * 4 + row] is glm's m[col][row].
// - Angles are radians everywhere. xLights stores degrees in the XML and calls
//   glm::radians() before every rotate; callers here do the same with radians().
// - mat4Translate/mat4Scale/mat4Rotate post-multiply (m * T), as glm does, so
//   translate(I, p) then rotate(.., a, axis) yields T * R.
// - Default clip space: right-handed, depth -1..1 (no GLM_FORCE_* defines are
//   set in xLights).
// - Quat is { w, x, y, z }; quatFrom* and quat* helpers follow glm::qua.
//
// Precision: glm runs in float32, these run in float64. Results agree to float32
// precision; code that compares against float literals (0.9999f, == 0.0f) should
// keep those comparisons, which are ported as written below.

export type Vec3 = [number, number, number];
export type Vec4 = [number, number, number, number];
export type Mat4 = Float64Array; // length 16, column-major, m[col*4+row]
export interface Quat {
  w: number;
  x: number;
  y: number;
  z: number;
}

// ---------------------------------------------------------------- scalars

// glm::radians
export function radians(deg: number): number {
  return deg * (Math.PI / 180);
}

// glm::degrees
export function degrees(rad: number): number {
  return rad * (180 / Math.PI);
}

// ---------------------------------------------------------------- vec3

export function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vec3MulScalar(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

// glm::dot(vec3, vec3)
export function vec3Dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// port of include/glm/detail/func_geometric.inl:175 cross
// glm::cross(vec3, vec3)
export function vec3Cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - b[1] * a[2], a[2] * b[0] - b[2] * a[0], a[0] * b[1] - b[0] * a[1]];
}

// glm::length(vec3)
export function vec3Length(a: Vec3): number {
  return Math.sqrt(vec3Dot(a, a));
}

// port of include/glm/detail/func_geometric.inl:190 normalize
// glm::normalize(vec3): v * inversesqrt(dot(v, v)). A zero vector gives NaN, as glm.
export function vec3Normalize(a: Vec3): Vec3 {
  const inv = 1 / Math.sqrt(vec3Dot(a, a));
  return [a[0] * inv, a[1] * inv, a[2] * inv];
}

// ---------------------------------------------------------------- mat4

// glm::mat4(1.0f)
export function mat4Identity(): Mat4 {
  const m = new Float64Array(16);
  m[0] = 1;
  m[5] = 1;
  m[10] = 1;
  m[15] = 1;
  return m;
}

export function mat4Clone(m: Mat4): Mat4 {
  return new Float64Array(m);
}

// port of include/glm/detail/type_mat4x4.inl:630 operator*(mat4, mat4)
// glm operator*(mat4, mat4): a * b.
export function mat4Multiply(a: Mat4, b: Mat4): Mat4 {
  const r = new Float64Array(16);
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4];
    const b1 = b[c * 4 + 1];
    const b2 = b[c * 4 + 2];
    const b3 = b[c * 4 + 3];
    for (let row = 0; row < 4; row++) {
      r[c * 4 + row] = a[row] * b0 + a[4 + row] * b1 + a[8 + row] * b2 + a[12 + row] * b3;
    }
  }
  return r;
}

// glm operator*(mat4, vec4): m * v.
export function mat4MulVec4(m: Mat4, v: Vec4): Vec4 {
  return [
    m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12] * v[3],
    m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13] * v[3],
    m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14] * v[3],
    m[3] * v[0] + m[7] * v[1] + m[11] * v[2] + m[15] * v[3],
  ];
}

// m * vec4(p, 1), divided by w only if w != 1. xLights' glm::vec3(m * glm::vec4(p, 1))
// drops w; for the affine matrices the locations build, w is exactly 1 so both agree.
export function transformPoint(m: Mat4, p: Vec3): Vec3 {
  const v = mat4MulVec4(m, [p[0], p[1], p[2], 1]);
  if (v[3] !== 1) return [v[0] / v[3], v[1] / v[3], v[2] / v[3]];
  return [v[0], v[1], v[2]];
}

// port of include/glm/ext/matrix_transform.inl:10 translate
// glm::translate(m, v) = m * T(v): Result[3] = m[0]*v[0] + m[1]*v[1] + m[2]*v[2] + m[3].
export function mat4Translate(m: Mat4, v: Vec3): Mat4 {
  const r = new Float64Array(m);
  for (let row = 0; row < 4; row++) {
    r[12 + row] = m[row] * v[0] + m[4 + row] * v[1] + m[8 + row] * v[2] + m[12 + row];
  }
  return r;
}

// port of include/glm/ext/matrix_transform.inl:78 scale
// glm::scale(m, v) = m * S(v): columns 0..2 scaled by v, column 3 kept.
export function mat4Scale(m: Mat4, v: Vec3): Mat4 {
  const r = new Float64Array(m);
  for (let row = 0; row < 4; row++) {
    r[row] = m[row] * v[0];
    r[4 + row] = m[4 + row] * v[1];
    r[8 + row] = m[8 + row] * v[2];
  }
  return r;
}

// port of include/glm/ext/matrix_transform.inl:18 rotate
// glm::rotate(m, angle, axis) = m * R; angle in radians; axis is normalised
// (a zero axis gives NaN, as glm). The two-argument glm::rotate(angle, v) from
// gtx/transform.inl:12 is mat4Rotate(mat4Identity(), angle, v).
export function mat4Rotate(m: Mat4, angleRad: number, axisIn: Vec3): Mat4 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const axis = vec3Normalize(axisIn);
  const temp: Vec3 = [(1 - c) * axis[0], (1 - c) * axis[1], (1 - c) * axis[2]];

  const r00 = c + temp[0] * axis[0];
  const r01 = temp[0] * axis[1] + s * axis[2];
  const r02 = temp[0] * axis[2] - s * axis[1];

  const r10 = temp[1] * axis[0] - s * axis[2];
  const r11 = c + temp[1] * axis[1];
  const r12 = temp[1] * axis[2] + s * axis[0];

  const r20 = temp[2] * axis[0] + s * axis[1];
  const r21 = temp[2] * axis[1] - s * axis[0];
  const r22 = c + temp[2] * axis[2];

  const out = new Float64Array(16);
  for (let row = 0; row < 4; row++) {
    const m0 = m[row];
    const m1 = m[4 + row];
    const m2 = m[8 + row];
    out[row] = m0 * r00 + m1 * r01 + m2 * r02;
    out[4 + row] = m0 * r10 + m1 * r11 + m2 * r12;
    out[8 + row] = m0 * r20 + m1 * r21 + m2 * r22;
    out[12 + row] = m[12 + row];
  }
  return out;
}

// port of include/glm/ext/matrix_clip_space.inl:249 perspectiveRH_NO
// glm::perspective(fovy, aspect, near, far) with xLights' default config.
// xLights' 3D house preview uses perspective(radians(45), w / h, 1, 200000).
export function mat4Perspective(fovyRad: number, aspect: number, near: number, far: number): Mat4 {
  const tanHalfFovy = Math.tan(fovyRad / 2);
  const r = new Float64Array(16);
  r[0] = 1 / (aspect * tanHalfFovy);
  r[5] = 1 / tanHalfFovy;
  r[10] = -(far + near) / (far - near);
  r[11] = -1;
  r[14] = -(2 * far * near) / (far - near);
  return r;
}

// port of include/glm/ext/matrix_clip_space.inl:55 orthoRH_NO
// glm::ortho(left, right, bottom, top, near, far) with xLights' default config.
export function mat4Ortho(left: number, right: number, bottom: number, top: number, near: number, far: number): Mat4 {
  const r = mat4Identity();
  r[0] = 2 / (right - left);
  r[5] = 2 / (top - bottom);
  r[10] = -2 / (far - near);
  r[12] = -(right + left) / (right - left);
  r[13] = -(top + bottom) / (top - bottom);
  r[14] = -(far + near) / (far - near);
  return r;
}

// port of include/glm/ext/matrix_clip_space.inl:4 ortho
// The four-argument glm::ortho(left, right, bottom, top) xLights uses for the 2D
// layout: [2][2] = -1 and no z translation. Equal to mat4Ortho(l, r, b, t, -1, 1).
export function mat4Ortho2D(left: number, right: number, bottom: number, top: number): Mat4 {
  const r = mat4Identity();
  r[0] = 2 / (right - left);
  r[5] = 2 / (top - bottom);
  r[10] = -1;
  r[12] = -(right + left) / (right - left);
  r[13] = -(top + bottom) / (top - bottom);
  return r;
}

// port of include/glm/gtx/matrix_transform_2d.inl:59 shearY
// glm::mat4(glm::shearY(glm::mat3(1.0f), s)), as ThreePointScreenLocation builds
// its shearMatrix: identity with [1][0] = s, so x' = x + s * y.
export function mat4ShearY(s: number): Mat4 {
  const r = mat4Identity();
  r[4] = s;
  return r;
}

// glm::determinant(mat4), by cofactors along the first column.
export function mat4Determinant(m: Mat4): number {
  const g = (c: number, r: number): number => m[c * 4 + r];
  const sub = (r0: number, r1: number, r2: number, c0: number, c1: number, c2: number): number =>
    g(c0, r0) * (g(c1, r1) * g(c2, r2) - g(c2, r1) * g(c1, r2)) -
    g(c1, r0) * (g(c0, r1) * g(c2, r2) - g(c2, r1) * g(c0, r2)) +
    g(c2, r0) * (g(c0, r1) * g(c1, r2) - g(c1, r1) * g(c0, r2));
  return (
    g(0, 0) * sub(1, 2, 3, 1, 2, 3) -
    g(0, 1) * sub(0, 2, 3, 1, 2, 3) +
    g(0, 2) * sub(0, 1, 3, 1, 2, 3) -
    g(0, 3) * sub(0, 1, 2, 1, 2, 3)
  );
}

// port of include/glm/detail/func_matrix.inl:294 compute_inverse<4, 4>
// glm::inverse(mat4). A singular matrix gives Infinity/NaN, as glm.
export function mat4Inverse(m: Mat4): Mat4 {
  const g = (c: number, r: number): number => m[c * 4 + r];

  const coef00 = g(2, 2) * g(3, 3) - g(3, 2) * g(2, 3);
  const coef02 = g(1, 2) * g(3, 3) - g(3, 2) * g(1, 3);
  const coef03 = g(1, 2) * g(2, 3) - g(2, 2) * g(1, 3);

  const coef04 = g(2, 1) * g(3, 3) - g(3, 1) * g(2, 3);
  const coef06 = g(1, 1) * g(3, 3) - g(3, 1) * g(1, 3);
  const coef07 = g(1, 1) * g(2, 3) - g(2, 1) * g(1, 3);

  const coef08 = g(2, 1) * g(3, 2) - g(3, 1) * g(2, 2);
  const coef10 = g(1, 1) * g(3, 2) - g(3, 1) * g(1, 2);
  const coef11 = g(1, 1) * g(2, 2) - g(2, 1) * g(1, 2);

  const coef12 = g(2, 0) * g(3, 3) - g(3, 0) * g(2, 3);
  const coef14 = g(1, 0) * g(3, 3) - g(3, 0) * g(1, 3);
  const coef15 = g(1, 0) * g(2, 3) - g(2, 0) * g(1, 3);

  const coef16 = g(2, 0) * g(3, 2) - g(3, 0) * g(2, 2);
  const coef18 = g(1, 0) * g(3, 2) - g(3, 0) * g(1, 2);
  const coef19 = g(1, 0) * g(2, 2) - g(2, 0) * g(1, 2);

  const coef20 = g(2, 0) * g(3, 1) - g(3, 0) * g(2, 1);
  const coef22 = g(1, 0) * g(3, 1) - g(3, 0) * g(1, 1);
  const coef23 = g(1, 0) * g(2, 1) - g(2, 0) * g(1, 1);

  const fac0: Vec4 = [coef00, coef00, coef02, coef03];
  const fac1: Vec4 = [coef04, coef04, coef06, coef07];
  const fac2: Vec4 = [coef08, coef08, coef10, coef11];
  const fac3: Vec4 = [coef12, coef12, coef14, coef15];
  const fac4: Vec4 = [coef16, coef16, coef18, coef19];
  const fac5: Vec4 = [coef20, coef20, coef22, coef23];

  const vec0: Vec4 = [g(1, 0), g(0, 0), g(0, 0), g(0, 0)];
  const vec1: Vec4 = [g(1, 1), g(0, 1), g(0, 1), g(0, 1)];
  const vec2: Vec4 = [g(1, 2), g(0, 2), g(0, 2), g(0, 2)];
  const vec3: Vec4 = [g(1, 3), g(0, 3), g(0, 3), g(0, 3)];

  const inv0 = new Array<number>(4);
  const inv1 = new Array<number>(4);
  const inv2 = new Array<number>(4);
  const inv3 = new Array<number>(4);
  for (let i = 0; i < 4; i++) {
    inv0[i] = vec1[i] * fac0[i] - vec2[i] * fac1[i] + vec3[i] * fac2[i];
    inv1[i] = vec0[i] * fac0[i] - vec2[i] * fac3[i] + vec3[i] * fac4[i];
    inv2[i] = vec0[i] * fac1[i] - vec1[i] * fac3[i] + vec3[i] * fac5[i];
    inv3[i] = vec0[i] * fac2[i] - vec1[i] * fac4[i] + vec2[i] * fac5[i];
  }

  const signA = [1, -1, 1, -1];
  const signB = [-1, 1, -1, 1];
  const inverse = new Float64Array(16);
  for (let i = 0; i < 4; i++) {
    inverse[i] = inv0[i] * signA[i];
    inverse[4 + i] = inv1[i] * signB[i];
    inverse[8 + i] = inv2[i] * signA[i];
    inverse[12 + i] = inv3[i] * signB[i];
  }

  const row0: Vec4 = [inverse[0], inverse[4], inverse[8], inverse[12]];
  const dot0: Vec4 = [g(0, 0) * row0[0], g(0, 1) * row0[1], g(0, 2) * row0[2], g(0, 3) * row0[3]];
  const dot1 = dot0[0] + dot0[1] + (dot0[2] + dot0[3]);
  const oneOverDeterminant = 1 / dot1;

  for (let i = 0; i < 16; i++) inverse[i] *= oneOverDeterminant;
  return inverse;
}

// ---------------------------------------------------------------- quaternions

// glm::quat(1, 0, 0, 0)
export function quatIdentity(): Quat {
  return { w: 1, x: 0, y: 0, z: 0 };
}

// port of include/glm/detail/type_quat.inl:204 qua(vec3 eulerAngle)
// glm::quat(glm::vec3(x, y, z)), angles in radians. The result equals
// quat_cast(Rz * Ry * Rx), the order BoxedScreenLocation uses.
export function quatFromEuler(eulerRad: Vec3): Quat {
  const cx = Math.cos(eulerRad[0] * 0.5);
  const cy = Math.cos(eulerRad[1] * 0.5);
  const cz = Math.cos(eulerRad[2] * 0.5);
  const sx = Math.sin(eulerRad[0] * 0.5);
  const sy = Math.sin(eulerRad[1] * 0.5);
  const sz = Math.sin(eulerRad[2] * 0.5);
  return {
    w: cx * cy * cz + sx * sy * sz,
    x: sx * cy * cz - cx * sy * sz,
    y: cx * sy * cz + sx * cy * sz,
    z: cx * cy * sz - sx * sy * cz,
  };
}

// port of include/glm/ext/quaternion_trigonometric.inl:27 angleAxis
// glm::angleAxis(angle, v). The axis is NOT normalised, as glm.
export function quatAngleAxis(angleRad: number, axis: Vec3): Quat {
  const s = Math.sin(angleRad * 0.5);
  return { w: Math.cos(angleRad * 0.5), x: axis[0] * s, y: axis[1] * s, z: axis[2] * s };
}

// port of include/glm/detail/type_quat.inl:282 qua::operator*=(qua)
// glm operator*(quat p, quat q) = p * q (apply q first, then p).
export function quatMultiply(p: Quat, q: Quat): Quat {
  return {
    w: p.w * q.w - p.x * q.x - p.y * q.y - p.z * q.z,
    x: p.w * q.x + p.x * q.w + p.y * q.z - p.z * q.y,
    y: p.w * q.y + p.y * q.w + p.z * q.x - p.x * q.z,
    z: p.w * q.z + p.z * q.w + p.x * q.y - p.y * q.x,
  };
}

// port of include/glm/detail/type_quat.inl:343 operator*(qua, vec3)
// glm q * v. Also covers q * vec4(v, w) (type_quat.inl:62 compute_quat_mul_vec4),
// which rotates the xyz part and keeps w, as BoxedScreenLocation::TranslatePoint uses.
export function quatRotateVec3(q: Quat, v: Vec3): Vec3 {
  const qv: Vec3 = [q.x, q.y, q.z];
  const uv = vec3Cross(qv, v);
  const uuv = vec3Cross(qv, uv);
  return [
    v[0] + (uv[0] * q.w + uuv[0]) * 2,
    v[1] + (uv[1] * q.w + uuv[1]) * 2,
    v[2] + (uv[2] * q.w + uuv[2]) * 2,
  ];
}

// port of include/glm/ext/quaternion_geometric.inl:11 length
// glm::length(quat)
export function quatLength(q: Quat): number {
  return Math.sqrt(q.w * q.w + q.x * q.x + q.y * q.y + q.z * q.z);
}

// port of include/glm/gtc/quaternion.inl:41 mat3_cast (and :69 mat4_cast)
// glm::mat4_cast(q) == glm::toMat4(q).
export function mat4FromQuat(q: Quat): Mat4 {
  const qxx = q.x * q.x;
  const qyy = q.y * q.y;
  const qzz = q.z * q.z;
  const qxz = q.x * q.z;
  const qxy = q.x * q.y;
  const qyz = q.y * q.z;
  const qwx = q.w * q.x;
  const qwy = q.w * q.y;
  const qwz = q.w * q.z;

  const r = mat4Identity();
  r[0] = 1 - 2 * (qyy + qzz);
  r[1] = 2 * (qxy + qwz);
  r[2] = 2 * (qxz - qwy);

  r[4] = 2 * (qxy - qwz);
  r[5] = 1 - 2 * (qxx + qzz);
  r[6] = 2 * (qyz + qwx);

  r[8] = 2 * (qxz + qwy);
  r[9] = 2 * (qyz - qwx);
  r[10] = 1 - 2 * (qxx + qyy);
  return r;
}

// port of include/glm/gtc/quaternion.inl:75 quat_cast (mat3; the mat4 overload at :120 takes the upper 3x3)
// glm::quat_cast(m). Reads only the upper-left 3x3 of the Mat4.
export function quatFromMat4(m: Mat4): Quat {
  const g = (c: number, r: number): number => m[c * 4 + r];
  const fourXSquaredMinus1 = g(0, 0) - g(1, 1) - g(2, 2);
  const fourYSquaredMinus1 = g(1, 1) - g(0, 0) - g(2, 2);
  const fourZSquaredMinus1 = g(2, 2) - g(0, 0) - g(1, 1);
  const fourWSquaredMinus1 = g(0, 0) + g(1, 1) + g(2, 2);

  let biggestIndex = 0;
  let fourBiggestSquaredMinus1 = fourWSquaredMinus1;
  if (fourXSquaredMinus1 > fourBiggestSquaredMinus1) {
    fourBiggestSquaredMinus1 = fourXSquaredMinus1;
    biggestIndex = 1;
  }
  if (fourYSquaredMinus1 > fourBiggestSquaredMinus1) {
    fourBiggestSquaredMinus1 = fourYSquaredMinus1;
    biggestIndex = 2;
  }
  if (fourZSquaredMinus1 > fourBiggestSquaredMinus1) {
    fourBiggestSquaredMinus1 = fourZSquaredMinus1;
    biggestIndex = 3;
  }

  const biggestVal = Math.sqrt(fourBiggestSquaredMinus1 + 1) * 0.5;
  const mult = 0.25 / biggestVal;

  switch (biggestIndex) {
    case 0:
      return { w: biggestVal, x: (g(1, 2) - g(2, 1)) * mult, y: (g(2, 0) - g(0, 2)) * mult, z: (g(0, 1) - g(1, 0)) * mult };
    case 1:
      return { w: (g(1, 2) - g(2, 1)) * mult, x: biggestVal, y: (g(0, 1) + g(1, 0)) * mult, z: (g(2, 0) + g(0, 2)) * mult };
    case 2:
      return { w: (g(2, 0) - g(0, 2)) * mult, x: (g(0, 1) + g(1, 0)) * mult, y: biggestVal, z: (g(1, 2) + g(2, 1)) * mult };
    default:
      return { w: (g(0, 1) - g(1, 0)) * mult, x: (g(2, 0) + g(0, 2)) * mult, y: (g(1, 2) + g(2, 1)) * mult, z: biggestVal };
  }
}

// ---------------------------------------------------------------- xLights VectorMath

const F_0_9999 = Math.fround(0.9999);
const F_0_0001 = Math.fround(0.0001);

// port of src-core/utils/VectorMath.cpp:350 VectorMath::rotationMatrixFromXAxisToVector
// Rotation taking the +X axis onto direction a. Used by ThreePointScreenLocation
// and PolyPointScreenLocation.
export function rotationMatrixFromXAxisToVector(a: Vec3): Mat4 {
  const v: Vec3 = [0, -a[2], a[1]];
  const len = vec3Length(a);
  const ax = a[0] / len;
  const angle = Math.acos(ax);
  if (ax > F_0_9999 || angle === 0) {
    // aligned with x-axis so return identity matrix
    return mat4Identity();
  } else if (ax < -F_0_9999 || Math.abs(angle - Math.PI) < F_0_0001) {
    // aligned with x-axis in opposite direction
    return mat4Rotate(mat4Identity(), radians(180), [0, 1, 0]);
  }
  return mat4Rotate(mat4Identity(), angle, v);
}

// port of src-core/utils/VectorMath.cpp:366 VectorMath::rotationMatrixFromXAxisToVector2
// Rotation taking +X onto p - o. Used by TwoPointScreenLocation. Note the
// opposite-direction case rotates about Z here, about Y in the function above.
export function rotationMatrixFromXAxisToVector2(o: Vec3, p: Vec3): Mat4 {
  const a = vec3Sub(p, o);
  if (o[1] !== p[1] || o[2] !== p[2]) {
    const v: Vec3 = [0, -a[2], a[1]];
    const len = vec3Length(a);
    const angle = len === 0 ? 0 : Math.acos(a[0] / len);
    return mat4Rotate(mat4Identity(), angle, v);
  }
  if (p[0] < o[0]) {
    return mat4Rotate(mat4Identity(), radians(180), [0, 0, 1]);
  }
  return mat4Identity();
}

// port of src-core/models/ModelScreenLocation.cpp:71 rotationMatrixToEulerAngles
// Euler angles (radians) [x, y, z] of a rotation R = Rz * Ry * Rx, read from the
// upper 3x3 of m (glm::mat3(m)). The C++ abs() on a double is the floating abs.
export function rotationMatrixToEulerAngles(m: Mat4): Vec3 {
  const g = (c: number, r: number): number => m[c * 4 + r];
  let x: number;
  let z: number;
  const m13 = g(0, 2);
  const y = -Math.asin(m13 < -1 ? -1 : m13 > 1 ? 1 : m13);
  if (Math.abs(m13) < 0.9999) {
    x = Math.atan2(g(1, 2), g(2, 2));
    z = Math.atan2(g(0, 1), g(0, 0));
  } else {
    x = Math.atan2(g(2, 1), g(1, 1));
    z = 0;
  }
  return [x, y, z];
}
