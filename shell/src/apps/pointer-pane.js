/** Mouse & Touchpad. The compositor does what is chosen here, for all apps. */
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { limited } from '../core/limited.js';
import { call, system } from '../core/system.js';
import { follow } from '../shell/follow.js';
import { notify } from '../shell/notifications.js';
import { renderWindow } from '../shell/windows.js';
import { mouseButtonsPart } from './mouse-buttons.js';
import { group, heading, intro, menuRow, row, slider, toggle } from './settings-rows.js';

/** The prototype shows everything. */
let connected = { touchpad: !system, screen: !system, standard: 'right' };

const deviceRows = (device) => [
  slider(`${device}Speed`, 'Pointer speed', 'Slow', 'Fast', -100),
  slider(`${device}Scroll`, 'Scroll speed', 'Slow', 'Fast', 25, 300),
  toggle(`${device}Natural`, 'Natural scrolling', 'The page follows your fingers'),
];

const touchpadWays = [
  ['fingers', 'Press with two fingers'],
  ['right', 'Press in the right corner'],
  ['left', 'Press in the left corner'],
];

/** What opens the menu of a thing. Each kind of device has its own way. */
const menuPart = () =>
  heading('Right Click') +
  group(
    menuRow(
      'data-hand',
      'With a mouse',
      [
        ['right', 'Right button'],
        ['left', 'Left button'],
      ],
      prefs.leftHanded ? 'left' : 'right',
      prefs.leftHanded ? 'The right button is used for clicks, for left-handed use' : '',
    ),
    ...(connected.touchpad
      ? [
          menuRow(
            'data-touchpad-menu',
            'With the touchpad',
            touchpadWays,
            prefs.touchpadMenu || connected.standard,
            'The corners are for touchpads without buttons of their own. A tap with two fingers also works, if “Tap to click” is on',
          ),
        ]
      : []),
    ...(connected.screen
      ? [
          toggle(
            'touchMenu',
            'Hold a finger on the touch screen',
            'In the apps of the desktop. Other apps use their own setting',
          ),
        ]
      : []),
    toggle(
      'controlMenu',
      'Hold ⌃ and click',
      'In every app. ⌃ and a click then no longer chooses several files or opens a link in a new tab',
    ),
  );

const wayPart = () =>
  heading('Back and Forward') +
  group(
    ...(connected.touchpad
      ? [
          toggle(
            'swipeBack',
            'Two fingers sideways in the apps of the desktop',
            'In Files, System Settings, the Store and wherever there is a Back button',
          ),
          toggle(
            'swipeBackWeb',
            'Two fingers sideways on web pages',
            'In Brave and in web apps. It applies when Brave is opened again',
          ),
        ]
      : []),
    row(
      'With a mouse',
      '',
      'The buttons on the side go back and forward, unless they are assigned below',
    ),
  );

export function pointerPane() {
  return (
    intro('pointer', 'How the pointer moves, scrolls and clicks in every app.') +
    menuPart() +
    wayPart() +
    heading('Mouse') +
    group(...deviceRows('mouse')) +
    mouseButtonsPart() +
    (connected.touchpad
      ? heading('Touchpad') +
        group(
          ...deviceRows('touchpad'),
          toggle('touchpadTap', 'Tap to click', 'Tap with two fingers for a right click'),
        )
      : '')
  );
}

const device = (name) => ({
  speed: Math.round(prefs[`${name}Speed`]),
  scroll: Math.round(prefs[`${name}Scroll`]),
  natural: Boolean(prefs[`${name}Natural`]),
});

/** Waits a little, because the compositor reads all its settings again each time. */
const send = limited(
  () =>
    call('pointer.set', {
      leftHanded: Boolean(prefs.leftHanded),
      tap: Boolean(prefs.touchpadTap),
      menu: prefs.touchpadMenu,
      mouse: device('mouse'),
      touchpad: device('touchpad'),
    }).catch(({ message }) => notify('settings', 'The mouse was not changed', message)),
  400,
);

export async function openPointerPane() {
  connected = await call('pointer.list').catch(() => connected);
  renderWindow('settings');
}

/** The menus at the top. They also keep what is chosen where no compositor hears it. */
export const initPointerMenus = () =>
  document.addEventListener('change', ({ target }) => {
    if (target.dataset.hand != null) setPref('leftHanded', target.value === 'left');
    if (target.dataset.touchpadMenu != null) setPref('touchpadMenu', target.value);
  });

const sendWeb = () => call('web.swipe', Boolean(prefs.swipeBackWeb)).catch(() => {});

export function initPointerPane() {
  const changeWeb = follow(['swipeBackWeb'], 'The setting was not changed', 'web.swipe');
  onPrefChange((key) => {
    if (key === 'leftHanded' || /^(mouse|touchpad)[A-Z]/.test(key)) send();
    if (system) changeWeb(key);
  });
  send();
  if (system) sendWeb();
}
