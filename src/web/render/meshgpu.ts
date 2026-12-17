// House mesh on the GPU: buffers, material textures and the two ways of
// shading it. Faithful ports xLights' Metal mesh drawing; cinematic is the
// night look's own.
//
// Sources (xLights / xLights-macOS):
// - src-core/graphics/metal/xlMetalGraphicsContext.mm:1291 drawMeshSolids and
//   :1377 drawMeshTransparents (which submeshes go in which pass, the colour
//   each gets, depth LESS with writes);
// - src-core/graphics/xlMesh.cpp:105 (material colour bytes, texture loading);
// - src-apple-core/Shaders/MetalShaders.metal:149 meshVertexShader, :201
//   meshTextureFragmentShader, :217 meshSolidFragmentShader.

import type { Mat4 } from '../../core/math.ts';
import { GLSL_SRGB, program } from './gl.ts';
import type { Program } from './gl.ts';
import { GLSL_SHADOW } from './shadow.ts';
import { FLOOD_MAP_UNIT, MAX_FLOODS } from './floods.ts';
import type { FloodUniforms } from './floods.ts';

// A decoded texture image. ImageBitmap from loadObjMaterials; the other forms
// let pages hand in generated images.
export type MeshTexture = ImageBitmap | ImageData | OffscreenCanvas | HTMLCanvasElement;

export interface MeshMaterial {
  name: string;
  color: [number, number, number, number]; // bytes, as xlMesh stores Kd and d
  texture: MeshTexture | null; // map_Kd, decoded; null draws the colour
}

// A run of triangles drawn with one material, in file order.
export interface MeshGroup {
  first: number; // first vertex
  count: number; // vertices
  material: number; // index into MeshBatch.materials, -1 for none (white)
}

export interface MeshBatch {
  positions: Float32Array; // xyz per vertex, triangles
  normals: Float32Array; // xyz per vertex
  model: Float64Array; // Mat4, column-major
  brightness: number; // 0..100
  // MeshOnly: draw the triangle edges as a green wireframe instead of lit solids.
  // Optional; absent means solids.
  meshOnly?: boolean;
  // Optional texture coordinates (uv per vertex, V already flipped), the
  // material runs and the materials. Without groups the whole mesh is one run
  // with no material.
  uvs?: Float32Array;
  groups?: MeshGroup[];
  materials?: MeshMaterial[];
  // Optional line ends (xyz, two per line), the file's l records, which the
  // xLights look draws black after the solid faces (src/web/mesh.ts
  // ParsedObj.lines). A MeshOnly mesh leaves them out, as xLights' wireframe does.
  lines?: Float32Array;
}

export interface GpuMaterial {
  color: [number, number, number, number]; // 0..1
  texture: WebGLTexture | null;
  opaque: boolean; // colour alpha byte == 255 (drawMeshSolids); else drawMeshTransparents
  // A view object's picture (render/viewobjects.ts), drawn by the cinematic
  // look only: its texture's alpha is multiplied by this, and a texel whose
  // alpha comes to 0 is discarded, as xLights' texture program discards it.
  surfaceAlpha?: number;
  name?: string; // the .mtl's newmtl name
  // A colour the model forces on the material (xlMesh::SetMaterialColor, a
  // DMX Skull's eyes): the solid pass draws it even over a texture
  // (xlMetalGraphicsContext.mm:1321 drawMeshSolids); the transparent pass
  // still draws the texture.
  forceColor?: boolean;
}

export interface MeshGpu {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  count: number; // vertices (triangles) or line vertices (wireframe)
  // Line pairs: a MeshOnly mesh's edges, or a view object's lines
  // (render/viewobjects.ts), which colour their groups by material.
  wireframe: boolean;
  lineColours?: boolean;
  // Drawn with depth LESS_EQUAL rather than LESS in the cinematic look: a
  // view object's lines, triangles and text (render/viewobjects.ts), so the
  // later of two draws in one plane covers the earlier, as in the xLights
  // look (a 2D controller object's outline, lamp and label on its body).
  depthEqual?: boolean;
  // MeshBatch.lines, after the triangles in the same buffers: the first
  // vertex and the vertex count (0 for none).
  edgeFirst?: number;
  edgeCount?: number;
  model: Mat4;
  // The faithful look's normal matrix when it is not view * model: a DMX
  // mesh in a 2D layout, which xLights draws with useViewMatrix false
  // (src/core/dmx/pen.ts Pen.mesh).
  normalModel?: Mat4 | null;
  brightness: number;
  groups: MeshGroup[];
  materials: GpuMaterial[];
  textures: WebGLTexture[];
  hasTransparent: boolean;
}

