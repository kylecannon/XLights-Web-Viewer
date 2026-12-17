// The Models drawer's Lamp choice and Aim (src/web/ui/lamps.ts): what each
// row offers and says, and the settings a choice writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aimingText, LAMP_OPTIONS, lampOf, lampRow, NO_FLOODS, withAutoAim, withLamp } from '../src/web/ui/lamps.ts';
import { cleanSettings } from '../src/web/prop-settings.ts';
import type { PropSettings } from '../src/web/prop-settings.ts';
import { MAX_FLOODS } from '../src/web/render/floods.ts';

const PROP = { name: 'Porch floods', xlId: 'id-1', nodeCount: 4 };
const AIM: PropSettings['aim'] = [[1, 2, 3], [4, 5, 6]];
const lit = (n: number, full = false) => ({ lit: n, full });

test('Bulb and Flood, in that order; no setting is a bulb', () => {
  assert.deepEqual(LAMP_OPTIONS.map((o) => o.value), ['bulb', 'flood']);
  assert.equal(lampOf({}), 'bulb');
  assert.equal(lampOf({ lamp: 'flood' }), 'flood');
  const row = lampRow(PROP, {}, 'cinematic', NO_FLOODS, undefined);
  assert.deepEqual(row, { lamp: 'bulb', blocked: undefined });
});

test('a prop without an xlId cannot change its lamp, and says why', () => {
  const row = lampRow({ name: 'Old prop', xlId: '', nodeCount: 3 }, {}, 'cinematic', NO_FLOODS, undefined);
  assert.match(row.blocked ?? '', /no xLights id/);
});

test('a DMX model cannot change its lamp, and says why', () => {
  const row = lampRow({ ...PROP, displayAs: 'DmxFloodlight' }, { lamp: 'flood' }, 'cinematic', lit(4), undefined);
  assert.equal(row.lamp, 'bulb');
  assert.match(row.blocked ?? '', /DMX model draws its own shape/);
});

test('a flood row: ready to aim in the cinematic look, saying how it is aimed', () => {
  const auto = lampRow(PROP, { lamp: 'flood' }, 'cinematic', lit(4), undefined);
  assert.equal(auto.aim?.status, 'ready');
  assert.equal(auto.aim?.byHand, false);
  assert.equal(auto.aim?.hint, '4 lights as floods, auto-aimed.');
  const one = { ...PROP, nodeCount: 1 };
  const byHand = lampRow(one, { lamp: 'flood', aim: AIM }, 'cinematic', lit(1), undefined);
  assert.equal(byHand.aim?.byHand, true);
  assert.equal(byHand.aim?.hint, '1 light as floods, aimed by hand.');
});

test('a flood row in a 2D layout cannot aim, and says why; its lamp can still change', () => {
  const row = lampRow(PROP, { lamp: 'flood' }, 'cinematic', lit(4), undefined, true);
  assert.equal(row.aim?.status, 'unlit');
  assert.match(row.aim?.hint ?? '', /2D/);
  assert.equal(row.blocked, undefined);
  // The xLights look says what it always says.
  assert.equal(lampRow(PROP, { lamp: 'flood' }, 'faithful', lit(4), undefined, true).aim?.status, 'faithful');
});

test('a flood row with some lights aimed by hand says how many, and the rest are auto-aimed', () => {
  const row = lampRow(PROP, { lamp: 'flood', aim: [null, [1, 2, 3]] }, 'cinematic', lit(4), undefined);
  assert.equal(row.aim?.byHand, true, 'Auto-aim has something to put back');
  assert.equal(row.aim?.hint, '4 lights as floods, 1 aimed by hand, the rest auto-aimed.');
  const all = lampRow(PROP, { lamp: 'flood', aim: [[1, 1, 1], [2, 2, 2], [3, 3, 3], [4, 4, 4]] }, 'cinematic', lit(4), undefined);
  assert.equal(all.aim?.hint, '4 lights as floods, aimed by hand.');
});

