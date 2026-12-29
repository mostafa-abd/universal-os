/** Automations: saved actions of several steps, their editor, and the places to start them from. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { onPrefChange, prefs, setPref } from '../core/prefs.js';
import { firstDay } from '../core/region.js';
import { symbol } from '../art/icons.js';
import { iconFor } from '../data/apps.js';
import { placeIdOf } from '../data/automation-apps.js';
import {
  change,
  colors,
  energyNames,
  isOurName,
  kinds,
  layoutNames,
  LONGEST,
  looks,
  make,
  movedStep,
  needsFiles,
  newStep,
  packNames,
  problemOf,
  renamed,
  sizes,
  starters,
  startsAlone,
  themeNames,
  withValue,
} from '../data/automations.js';
import { byName } from '../data/tracks.js';
import { findItem, pathOf } from '../data/folders.js';
import { dayNames } from '../data/startup.js';
import { modesOf } from '../data/focus-modes.js';
import { addContextMenu, showContextMenu } from '../shell/context-menu.js';
import { chosenTiles, saveTiles } from '../shell/control-tiles.js';
import { renderDesktopIcons } from '../shell/desktop.js';
import { renderDock } from '../shell/dock.js';
import { item, line, submenu } from '../shell/menu.js';
import { openWindow, renderWindow } from '../shell/windows.js';
import { has, initAutomationRuns, onRuns, stepNow } from './automation-run.js';
import { askUser } from './editor-dialogs.js';
import { chooseAnything } from './file-dialog.js';
import { keysButton, recorderNote } from './keys-recorder.js';
import { button, group, heading, menuRow, row, switchRow } from './settings-rows.js';
import { appChoices, keysOfOwn, recordOwn } from './shortcuts-pane.js';
import { navGroup, sidebarNav, toolGroup } from './ui.js';

const APP = 'automations';
/** The number of the open one, or null while all are shown. */
let open = null;

const draw = () => renderWindow(APP);
const one = () => prefs.automations.find(({ id }) => id === open) ?? null;
const all = () => prefs.automations.toSorted((a, b) => byName(a.name, b.name));
const save = (list) => setPref('automations', list);
const edit = (how) => save(change(prefs.automations, open, how));

/** Our own names speak the language of the desktop, and those of a person stay as they are. */
const nameTag = (tag, { name }, more = '') =>
  isOurName(name)
    ? `<${tag} ${more}>${name}</${tag}>`
    : `<${tag} dir="auto" ${more}>${esc(name)}</${tag}>`;
const plainName = ({ name }) => (isOurName(name) ? t(name) : name);

/* ---------- One step ---------- */

const choice = (at, field, label, options, now) =>
  `<label class="select"><select data-step="${at}" data-field="${field}" aria-label="${label}">${options
    .map(
      ([id, name]) =>
        `<option value="${esc(String(id))}" ${String(id) === String(now) ? 'selected' : ''}>${name}</option>`,
    )
    .join('')}</select>${symbol('select', 2.2)}</label>`;
const text = (at, field, label, now, more = '') =>
  `<input data-step="${at}" data-field="${field}" value="${esc(String(now ?? ''))}" placeholder="${label}" aria-label="${label}" dir="auto" autocomplete="off" maxlength="2000" ${more}>`;
const number = (at, field, label, now, least, most) =>
  `<input type="number" data-step="${at}" data-field="${field}" value="${now}" min="${least}" max="${most}" aria-label="${label}">`;
const range = (at, label, now) =>
  `<span class="step-range"><input type="range" min="0" max="100" data-step="${at}" data-field="value" value="${now}" style="--value:${now}%" aria-label="${label}"><output>${now}%</output></span>`;

const onOff = [
  ['true', 'Turn on'],
  ['false', 'Turn off'],
];
const lengths = [
  [0, 'Until I turn it off'],
  [30, 'For 30 minutes'],
  [60, 'For 1 hour'],
  [120, 'For 2 hours'],
];
const names = (map) => Object.entries(map);
const known = (options, now, label) =>
  options.some(([id]) => String(id) === String(now)) ? options : [[now ?? '', label], ...options];