// World-space bounds of a batch's vertices.
export function meshWorldBox(mb: MeshBatch): { min: [number, number, number]; max: [number, number, number] } | null {
  const p = mb.positions;
  const m = mb.model;
  if (p.length < 3) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) {
    const x = p[i];
    const y = p[i + 1];
    const z = p[i + 2];
    for (let k = 0; k < 3; k++) {
      const v = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

// Whether a picture can be a texture on a GPU whose MAX_TEXTURE_SIZE is maxSize.
export function fitsTexture(src: { width: number; height: number }, maxSize: number): boolean {
  return src.width >= 1 && src.height >= 1 && src.width <= maxSize && src.height <= maxSize;
}

export function uploadTexture(gl: WebGL2RenderingContext, src: MeshTexture, maxSize: number): WebGLTexture | null {
  if (!fitsTexture(src, maxSize)) return null;
  const t = gl.createTexture();
  if (!t) return null;
  gl.bindTexture(gl.TEXTURE_2D, t);
  // The file's bytes as they are: no flip (the uvs are flipped instead), no
  // premultiplication, no colour-space conversion. These are WebGL's defaults;
  // they are set here so nothing else on the context can change them.
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src as TexImageSource);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
  return t;
}

export function uploadMesh(gl: WebGL2RenderingContext, mb: MeshBatch, warnings: string[]): MeshGpu {
  const vao = gl.createVertexArray();
  if (!vao) throw new Error('createVertexArray failed');
  gl.bindVertexArray(vao);
  const buffers: WebGLBuffer[] = [];
  let positions = mb.positions;
  let normals = mb.normals;
  let uvs = mb.uvs && mb.uvs.length * 3 >= mb.positions.length * 2 ? mb.uvs : null;
  let count = Math.floor(mb.positions.length / 3);
  const wireframe = mb.meshOnly === true;
  if (wireframe) {
    // xlMetalMesh::LoadBuffers wireFrame indices: v1-v2, v2-v3, v3-v1 per triangle.
    const tris = Math.floor(count / 3);
    const lp = new Float32Array(tris * 6 * 3);
    const order = [0, 1, 1, 2, 2, 0];
    for (let t = 0; t < tris; t++) {
      for (let e = 0; e < 6; e++) {
        const src = (t * 3 + order[e]) * 3;
        const dst = (t * 6 + e) * 3;
        lp[dst] = mb.positions[src];
        lp[dst + 1] = mb.positions[src + 1];
        lp[dst + 2] = mb.positions[src + 2];
      }
    }
    positions = lp;
    normals = new Float32Array(lp.length);
    uvs = null;
    count = tris * 6;
  }
  // The l records' lines go after the triangles, with no normal and uv (0, 0).
  let edgeCount = 0;
  if (!wireframe && mb.lines && mb.lines.length >= 6) {
    edgeCount = Math.floor(mb.lines.length / 6) * 2;
    const tri = count * 3;
    const lp = new Float32Array(tri + edgeCount * 3);
    lp.set(positions.subarray(0, tri));
    lp.set(mb.lines.subarray(0, edgeCount * 3), tri);
    const ln = new Float32Array(lp.length);
    if (normals.length >= tri) ln.set(normals.subarray(0, tri));
    if (uvs) {
      const lu = new Float32Array(lp.length / 3 * 2);
      lu.set(uvs.subarray(0, count * 2));
      uvs = lu;
    }
    positions = lp;
    normals = ln;
  }
  const attr = (loc: number, size: number, data: Float32Array): void => {
    const b = gl.createBuffer();
    if (!b) throw new Error('createBuffer failed');
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    buffers.push(b);
  };
  attr(0, 3, positions);
  attr(1, 3, normals.length >= positions.length ? normals : new Float32Array(positions.length));
  // No uvs: every corner samples (0, 0) of the mirrored image, as xLights does for a corner without vt.
  attr(2, 2, uvs ?? new Float32Array(Math.floor(positions.length / 3) * 2).fill(1).map((v, i) => (i % 2 ? v : 0)));
  gl.bindVertexArray(null);

  const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  const textures: WebGLTexture[] = [];
  const bySource = new Map<MeshTexture, WebGLTexture | null>();
  const materials: GpuMaterial[] = (mb.materials ?? []).map((m) => {
    let tex: WebGLTexture | null = null;
    if (m.texture && !wireframe) {
      if (bySource.has(m.texture)) {
        tex = bySource.get(m.texture) ?? null;
      } else {
        tex = uploadTexture(gl, m.texture, maxSize);
        bySource.set(m.texture, tex);
        if (tex) textures.push(tex);
        else warnings.push(`material "${m.name}": its ${m.texture.width}x${m.texture.height} texture exceeds this GPU's ${maxSize} limit; drawn in its Kd colour`);
      }
    }
    return { color: [m.color[0] / 255, m.color[1] / 255, m.color[2] / 255, m.color[3] / 255], texture: tex, opaque: m.color[3] === 255, name: m.name };
  });
  const groups: MeshGroup[] = mb.groups && mb.groups.length && !wireframe ? mb.groups.slice() : [{ first: 0, count, material: -1 }];
  for (const g of groups) if (g.material >= materials.length) g.material = -1;
  const hasTransparent = groups.some((g) => g.material >= 0 && !materials[g.material].opaque);
  return { vao, buffers, count, wireframe, edgeFirst: count, edgeCount, model: mb.model, brightness: mb.brightness, groups, materials, textures, hasTransparent };
}

export function releaseMesh(gl: WebGL2RenderingContext, m: MeshGpu): void {
  gl.deleteVertexArray(m.vao);
  for (const b of m.buffers) gl.deleteBuffer(b);
  for (const t of m.textures) gl.deleteTexture(t);
}

// out = a * b (column-major) without allocating.
export function mulInto(out: Float64Array, a: Float64Array, b: Float64Array): Float64Array {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4];
    const b1 = b[c * 4 + 1];
    const b2 = b[c * 4 + 2];
    const b3 = b[c * 4 + 3];
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3;
    }
  }
  return out;
}

