/** Windows of real apps on desktops, and in full screen in a space of their own. */
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { assignSpaces, isIn, ownerOf } from '../shell/src/shell/real-spaces.js';
import {
  addSpace,
  currentSpace,
  enterSpace,
  isDesktop,
  removeSpace,
  spaceIndex,
  spaces,
} from '../shell/src/shell/spaces.js';

const nearestDesktop = () => {
  for (let i = spaceIndex(currentSpace()); i >= 0; i--) if (!spaces[i].app) return spaces[i].id;
  return spaces.find((space) => !space.app).id;
};

/** The windows as they were last, and what the user sees after the next list. */
let list = [];
let more = {};
const tell = (...next) => {
  const before = list;
  list = next.map((win) => ({ key: win.app, ...win }));
  const goal = assignSpaces(list, before, {
    desktop: nearestDesktop,
    stays: (win) => win.key === ownerOf(list)?.key || win.key === 'dialog',
    ...more,
  });
  enterSpace(goal);
  return goal;
};
const win = (id, app, more) => ({ id, app, ...more });
const withMore = (now, work) => {
  more = now;
  const goal = work();
  more = {};
  return goal;
};
const seen = () => list.filter((one) => isIn(one)).map((one) => one.id);

beforeEach(() => {
  list = [];
  for (const { id } of spaces.slice(1)) removeSpace(id);
  enterSpace(spaces[0].id);
});

test('an app in full screen has a space of its own, next to its desktop', () => {
  tell(win(1, 'terminal', { active: true }), win(2, 'writer'));
  const desktop = currentSpace();
  assert.deepEqual(seen(), [1, 2]);

  const full = tell(win(1, 'terminal'), win(2, 'writer', { active: true, full: true }));
  assert.notEqual(full, desktop);
  assert.deepEqual(
    spaces.map((space) => space.app),
    [null, 'writer'],
  );
  assert.deepEqual(seen(), [2]);
  assert.equal(ownerOf(list).id, 2);

  assert.equal(tell(win(1, 'terminal'), win(2, 'writer', { active: true })), desktop);
  assert.equal(spaces.length, 1);
  assert.deepEqual(seen(), [1, 2]);
});

test('closing or minimizing it leads back to the desktop it came from', () => {
  const second = addSpace();
  enterSpace(second);
  tell(win(1, 'writer', { active: true }));
  tell(win(1, 'writer', { active: true, full: true }));
  assert.ok(!isDesktop(currentSpace()));
  assert.equal(tell(win(1, 'writer', { full: true, minimized: true })), second);
  assert.equal(spaces.length, 2);
  // From the dock it comes back the way it left.
  tell(win(1, 'writer', { full: true, active: true }));
  assert.equal(ownerOf(list).id, 1);
  assert.equal(tell(), second);
  assert.equal(spaces.length, 2);
});

test('a new window over an app in full screen opens on the desktop', () => {
  tell(win(1, 'writer', { active: true, full: true }));
  const full = currentSpace();
  const desktop = tell(win(1, 'writer', { full: true }), win(2, 'terminal', { active: true }));
  assert.ok(isDesktop(desktop));
  assert.deepEqual(seen(), [2]);
  assert.equal(list[0].space, full);
});

test('its own windows and dialogs stay with it', () => {
  tell(win(1, 'writer', { active: true, full: true }));
  const full = currentSpace();
  tell(win(1, 'writer', { full: true }), win(2, 'dialog', { active: true }));
  tell(win(1, 'writer', { full: true }), win(2, 'dialog'), win(3, 'writer', { active: true }));
  assert.equal(currentSpace(), full);
  assert.deepEqual(seen(), [1, 2, 3]);
  // They go to the desktop with it.
  tell(win(1, 'writer', { active: true }), win(2, 'dialog'), win(3, 'writer'));
  assert.ok(isDesktop(currentSpace()));
  assert.deepEqual(seen(), [1, 2, 3]);
});

test('an app that comes to the front takes the user along, old news does not', () => {
  const [desktop] = spaces;
  tell(win(1, 'terminal', { active: true }), win(2, 'writer'));
  const full = tell(win(1, 'terminal'), win(2, 'writer', { active: true, full: true }));
  // The user went back, and the compositor did not hear of it yet.
  enterSpace(desktop.id);
  assert.equal(
    tell(win(1, 'terminal'), win(2, 'writer', { active: true, full: true, title: 'x' })),
    desktop.id,
  );
  tell(win(1, 'terminal', { active: true }), win(2, 'writer', { full: true }));
  assert.equal(
    tell(win(1, 'terminal'), win(2, 'writer', { active: true, full: true })),
    full,
    'a link opened in it, for example',
  );
});

test('the window in front takes the user along to the full screen, also while the shell has the keys', () => {
  tell(win(1, 'terminal'), win(2, 'writer'));
  const desktop = currentSpace();
  const goFull = () => tell(win(1, 'terminal'), win(2, 'writer', { full: true }));
  const full = withMore({ front: 2 }, goFull);
  assert.notEqual(full, desktop);
  assert.deepEqual(seen(), [2]);
  // It stays there only when it is wanted: a press on the desktop leads back, and no news follows.
  enterSpace(desktop);
  assert.equal(withMore({ front: 2 }, goFull), desktop);
  // An app behind another one does not call for anybody.
  assert.equal(
    withMore({ front: 2 }, () =>
      tell(win(1, 'terminal', { full: true }), win(2, 'writer', { full: true })),
    ),
    desktop,
  );
});

test('when a window goes, nobody is taken to the space of the next one', () => {
  tell(win(1, 'writer', { active: true, full: true }));
  const full = currentSpace();
  const desktop = tell(win(1, 'writer', { full: true }), win(2, 'terminal', { active: true }));
  assert.notEqual(desktop, full);
  const minimized = win(2, 'terminal', { minimized: true });
  const next = win(1, 'writer', { full: true, active: true });
  assert.equal(
    withMore({ isLeft: true }, () => tell(next, minimized)),
    desktop,
  );
  tell(win(1, 'writer', { full: true }), minimized);
  assert.equal(tell(next, minimized), full, 'later it is asked for');
});

test('a window that comes back from the dock comes to the desktop on the screen', () => {
  tell(win(1, 'terminal', { active: true }));
  tell(win(1, 'terminal', { minimized: true }));
  const second = addSpace();
  enterSpace(second);
  assert.equal(tell(win(1, 'terminal', { active: true })), second);
  assert.deepEqual(seen(), [1]);
});

test('windows on another display are in every space and never get their own', () => {
  tell(win(1, 'player', { active: true, full: true, elsewhere: true }));
  assert.equal(spaces.length, 1);
  assert.deepEqual(seen(), [1]);
  enterSpace(addSpace());
  assert.deepEqual(seen(), [1]);
  // It is moved to this display.
  tell(win(1, 'player', { active: true, full: true }));
  assert.equal(ownerOf(list).id, 1);
  tell(win(1, 'player', { active: true, full: true, elsewhere: true }));
  assert.equal(ownerOf(list), undefined);
  assert.equal(spaces.length, 2);
});

test('nothing breaks when there is no room for another space', () => {
  while (addSpace()) enterSpace(currentSpace());
  const count = spaces.length;
  tell(win(1, 'writer', { active: true, full: true }));
  assert.equal(spaces.length, count);
  assert.deepEqual(seen(), [1]);
});
