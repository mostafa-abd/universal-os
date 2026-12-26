/** Scanner: brings paper into the computer, as a PDF or as pictures. */
import { registerActions, runAction } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { beforeLoss, prefs, setPref } from '../core/prefs.js';
import { call, onSystem, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { fileUrl } from '../data/home-files.js';
import { placeName, placeOfKind } from '../data/places.js';
import {
  bind,
  formats,
  isUnknown,
  oldScans,
  papersFor,
  qualities,
  settle,
  wishFor,
} from '../data/scanning.js';
import { settingsPanes } from '../data/settings-panes.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { getActive, onWindowsChange, renderWindow, windows } from '../shell/windows.js';
import { chooseFolder } from './file-dialog.js';
import { button, group, menuRow, row, switchRow } from './settings-rows.js';
import { navItem, segmented, sidebarNav, toolGroup } from './ui.js';

const APP = 'scanner';
const state = {
  /** null while they are looked for. */
  list: null,
  older: false,
  id: '',
  /** { page, percent } while it works. */
  work: null,
  problem: '',
  unknown: false,
  name: '',
  old: [],
  /** The file that is shown large. */
  shown: '',
  /** Whether several pages from the glass become one PDF, and those that are there: { path, dpi }. */
  many: false,
  pages: [],
  /** How many pages could not be saved. The bridge still has them. */
  waiting: 0,
  /** The quality of a page for the PDF of several pages, when it is among them. */
  waitingDpi: 0,
  isSaving: false,
};

const draw = () => windows.has(APP) && renderWindow(APP);
const scanner = () => state.list?.find(({ id }) => id === state.id) ?? state.list?.[0];
const isPicture = (path) => !/\.pdf$/i.test(path);
const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);

async function refreshOld() {
  state.old = await oldScans();
  draw();
}

/** They are only in memory, so whoever turns the computer off has to know that. */
const LOST = 'The scanned pages are not saved, and will be lost.';
async function lookForWaiting() {
  state.waiting = await call('scan.waiting').catch(() => 0);
  draw();
}

/** What a scan, or the second try to save it, has brought. `dpi` is there for pages of one PDF. */
function take({ files, problem, waiting = 0 }, dpi) {
  Object.assign(state, { problem: problem ?? '', waiting, waitingDpi: waiting ? dpi : 0 });
  if (dpi) state.pages.push(...files.map((path) => ({ path, dpi })));
  else if (!waiting) state.name = '';
  if (files.length) state.shown = files[0];
}

async function save(folder) {
  if (state.isSaving || state.work) return;
  state.isSaving = true;
  draw();
  try {
    take(await call('scan.save', folder), state.waitingDpi);
  } catch ({ message }) {
    state.problem = message;
  }
  state.isSaving = false;
  await refreshOld();
}

async function saveElsewhere() {
  const folder = await chooseFolder(placeOfKind('scans'), 'Save Here');
  if (folder != null) await save(folder);
}

const askForget = () =>
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Delete the scanned pages?"><h2>Delete the scanned pages?</h2><p>They are not saved anywhere. To get them again, you would have to scan the paper again.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('scanner:forget')}>Delete</button></div></div>`,
    { dim: true },
  );

async function forget() {
  closeLayer();
  try {
    await call('scan.forget');
    state.problem = '';
  } catch ({ message }) {
    state.problem = message;
  }
  await lookForWaiting();
}

async function look() {
  if (state.work) return;
  Object.assign(state, { list: null, problem: '', unknown: false });
  draw();
  try {
    const { scanners, older } = await call('scan.list');
    Object.assign(state, { list: scanners, older });
  } catch (error) {
    Object.assign(state, { list: [], unknown: isUnknown(error) });
    if (!state.unknown) state.problem = error.message;
  }
  draw();
}

/** A feeder makes one PDF of all its pages by itself. */
const isMany = (device) => {
  const { format, source } = settle(device, prefs.scanChoice);
  return state.many && format === 'pdf' && !device.sources.find(({ id }) => id === source)?.pages;
};

async function scan() {
  const device = scanner();
  if (!device || state.work || state.isSaving) return;
  const before = state.pages.length ? state.shown : '';
  Object.assign(state, { work: { page: 1, percent: null }, problem: '', shown: before });
  draw();
  try {
    const wish = wishFor(device, prefs.scanChoice, state.name);
    const many = isMany(device);
    if (many) wish.format = 'jpeg';
    const result = await call('scan.start', device.id, wish);
    const { files, problem } = result;
    take(result, many ? wish.resolution : 0);
    if (getActive() !== APP)
      notify(
        APP,
        problem
          ? 'The scan was not completed'
          : files.length === 1
            ? 'The scan is ready'
            : `${files.length} pages are ready`,
        problem ?? nameOf(files[0]),
        files.length
          ? {
              actions: [['show', 'Show in Files']],
              act: () => runAction('files:show-path', files[0]),
            }
          : { act: () => runAction('window:open', APP) },
      );
  } catch ({ message }) {
    // Whoever pressed Stop knows that it was stopped.
    state.problem = message === 'The scan was stopped' ? '' : message;
    await lookForWaiting();
  }
  state.work = null;
  await refreshOld();
}

