// The shared shortcut list (src/web/ui/shortcuts.ts): App.tsx handles exactly
// the keys it lists, the keys match as listed, the seek keys land where they
// say, and key names print the Mac way on a Mac.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ariaKeys,
  formatCombo,
  formatGesture,
  isMac,
  KEY_SHORTCUTS,
  keyHint,
  matchKey,
  seekTarget,
  sheetKey,
  shortcutFor,
  SHORTCUT_GROUPS,
  SHORTCUTS,
  SKIP_SECONDS,
  wheelLine,
} from '../src/web/ui/shortcuts.ts';
import type { KeyLike, PointerControl } from '../src/web/ui/shortcuts.ts';
import type { TimingMark } from '../src/core/timing.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function key(k: string, mods: Partial<Omit<KeyLike, 'key'>> = {}): KeyLike {
  return { key: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...mods };
}

// The body of App.tsx's onKey handler.
function onKeySource(): string {
  const src = fs.readFileSync(path.join(ROOT, 'src/web/ui/App.tsx'), 'utf8');
  const start = src.indexOf('const onKey = (e: KeyboardEvent)');
  assert.ok(start >= 0, 'App.tsx has its onKey handler');
  const end = src.indexOf('const onKeyRef', start);
  assert.ok(end > start);
  return src.slice(start, end);
}

