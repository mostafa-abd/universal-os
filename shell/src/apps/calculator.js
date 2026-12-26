/** Calculator: the usual keys, a scientific one, one for programmers, and a converter. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import {
  FormulaError,
  grouped,
  newFormula,
  pressFormula,
  preview,
  solve,
  written,
} from '../core/formula.js';
import { prefs, setPref } from '../core/prefs.js';
import { addContextMenu, showContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { layerIsOpen } from '../shell/overlays.js';
import { getActive, openWindow, renderWindow, sizeWindow, windows } from '../shell/windows.js';
import { convertBody, convertTitle, initConvert } from './calculator-convert.js';
import {
  initProgram,
  pressProgram,
  programBody,
  programKey,
  programText,
} from './calculator-program.js';
import { toolGroup } from './ui.js';

/** Name, the size of its window, and the smallest size that works. */
const modes = {
  basic: ['Basic', [248, 420], [230, 380]],
  scientific: ['Scientific', [620, 400], [540, 340]],
  program: ['Programmer', [500, 520], [440, 480]],
  convert: ['Convert', [360, 520], [320, 420]],
};
const HISTORY_WIDTH = 220;
const MOST_HISTORY = 100;

const basicKeys = '⌫ C % ÷ 7 8 9 × 4 5 6 − 1 2 3 + ± 0 . ='.split(' ');
const scienceKeys = [
  '( ) mc m+ m− mr ⌫ C % ÷',
  '2nd ² ³ ^ e^ 10^ 7 8 9 ×',
  '1/x √ ∛ ʸ√ ln log 4 5 6 −',
  '! sin cos tan e E 1 2 3 +',
  'mod sinh cosh tanh π angle ± 0 . =',
].flatMap((row) => row.split(' '));
const turned = ['sin', 'cos', 'tan', 'sinh', 'cosh', 'tanh'];

/** What stands on a key, when it is not the key itself. */
const faces = {
  '²': 'x²',
  '³': 'x³',
  '^': 'x<sup>y</sup>',
  'e^': 'e<sup>x</sup>',
  '10^': '10<sup>x</sup>',
  '1/x': '¹⁄ₓ',
  '√': '²√x',
  '∛': '³√x',
  'ʸ√': '<sup>y</sup>√x',
  '!': 'x!',
  E: 'EE',
};
const names = {
  '⌫': 'Delete',
  C: 'Clear',
  '÷': 'Divide',
  '×': 'Multiply',
  '−': 'Subtract',
  '+': 'Add',
  '=': 'Equals',
  '±': 'Change sign',
  '²': 'Square',
  '³': 'Cube',
  '^': 'To the power of',
  'e^': 'e to the power of',
  '10^': '10 to the power of',
  '1/x': 'One divided by',
  '√': 'Square root',
  '∛': 'Cube root',
  'ʸ√': 'Root of any degree',
  '!': 'Factorial',
  E: 'Times ten to the power of',
  mod: 'Remainder of a division',
  mc: 'Clear the memory',
  'm+': 'Add to the memory',
  'm−': 'Subtract from the memory',
  mr: 'Use the memory',
  '2nd': 'More functions',
};

let state = newFormula();
let memory = 0;
let second = false;

const draw = () => windows.has('calculator') && renderWindow('calculator');
const mode = () => (Object.hasOwn(modes, prefs.calcMode) ? prefs.calcMode : 'basic');
const options = () => ({ degrees: !prefs.calcRadians });

/* ---------- Keys ---------- */

function key(name, extra = '') {
  const isTurned = second && turned.includes(name);
  const value = isTurned ? `${name}⁻¹` : name;
  const face =
    name === 'angle'
      ? prefs.calcRadians
        ? 'Rad'
        : 'Deg'
      : isTurned
        ? `${name}<sup>−1</sup>`
        : (faces[name] ?? esc(name));
  const kind = '÷×−+='.includes(name) ? 'operator' : '⌫C%'.includes(name) ? 'function' : extra;
  const label =
    name === 'angle'
      ? `Angles in ${prefs.calcRadians ? 'radians' : 'degrees'}. Press to change`
      : names[name];
  const pressed = name === '2nd' ? `aria-pressed="${second}"` : '';
  const disabled = ['mr', 'mc'].includes(name) && !memory ? 'disabled' : '';
  return `<button class="${kind}" ${on('calculator:key', value)} ${label ? `aria-label="${label}" title="${label}"` : ''} ${pressed} ${disabled}>${face}</button>`;
}

const keysOf = {
  basic: () => basicKeys.map((name) => key(name)).join(''),
  scientific: () => scienceKeys.map((name, at) => key(name, at % 10 < 6 ? 'science' : '')).join(''),
};

/** The longer the text, the smaller it is, until it can be moved sideways. */
function display() {
  const { text, above, done, problem } = state;
  const soon = preview(state, options());
  const small = problem || (done ? `${grouped(above)} =` : soon ? `= ${grouped(soon)}` : '');
  const shown = grouped(text) || '0';
  const room = mode() === 'basic' ? 9 : 22;
  const size = Math.max(0.45, Math.min(1, room / shown.length));
  return `<div class="calc-shown">${memory && mode() === 'scientific' ? '<i title="The memory contains a value">M</i>' : ''}<small class="${problem ? 'problem' : ''}" role="status">${esc(small)}</small><output style="--size: ${size.toFixed(3)}">${esc(shown)}</output></div>`;
}