async function finish() {
  if (state.work || !state.pages.length) return;
  state.work = { page: 1, percent: null };
  draw();
  try {
    state.shown = await bind(state.pages);
    Object.assign(state, { pages: [], name: '' });
  } catch ({ message }) {
    notify(
      APP,
      'The pages could not be combined',
      `${message}. They are saved as pictures in the folder for scans.`,
    );
  }
  state.work = null;
  await refreshOld();
}

function choose(key, value) {
  setPref('scanChoice', {
    ...prefs.scanChoice,
    [key]: key === 'resolution' ? Number(value) : value,
  });
}

/* ---------- The window ---------- */

function nothing() {
  if (!system)
    return ['No Scanner Here', 'Scanning is only available in the installed system.', ''];
  if (state.unknown)
    return ['No Scanning Yet', 'This version of the system does not support scanners yet.', ''];
  if (!state.list) return ['Searching for Scanners…', 'This takes some seconds.', ''];
  const canAdd = !state.older && settingsPanes.some(({ id }) => id === 'printers');
  return [
    'No Scanner Found',
    `Is it on, and connected by cable or in the same network as this computer?${canAdd ? ' Older scanners connected by cable need drivers, which can be added in Settings.' : ''}`,
    `<div>${canAdd ? `<button class="text-button" ${on('settings:open', 'printers')}>Older Scanners…</button>` : ''}<button class="text-button primary" ${on('scanner:look')}>Search Again</button></div>`,
  ];
}

const pick = (key, name, options, now, detail = '') =>
  options.length > 1 ? menuRow(`data-scan="${key}"`, name, options, now, detail) : '';

function form(device) {
  const now = settle(device, prefs.scanChoice);
  const named = (list) => list.map(({ id, name }) => [id, esc(name)]);
  const source = device.sources.find(({ id }) => id === now.source);
  const { work } = state;
  const page = work && (work.page > 1 || source?.pages) ? `Page ${work.page}` : 'Scanning';
  return `<div class="scan-form">${group(
    row('Save as', segmented('scanner:format', Object.entries(formats), now.format)),
    pick(
      'source',
      'Paper',
      named(device.sources),
      now.source,
      source?.pages ? 'All pages, one after the other' : '',
    ),
    now.format === 'pdf' && !source?.pages
      ? switchRow('Several pages', state.many, on('scanner:many'), 'One PDF with all pages')
      : '',
    pick('mode', 'Colors', named(device.modes), now.mode),
    pick('resolution', 'Quality', qualities(device.resolutions), now.resolution),
    pick(
      'paper',
      'Size',
      papersFor(device).map(([id, [name]]) => [id, name]),
      now.paper,
    ),
    row(
      'Name',
      `<input class="field" id="scan-name" value="${esc(state.name)}" placeholder="Scan with date and time" aria-label="Name" autocomplete="off" spellcheck="false" dir="auto">`,
    ),
    row(
      'Folder',
      button('settings:open', 'places', 'Change…'),
      esc(placeName(placeOfKind('scans'))),
    ),
  )}<div class="scan-go">${
    work
      ? `<div class="scan-work" role="status"><span>${page}…</span><i class="${work.percent == null ? 'unsure' : ''}" style="--part:${work.percent ?? 30}%"></i></div><button class="text-button" ${on('scanner:stop')}>Stop</button>`
      : `<button class="text-button primary" ${on('scanner:scan')}>${symbol('scan', 2)}Scan</button>`
  }</div></div>`;
}

/** The buttons below what was scanned. */
function ways(path) {
  const count = state.pages.length;
  if (state.work)
    return `<span role="status">Working…</span><button class="text-button" ${on('scanner:stop')}>Stop</button>`;
  if (count)
    return `<button class="text-button" ${on('scanner:scan')}>Scan the Next Page</button><button class="text-button primary" ${on('scanner:finish')}>Finish, ${count} Page${count > 1 ? 's' : ''}</button>`;
  return `<button class="text-button" ${on('scanner:another')}>Scan Another</button><button class="text-button" ${on('files:show-path', path)}>Show in Files</button><button class="text-button primary" ${on('files:open-path', path)}>Open</button>`;
}