// ------------------------------------------------------------------ faithful

// port of src-apple-core/Shaders/MetalShaders.metal:149 meshVertexShader
// (u_lit) and :183 meshWireframeVertexShader (!u_lit). v_cos carries cosTheta
// for the textured fragment shader, 1.0 when unlit.
const FAITHFUL_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
uniform mat4 u_mvp;
uniform mat4 u_normalMatrix;   // view * model (useViewMatrix == true)
uniform vec4 u_color;
uniform bool u_lit;
out vec4 v_color;
out vec2 v_uv;
out float v_cos;
const vec3 lightDirection = vec3(0.1, 0.1, 1.0);
const float ambiantLightFraction = 0.25;
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  v_uv = a_uv;
  if (u_lit && u_color.a == 1.0) {
    vec3 n = normalize((u_normalMatrix * vec4(a_normal, 0.0)).xyz);
    vec3 l = normalize(lightDirection);
    float cosTheta = abs(clamp(dot(n, l), -1.0, 1.0));
    vec4 lit = vec4(cosTheta, cosTheta, cosTheta, 1.0);
    v_cos = cosTheta;
    v_color = (u_color * lit) * (1.0 - ambiantLightFraction) + u_color * ambiantLightFraction;
  } else {
    v_cos = 1.0;
    v_color = u_color;
  }
}`;

// port of src-apple-core/Shaders/MetalShaders.metal:217 meshSolidFragmentShader
// and :201 meshTextureFragmentShader (linear filter, repeat: the sampler bound
// to unit 1 has no mipmap filter, as the Metal texture has no mipmaps).
const FAITHFUL_FS = `#version 300 es
precision highp float;
in vec4 v_color;
in vec2 v_uv;
in float v_cos;
uniform float u_brightness;
uniform bool u_textured;
uniform sampler2D u_tex;
const float ambiantLightFraction = 0.25;
out vec4 o_color;
void main() {
  if (u_textured) {
    vec4 c = texture(u_tex, v_uv);
    c.rgb *= u_brightness;
    if (v_cos != 1.0) c.rgb = (v_cos * c.rgb) * (1.0 - ambiantLightFraction) + c.rgb * ambiantLightFraction;
    o_color = c;
  } else {
    o_color = vec4(v_color.rgb * u_brightness, v_color.a);
  }
}`;

const FAITHFUL_UNIFORMS = ['u_mvp', 'u_normalMatrix', 'u_color', 'u_lit', 'u_brightness', 'u_textured', 'u_tex'];

export class FaithfulMeshProgram {
  private readonly p: Program;
  private readonly scratchPV = new Float64Array(16);
  private readonly scratchM = new Float64Array(16);
  private readonly f1 = new Float32Array(16);
  private readonly f2 = new Float32Array(16);

  constructor(gl: WebGL2RenderingContext) {
    this.p = program(gl, FAITHFUL_VS, FAITHFUL_FS, FAITHFUL_UNIFORMS);
  }

  dispose(gl: WebGL2RenderingContext): void {
    gl.deleteProgram(this.p.prog);
  }

  // pass 'solid': drawMeshSolids (or drawMeshWireframe for MeshOnly) for every
  // mesh; pass 'transparent': drawMeshTransparents. Leaves depth LESS_EQUAL.
  // A textured submesh is drawn lit: in xLights its lighting depends on the
  // fragment colour last set on the context, which after drawMeshSolids has
  // alpha 1.
  draw(gl: WebGL2RenderingContext, meshes: MeshGpu[], view: Float64Array, proj: Float64Array, pass: 'solid' | 'transparent', sampler: WebGLSampler | null): void {
    if (!meshes.length) return;
    const u = this.p.u;
    gl.useProgram(this.p.prog);
    gl.uniform1i(u.u_tex, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindSampler(1, sampler);
    const pv = mulInto(this.scratchPV, proj, view);
    for (const m of meshes) {
      if (pass === 'transparent' && (m.wireframe || !m.hasTransparent)) continue;
      this.f1.set(mulInto(this.scratchM, pv, m.model));
      gl.uniformMatrix4fv(u.u_mvp, false, this.f1);
      this.f2.set(m.normalModel ?? mulInto(this.scratchM, view, m.model));
      gl.uniformMatrix4fv(u.u_normalMatrix, false, this.f2);
      gl.uniform1f(u.u_brightness, m.brightness / 100);
      gl.bindVertexArray(m.vao);
      if (m.wireframe) {
        // drawMeshWireframe: green, unlit, default depth state (LESS_EQUAL).
        gl.depthFunc(gl.LEQUAL);
        gl.uniform4f(u.u_color, 0, 1, 0, 1);
        gl.uniform1i(u.u_lit, 0);
        gl.uniform1i(u.u_textured, 0);
        gl.drawArrays(gl.LINES, 0, m.count);
        continue;
      }
      gl.depthFunc(gl.LESS);
      gl.uniform1i(u.u_lit, 1);
      for (const g of m.groups) {
        const mat = g.material >= 0 ? m.materials[g.material] : null;
        const opaque = !mat || mat.opaque;
        if (opaque !== (pass === 'solid')) continue;
        if (mat && mat.texture && !(pass === 'solid' && mat.forceColor === true)) {
          gl.bindTexture(gl.TEXTURE_2D, mat.texture);
          gl.uniform1i(u.u_textured, 1);
          gl.uniform4f(u.u_color, 1, 1, 1, 1);
        } else {
          gl.uniform1i(u.u_textured, 0);
          if (mat) gl.uniform4f(u.u_color, mat.color[0], mat.color[1], mat.color[2], mat.color[3]);
          else gl.uniform4f(u.u_color, 1, 1, 1, 1); // no material: xlWHITE
        }
        gl.drawArrays(gl.TRIANGLES, g.first, g.count);
      }
      if (pass === 'solid' && m.edgeCount) {
        // The file's lines, black, after the faces at the same depth test.
        // port of src-core/graphics/metal/xlMetalGraphicsContext.mm:1358
        gl.uniform1i(u.u_lit, 0);
        gl.uniform1i(u.u_textured, 0);
        gl.uniform4f(u.u_color, 0, 0, 0, 1);
        gl.drawArrays(gl.LINES, m.edgeFirst ?? 0, m.edgeCount);
      }
    }
    gl.bindVertexArray(null);
    gl.bindSampler(1, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.depthFunc(gl.LEQUAL);
  }
}

// ------------------------------------------------------------------ cinematic

export const MAX_SHADING_LIGHTS = 32;

const CINEMATIC_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in vec2 a_uv;
uniform mat4 u_mvp;
uniform mat4 u_model;
uniform mat4 u_viewModel;
out vec3 v_world;
out vec3 v_nWorld;
out vec3 v_nView;
out vec3 v_eye;
out vec3 v_nSun;
out vec3 v_nSunView;
out vec2 v_uv;
// The cofactor matrix: the inverse transpose times the determinant, so it
// carries normals right under a mesh's non-uniform ScaleX/Y/Z and never
// divides. v_nWorld and v_nView keep the plain matrix: the night look was
// tuned with them, and the sun alone uses these.
mat3 cofactor(mat3 m) {
  return mat3(cross(m[1], m[2]), cross(m[2], m[0]), cross(m[0], m[1]));
}
void main() {
  gl_Position = u_mvp * vec4(a_pos, 1.0);
  v_world = (u_model * vec4(a_pos, 1.0)).xyz;
  v_eye = (u_viewModel * vec4(a_pos, 1.0)).xyz;
  v_nWorld = (u_model * vec4(a_normal, 0.0)).xyz;
  v_nView = (u_viewModel * vec4(a_normal, 0.0)).xyz;
  v_nSun = cofactor(mat3(u_model)) * a_normal;
  v_nSunView = cofactor(mat3(u_viewModel)) * a_normal;
  v_uv = a_uv;
}`;