test('App.tsx handles every key the list gives it, and no key the list does not have', () => {
  const body = onKeySource();
  const cases = new Set([...body.matchAll(/case '([^']+)':/g)].map((m) => m[1]));
  const ids = new Set(KEY_SHORTCUTS.flatMap((s) => (s.id ? [s.id] : [])));
  assert.deepEqual([...cases].sort(), [...ids].sort(), 'onKey switches over exactly the listed shortcut ids');
  // Keys reach onKey only through matchKey: no key names compared by hand.
  assert.doesNotMatch(body, /\.key\s*===|key\.toLowerCase|case '(Arrow|Home|End|Escape| )/);
  assert.match(body, /matchKey\(e\)/);
});

test('every listed key matches its own shortcut, and the ids are unique', () => {
  const seen = new Set<string>();
  for (const s of KEY_SHORTCUTS) {
    if (!s.id) continue;
    assert.ok(!seen.has(s.id), `${s.id} listed once`);
    seen.add(s.id);
    for (const c of s.combos) {
      const mods = c.mods ?? [];
      const e = key(c.key, { shiftKey: mods.includes('shift'), altKey: mods.includes('alt'), ctrlKey: mods.includes('ctrl'), metaKey: mods.includes('meta') });
      assert.equal(matchKey(e)?.id, s.id, `${JSON.stringify(c)} is ${s.id}`);
    }
  }
});

test('every shortcut is in a group the sheet shows, with something to say', () => {
  for (const s of SHORTCUTS) {
    assert.ok((SHORTCUT_GROUPS as readonly string[]).includes(s.group), s.what);
    assert.ok(s.what.length > 0);
    if (s.kind === 'key') assert.ok(s.combos.length > 0, s.what);
  }
  for (const g of SHORTCUT_GROUPS) assert.ok(SHORTCUTS.some((s) => s.group === g), `${g} has rows`);
});

test('the keys App.tsx has always had still match', () => {
  const cases: [KeyLike, string][] = [
    [key(' '), 'play'],
    [key('Spacebar'), 'play'],
    [key(' ', { shiftKey: true }), 'play'],
    [key('ArrowLeft'), 'back'],
    [key('ArrowRight'), 'forward'],
    [key('ArrowLeft', { shiftKey: true }), 'prevSection'],
    [key('ArrowRight', { shiftKey: true }), 'nextSection'],
    [key('Home'), 'start'],
    [key('End'), 'end'],
    [key('<', { shiftKey: true }), 'slower'],
    [key('>', { shiftKey: true }), 'faster'],
    [key('<'), 'slower'],
    [key(','), 'frameBack'],
    [key('.'), 'frameForward'],
    [key('/'), 'filter'],
    [key('/', { shiftKey: true }), 'filter'],
    [key('c'), 'camera'],
    [key('C'), 'camera'], // Caps Lock
    [key('l'), 'look'],
    [key('f'), 'flyTo'],
    [key('r'), 'record'],
    [key('Escape'), 'escape'],
  ];
  for (const [e, id] of cases) assert.equal(matchKey(e)?.id, id, JSON.stringify(e));
});

test('0, Option+Left and Option+Right are the Mac laptop keys for the start and the end, and ? opens the sheet', () => {
  assert.equal(matchKey(key('0'))?.id, 'start');
  assert.equal(matchKey(key('ArrowLeft', { altKey: true }))?.id, 'start');
  assert.equal(matchKey(key('ArrowRight', { altKey: true }))?.id, 'end');
  assert.equal(matchKey(key('?', { shiftKey: true }))?.id, 'help');
  assert.equal(matchKey(key('?'))?.id, 'help');
});

test('0 goes to the start with Shift down too, as a French layout types it', () => {
  assert.equal(matchKey(key('0', { shiftKey: true }))?.id, 'start');
});

test('comma and period step one frame and repeat while held; with Shift they stay < and >', () => {
  assert.equal(matchKey(key(','))?.id, 'frameBack');
  assert.equal(matchKey(key('.'))?.id, 'frameForward');
  assert.equal(shortcutFor('frameBack').repeats, true);
  assert.equal(shortcutFor('frameForward').repeats, true);
  // Shift+comma and Shift+period type < and > on most layouts: the speed keys.
  assert.equal(matchKey(key('<', { shiftKey: true }))?.id, 'slower');
  assert.equal(matchKey(key('>', { shiftKey: true }))?.id, 'faster');
  // A comma or period that arrives with Shift down, or with Option, is not a step.
  assert.equal(matchKey(key(',', { shiftKey: true })), undefined);
  assert.equal(matchKey(key('.', { shiftKey: true })), undefined);
  assert.equal(matchKey(key('.', { altKey: true })), undefined);
  assert.equal(matchKey(key('.', { metaKey: true })), undefined);
  assert.equal(keyHint('frameBack', true), ',');
  assert.equal(keyHint('frameForward', false), '.');
});

test('a held Esc or ? closes the sheet once and does nothing after', () => {
  const press = (k: string, repeat: boolean, mods: Partial<Omit<KeyLike, 'key'>> = {}) => sheetKey({ ...key(k, mods), repeat });
  assert.equal(press('Escape', false), 'close');
  assert.equal(press('?', false, { shiftKey: true }), 'close');
  assert.equal(press('Escape', true), 'hold');
  assert.equal(press('?', true, { shiftKey: true }), 'hold', 'the ? that opened the sheet does not close it on repeat');
  assert.equal(press(' ', false), undefined);
  assert.equal(press('ArrowLeft', false), undefined);
  // Once the sheet has closed, App ignores Esc's repeats rather than flying back.
  assert.ok(!shortcutFor('escape').repeats);
});

test('Cmd, Ctrl and other Option combinations are left to the browser', () => {
  const none: KeyLike[] = [
    key('ArrowLeft', { metaKey: true }), // Back in Safari and Chrome on a Mac
    key('ArrowRight', { metaKey: true }),
    key('ArrowLeft', { ctrlKey: true }),
    key('ArrowLeft', { altKey: true, shiftKey: true }),
    key('ArrowLeft', { altKey: true, metaKey: true }),
    key('c', { altKey: true }),
    key('c', { metaKey: true }), // copy
    key('r', { metaKey: true }), // reload
    key('r', { ctrlKey: true }),
    key('0', { metaKey: true }), // reset page zoom
    key('0', { ctrlKey: true }),
    key('C', { shiftKey: true }),
    key('Home', { altKey: true }),
    key(' ', { ctrlKey: true }),
    key('ArrowDown'), // the Models list's, not App's
    key('Enter'),
    key('Tab'),
  ];
  for (const e of none) assert.equal(matchKey(e), undefined, JSON.stringify(e));
});

test('the seek keys land where they say, clamped to the song', () => {
  const sections: TimingMark[] = [
    { label: 'Intro', startMs: 0, endMs: 10_000 },
    { label: 'Verse', startMs: 10_000, endMs: 30_000 },
    { label: 'Chorus', startMs: 30_000, endMs: 60_000 },
  ];
  const at = (e: KeyLike, now: number, secs = sections): number | undefined => {
    const m = matchKey(e);
    assert.ok(m, JSON.stringify(e));
    return seekTarget(m.id, now, 60, secs);
  };
  assert.equal(at(key('0'), 42), 0);
  assert.equal(at(key('ArrowLeft', { altKey: true }), 42), 0);
  assert.equal(at(key('Home'), 42), 0);
  assert.equal(at(key('ArrowRight', { altKey: true }), 42), 60);
  assert.equal(at(key('End'), 42), 60);
  assert.equal(at(key('ArrowLeft'), 42), 42 - SKIP_SECONDS);
  assert.equal(at(key('ArrowLeft'), 2), 0);
  assert.equal(at(key('ArrowRight'), 42), 42 + SKIP_SECONDS);
  assert.equal(at(key('ArrowRight'), 58), 60);
  assert.equal(at(key('ArrowLeft', { shiftKey: true }), 42), 30);
  assert.equal(at(key('ArrowLeft', { shiftKey: true }), 30.5), 10, 'just into a section goes to the one before');
  assert.equal(at(key('ArrowRight', { shiftKey: true }), 12), 30);
  assert.equal(at(key('ArrowRight', { shiftKey: true }), 42), undefined, 'no section after the last');
  assert.equal(at(key('ArrowLeft', { shiftKey: true }), 42, []), 0, 'without sections, previous goes to the start');
  assert.equal(at(key('ArrowRight', { shiftKey: true }), 42, []), undefined);
  assert.equal(seekTarget('play', 42, 60, sections), undefined);
});

test('a Mac is told apart by userAgentData, else by navigator.platform', () => {
  assert.equal(isMac({ platform: 'MacIntel' }), true);
  assert.equal(isMac({ platform: 'iPad' }), true);
  assert.equal(isMac({ platform: 'Win32' }), false);
  assert.equal(isMac({ platform: 'Linux x86_64' }), false);
  assert.equal(isMac({ platform: 'MacIntel', userAgentData: { platform: 'macOS' } }), true);
  assert.equal(isMac({ platform: '', userAgentData: { platform: 'macOS' } }), true);
  assert.equal(isMac({ platform: 'MacIntel', userAgentData: { platform: 'Windows' } }), false);
  assert.equal(isMac({ userAgentData: { platform: '' }, platform: 'MacIntel' }), true, 'an empty userAgentData platform falls back');
  assert.equal(isMac(undefined), false);
  assert.equal(isMac({}), false);
});

test('keys print as Mac glyphs on a Mac and as words elsewhere', () => {
  assert.equal(formatCombo({ key: 'ArrowLeft', mods: ['alt'] }, true), '⌥←');
  assert.equal(formatCombo({ key: 'ArrowLeft', mods: ['alt'] }, false), 'Alt+←');
  assert.equal(formatCombo({ key: 'ArrowRight', mods: ['shift'] }, true), '⇧→');
  assert.equal(formatCombo({ key: 'ArrowRight', mods: ['shift'] }, false), 'Shift+→');
  assert.equal(formatCombo({ key: 'k', mods: ['meta', 'shift'] }, true), '⇧⌘K');
  assert.equal(formatCombo({ key: 'k', mods: ['meta', 'shift', 'ctrl', 'alt'] }, false), 'Ctrl+Alt+Shift+Win+K');
  assert.equal(formatCombo({ key: ' ' }, true), 'Space');
  assert.equal(formatCombo({ key: 'Escape' }, false), 'Esc');
  assert.equal(formatCombo({ key: 'Enter' }, true), 'Return');
  assert.equal(formatCombo({ key: 'Enter' }, false), 'Enter');
  assert.equal(formatCombo({ key: 'c' }, false), 'C');
  assert.equal(keyHint('start', true), '0, ⌥← or Home');
  assert.equal(keyHint('start', false), '0, Alt+← or Home');
  assert.equal(keyHint('end', true), '⌥→ or End');
  assert.equal(keyHint('prevSection', false), 'Shift+←');
  assert.equal(keyHint('help', true), '?');
  assert.equal(ariaKeys('start'), '0 Alt+ArrowLeft Home');
  assert.equal(ariaKeys('play'), 'Space');
});

test('gestures say Ctrl-click on a Mac and name the modifier keys either way', () => {
  const pointer = SHORTCUTS.filter((s): s is PointerControl => s.kind === 'pointer');
  const ctrl = pointer.filter((p) => p.mods?.includes('ctrl'));
  assert.ok(ctrl.length > 0);
  for (const p of ctrl) {
    assert.equal(formatGesture(p, true), 'Ctrl-click and drag');
    assert.match(formatGesture(p, false), /^Ctrl \+ /);
  }
  const shiftDrag = pointer.find((p) => p.device === 'Mouse' && p.mods?.includes('shift') && p.gesture === 'drag');
  assert.ok(shiftDrag);
  assert.equal(formatGesture(shiftDrag, true), '⇧ drag');
  assert.equal(formatGesture(shiftDrag, false), 'Shift + drag');
  // Mouse, trackpad and touch each have rows.
  for (const d of ['Mouse', 'Trackpad', 'Touch']) assert.ok(pointer.some((p) => p.device === d), d);
});

test('the wheel line says which device was last detected', () => {
  assert.match(wheelLine('trackpad'), /trackpad/);
  assert.match(wheelLine('mouse'), /mouse wheel/);
  assert.match(wheelLine('mouse'), /zooms 10%/, 'the default notch');
  assert.match(wheelLine('mouse', 20), /zooms 20%/, 'the notch set in Scene > Controls');
  assert.match(wheelLine(null), /No wheel or trackpad/);
});
