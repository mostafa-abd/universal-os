/**
 * Says what has the focus or lies under the pointer, for people who do not see it well. It knows
 * the desktop and the apps of the shell.
 */
import { $, isSecret } from '../core/dom.js';
import { onPrefChange, prefs } from '../core/prefs.js';
import { prepareSpeech, speak, stopSpeaking } from './speech.js';

const LONGEST = 300;
/** The pointer has to rest this long before something is read. */
const REST = 450;
const THINGS =
  'button, a, input, select, textarea, [role], [tabindex], [contenteditable], h1, h2, h3, h4, p, label, img';

const ROLES = {
  button: 'button',
  switch: 'switch',
  checkbox: 'checkbox',
  slider: 'slider',
  menuitem: 'menu item',
  tab: 'tab',
  dialog: 'dialog',
  alertdialog: 'question',
  textbox: 'text field',
  combobox: 'menu',
  link: 'link',
  img: 'picture',
  heading: 'heading',
};
const TAGS = {
  BUTTON: 'button',
  A: 'link',
  SELECT: 'combobox',
  TEXTAREA: 'textbox',
  IMG: 'img',
  H1: 'heading',
  H2: 'heading',
  H3: 'heading',
};
const INPUTS = { range: 'slider', checkbox: 'checkbox', radio: 'checkbox', button: 'button' };

const clean = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

function roleOf(element) {
  const own = element.getAttribute('role');
  if (own) return own;
  return element.tagName === 'INPUT'
    ? (INPUTS[element.type] ?? 'textbox')
    : (TAGS[element.tagName] ?? '');
}

function nameOf(element) {
  const by = element.getAttribute('aria-labelledby');
  const names = [
    element.getAttribute('aria-label'),
    by && document.getElementById(by)?.textContent,
    element.labels?.[0]?.textContent,
    element.getAttribute('alt'),
    element.getAttribute('title'),
    ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) ? '' : element.innerText,
    element.getAttribute('placeholder'),
  ];
  return clean(names.find((name) => clean(name)));
}

function stateOf(element, role) {
  const is = (name) => element.getAttribute(`aria-${name}`);
  if (role === 'switch' || role === 'checkbox')
    return (is('checked') ?? String(Boolean(element.checked))) === 'true' ? 'on' : 'off';
  if (role === 'slider') return `${element.value ?? is('valuenow')}`;
  if (role === 'combobox') return clean(element.selectedOptions?.[0]?.textContent);
  // Nobody near should hear a password.
  if (role === 'textbox') return isSecret(element) ? 'password' : clean(element.value);
  return [
    is('pressed') === 'true' && 'chosen',
    is('current') && 'chosen',
    is('expanded') === 'true' && 'open',
    is('selected') === 'true' && 'chosen',
  ]
    .filter(Boolean)
    .join(', ');
}

/** Such as "Reduce motion, switch, off". */
export function describe(element) {
  const role = roleOf(element);
  const parts = [
    nameOf(element),
    ROLES[role],
    stateOf(element, role),
    (element.disabled || element.getAttribute('aria-disabled') === 'true') && 'not available',
  ];
  return parts.filter(Boolean).join(', ').slice(0, LONGEST);
}

let last = '';
function read(element, isForced = false) {
  const words = element ? describe(element) : '';
  if (!words || (words === last && !isForced)) return;
  last = words;
  speak(words);
}

let rest;
const onFocus = ({ target }) => target.matches && read(target, true);
function onPointer({ target }) {
  clearTimeout(rest);
  rest = setTimeout(() => read(target.closest?.(THINGS)), REST);
}
/** What changes by a key or a click is said again. */
const onChange = ({ target }) => {
  if (!isSecret(target)) read(target);
};
function onClick({ target }) {
  const thing = target.closest?.('[role=switch], [aria-pressed], [role=tab]');
  const { value, action } = thing?.dataset ?? {};
  // It is drawn again after the click.
  if (action)
    setTimeout(() => {
      const same = `[data-action="${CSS.escape(action)}"][data-value="${CSS.escape(value ?? '')}"]`;
      read(document.activeElement?.matches(same) ? document.activeElement : $(same));
    }, 60);
}
function onKey({ key }) {
  if (key === 'Control') stopSpeaking();
}

const EVENTS = [
  ['focusin', onFocus],
  ['pointerover', onPointer],
  ['change', onChange],
  ['click', onClick],
  ['keydown', onKey],
];
let isOn = false;

/** Listens only while it is on. */
async function follow() {
  if (prefs.reader === isOn) return;
  isOn = prefs.reader;
  for (const [event, listener] of EVENTS)
    if (isOn) document.addEventListener(event, listener, true);
    else document.removeEventListener(event, listener, true);
  if (!isOn) return stopSpeaking();
  if (await prepareSpeech()) speak('Reading is on. Press Control to stop a sentence.');
}

/** Messages are read when they come. */
export function readNotice({ appName, title, text }) {
  if (prefs.reader) speak([appName, title, text].filter(Boolean).join('. '));
}

export function initReader() {
  onPrefChange((key) => {
    if (key === 'reader') follow();
  });
  if (prefs.reader) follow();
}