// The flood maps' samplers, one uniform each: GLSL ES 3.00 indexes an array
// of samplers only with a constant, which a loop index is not.
const FLOOD_SAMPLERS = Array.from({ length: MAX_FLOODS }, (_, i) => `uniform highp sampler2DShadow u_floodMap${i};`).join('\n');
const FLOOD_LOOKUPS = Array.from(
  { length: MAX_FLOODS },
  (_, i) => `  if (i == ${i}) return shadowPcf(u_floodMap${i}, u_floodVP[${i}], world, n, s.w, s.yz);`,
).join('\n');

// Night shading: the faithful light (a lamp at the camera, 25% ambient) scaled
// down to a dim, cool ambient, plus the show's own light: up to 32 clusters of
// lights, each a soft point source of the summed linear colour of its lights.
// By dusk and day a sun adds directional light (N.L, the face turned toward the
// camera, so a mesh with flipped normals still lights), cut by the sun's shadow
// map (shadow.ts) where the house stands between. Flood lamps (floods.ts) add
// spot lights on the spill's scale: cos^m of the angle off the beam's axis,
// faded to nothing at the cut, by Lambert's cosine at a face turned toward
// the lamp (the camera-turned normal, as the sun uses), over the distance
// squared, cut by each lamp's own shadow map. Textures and colours
// are sRGB and are linearised here. Far geometry fades to the horizon colour.
const CINEMATIC_FS = `#version 300 es
precision highp float;
in vec3 v_world;
in vec3 v_nWorld;
in vec3 v_nView;
in vec3 v_eye;
in vec3 v_nSun;
in vec3 v_nSunView;
in vec2 v_uv;
uniform vec4 u_color;
uniform bool u_textured;
uniform sampler2D u_tex;
uniform float u_surfaceAlpha;      // a view object's picture: its alpha; < 0 for a mesh
uniform float u_brightness;
uniform vec3 u_ambient;            // faithful-light scale, tinted
uniform int u_nLights;
uniform vec4 u_lightPos[${MAX_SHADING_LIGHTS}];   // xyz, softening radius
uniform vec4 u_lightCol[${MAX_SHADING_LIGHTS}];   // linear rgb flux
uniform float u_lightGain;
uniform vec3 u_fogColor;
uniform vec4 u_fog;                // centre xz, start, end
uniform vec3 u_sunDir;             // toward the sun, world, unit
uniform vec3 u_sunColor;           // linear; zero at night
uniform highp sampler2DShadow u_shadowMap;
uniform mat4 u_shadowVP;
uniform vec4 u_shadow;             // x 1 with a map; yz one texel, uv; w lift per clip w (shadow.ts)
uniform int u_nFloods;
uniform vec4 u_floodPos[${MAX_FLOODS}];   // lamp xyz, softening radius (the lens)
uniform vec4 u_floodDir[${MAX_FLOODS}];   // unit axis, cos of the cut
uniform vec4 u_floodCol[${MAX_FLOODS}];   // linear rgb on the axis, cos of the fade's start
uniform float u_floodExp[${MAX_FLOODS}];  // the profile's exponent m
uniform mat4 u_floodVP[${MAX_FLOODS}];
uniform vec4 u_floodShadow[${MAX_FLOODS}]; // as u_shadow, per flood
${FLOOD_SAMPLERS}
out vec4 o_color;
${GLSL_SRGB}
${GLSL_SHADOW}
// How much of the sun reaches this point, n its unit normal turned toward the
// camera: the sun's shadow map, looked up from a point lifted off the surface.
float sunVisibility(vec3 world, vec3 n) {
  if (u_shadow.x == 0.0) return 1.0;
  return shadowPcf(u_shadowMap, u_shadowVP, world, n, u_shadow.w, u_shadow.yz);
}
// The same for flood i's map.
float floodVisibility(int i, vec3 world, vec3 n) {
  vec4 s = u_floodShadow[i];
  if (s.x == 0.0) return 1.0;
${FLOOD_LOOKUPS}
  return 1.0;
}
void main() {
  vec4 base = u_textured ? texture(u_tex, v_uv) : u_color;
  if (u_textured && u_surfaceAlpha >= 0.0) {
    base.a *= u_surfaceAlpha;
    if (base.a == 0.0) discard;
  }
  vec3 albedo = srgbToLinear(base.rgb);
  vec3 nv = normalize(v_nView);
  float camCos = abs(clamp(dot(nv, normalize(vec3(0.1, 0.1, 1.0))), -1.0, 1.0));
  vec3 light = u_ambient * (0.25 + 0.75 * camCos);
  vec3 n = normalize(v_nWorld);
  vec3 spill = vec3(0.0);
  for (int i = 0; i < ${MAX_SHADING_LIGHTS}; i++) {
    if (i >= u_nLights) break;
    vec3 d = u_lightPos[i].xyz - v_world;
    float d2 = dot(d, d);
    float r0 = u_lightPos[i].w;
    float wrap = abs(dot(n, d * inversesqrt(max(d2, 1e-6)))) * 0.75 + 0.25;
    spill += u_lightCol[i].rgb * wrap / (d2 + r0 * r0);
  }
  light += spill * u_lightGain;
  if (u_sunColor != vec3(0.0)) {
    // A zero normal (a mesh scaled flat) gets no sun rather than a NaN.
    vec3 ns = v_nSun * inversesqrt(max(dot(v_nSun, v_nSun), 1e-30));
    if (dot(v_nSunView, v_eye) > 0.0) ns = -ns;
    float sunCos = max(dot(ns, u_sunDir), 0.0);
    if (sunCos > 0.0) light += u_sunColor * (sunCos * sunVisibility(v_world, ns));
  }
  if (u_nFloods > 0) {
    vec3 ns = v_nSun * inversesqrt(max(dot(v_nSun, v_nSun), 1e-30));
    if (dot(v_nSunView, v_eye) > 0.0) ns = -ns;
    vec3 wash = vec3(0.0);
    for (int i = 0; i < ${MAX_FLOODS}; i++) {
      if (i >= u_nFloods) break;
      vec3 d = u_floodPos[i].xyz - v_world;
      float d2 = dot(d, d);
      vec3 l = d * inversesqrt(max(d2, 1e-12));
      float c = -dot(l, u_floodDir[i].xyz);
      float facing = dot(ns, l);
      if (c <= u_floodDir[i].w || facing <= 0.0) continue;
      float beam = pow(c, u_floodExp[i]) * smoothstep(u_floodDir[i].w, u_floodCol[i].w, c);
      float r0 = u_floodPos[i].w;
      wash += u_floodCol[i].rgb * (beam * facing * floodVisibility(i, v_world, ns) / (d2 + r0 * r0));
    }
    light += wash;
  }
  vec3 c = albedo * light * u_brightness;
  float f = smoothstep(u_fog.z, u_fog.w, distance(v_world.xz, u_fog.xy));
  c = mix(c, u_fogColor, f);
  o_color = vec4(c, base.a);
}`;

