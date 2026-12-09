// Playback speed: the speeds the viewer offers, stepping through them, and the
// label shown for one. A speed is song seconds per real second; the song keeps
// its pitch (audio.ts).

export const SPEEDS: readonly number[] = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
export const MIN_SPEED = SPEEDS[0];
export const MAX_SPEED = SPEEDS[SPEEDS.length - 1];

// A speed the viewer can play at: clamped to MIN_SPEED..MAX_SPEED, 1 for a
// value that is not a number.
export function cleanSpeed(speed: number): number {
  if (!Number.isFinite(speed)) return 1;
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, speed));
}

// The next listed speed above (dir 1) or below (dir -1) the one given, which
// need not be listed; the fastest and slowest stay where they are.
export function stepSpeed(speed: number, dir: 1 | -1): number {
  const s = cleanSpeed(speed);
  if (dir > 0) return SPEEDS.find((x) => x > s + 1e-9) ?? MAX_SPEED;
  return SPEEDS.findLast((x) => x < s - 1e-9) ?? MIN_SPEED;
}

// "1x", "0.25x", "1.5x".
export function speedLabel(speed: number): string {
  return `${Number(speed.toFixed(2))}x`;
}
