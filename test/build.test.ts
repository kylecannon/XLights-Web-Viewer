import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build, rewriteSpecifiers } from '../scripts/build.ts';

function tempTree(): string {
  return fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'xlwv-build-'));
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

test('build strips types, rewrites relative .ts specifiers and copies assets', () => {
  const dir = tempTree();
  try {
    const src = path.join(dir, 'src');
    const out = path.join(dir, 'out');
    write(
      path.join(src, 'core', 'a.ts'),
      [
        "import type { B } from './b.ts';",
        "import { b, type BB } from './b.ts';",
        'import {',
        '  c1,',
        '  c2,',
        "} from '../web/c.ts';",
        "import './side.ts';",
        "export * from \"./b.ts\";",
        'export interface Shape { w: number; h: number }',
        'export type Alias = string | number;',
        'export function area(s: Shape, k: number = 1): number {',
        '  const v: number = s.w * s.h as number;',
        '  return v * k;',
        '}',
        'export async function lazy(): Promise<unknown> {',
        "  return import('./b.ts');",
        '}',
        "export const external = 'node:fs.ts';",
        "export const notRelative = 'pkg/x.ts';",
        'export const x: B | BB | undefined = undefined;',
        'export const y = [b, c1, c2];',
        '',
      ].join('\n'),
    );
    write(path.join(src, 'core', 'b.ts'), 'export interface B { n: number }\nexport type BB = B;\nexport const b: number = 1;\n');
    write(path.join(src, 'core', 'side.ts'), 'export {};\n');
    write(path.join(src, 'web', 'c.ts'), 'export const c1: string = "a";\nexport const c2: string = "b";\n');
    write(path.join(src, 'web', 'index.html'), '<!DOCTYPE html><title>t</title>\n');
    write(path.join(src, 'web', 'style.css'), 'body { margin: 0 }\n');
    write(path.join(src, 'web', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>\n');
    write(path.join(src, 'web', 'notes.md'), 'not copied\n');
    write(path.join(src, 'node', 'tool.ts'), "import fs from 'node:fs';\nexport const t: number = 1;\n");
    // A stale file in out must be wiped.
    write(path.join(out, 'stale.js'), 'stale');

    const result = build({ src, out });
    assert.equal(result.files, 7);

    const a = fs.readFileSync(path.join(out, 'core', 'a.js'), 'utf8');
    assert.doesNotMatch(a, /interface\s+Shape/);
    assert.doesNotMatch(a, /type\s+Alias/);
    assert.doesNotMatch(a, /:\s*number/);
    assert.doesNotMatch(a, /Promise</);
    assert.doesNotMatch(a, /import type/);
    assert.doesNotMatch(a, /\bas number/);
    const relSpecifiers = [...a.matchAll(/(?:from\s*|import\s*\(?\s*)['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
    assert.ok(relSpecifiers.length >= 5, `found ${relSpecifiers.join(', ')}`);
    for (const s of relSpecifiers) assert.match(s, /\.js$/, s);
    assert.match(a, /from '\.\.\/web\/c\.js'/);
    assert.match(a, /import '\.\/side\.js'/);
    assert.match(a, /export \* from "\.\/b\.js"/);
    assert.match(a, /import\('\.\/b\.js'\)/);
    // String literals that are not relative specifiers are left alone.
    assert.match(a, /'node:fs\.ts'/);
    assert.match(a, /'pkg\/x\.ts'/);

    assert.ok(fs.existsSync(path.join(out, 'core', 'b.js')));
    assert.ok(fs.existsSync(path.join(out, 'web', 'c.js')));
    assert.equal(fs.readFileSync(path.join(out, 'web', 'index.html'), 'utf8'), '<!DOCTYPE html><title>t</title>\n');
    assert.ok(fs.existsSync(path.join(out, 'web', 'style.css')));
    assert.ok(fs.existsSync(path.join(out, 'web', 'icon.svg')));
    assert.ok(!fs.existsSync(path.join(out, 'web', 'notes.md')));
    assert.ok(!fs.existsSync(path.join(out, 'node')), 'src/node is not built');
    assert.ok(!fs.existsSync(path.join(out, 'stale.js')), 'out is wiped first');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the built modules run', async () => {
  const dir = tempTree();
  try {
    const src = path.join(dir, 'src');
    const out = path.join(dir, 'out');
    write(path.join(src, 'm.ts'), "import { two } from './n.ts';\nexport function f(x: number): number { return x * two; }\n");
    write(path.join(src, 'n.ts'), 'export const two: number = 2;\n');
    build({ src, out });
    write(path.join(out, 'package.json'), '{"type":"module"}');
    const mod = (await import(path.join(out, 'm.js'))) as { f: (x: number) => number };
    assert.equal(mod.f(21), 42);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a strip error names the file', () => {
  const dir = tempTree();
  try {
    const src = path.join(dir, 'src');
    write(path.join(src, 'bad.ts'), 'enum E { A }\n');
    assert.throws(() => build({ src, out: path.join(dir, 'out') }), /bad\.ts/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('refuses to wipe an out directory that contains the source', () => {
  const dir = tempTree();
  try {
    const src = path.join(dir, 'src');
    write(path.join(src, 'a.ts'), 'export const a = 1;\n');
    assert.throws(() => build({ src, out: dir }), /refusing/);
    assert.throws(() => build({ src, out: src }), /refusing/);
    assert.throws(() => build({ src, out: path.join(src, 'x') }), /refusing/);
    assert.ok(fs.existsSync(path.join(src, 'a.ts')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rewriteSpecifiers leaves non-relative and non-.ts specifiers alone', () => {
  assert.equal(rewriteSpecifiers("import x from './x.ts';"), "import x from './x.js';");
  assert.equal(rewriteSpecifiers("import x from '../../y/x.ts'"), "import x from '../../y/x.js'");
  assert.equal(rewriteSpecifiers("import x from './x.js';"), "import x from './x.js';");
  assert.equal(rewriteSpecifiers("import x from 'x.ts';"), "import x from 'x.ts';");
  assert.equal(rewriteSpecifiers("import fs from 'node:fs';"), "import fs from 'node:fs';");
  assert.equal(rewriteSpecifiers("const m = await import( \"./dyn.ts\" );"), "const m = await import( \"./dyn.js\" );");
});
