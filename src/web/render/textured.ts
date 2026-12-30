// xLights' texture programs as one GL program, for every textured quad the
// faithful look draws: an Image model's picture and a Label's text
// (render/surfaces.ts), and an Image or Terrain view object's picture
// (render/viewobjects.ts).
//
// Sources (xLights-macOS): src-apple-core/Shaders/MetalShaders.metal:82
// textureVertexShader, :89 textureFragmentShader, :111
// textureColorFragmentShader and :63 colorFragmentShader, with
// src-core/graphics/metal/xlMetalGraphicsContext.mm:1726 and :1759, the
// drawTexture calls that use them. The caller binds the texture (linear
// filtering, no mipmaps, edges clamped, as Metal's default sampler) on unit 0.
//
// Attributes: the position at TEXTURED_A_POS (xyz; a two-component buffer
// reads z as 0), the texture coordinate at TEXTURED_A_UV, v = 0 at the
// picture's top row.

import { GLSL_SRGB, program } from './gl.ts';
import type { Program } from './gl.ts';

export const TEXTURED_A_POS = 0;
export const TEXTURED_A_UV = 2;

// u_mode: what the fragment is.
export const TEXTURED_PICTURE = 0; // the texture times u_color (textureFragmentShader)
export const TEXTURED_TINT = 1; // u_color's rgb, the texture's alpha times u_color's (textureColorFragmentShader)
export const TEXTURED_ATLAS = 2; // the same with a one-channel atlas, whose red is the alpha
export const TEXTURED_COLOUR = 3; // u_color alone (colorFragmentShader; a missing picture's red cross)

// u_part: which of its fragments are drawn. The cinematic look draws the solid
// ones before a beam and the rest after it (render/cinematic.ts).
export const TEXTURED_ALL = 0;
export const TEXTURED_SOLID = 1; // those that hide what is behind them
export const TEXTURED_REST = 2; // those it shows through

// port of src-apple-core/Shaders/MetalShaders.metal:82 textureVertexShader
const TEXTURED_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec3 a_pos;
layout(location = 2) in vec2 a_uv;
uniform mat4 u_mvp;
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = u_mvp * vec4(a_pos, 1.0);
}`;

// port of src-apple-core/Shaders/MetalShaders.metal:89 textureFragmentShader
// (mode 0), :111 textureColorFragmentShader (modes 1 and 2) and :63
// colorFragmentShader (mode 3). A fragment of alpha 0 is discarded, as
// textureFragmentShader and textureColorFragmentShader discard it.
// u_linear: the cinematic look's linear target.
const TEXTURED_FS = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform int u_mode;
uniform vec4 u_color;
uniform bool u_linear;
uniform int u_part;
out vec4 o_color;
${GLSL_SRGB}
void main() {
  vec4 o;
  if (u_mode == 0) {
    o = texture(u_tex, v_uv) * u_color;
  } else if (u_mode == 1) {
    o = vec4(u_color.rgb, texture(u_tex, v_uv).a * u_color.a);
  } else if (u_mode == 2) {
    o = vec4(u_color.rgb, texture(u_tex, v_uv).r * u_color.a);
  } else {
    o = u_color;
  }
  if (u_mode != 3 && o.a == 0.0) discard;
  if (u_part != 0 && (u_part == 1) != (o.a > 0.999)) discard;
  if (u_linear) o.rgb = srgbToLinear(o.rgb);
  o_color = o;
}`;

// Uniforms: u_mvp (model-view-projection), u_tex (0), u_mode, u_color
// (0..1), u_linear, u_part (all of it unless set).
export function texturedProgram(gl: WebGL2RenderingContext): Program {
  return program(gl, TEXTURED_VS, TEXTURED_FS, ['u_mvp', 'u_tex', 'u_mode', 'u_color', 'u_linear', 'u_part']);
}