const controls = {
  app: (at, { target }) =>
    choice(
      at,
      'target',
      'App',
      known(
        appChoices().map(([id, name]) => [id, name]),
        target,
        'An app that is no longer installed',
      ),
      target,
    ),
  file: (at, { target }) =>
    `<button class="text-button step-file" ${on('automations:file', at)}><span dir="auto">${target === null ? t('Choose…') : esc(target.split('/').pop() || 'Home')}</span></button>`,
  web: (at, { target }) => text(at, 'target', 'example.com', target, 'spellcheck="false"'),
  windows: (at, { layout }) => choice(at, 'layout', 'How', names(layoutNames), layout),
  focus: (at, { mode, minutes }) =>
    choice(
      at,
      'mode',
      'Focus',
      known(
        [['off', 'Turn off'], ...modesOf(prefs.focusModes).map(({ id, name }) => [id, esc(name)])],
        mode,
        'A Focus that no longer exists',
      ),
      mode,
    ) + (mode === 'off' ? '' : choice(at, 'minutes', 'For how long', lengths, minutes)),
  volume: (at, { value }) => range(at, 'Volume', value),
  brightness: (at, { value }) => range(at, 'Brightness', value),
  look: (at, { theme }) => choice(at, 'theme', 'Appearance', names(themeNames), theme),
  wifi: (at, step) => choice(at, 'on', 'Wi-Fi', onOff, step.on),
  bluetooth: (at, step) => choice(at, 'on', 'Bluetooth', onOff, step.on),
  power: (at, { mode }) => choice(at, 'mode', 'Energy', names(energyNames), mode),
  playlist: (at, { list, isMixed }) =>
    choice(
      at,
      'list',
      'Playlist',
      known(
        prefs.playlists.map(({ id, name }) => [id, esc(name)]),
        list,
        'Choose…',
      ),
      list,
    ) +
    choice(
      at,
      'isMixed',
      'Order',
      [
        ['false', 'In order'],
        ['true', 'Shuffled'],
      ],
      isMixed,
    ),
  wait: (at, { seconds }) =>
    `<label class="step-unit">${number(at, 'seconds', 'Seconds', seconds, 1, LONGEST)}<span>seconds</span></label>`,
  say: (at, step) => text(at, 'text', 'Text of the message', step.text),
  copy: (at, step) => text(at, 'text', 'The text to copy', step.text),
  pack: (at, { format }) => choice(at, 'format', 'Kind', names(packNames), format),
  scale: (at, { size }) =>
    choice(
      at,
      'size',
      'Longest side',
      sizes.map((dots) => [dots, `${dots} dots at most`]),
      size,
    ),
  rename: (at, { way, base, text: words, where }) =>
    choice(
      at,
      'way',
      'How',
      [
        ['number', 'Name and number'],
        ['add', 'Add text'],
      ],
      way,
    ) +
    (way === 'number'
      ? text(at, 'base', 'Holiday', base)
      : text(at, 'text', 'Text', words) +
        choice(
          at,
          'where',
          'Where',
          [
            ['after', 'After the name'],
            ['before', 'Before the name'],
          ],
          where,
        )),
};

const about = {
  scale: 'Smaller copies are made beside the pictures.',
  rename: 'You can undo it in Files.',
  wait: '',
};

function stepRow(step, at, steps) {
  const kind = kinds[step.do];
  const problem = problemOf(step, has);
  const isNow = stepNow(open) === at;
  const small = (action, value, icon, label, disabled = false) =>
    `<button class="round-button" ${on(action, value)} aria-label="${label}" title="${label}" ${disabled ? 'disabled' : ''}>${symbol(icon, 2.2)}</button>`;
  const note = problem || about[step.do] || '';
  return `<div class="setting step ${isNow ? 'now' : ''}" data-key="step-${at}"><i>${symbol(kind?.icon ?? 'warn', 2)}</i><span>${kind?.name ?? 'Unknown step'}${note ? `<small ${problem ? 'class="missing"' : ''}>${note}</small>` : ''}</span><span class="step-values">${controls[step.do]?.(at, step) ?? ''}</span><span class="step-moves">${small('automations:up', at, 'up', 'Move up', !at)}${small('automations:down', at, 'down', 'Move down', at === steps.length - 1)}${small('automations:drop', at, 'close', 'Remove this step')}</span></div>`;
}

/* ---------- When it starts ---------- */

const dayButtons = (days) =>
  `<span class="days">${[0, 1, 2, 3, 4, 5, 6]
    .map((ahead) => (firstDay() + ahead) % 7)
    .map(
      (day) =>
        `<button ${on('automations:day', day)} aria-pressed="${days.includes(day)}" aria-label="${dayNames[day]}">${dayNames[day][0]}</button>`,
    )
    .join('')}</span>`;