const waitingPart = () =>
  state.waiting
    ? `<div class="scan-form">${group(
        row(
          `Pages that are not saved: ${state.waiting}`,
          `<span class="setting-buttons">${button('scanner:ask-forget', '', 'Delete…', state.isSaving)}${button('scanner:save-elsewhere', '', 'Another Folder…', state.isSaving)}${button('scanner:save', '', 'Try Again', state.isSaving)}</span>`,
          'They are lost when you sign out or turn off the computer',
        ),
      )}</div>`
    : '';

const large = (path) =>
  `<div class="scan-sheet"><button ${on('files:open-path', path)} title="Open" aria-label="Open ${esc(nameOf(path))}">${isPicture(path) ? `<img src="${esc(fileUrl(path))}" alt="">` : `<span>${symbol('documents', 1.3)}<b dir="auto">${esc(nameOf(path))}</b></span>`}</button><p>${ways(path)}</p></div>`;

function render() {
  const device = scanner();
  const [title, text, more] = device ? [] : nothing();
  const devices = (state.list ?? []).map(({ id, name }) =>
    navItem({
      ...{ action: 'scanner:pick', value: id, name, icon: symbol('scan', 2) },
      selected: !state.shown && id === device?.id,
    }),
  );
  const old = state.old.slice(0, 60).map(({ name, path }) =>
    navItem({
      ...{ action: 'scanner:show', value: path, name },
      icon: symbol(isPicture(path) ? 'pictures' : 'documents', 2),
      selected: state.shown === path,
    }),
  );
  const trouble = state.problem
    ? `<p class="setting-problem" role="alert">${esc(state.problem)}</p>`
    : '';
  const above = trouble + waitingPart();
  return {
    className: 'scanner',
    title: state.shown ? esc(nameOf(state.shown)) : esc(device?.name ?? 'Scanner'),
    sidebar: sidebarNav(
      `${devices.length ? `<h3>Scanners</h3>${devices.join('')}` : ''}${old.length ? `<h3>Scans</h3>${old.join('')}` : ''}`,
    ),
    tools: toolGroup([
      {
        ...{ action: 'scanner:look', label: 'Search for scanners', icon: 'reload' },
        disabled: !state.list || Boolean(state.work),
      },
    ]),
    page: state.shown,
    body: state.shown
      ? `${above}${large(state.shown)}`
      : `${above}${device ? form(device) : `<div class="empty-library">${symbol('scan', 1.3)}<h2>${title}</h2><p>${text}</p>${more}</div>`}`,
  };
}

export const scannerApp = {
  render,
  menus: () => ({
    File:
      item('Scan', 'scanner:scan', '', {
        ...{ keys: '⌘↩', icon: 'scan' },
        disabled: !scanner() || Boolean(state.work),
      }) +
      item('Stop', 'scanner:stop', '', { disabled: !state.work }) +
      line +
      item('Show Scans in Files', 'scanner:folder', ''),
    View: item('Search for Scanners', 'scanner:look', '', { keys: '⌘R', disabled: !state.list }),
  }),
  init() {
    let wasOpen = false;
    onWindowsChange(() => {
      const isOpen = windows.has(APP);
      if (isOpen && !wasOpen && system) {
        look();
        lookForWaiting();
        refreshOld();
      }
      wasOpen = isOpen;
    });
    onSystem('scan', ({ page, percent }) => {
      if (!state.work) return;
      state.work = { page: page ?? state.work.page, percent: percent ?? null };
      draw();
    });
    beforeLoss(() => (state.waiting ? LOST : ''));
    registerActions({
      'scanner:look': look,
      'scanner:scan': scan,
      'scanner:finish': finish,
      'scanner:save': () => save(),
      'scanner:save-elsewhere': saveElsewhere,
      'scanner:ask-forget': askForget,
      'scanner:forget': forget,
      'scanner:many'() {
        state.many = !state.many;
        draw();
      },
      'scanner:stop': () => state.work && call('scan.stop').catch(() => {}),
      'scanner:format': (id) => choose('format', id),
      'scanner:pick'(id) {
        Object.assign(state, { id, shown: '', problem: '' });
        draw();
      },
      'scanner:show'(path) {
        state.shown = path;
        draw();
      },
      'scanner:another'() {
        state.shown = '';
        draw();
      },
      'scanner:folder'() {
        runAction('window:open', 'files');
        runAction('files:open-path', placeOfKind('scans'));
      },
    });
    addContextMenu('.scanner .sidebar nav button[data-action="scanner:show"]', (element) => {
      const path = element.dataset.value;
      return item('Open', 'files:open-path', path) + item('Show in Files', 'files:show-path', path);
    });
    document.addEventListener('change', ({ target }) => {
      if (target.dataset.scan) choose(target.dataset.scan, target.value);
    });
    document.addEventListener('input', ({ target }) => {
      if (target.id === 'scan-name') state.name = target.value;
    });
  },
};
