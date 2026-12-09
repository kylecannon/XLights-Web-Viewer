// The speed list and its stepping (src/web/speed.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSpeed, MAX_SPEED, MIN_SPEED, SPEEDS, speedLabel, stepSpeed } from '../src/web/speed.ts';

test('the speeds offered run from 0.25 to 4 with 1 among them', () => {
  assert.deepEqual(SPEEDS, [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4]);
  assert.equal(MIN_SPEED, 0.25);
  assert.equal(MAX_SPEED, 4);
});

test('stepping goes through every listed speed and stops at the ends', () => {
  const up = [0.25];
  while (up[up.length - 1] < MAX_SPEED) up.push(stepSpeed(up[up.length - 1], 1));
  assert.deepEqual(up, SPEEDS);
  const down = [4];
  while (down[down.length - 1] > MIN_SPEED) down.push(stepSpeed(down[down.length - 1], -1));
  assert.deepEqual(down, [...SPEEDS].reverse());
  assert.equal(stepSpeed(4, 1), 4);
  assert.equal(stepSpeed(0.25, -1), 0.25);
});

test('a speed between the listed ones steps to its neighbours', () => {
  assert.equal(stepSpeed(1.1, 1), 1.25);
  assert.equal(stepSpeed(1.1, -1), 1);
  assert.equal(stepSpeed(9, -1), 3);
  assert.equal(stepSpeed(0.1, 1), 0.5);
});

test('a speed outside the range is clamped, one that is not a number is 1', () => {
  assert.equal(cleanSpeed(10), 4);
  assert.equal(cleanSpeed(0), 0.25);
  assert.equal(cleanSpeed(-2), 0.25);
  assert.equal(cleanSpeed(Number.NaN), 1);
  assert.equal(cleanSpeed(Infinity), 1);
  assert.equal(cleanSpeed(1.5), 1.5);
});

test('the label is the speed and an x', () => {
  assert.equal(speedLabel(1), '1x');
  assert.equal(speedLabel(0.25), '0.25x');
  assert.equal(speedLabel(1.5), '1.5x');
  assert.equal(speedLabel(4), '4x');
});