const keep = (formula, result) =>
  setPref('calcHistory', [[formula, result], ...prefs.calcHistory].slice(0, MOST_HISTORY));

function remember(sign) {
  try {
    memory += sign * solve(state.text || '0', options());
  } catch (error) {
    if (!(error instanceof FormulaError)) throw error;
    state = { ...state, problem: error.message };
  }
}

function press(name) {
  if (mode() === 'program') {
    pressProgram(name);
    return draw();
  }
  if (name === '2nd') second = !second;
  else if (name === 'angle') setPref('calcRadians', !prefs.calcRadians);
  else if (name === 'mc') memory = 0;
  else if (name === 'm+') remember(1);
  else if (name === 'm−') remember(-1);
  else {
    const parts =
      name === 'mr'
        ? [written(memory)]
        : /^(e|10)\^$/.test(name)
          ? [name.slice(0, -1), '^']
          : [name];
    const wasDone = state.done;
    for (const part of parts) state = pressFormula(state, part, options());
    if (state.done && !wasDone && state.above !== state.text) keep(state.above, state.text);
  }
  draw();
  const output = $('.calculator output', windows.get('calculator')?.element);
  if (output) output.scrollLeft = output.scrollWidth;
}

const typed = {
  ...{
    '/': '÷',
    '*': '×',
    '-': '−',
    Enter: '=',
    Backspace: '⌫',
    Escape: 'C',
    Delete: 'C',
    ',': '.',
  },
  ...{ c: 'C', p: 'π', '²': '²', '³': '³' },
};
const direct = '0123456789.+=%()^!eE²³';
/** Numbers are written in more ways than one. */
const latin = (text) =>
  text.replace(/[٠-٩]/g, (digit) => digit.charCodeAt(0) - 0x660).replace('٫', '.');

/* ---------- Copy and paste ---------- */

const isFree = () =>
  getActive() === 'calculator' &&
  !layerIsOpen() &&
  !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);

/** A minus that other programs understand. */
const plain = (text) => text.replaceAll('−', '-');
const result = () => (mode() === 'program' ? programText() : plain(state.text || '0'));

function paste(text) {
  const number = plain(latin(text.trim())).replace(/[\s,]/g, '');
  if (mode() === 'program') {
    pressProgram('AC');
    for (const digit of number
      .replace(/^0[xob]/i, '')
      .toUpperCase()
      .slice(0, 64))
      pressProgram(digit);
  } else if (/^[-\d.+*/()eE%^]{1,200}$/.test(number)) {
    state = newFormula(state.done ? '' : state.text);
    state = newFormula(
      state.text + number.replaceAll('-', '−').replaceAll('*', '×').replaceAll('/', '÷'),
    );
  } else return notify('calculator', 'This is not a number', 'Nothing was pasted');
  draw();
}

/* ---------- History ---------- */

const historyColumn = () =>
  `<aside class="calc-history" data-scroll="history"><h3>History${prefs.calcHistory.length ? `<button ${on('calculator:clear')}>Clear</button>` : ''}</h3>${
    prefs.calcHistory
      .map(
        ([formula, answer], at) =>
          `<button data-history="${at}" ${on('calculator:take', at)} title="Use this result"><small>${esc(grouped(formula))}</small><b>${esc(grouped(answer))}</b></button>`,
      )
      .join('') || '<p>Your results are kept here.</p>'
  }</aside>`;

const hasHistory = () => prefs.calcHistoryShown && ['basic', 'scientific'].includes(mode());

function fit() {
  const [, [width, height], [leastWidth, leastHeight]] = modes[mode()];
  const more = hasHistory() ? HISTORY_WIDTH : 0;
  sizeWindow('calculator', [width + more, height], [leastWidth + more, leastHeight]);
}

/* ---------- Window ---------- */

const modeItems = () =>
  Object.entries(modes)
    .map(([id, [name]], at) =>
      item(name, 'calculator:mode', id, { keys: `⌘${at + 1}`, checked: id === mode() }),
    )
    .join('');

const menus = () => ({
  edits: mode() === 'convert' ? [] : ['copy', 'paste'],
  Edit:
    item('Copy Result', 'calculator:copy', '', { disabled: mode() === 'convert' }) +
    item('Paste Number', 'calculator:paste', '', { disabled: mode() === 'convert' }),
  View:
    modeItems() +
    line +
    item(prefs.calcHistoryShown ? 'Hide History' : 'Show History', 'calculator:history', '', {
      disabled: !['basic', 'scientific'].includes(mode()),
    }) +
    item('Clear History', 'calculator:clear', '', { disabled: !prefs.calcHistory.length }) +
    line +
    item('Angles in Degrees', 'calculator:degrees', '', { checked: !prefs.calcRadians }) +
    item('Angles in Radians', 'calculator:radians', '', { checked: prefs.calcRadians }),
});

