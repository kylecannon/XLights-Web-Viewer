// Where a chip's menu goes across the window: its right edge at its chip's
// (app.css .menu), which on a phone, where the chip may stand at the left of
// its row, would put most of the menu off the screen.

export const MENU_EDGE = 12; // the menu stays this far inside the window

// How far to move a box `width` wide, now at `left`, so that it lies inside a
// window: 0 when it does. One wider than the window starts at the window's left
// edge, where its items' names start.
export function menuShift(left: number, width: number, windowWidth: number): number {
  const most = windowWidth - MENU_EDGE - width;
  return Math.max(MENU_EDGE, Math.min(left, most)) - left;
}