function whenPart(now) {
  if (needsFiles(now))
    return group(
      row(
        'It works on files',
        '',
        'Start it from the menu of files in Files. If it is started elsewhere, it asks for the files first.',
      ),
    );
  const { when } = now;
  const rows = [menuRow('data-when="on"', 'Start', names(starters), startsAlone(now))];
  if (when.on === 'time')
    rows.push(
      row(
        'Time',
        `<input type="time" class="time" data-when="time" value="${esc(when.time)}" aria-label="Time">`,
      ),
      row('Days', dayButtons(when.days)),
    );
  if (when.on === 'network')
    rows.push(
      row(
        'Network',
        `<input data-when="name" value="${esc(when.name ?? '')}" placeholder="Every network" aria-label="Name of the network" dir="auto" autocomplete="off" spellcheck="false" maxlength="100">`,
      ),
    );
  if (when.on === 'battery')
    rows.push(
      menuRow(
        'data-when="charge"',
        'Charge',
        [10, 20, 30, 50].map((part) => [part, `${part}%`]),
        when.charge,
      ),
    );
  const note =
    when.on === 'hand'
      ? ''
      : '<p class="setting-note">It starts while you are signed in. With a locked screen it waits until you unlock it.</p>';
  return group(...rows) + note;
}

/* ---------- Drawing ---------- */

const card = (entry) => {
  const at = stepNow(entry.id);
  const count = entry.steps.length;
  const state =
    at >= 0
      ? `Step ${at + 1} of ${count}`
      : count === 1
        ? '1 step'
        : count
          ? `${count} steps`
          : 'Empty';
  return `<div class="automation ${at >= 0 ? 'running' : ''}" data-key="card-${entry.id}" data-automation="${entry.id}" style="--color:${entry.color}"><button class="start" ${on('automations:run', entry.id)} aria-label="${at >= 0 ? 'Stop' : 'Start'} ${esc(plainName(entry))}">${symbol(at >= 0 ? 'close' : entry.look, 1.8)}${nameTag('b', entry)}<small>${state}</small></button><button class="edit" ${on('automations:open', entry.id)} aria-label="Edit" title="Edit">${symbol('more', 2.4)}</button></div>`;
};

const overview = () =>
  prefs.automations.length
    ? `<div class="automation-cards">${all().map(card).join('')}</div>`
    : `<div class="empty-library">${symbol('star', 1.4)}<h2>No Automations</h2><p>An automation performs several actions with one press.</p><button class="text-button" ${on('automations:new')}>New Automation</button></div>`;

const swatches = (now) =>
  group(
    row(
      'Color',
      `<span class="step-colors">${colors
        .map(
          (color) =>
            `<button ${on('automations:color', color)} style="--color:${color}" aria-label="Color ${color}" aria-pressed="${now.color === color}"></button>`,
        )
        .join('')}</span>`,
    ),
    row(
      'Symbol',
      `<span class="step-looks">${looks
        .map(
          (look) =>
            `<button ${on('automations:look', look)} aria-label="Symbol ${look}" aria-pressed="${now.look === look}">${symbol(look, 2)}</button>`,
        )
        .join('')}</span>`,
    ),
  );

function places(now) {
  const id = placeIdOf(now);
  const inDock = prefs.dock?.includes(id) ?? false;
  const own = keysOfOwn('automation', String(now.id));
  return group(
    switchRow('In Control Center', chosenTiles().includes(id), on('automations:tile', now.id)),
    switchRow('In the Dock', inDock, on('dock:pin', id)),
    row('On the desktop', button('files:add-app', id, 'Add to Desktop')),
    row(
      'Keys',
      `<span class="shortcut-keys">${keysButton(own.recorder, 'automations:keys', now.id, own.keys, 'Add Keys')}</span>`,
      recorderNote(own.recorder),
    ),
    row('In Search', '', 'Type its name and press Return.'),
  );
}

const editor = (now) =>
  `<div class="automation-editor" data-key="editor-${now.id}">` +
  `<header>${iconFor(placeIdOf(now))}<input class="automation-name" data-automation-name value="${esc(plainName(now))}" aria-label="Name" dir="auto" autocomplete="off" maxlength="60"></header>` +
  heading('Steps') +
  group(
    ...now.steps.map(stepRow),
    `<div class="setting add-step"><button class="text-button" ${on('automations:add')} aria-haspopup="menu">${symbol('plus', 2.2)}<span>Add a Step</span></button>${now.steps.length ? '' : '<small>The steps are performed one after the other.</small>'}</div>`,
  ) +
  heading('When') +
  whenPart(now) +
  heading('Start it from') +
  places(now) +
  heading('Appearance') +
  swatches(now) +
  '</div>';

