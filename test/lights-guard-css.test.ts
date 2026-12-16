// While a tab sends to the lights, a red label sits at the top centre of the
// view (src/web/ui/LightsGuard.tsx), and lights-guard.css moves below it,
// by name, everything app.css anchors to the top. A new top-anchored
// element in app.css that is not in that list would sit under the label:
// every app.css rule that sets top or inset is either in the list or named
// here as not along the view's top.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f: string): string => fs.readFileSync(new URL(`../src/web/ui/${f}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// Whole screens and veils, or inside something else (the timeline, a menu, a switch).
const NOT_ALONG_THE_TOP = new Set(['xlwv', 'open', 'seqs', 'drop-veil', 'menu-item', 'tl-bands', 'tl-band', 'tl-empty', 'tl-future', 'tl-head', 'scene-switch-knob']);

// The first class of a selector's last compound: what the rule places.
function placed(selector: string): string | undefined {
  const last = selector.trim().split(/[\s>+~]+/).at(-1) ?? '';
  return /\.([\w-]+)/.exec(last)?.[1];
}

test('everything app.css anchors to the top moves below the sending label, or is named as not along the top', () => {
  const app = read('app.css');
  const guard = read('lights-guard.css');
  const moved = new Set(Array.from(guard.matchAll(/\.([\w-]+)/g), (m) => m[1]));
  const missing: string[] = [];
  for (const [, selectors, body] of app.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const top = /(?:^|[;\s])top:\s*([^;]+)/.exec(body)?.[1].trim();
    const inset = /(?:^|[;\s])inset:\s*([^;]+)/.exec(body)?.[1].trim();
    if ((top === undefined || top === 'auto') && inset === undefined) continue;
    for (const s of selectors.split(',')) {
      const cls = placed(s);
      if (cls === undefined || NOT_ALONG_THE_TOP.has(cls) || moved.has(cls)) continue;
      missing.push(`${s.trim()} (${top !== undefined ? `top: ${top}` : `inset: ${inset}`})`);
    }
  }
  assert.deepEqual(missing, [], 'anchored to the top in app.css: add each to the sending-time list in src/web/ui/lights-guard.css, or to NOT_ALONG_THE_TOP here');
});
