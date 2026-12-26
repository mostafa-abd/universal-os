/** Keyboard › Keys: the style of the keys beside the space bar, and what single keys do. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { actionName } from '../data/input-actions.js';
import { canChange, keyboardRows, nameOfKey, printOf } from '../data/keys.js';
import { appName } from '../data/apps.js';
import {
  answerTrial,
  chosenKeys,
  inputFacts,
  loadInput,
  onTrial,
  tryKeys,
} from '../shell/input.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, openLayer } from '../shell/overlays.js';
import { renderWindow } from '../shell/windows.js';
import { keysButton, record, recorderNote, recordingOf } from './keys-recorder.js';
import { actionMenu, appMenu, kindOf, problemWithKeys } from './mouse-buttons.js';
import { button, group, heading, intro, row } from './settings-rows.js';

const draw = () => renderWindow('settings');
/** The compositor has this many signs that no real key gives. */
const MOST_ACTIONS = 11;

/** The key that the row below the keyboard is about. */
let selected = 'CapsLock';
/** 'press' or 'key' while the choice still needs keys. */
let waiting = '';

/* ---------- Style ---------- */

const isMac = () => chosenKeys().keyStyle !== 'windows';
/** What stands on the keys beside the space bar, from the left. */
const printed = () => (inputFacts().apple ? ['⌃', '⌥', '⌘'] : ['Ctrl', 'Win', 'Alt']);

/** What ⌃, ⌥ and ⌘ are on this keyboard. */
export function legend() {
  const [first, second, third] = printed();
  const names = inputFacts().apple
    ? { [first]: 'Control', [second]: 'Option', [third]: 'Command' }
    : { [first]: 'Ctrl', [second]: 'the Windows key', [third]: 'Alt' };
  const [control, middle, beside] = [first, second, third].map((key) => names[key]);
  const own = 'In the apps of Universal OS, Alt also works as ⌘';
  const rows = isMac()
    ? [
        ['⌘ Command', beside, 'Every app receives it as Ctrl, so ⌘C copies everywhere'],
        ['⌥ Option', middle],
        ['⌃ Control', control],
      ]
    : [
        ['⌘ Command', inputFacts().apple ? beside : middle, inputFacts().apple ? '' : own],
        ['⌥ Option', inputFacts().apple ? middle : beside],
        ['⌃ Control', control],
      ];
  return group(
    ...rows.map(([name, key, detail]) =>
      row(name, `<span class="value">${key[0].toUpperCase()}${key.slice(1)}</span>`, detail),
    ),
  );
}

const styleArt = (hot) =>
  `<span class="key-art">${[...printed(), 'Space'].map((key, i) => `<kbd class="${i === hot ? 'hot' : ''} ${key === 'Space' ? 'wide' : ''}">${key === 'Space' ? '' : key}</kbd>`).join('')}</span>`;

const styleCard = (id, name, detail, hot, isOn) =>
  `<button ${on('keys:style', id)} aria-pressed="${isOn}">${styleArt(hot)}<span>${name}<small>${detail}</small></span></button>`;

const stylePart = () =>
  `<div class="picture-choice key-styles">${styleCard('windows', 'Windows style', 'Ctrl C copies', 0, !isMac())}${styleCard('mac', 'Mac style', `${printed()[2]} C copies, beside the space bar`, 2, isMac())}</div>` +
  legend() +
  (isMac()
    ? '<p class="setting-note">In Terminal, ⌘C stops a program as Ctrl C does. Use ⇧⌘C and ⇧⌘V to copy and paste there.</p>'
    : '');

/* ---------- Single keys ---------- */

const remap = () => chosenKeys().keyRemap;

/** What a key does now, in a few words. */
export function meaningOf(to) {
  if (to === 'off') return 'Nothing';
  if (to === 'switch') return 'Next input source';
  if (!to.startsWith('do:')) return nameOfKey(to);
  const act = to.slice(3);
  const kind = kindOf(act);
  if (kind === 'app') return `Opens ${appName(act.slice(4))}`;
  return kind === 'press' ? `Presses ${act.slice(6)}` : (actionName(act) ?? act);
}

const key = ({ code, width }) =>
  code
    ? `<button ${on('keys:select', code)} style="--width:${width}" aria-pressed="${code === selected}" ${remap()[code] ? 'data-changed' : ''} aria-label="${esc(nameOfKey(code) || code)}" title="${esc(remap()[code] ? `${nameOfKey(code)}: ${meaningOf(remap()[code])}` : nameOfKey(code))}">${esc(printOf(code))}</button>`
    : `<i style="--width:${width}"></i>`;

const board = () =>
  `<div class="keyboard" role="group" aria-label="Keyboard">${keyboardRows.map((keys) => `<div>${keys.map(key).join('')}</div>`).join('')}</div>`;

/** The keys that people move most. Any other one is chosen by pressing it. */
const targets = [
  'Escape',
  'Backspace',
  'Delete',
  'Tab',
  'CapsLock',
  'ControlLeft',
  'AltLeft',
  'MetaLeft',
  'ShiftLeft',
  'ContextMenu',
  'PrintScreen',
];