function render() {
  const now = one();
  if (open !== null && !now) open = null;
  const isRunning = now && stepNow(now.id) >= 0;
  return {
    className: 'automations',
    title: now ? esc(plainName(now)) : 'All Automations',
    heading: `<div class="title">${now ? nameTag('b', now) : '<b>All Automations</b>'}</div>`,
    page: String(open),
    tools: now
      ? toolGroup([
          {
            action: 'automations:run',
            value: now.id,
            label: isRunning ? 'Stop' : 'Start',
            icon: isRunning ? 'close' : 'play',
            disabled: !now.steps.length,
          },
          { action: 'automations:delete', value: now.id, label: 'Delete', icon: 'trash' },
        ])
      : toolGroup([{ action: 'automations:new', label: 'New automation', icon: 'plus' }]),
    sidebar: sidebarNav(
      navGroup('', [
        {
          ...{ action: 'automations:all', value: '', name: 'All Automations' },
          ...{ icon: symbol('grid'), selected: !now },
        },
      ]) +
        navGroup(
          'My Automations',
          all().map((entry) => ({
            ...{ action: 'automations:open', value: entry.id, name: entry.name },
            ...{ icon: symbol(entry.look), selected: entry.id === open },
            isOwn: !isOurName(entry.name),
          })),
        ),
    ),
    body: now ? editor(now) : overview(),
  };
}

/* ---------- Menus ---------- */

/** The rows for one automation, wherever its icon is. */
export function automationMenu(id) {
  const now = prefs.automations.find((entry) => entry.id === Number(id));
  if (!now) return '';
  const place = placeIdOf(now);
  return (
    item(stepNow(now.id) >= 0 ? 'Stop' : 'Start', 'automations:run', now.id, { icon: 'play' }) +
    item('Edit…', 'automations:open', now.id, { icon: 'pen' }) +
    line +
    item(prefs.dock?.includes(place) ? 'Remove from Dock' : 'Keep in Dock', 'dock:pin', place) +
    item('Add to Desktop', 'files:add-app', place) +
    item('In Control Center', 'automations:tile', now.id, {
      checked: chosenTiles().includes(place),
    }) +
    line +
    item('Duplicate', 'automations:twin', now.id, { icon: 'copy' }) +
    item('Delete…', 'automations:delete', now.id, { icon: 'trash' })
  );
}

/** For chosen files: the automations that work on files. */
export function automationItems(refs) {
  const fitting = all().filter(needsFiles);
  const paths = refs.map((ref) => findItem(ref)?.path && pathOf(ref));
  if (!fitting.length || paths.some((path) => !path)) return '';
  const rows = fitting.map((entry) =>
    item(esc(plainName(entry)), 'automations:run-files', JSON.stringify([entry.id, paths]), {
      icon: entry.look,
    }),
  );
  return submenu('Automations', rows.join(''), { icon: 'star' });
}

const addMenu = () => {
  const rows = (isForFiles) =>
    Object.entries(kinds)
      .filter(([, { files }]) => Boolean(files) === isForFiles)
      .map(([id, { name, icon }]) => item(name, 'automations:add-step', id, { icon }))
      .join('');
  return rows(false) + line + rows(true);
};

const menus = () => {
  const now = one();
  return {
    File:
      item('New Automation', 'automations:new', '', { keys: '⌘N', icon: 'plus' }) +
      (now ? line + automationMenu(now.id) : ''),
    View: item('All Automations', 'automations:all', '', { keys: '⌘1', checked: !now }),
  };
};

/* ---------- What the person does ---------- */

const editSteps = (how) => edit(({ steps }) => ({ steps: how(steps) }));

function setWhen(field, value) {
  edit(({ when }) => {
    if (field !== 'on') return { when: { ...when, [field]: value } };
    const first = {
      time: { time: '08:00', days: [1, 2, 3, 4, 5] },
      network: { name: '' },
      battery: { charge: 20 },
    };
    return { when: { on: Object.hasOwn(starters, value) ? value : 'hand', ...first[value] } };
  });
}

async function remove(id) {
  const now = prefs.automations.find((entry) => entry.id === Number(id));
  if (!now) return;
  const answer = await askUser(
    `Delete “${plainName(now)}”?`,
    'Its keys and its places in the Dock and in Control Center will also be removed.',
    [
      ['no', 'Cancel'],
      ['yes', 'Delete'],
    ],
    APP,
  );
  if (answer !== 'yes') return;
  runAction('automations:stop', now.id);
  const place = placeIdOf(now);
  if (prefs.dock?.includes(place))
    setPref(
      'dock',
      prefs.dock.filter((id) => id !== place),
    );
  if (chosenTiles().includes(place)) saveTiles(chosenTiles().filter((id) => id !== place));
  const { id: ownId } = keysOfOwn('automation', String(now.id));
  if (ownId) runAction('own-shortcut:remove', ownId);
  if (open === now.id) open = null;
  save(prefs.automations.filter(({ id }) => id !== now.id));
}