const CINEMATIC_UNIFORMS = [
  'u_mvp', 'u_model', 'u_viewModel', 'u_color', 'u_textured', 'u_tex', 'u_surfaceAlpha', 'u_brightness', 'u_ambient', 'u_nLights',
  'u_lightPos', 'u_lightCol', 'u_lightGain', 'u_fogColor', 'u_fog', 'u_sunDir', 'u_sunColor',
  'u_shadowMap', 'u_shadowVP', 'u_shadow',
  'u_nFloods', 'u_floodPos', 'u_floodDir', 'u_floodCol', 'u_floodExp', 'u_floodVP', 'u_floodShadow',
  ...Array.from({ length: MAX_FLOODS }, (_, i) => `u_floodMap${i}`),
];

// The sun's shadow map as the house shader reads it. texture is always a depth
// texture with compare mode on (an empty 1 x 1 one before the first map), so
// the sampler on unit 2 is never left unbound; on false skips the lookup.
export interface SunShadowBinding {
  texture: WebGLTexture | null;
  on: boolean;
  viewProj: Float32Array; // world -> the sun's clip space
  texel: number; // one texel, uv
  lift: number; // how far the lookup point is lifted off its surface (shadowLift)
}

// The flood maps as the house shader reads them, MAX_FLOODS slots. Like the
// sun's, every slot always has a compare-mode depth texture bound.
export interface FloodShadowBinding {
  textures: WebGLTexture[]; // per slot
  viewProj: Float32Array; // 16 per slot
  params: Float32Array; // 4 per slot: 1 with a map, one texel (uv) twice, lift
}

