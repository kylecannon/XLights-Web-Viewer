// Takes the // comments out of the GLSL shaders, the template literals that
// start "#version 300 es". Minifying keeps a template string's text whole, so
// without this every comment in a shader would ship in the bundle, and the
// site ships no source until release (README "Private until release";
// tools/check-dist.ts refuses a source comment in the build). Only the comment
// text goes: each newline stays, so a compile error's line number and the
// columns of the code before a comment still match the source, and the
// transform needs no source map of its own. vite.config.ts runs it on the dev
// server too, so both serve the same shader text.
import { parseAst } from 'vite';

// A comment from its // to the end of the line: at the start of a line, or
// after a space or tab. A // inside a word (a URL's https://) is not one.
const COMMENT = /(?:^[ \t]*|[ \t]+)\/\/[^\n]*/gm;

interface Node {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

interface Quasi extends Node {
  value: { raw: string };
}

function templates(node: unknown, out: Node[][]): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) templates(n, out);
    return;
  }
  const n = node as Node;
  if (n.type === 'TemplateLiteral') out.push(n.quasis as Quasi[]);
  for (const k of Object.keys(n)) if (k !== 'type') templates(n[k], out);
}

// `code` is JavaScript (Vite has already compiled the TypeScript); `id` names
// the module in an error. Returns the code with every shader's comments out.
export function stripShaderComments(code: string, id: string): string {
  if (!code.includes('#version')) return code;
  const shaders: Node[][] = [];
  templates(parseAst(code), shaders);
  const edits: [number, number, string][] = [];
  for (const quasis of shaders as Quasi[][]) {
    if (!quasis[0].value.raw.startsWith('#version')) continue;
    quasis.forEach((q, i) => {
      const raw = q.value.raw;
      if (code.slice(q.start, q.end) !== raw) throw new Error(`${id}: a shader's text is not at ${q.start}-${q.end}`);
      if (raw.includes('/*')) throw new Error(`${id}: a shader has a /* */ comment; write it with // so the build can take it out`);
      // A comment that runs into ${...} would take the interpolation with it.
      const last = raw.slice(raw.lastIndexOf('\n') + 1);
      if (i < quasis.length - 1 && new RegExp(COMMENT.source).test(last)) {
        throw new Error(`${id}: a shader comment holds a \${...}: "${last.trim()}"`);
      }
      const out = raw.replace(COMMENT, '');
      if (out !== raw) edits.push([q.start, q.end, out]);
    });
  }
  let result = code;
  for (const [start, end, text] of edits.sort((a, b) => b[0] - a[0])) result = result.slice(0, start) + text + result.slice(end);
  return result;
}
