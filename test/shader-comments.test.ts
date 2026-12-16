// tools/shader-comments.ts: the shaders' // comments come out, every line
// keeps its place, and nothing outside a shader changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripShaderComments } from '../tools/shader-comments.ts';

test('a shader loses its own-line and trailing comments and keeps every line, its code and its interpolations', () => {
  const code = [
    'const N = 4;',
    'const FS = `#version 300 es',
    '// The light per lamp.',
    '  // indented, too',
    'uniform vec4 u_light[${N}];   // xyz, radius',
    'out vec4 o; // the colour',
    'void main() { o = vec4(1.0); }',
    '`;',
  ].join('\n');
  const out = stripShaderComments(code, 'x.ts');
  assert.equal(
    out,
    ['const N = 4;', 'const FS = `#version 300 es', '', '', 'uniform vec4 u_light[${N}];', 'out vec4 o;', 'void main() { o = vec4(1.0); }', '`;'].join('\n'),
  );
  assert.equal(out.split('\n').length, code.split('\n').length);
});

test('only shaders change: other template strings, a URL and code outside a template stay as they are', () => {
  const code = 'const a = `see https://example.com/x // not a shader`;\nconst b = `#version 300 es\nvoid main() {} // c\n`; // a JS comment\n';
  assert.equal(stripShaderComments(code, 'x.ts'), 'const a = `see https://example.com/x // not a shader`;\nconst b = `#version 300 es\nvoid main() {}\n`; // a JS comment\n');
  const none = 'const c = `plain // text`;';
  assert.equal(stripShaderComments(none, 'x.ts'), none);
});

test('a shader comment that holds an interpolation, or a /* */ comment, is refused with the module named', () => {
  assert.throws(() => stripShaderComments('const s = `#version 300 es\n// size ${N} here\n`;', 'src/web/a.ts'), /src\/web\/a\.ts: a shader comment holds a \$\{\.\.\.\}/);
  assert.throws(() => stripShaderComments('const s = `#version 300 es\n/* old */\n`;', 'src/web/b.ts'), /src\/web\/b\.ts: a shader has a \/\* \*\/ comment/);
});
