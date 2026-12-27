/**
 * What a button of the mouse or a single key can do. The bridge does the ones in `presses` and
 * the sound by itself, the rest is a shortcut of the shell, see data/shortcuts.js.
 */
export const actionGroups = [
  {
    name: 'Edit',
    list: [
      ['copy', 'Copy'],
      ['paste', 'Paste'],
      ['cut', 'Cut'],
      ['undo', 'Undo'],
      ['redo', 'Redo'],
      ['select-all', 'Select all'],
    ],
  },
  {
    name: 'Go',
    list: [
      ['back', 'Back'],
      ['forward', 'Forward'],
      ['close', 'Close the window'],
      ['minimize', 'Minimize the window'],
      ['next-app', 'Next app'],
    ],
  },
  {
    name: 'Desktop',
    list: [
      ['mission-control', 'Mission Control'],
      ['show-desktop', 'Show the desktop'],
      ['space-left', 'Desktop to the left'],
      ['space-right', 'Desktop to the right'],
      ['launcher', 'Apps'],
      ['search', 'Search'],
      ['notifications', 'Notification Center'],
      ['lock', 'Lock the screen'],
      ['input-next', 'Next input source'],
    ],
  },
  {
    name: 'Screen and Sound',
    list: [
      ['picture', 'Screenshot'],
      ['picture-area', 'Screenshot of a part'],
      ['play', 'Play or pause'],
      ['next-track', 'Next track'],
      ['last-track', 'Previous track'],
      ['louder', 'Louder'],
      ['quieter', 'Quieter'],
      ['mute', 'Mute'],
    ],
  },
];
const names = new Map(actionGroups.flatMap(({ list }) => list));
export const actionName = (id) => names.get(id);

/** The extra buttons of a mouse, as the compositor names them. Left and right stay as they are. */
export const mouseButtons = {
  middle: 'Middle button',
  side: 'Side button, back',
  extra: 'Side button, forward',
  back: 'Back button',
  forward: 'Forward button',
  'tilt-left': 'Wheel, left',
  'tilt-right': 'Wheel, right',
};

/**
 * A mouse can have many more buttons. Those have a number, see system/src/mouse.rs: "button-9".
 * Returns nothing for a name that no button has.
 */
export function mouseButtonName(id) {
  const [, number] = id.match(/^button-([1-9]\d?)$/) ?? [];
  return Object.hasOwn(mouseButtons, id)
    ? mouseButtons[id]
    : number >= 8 && number <= 64
      ? `Button ${number}`
      : undefined;
}

/** The ones with a name first, in the order above, then the others by their number. */
export function inOrder(ids) {
  const named = Object.keys(mouseButtons);
  const place = (id) => (named.includes(id) ? named.indexOf(id) : 100 + Number(id.slice(7)));
  return [...new Set(ids)].filter(mouseButtonName).sort((a, b) => place(a) - place(b));
}
