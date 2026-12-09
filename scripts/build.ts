// Builds the browser bundle: every .ts under src/ (except src/node/) becomes
// dist/<same path>.js with its types stripped, relative ".ts" import specifiers
// become ".js", and .html/.css/.svg files are copied as they are.
//
//   node scripts/build.ts [--src <dir>] [--out <dir>]

import { stripTypeScriptTypes } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COPY_EXTENSIONS = new Set(['.html', '.css', '.svg']);

export interface BuildOptions {
  src: string;
  out: string;
}

export interface BuildResult {
  files: number;
}

// Relative specifiers only: from '…', side-effect import '…', dynamic import('…').
const SPECIFIER_RE = /(\bfrom\s*|\bimport\s*|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"\r\n]*?)\.ts\2/g;

export function rewriteSpecifiers(code: string): string {
  return code.replace(SPECIFIER_RE, (_m, lead: string, quote: string, spec: string) => `${lead}${quote}${spec}.js${quote}`);
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function checkOut(src: string, out: string): void {
  const fsRoot = path.parse(out).root;
  if (out === fsRoot) throw new Error(`refusing to wipe ${out}: it is a filesystem root`);
  if (out === PROJECT_ROOT) throw new Error(`refusing to wipe ${out}: it is the project root`);
  if (isInside(src, out)) throw new Error(`refusing to wipe ${out}: it contains the source directory ${src}`);
  if (isInside(out, src)) throw new Error(`refusing to build into ${out}: it is inside the source directory ${src}`);
}

function walk(dir: string, skip: string, onFile: (abs: string) => void): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (abs === skip) continue;
      walk(abs, skip, onFile);
    } else if (e.isFile()) {
      onFile(abs);
    }
  }
}

export function build(options: BuildOptions): BuildResult {
  const src = path.resolve(options.src);
  const out = path.resolve(options.out);
  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
    throw new Error(`source directory not found: ${src}`);
  }
  checkOut(src, out);

  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  const skip = path.join(src, 'node');
  let files = 0;
  walk(src, skip, (abs) => {
    const rel = path.relative(src, abs);
    const ext = path.extname(abs);
    if (ext === '.ts' && !abs.endsWith('.d.ts')) {
      const source = fs.readFileSync(abs, 'utf8');
      let stripped: string;
      try {
        stripped = stripTypeScriptTypes(source, { mode: 'strip' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`type strip failed in ${abs}: ${msg}`);
      }
      const dest = path.join(out, rel.slice(0, -3) + '.js');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, rewriteSpecifiers(stripped));
      files++;
    } else if (COPY_EXTENSIONS.has(ext)) {
      const dest = path.join(out, rel);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(abs, dest);
      files++;
    }
  });
  return { files };
}

function parseArgs(argv: string[]): BuildOptions {
  const opts: BuildOptions = { src: path.join(PROJECT_ROOT, 'src'), out: path.join(PROJECT_ROOT, 'dist') };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = argv[i + 1];
    if (a === '--src' || a === '--out') {
      if (val === undefined) throw new Error(`${a} needs a directory`);
      if (a === '--src') opts.src = val;
      else opts.out = val;
      i++;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  return opts;
}

if (import.meta.main) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = build(opts);
    console.log(`built ${result.files} files into ${path.resolve(opts.out)}`);
  } catch (err) {
    console.error(`build failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