const bodies = {
  basic: () => `${display()}<div class="keys">${keysOf.basic()}</div>`,
  scientific: () => `${display()}<div class="keys wide">${keysOf.scientific()}</div>`,
  program: programBody,
  convert: convertBody,
};

export const calculator = {
  menus,
  render: () => ({
    className: `calculator is-${mode()}`,
    title: 'Calculator',
    heading: mode() === 'convert' ? convertTitle() : '',
    tools: toolGroup([
      ...(['basic', 'scientific'].includes(mode())
        ? [
            {
              ...{ action: 'calculator:history', label: 'History', icon: 'clock' },
              pressed: prefs.calcHistoryShown,
            },
          ]
        : []),
      { action: 'calculator:modes', label: 'Type of calculator', icon: 'calculator' },
    ]),
    body: `<div class="calc-main">${bodies[mode()]()}</div>${hasHistory() ? historyColumn() : ''}`,
    ready() {
      if (!windows.get('calculator').least) fit();
    },
  }),
  init() {
    registerActions({
      'calculator:key': press,
      'calculator:mode'(id) {
        if (!Object.hasOwn(modes, id) || id === mode()) return;
        setPref('calcMode', id);
        draw();
        fit();
      },
      'calculator:modes'() {
        const button = $('[data-action="calculator:modes"]', windows.get('calculator')?.element);
        if (!button) return;
        const box = button.getBoundingClientRect();
        showContextMenu(box.left, box.bottom + 6, modeItems());
      },
      'calculator:history'() {
        setPref('calcHistoryShown', !prefs.calcHistoryShown);
        draw();
        fit();
      },
      'calculator:clear'() {
        const old = prefs.calcHistory;
        setPref('calcHistory', []);
        draw();
        notify('calculator', 'The history is empty', `${old.length} results were removed.`, {
          actions: [['undo', 'Undo']],
          act(name) {
            if (name !== 'undo') return openWindow('calculator');
            setPref('calcHistory', [...prefs.calcHistory, ...old].slice(0, MOST_HISTORY));
            draw();
          },
        });
      },
      'calculator:take'(at) {
        const entry = prefs.calcHistory[at];
        if (!entry) return;
        state = pressFormula(state, entry[1], options());
        draw();
      },
      'calculator:again'(at) {
        const entry = prefs.calcHistory[at];
        if (entry) state = newFormula(entry[0]);
        draw();
      },
      'calculator:forget'(at) {
        setPref('calcHistory', prefs.calcHistory.toSpliced(Number(at), 1));
        draw();
      },
      'calculator:degrees'() {
        setPref('calcRadians', false);
        draw();
      },
      'calculator:radians'() {
        setPref('calcRadians', true);
        draw();
      },
      'calculator:copy': (at) =>
        navigator.clipboard
          .writeText(at === '' ? result() : plain(prefs.calcHistory[at]?.[1] ?? ''))
          .catch(({ message }) => notify('calculator', 'It was not copied', message)),
      'calculator:paste': () =>
        navigator.clipboard
          .readText()
          .then(paste)
          .catch(({ message }) => notify('calculator', 'It was not pasted', message)),
    });
    initConvert(draw);
    initProgram();
    addContextMenu('.calculator [data-history]', ({ dataset: { history } }) =>
      [
        item('Use This Result', 'calculator:take', history),
        item('Change This Formula', 'calculator:again', history),
        item('Copy', 'calculator:copy', history),
        line,
        item('Delete', 'calculator:forget', history),
      ].join(''),
    );
    addContextMenu(
      '.calculator .calc-shown',
      () => item('Copy', 'calculator:copy') + item('Paste', 'calculator:paste'),
    );
    document.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.altKey || event.metaKey || mode() === 'convert' || !isFree())
        return;
      const pressed = latin(event.key);
      const name =
        mode() === 'program'
          ? programKey(pressed)
          : direct.includes(pressed)
            ? pressed
            : typed[pressed];
      if (!name) return;
      event.preventDefault();
      // The ring of the keyboard would stay around the key that was clicked last.
      if (document.activeElement?.closest('.calculator .keys')) document.activeElement.blur();
      runAction('calculator:key', name);
    });
    // Copy and paste work without a field, too: from the menu and with the usual keys.
    document.addEventListener('edit', (event) => {
      if (!isFree() || mode() === 'convert' || !['copy', 'paste'].includes(event.detail)) return;
      if (event.detail === 'copy' && !getSelection().isCollapsed) return;
      event.preventDefault();
      runAction(`calculator:${event.detail}`, '');
    });
    document.addEventListener('copy', (event) => {
      if (!isFree() || mode() === 'convert' || !getSelection().isCollapsed) return;
      event.preventDefault();
      event.clipboardData.setData('text/plain', result());
    });
    document.addEventListener('paste', (event) => {
      if (!isFree() || mode() === 'convert') return;
      event.preventDefault();
      paste(event.clipboardData.getData('text/plain'));
    });
  },
};