function selectedRow() {
  const to = remap()[selected] ?? '';
  const act = to.startsWith('do:') ? to.slice(3) : '';
  const isKey = to && !act && to !== 'off' && to !== 'switch';
  const kind = waiting || (act ? kindOf(act) : to === 'switch' ? 'input-next' : to);
  const keys = [...targets, ...(isKey && !targets.includes(to) ? [to] : [])]
    .filter((code) => code !== selected)
    .map((code) => [code, nameOfKey(code)]);
  const first = [
    ['', 'Standard'],
    ['off', 'Nothing'],
  ];
  const more =
    kind === 'app'
      ? appMenu('data-key-app', act.slice(4))
      : kind === 'press'
        ? keysButton('key', 'keys:press', '', act.slice(6), 'Choose Keys')
        : kind === 'key'
          ? `<button class="keys-button" ${on('keys:press')} aria-pressed="${Boolean(recordingOf('key'))}">Press the key</button>`
          : '';
  return row(
    esc(nameOfKey(selected)),
    `<span class="shortcut-keys">${more}${actionMenu('data-key-meaning', nameOfKey(selected), first, kind, [...keys, ['key', 'Press a key…']])}</span>`,
    recorderNote('key', false),
  );
}

function changedPart() {
  const list = Object.entries(remap());
  if (!list.length) return '';
  return (
    heading('Changed keys') +
    group(
      ...list.map(([code, to]) =>
        row(
          esc(nameOfKey(code)),
          `<span class="shortcut-keys"><span class="value">${esc(meaningOf(to))}</span><button class="round-button" ${on('keys:reset', code)} title="Restore" aria-label="Restore ${esc(nameOfKey(code))}">${symbol('undo', 2)}</button></span>`,
        ),
      ),
      row('Restore Defaults', button('keys:reset-all', '', 'Restore All')),
    )
  );
}

export const keysPane = () =>
  intro('keys', 'Choose what the keys do, in every app and on the locked screen.') +
  (system
    ? ''
    : '<p class="setting-note">Keys can be changed on Universal OS, not in a browser.</p>') +
  heading('Style') +
  stylePart() +
  heading('Single keys') +
  board() +
  group(
    selectedRow(),
    row(
      recordingOf('pick') ? 'Press the key that you want to change…' : 'Or press the key',
      button('keys:pick', '', recordingOf('pick') ? 'Cancel' : 'Choose by Pressing'),
    ),
  ) +
  changedPart() +
  '<p class="setting-note">The password of an encrypted disk is requested before the system starts. There, every key works as printed on it.</p>';

/* ---------- Changes ---------- */

function change(code, to) {
  waiting = '';
  const next = { ...remap(), [code]: to };
  if (!to || to === code) delete next[code];
  const actions = Object.values(next).filter((one) => one.startsWith('do:')).length;
  if (actions > MOST_ACTIONS) {
    draw();
    return notify('settings', 'Keys', `Up to ${MOST_ACTIONS} keys can be assigned to another key.`);
  }
  tryKeys({ keyRemap: next });
  draw();
}

function listen() {
  const code = selected;
  if (waiting === 'key')
    return record(
      'key',
      (pressed) => {
        if (!canChange(pressed)) return 'This key cannot be used here.';
        change(code, pressed);
      },
      'code',
    );
  record('key', (keys) => {
    if (!keys || problemWithKeys(keys)) return problemWithKeys(keys);
    change(code, `do:press:${keys}`);
  });
}

function choose(kind) {
  waiting = '';
  if (kind === 'press' || kind === 'key') {
    waiting = kind;
    draw();
    return listen();
  }
  if (kind === 'app') return change(selected, 'do:app:files');
  if (kind === 'input-next') return change(selected, 'switch');
  change(selected, actionName(kind) ? `do:${kind}` : kind);
}

/* ---------- Trying them out ---------- */

let clock;
function askToKeep(left) {
  clearInterval(clock);
  if (left == null) {
    closeDialog($('#keep-keys'));
    return draw();
  }
  const end = performance.now() + left * 1000;
  openLayer(
    `<div class="dialog glass thick" id="keep-keys" role="alertdialog" aria-label="Keep these keys?"><h2>Keep these keys?</h2><p></p><label class="keys-try"><input aria-label="Try the keys here" placeholder="Try them here" autocomplete="off" spellcheck="false"></label><div><button ${on('keys:back')}>Go Back</button><button class="primary" ${on('keys:keep')}>Keep</button></div></div>`,
    { dim: true },
  );
  $('#keep-keys input').focus();
  const count = () => {
    const text = $('#keep-keys p');
    const seconds = Math.max(0, Math.round((end - performance.now()) / 1000));
    if (!text) return clearInterval(clock);
    text.textContent = `The previous keys return in ${seconds} seconds.`;
  };
  clock = setInterval(count, 1000);
  count();
  draw();
}

export const openKeysPane = () => loadInput().then(draw);

export function initKeysPane() {
  onTrial(askToKeep);
  registerActions({
    'keys:style': (id) => {
      const style = id === 'mac' && inputFacts().apple ? 'apple' : id;
      if (style !== chosenKeys().keyStyle) tryKeys({ keyStyle: style });
    },
    'keys:select': (code) => {
      selected = code;
      waiting = '';
      draw();
    },
    'keys:pick': () =>
      record(
        'pick',
        (code) => {
          if (!canChange(code)) return 'This key cannot be changed.';
          selected = code;
          waiting = '';
        },
        'code',
      ),
    'keys:press': () => {
      waiting ||= 'press';
      listen();
    },
    'keys:reset': (code) => change(code, ''),
    'keys:reset-all': () => tryKeys({ keyRemap: {} }),
    'keys:keep': () => answerTrial(true),
    'keys:back': () => answerTrial(false),
  });
  document.addEventListener('change', ({ target }) => {
    if ('keyMeaning' in target.dataset) choose(target.value);
    if ('keyApp' in target.dataset) change(selected, `do:app:${target.value}`);
  });
}