test('a flood row partly past the floods that light the house says how many light it and that the rest stay bulbs', () => {
  const big = { ...PROP, nodeCount: 48 };
  const row = lampRow(big, { lamp: 'flood' }, 'cinematic', lit(4, true), undefined);
  assert.equal(row.aim?.status, 'ready');
  assert.equal(row.aim?.hint, `4 of its 48 lights as floods, auto-aimed; the rest stay bulbs, since at most ${MAX_FLOODS} light the house.`);
});

test('a flood row with lights that have no place does not blame the most that light the house', () => {
  const row = lampRow(PROP, { lamp: 'flood' }, 'cinematic', lit(3), undefined);
  assert.equal(row.aim?.status, 'ready');
  assert.equal(row.aim?.hint, '3 of its 4 lights as floods, auto-aimed; the rest have no place in the layout to stand a lamp at.');
  const none = lampRow(PROP, { lamp: 'flood' }, 'cinematic', lit(0), undefined);
  assert.equal(none.aim?.status, 'unlit');
  assert.doesNotMatch(none.aim?.hint ?? '', new RegExp(`first ${MAX_FLOODS}`));
  assert.match(none.aim?.hint ?? '', /no place in the layout/);
});

test('a flood row while it is aimed names the light the next click aims; another prop aimed does not change it', () => {
  const aiming = { model: PROP.name, light: 2, count: 4, missed: false };
  const row = lampRow(PROP, { lamp: 'flood' }, 'cinematic', lit(4), aiming);
  assert.equal(row.aim?.status, 'aiming');
  assert.match(row.aim?.hint ?? '', /light 2 of 4/);
  assert.match(row.aim?.hint ?? '', /Esc stops/);
  const other = lampRow(PROP, { lamp: 'flood' }, 'cinematic', lit(4), { ...aiming, model: 'Another prop' });
  assert.equal(other.aim?.status, 'ready');
});

test('a flood row in the xLights look, or past the floods that light the house, cannot aim and says why', () => {
  const faithful = lampRow(PROP, { lamp: 'flood' }, 'faithful', lit(4), undefined);
  assert.equal(faithful.aim?.status, 'faithful');
  assert.match(faithful.aim?.hint ?? '', /Cinematic look/);
  const unlit = lampRow(PROP, { lamp: 'flood', aim: AIM }, 'cinematic', lit(0, true), undefined);
  assert.equal(unlit.aim?.status, 'unlit');
  assert.match(unlit.aim?.hint ?? '', new RegExp(`first ${MAX_FLOODS} flood lights`));
  assert.equal(unlit.aim?.byHand, true, 'Auto-aim still offered');
});

test('withLamp: Flood sets lamp, Bulb removes it and keeps the aim and beam for next time', () => {
  const s: PropSettings = { beamDegrees: 90, aim: AIM };
  const flood = withLamp(s, 'flood');
  assert.deepEqual(flood, { beamDegrees: 90, aim: AIM, lamp: 'flood' });
  const bulb = withLamp(flood, 'bulb');
  assert.deepEqual(bulb, { beamDegrees: 90, aim: AIM });
  assert.equal('lamp' in bulb, false);
  assert.deepEqual(s, { beamDegrees: 90, aim: AIM }, 'not changed in place');
  assert.deepEqual(cleanSettings(bulb), { beamDegrees: 90, aim: AIM });
});

test('withAutoAim drops only the aim', () => {
  const s: PropSettings = { lamp: 'flood', beamDegrees: 90, aim: AIM };
  assert.deepEqual(withAutoAim(s), { lamp: 'flood', beamDegrees: 90 });
  assert.deepEqual(s.aim, AIM, 'not changed in place');
});

test('the aiming bar names the prop and the light, and says when a click missed', () => {
  const a = { model: PROP.name, light: 3, count: 4, missed: false };
  assert.equal(aimingText(a), 'Aiming Porch floods: click where light 3 of 4 should hit. Drag to move the view; Esc stops.');
  assert.match(aimingText({ ...a, missed: true }), /^That click missed the house\. Aiming/);
});
