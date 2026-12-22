// Where a chip's menu goes (src/web/ui/menu-place.ts). The menus themselves, in
// a phone's window, are in e2e/dev.spec.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MENU_EDGE, menuShift } from '../src/web/ui/menu-place.ts';

test('a menu that fits stays, one past either edge moves inside it, and one wider than the window shows its left edge', () => {
  assert.equal(menuShift(900, 234, 1280), 0);
  // The Camera menu on a 390 px phone, whose chip starts the row.
  assert.equal(-94 + menuShift(-94, 234, 390), MENU_EDGE);
  assert.equal(-1 + menuShift(-1, 110, 320), MENU_EDGE);
  assert.equal(300 + menuShift(300, 234, 390) + 234, 390 - MENU_EDGE);
  assert.equal(-94 + menuShift(-94, 400, 390), MENU_EDGE);
});