export interface CinematicShading {
  ambient: [number, number, number];
  lightCount: number;
  lightPos: Float32Array; // 4 per light
  lightCol: Float32Array; // 4 per light
  lightGain: number;
  fogColor: [number, number, number];
  fog: [number, number, number, number];
  sunDir: [number, number, number]; // toward the sun, world, unit
  sunColour: [number, number, number]; // linear; zero at night
  floods: FloodUniforms; // the flood lamps that light the house (floods.ts)
}

export class CinematicMeshProgram {
  private readonly p: Program;
  private readonly scratchPV = new Float64Array(16);
  private readonly scratchM = new Float64Array(16);
  private readonly f1 = new Float32Array(16);
  private readonly f2 = new Float32Array(16);
  private readonly f3 = new Float32Array(16);

  // A view object's picture is clamped at its edges, as the faithful texture
  // pass (render/viewobjects.ts) and xLights' Metal default sample it: the
  // meshes' repeat would wrap one edge's texels, and their alpha, into the other.
  private readonly pictureSampler: WebGLSampler | null;

  constructor(gl: WebGL2RenderingContext) {
    this.p = program(gl, CINEMATIC_VS, CINEMATIC_FS, CINEMATIC_UNIFORMS);
    this.pictureSampler = gl.createSampler();
    if (this.pictureSampler) {
      gl.samplerParameteri(this.pictureSampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.samplerParameteri(this.pictureSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.samplerParameteri(this.pictureSampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(this.pictureSampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      // Anisotropic as the meshes' sampler is (render/cinematic.ts), for a
      // Terrain picture seen at a grazing angle.
      const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
      if (aniso) {
        const max = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number;
        gl.samplerParameterf(this.pictureSampler, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, max));
      }
    }
  }

  dispose(gl: WebGL2RenderingContext): void {
    gl.deleteProgram(this.p.prog);
    if (this.pictureSampler) gl.deleteSampler(this.pictureSampler);
  }

  private setShading(gl: WebGL2RenderingContext, s: CinematicShading): void {
    const u = this.p.u;
    gl.uniform3f(u.u_ambient, s.ambient[0], s.ambient[1], s.ambient[2]);
    gl.uniform1i(u.u_nLights, s.lightCount);
    if (s.lightCount > 0) {
      gl.uniform4fv(u.u_lightPos, s.lightPos, 0, s.lightCount * 4);
      gl.uniform4fv(u.u_lightCol, s.lightCol, 0, s.lightCount * 4);
    }
    gl.uniform1f(u.u_lightGain, s.lightGain);
    gl.uniform3f(u.u_fogColor, s.fogColor[0], s.fogColor[1], s.fogColor[2]);
    gl.uniform4f(u.u_fog, s.fog[0], s.fog[1], s.fog[2], s.fog[3]);
    gl.uniform3f(u.u_sunDir, s.sunDir[0], s.sunDir[1], s.sunDir[2]);
    gl.uniform3f(u.u_sunColor, s.sunColour[0], s.sunColour[1], s.sunColour[2]);
    const f = s.floods;
    gl.uniform1i(u.u_nFloods, f.count);
    if (f.count > 0) {
      gl.uniform4fv(u.u_floodPos, f.pos, 0, f.count * 4);
      gl.uniform4fv(u.u_floodDir, f.dir, 0, f.count * 4);
      gl.uniform4fv(u.u_floodCol, f.col, 0, f.count * 4);
      gl.uniform1fv(u.u_floodExp, f.exp, 0, f.count);
    }
  }

  // Binds every flood slot's map to its unit, from FLOOD_MAP_UNIT.
  private bindFloodMaps(gl: WebGL2RenderingContext, b: FloodShadowBinding, count: number): void {
    const u = this.p.u;
    for (let i = 0; i < MAX_FLOODS; i++) {
      gl.uniform1i(u[`u_floodMap${i}`], FLOOD_MAP_UNIT + i);
      gl.activeTexture(gl.TEXTURE0 + FLOOD_MAP_UNIT + i);
      gl.bindSampler(FLOOD_MAP_UNIT + i, null);
      gl.bindTexture(gl.TEXTURE_2D, b.textures[i]);
    }
    if (count > 0) {
      gl.uniformMatrix4fv(u.u_floodVP, false, b.viewProj, 0, count * 16);
      gl.uniform4fv(u.u_floodShadow, b.params, 0, count * 4);
    }
  }

  private unbindFloodMaps(gl: WebGL2RenderingContext): void {
    for (let i = 0; i < MAX_FLOODS; i++) {
      gl.activeTexture(gl.TEXTURE0 + FLOOD_MAP_UNIT + i);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
  }

  // Draws the opaque groups (pass 'solid', depth writes) or the translucent ones
  // (pass 'transparent', alpha blended, no depth writes; blending is set here).
  // A MeshOnly mesh draws its wireframe in the night look too, dimmed.
  draw(
    gl: WebGL2RenderingContext,
    meshes: MeshGpu[],
    view: Float64Array,
    proj: Float64Array,
    pass: 'solid' | 'transparent',
    sampler: WebGLSampler | null,
    s: CinematicShading,
    shadow: SunShadowBinding,
    floodMaps: FloodShadowBinding,
    extra?: { vao: WebGLVertexArrayObject; count: number; color: [number, number, number, number] },
  ): void {
    const u = this.p.u;
    gl.useProgram(this.p.prog);
    this.setShading(gl, s);
    this.bindFloodMaps(gl, floodMaps, s.floods.count);
    gl.uniform1i(u.u_shadowMap, 2);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindSampler(2, null);
    gl.bindTexture(gl.TEXTURE_2D, shadow.texture);
    gl.uniformMatrix4fv(u.u_shadowVP, false, shadow.viewProj);
    gl.uniform4f(u.u_shadow, shadow.on ? 1 : 0, shadow.texel, shadow.texel, shadow.lift);
    gl.uniform1i(u.u_tex, 1);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindSampler(1, sampler);
    const pv = mulInto(this.scratchPV, proj, view);
    if (pass === 'solid') {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    } else {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
    }
    gl.depthFunc(gl.LESS);
    if (extra && pass === 'solid') {
      // The ground: world coordinates, identity model.
      const id = this.scratchM;
      id.fill(0);
      id[0] = id[5] = id[10] = id[15] = 1;
      this.f1.set(pv);
      gl.uniformMatrix4fv(u.u_mvp, false, this.f1);
      this.f2.set(id);
      gl.uniformMatrix4fv(u.u_model, false, this.f2);
      this.f3.set(view);
      gl.uniformMatrix4fv(u.u_viewModel, false, this.f3);
      gl.uniform1f(u.u_brightness, 1);
      gl.uniform1i(u.u_textured, 0);
      gl.uniform4f(u.u_color, extra.color[0], extra.color[1], extra.color[2], extra.color[3]);
      gl.bindVertexArray(extra.vao);
      gl.drawArrays(gl.TRIANGLES, 0, extra.count);
    }
    for (const m of meshes) {
      if (pass === 'transparent' && (m.wireframe || !m.hasTransparent)) continue;
      gl.depthFunc(m.depthEqual === true ? gl.LEQUAL : gl.LESS);
      this.f1.set(mulInto(this.scratchM, pv, m.model));
      gl.uniformMatrix4fv(u.u_mvp, false, this.f1);
      this.f2.set(m.model);
      gl.uniformMatrix4fv(u.u_model, false, this.f2);
      this.f3.set(mulInto(this.scratchM, view, m.model));
      gl.uniformMatrix4fv(u.u_viewModel, false, this.f3);
      gl.uniform1f(u.u_brightness, m.brightness / 100);
      gl.bindVertexArray(m.vao);
      if (m.wireframe) {
        gl.uniform1i(u.u_textured, 0);
        if (m.lineColours) {
          // A view object's lines, each run in its colour, dimmed as the MeshOnly green is.
          for (const g of m.groups) {
            const c = m.materials[g.material].color;
            gl.uniform4f(u.u_color, c[0] * 0.35, c[1] * 0.35, c[2] * 0.35, c[3]);
            gl.drawArrays(gl.LINES, g.first, g.count);
          }
          continue;
        }
        gl.uniform4f(u.u_color, 0, 0.35, 0, 1);
        gl.drawArrays(gl.LINES, 0, m.count);
        continue;
      }
      for (const g of m.groups) {
        const mat = g.material >= 0 ? m.materials[g.material] : null;
        const opaque = !mat || mat.opaque;
        if (opaque !== (pass === 'solid')) continue;
        // A view object's picture blends its texels' own alpha (a soft edge,
        // the band bilinear filtering makes at a cut-out) in either pass, as
        // xLights' texture program does; in the solid pass it still writes depth.
        const picture = mat !== null && mat.texture !== null && mat.surfaceAlpha !== undefined;
        if (mat && mat.texture && !(pass === 'solid' && mat.forceColor === true)) {
          gl.bindTexture(gl.TEXTURE_2D, mat.texture);
          gl.uniform1i(u.u_textured, 1);
          gl.uniform1f(u.u_surfaceAlpha, mat.surfaceAlpha ?? -1);
        } else {
          gl.uniform1i(u.u_textured, 0);
          if (mat) gl.uniform4f(u.u_color, mat.color[0], mat.color[1], mat.color[2], mat.color[3]);
          else gl.uniform4f(u.u_color, 1, 1, 1, 1);
        }
        if (picture) {
          gl.bindSampler(1, this.pictureSampler);
          if (pass === 'solid') {
            gl.enable(gl.BLEND);
            gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          }
        }
        gl.drawArrays(gl.TRIANGLES, g.first, g.count);
        if (picture) {
          gl.bindSampler(1, sampler);
          if (pass === 'solid') gl.disable(gl.BLEND);
        }
      }
    }
    gl.bindVertexArray(null);
    gl.bindSampler(1, null);
    this.unbindFloodMaps(gl);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.depthMask(true);
  }
}