const actions = {
  'automations:all': () => ((open = null), draw()),
  'automations:open'(id) {
    open = Number(id);
    openWindow(APP);
    draw();
  },
  'automations:new'() {
    const name = t('New Automation');
    const list = [...prefs.automations, make(prefs.automations, { name })];
    open = list.at(-1).id;
    save(list);
    openWindow(APP);
    const field = $('.automation-name');
    field?.focus();
    field?.select();
  },
  'automations:twin'(id) {
    const now = prefs.automations.find((entry) => entry.id === Number(id));
    if (!now) return;
    const list = [
      ...prefs.automations,
      // Two that start by themselves at the same moment would do everything twice.
      make(prefs.automations, {
        ...now,
        name: t(`Copy of ${plainName(now)}`),
        when: { on: 'hand' },
      }),
    ];
    open = list.at(-1).id;
    save(list);
    openWindow(APP);
  },
  'automations:delete': remove,
  'automations:add'(_, element) {
    const { left, bottom } = element.getBoundingClientRect();
    showContextMenu(left, bottom + 4, addMenu());
  },
  'automations:add-step': (kind) => editSteps((steps) => [...steps, newStep(kind)]),
  'automations:drop': (at) => editSteps((steps) => steps.filter((_, i) => i !== Number(at))),
  'automations:up': (at) => editSteps((steps) => movedStep(steps, Number(at), at - 1)),
  'automations:down': (at) => editSteps((steps) => movedStep(steps, Number(at), Number(at) + 2)),
  async 'automations:file'(at) {
    const mine = open;
    const path = await chooseAnything('');
    if (path === null || open !== mine) return;
    editSteps((steps) =>
      steps.map((step, i) => (i === Number(at) ? { ...step, target: path } : step)),
    );
  },
  'automations:day': (day) =>
    edit(({ when }) => {
      const days = new Set(when.days);
      if (!days.delete(Number(day))) days.add(Number(day));
      return { when: { ...when, days: [...days].sort() } };
    }),
  'automations:look': (look) => edit(() => ({ look })),
  'automations:color': (color) => edit(() => ({ color })),
  'automations:tile'(id) {
    const place = placeIdOf({ id });
    const now = chosenTiles();
    saveTiles(now.includes(place) ? now.filter((other) => other !== place) : [...now, place]);
    draw();
  },
  'automations:keys'(id) {
    const now = prefs.automations.find((entry) => entry.id === Number(id));
    if (now) recordOwn('automation', String(now.id), plainName(now));
  },
};

function onChange({ target }) {
  const { step, field, when } = target.dataset;
  if (step !== undefined)
    editSteps((steps) =>
      steps.map((one, at) => (at === Number(step) ? withValue(one, field, target.value) : one)),
    );
  else if (when) setWhen(when, when === 'charge' ? Number(target.value) : target.value);
  else if ('automationName' in target.dataset) {
    // The field also tells its text when another one was opened, or none.
    if (!one()) return;
    save(renamed(prefs.automations, open, target.value));
    // An empty name stays what it was.
    target.value = plainName(one());
  }
}

function init() {
  registerActions(actions);
  initAutomationRuns();
  onRuns(draw);
  onPrefChange((key) => {
    // Their icons may stand in the dock and on the desktop.
    if (key === 'automations') [renderDock, renderDesktopIcons].forEach((redraw) => redraw());
    if (['dock', 'ownShortcuts', 'playlists', 'focusModes'].includes(key)) draw();
  });
  document.addEventListener('change', (event) => {
    if (event.target.closest?.('.automations')) onChange(event);
  });
  document.addEventListener('input', ({ target }) => {
    if (!target.matches('.automations input[type="range"]')) return;
    target.style.setProperty('--value', `${target.value}%`);
    target.nextElementSibling.textContent = `${target.value}%`;
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target.matches?.('.automation-name')) event.target.blur();
  });
  addContextMenu('.automation[data-automation]', ({ dataset }) =>
    automationMenu(dataset.automation),
  );
  addContextMenu('.automations .sidebar [data-action="automations:open"]', ({ dataset }) =>
    automationMenu(dataset.value),
  );
}

export const automations = { render, menus, init };
