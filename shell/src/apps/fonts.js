/** Fonts: every font of the computer to look at, and adding or removing one. */
import { registerActions } from '../core/actions.js';
import { $$, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import {
  cssName,
  cssWeight,
  fontsIn,
  groups,
  isFontFile,
  isOwn,
  ownFiles,
  samples,
} from '../data/fonts.js';
import { without } from '../data/language-fonts.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { onWindowsChange, openWindow, renderWindow, windows } from '../shell/windows.js';
import { ask } from './archive-dialogs.js';
import { chooseFile } from './file-dialog.js';
import { navItem, sidebarNav, toolGroup } from './ui.js';

const APP = 'fonts';
const SIZES = [12, 96];
/** A window that shows all fonts in their own letters would read hundreds of files at once. */
const MOST_READ = 40;

const state = {
  /** null until the computer has answered. */
  list: null,
  problem: '',
  group: 'all',
  query: '',
  family: '',
  text: '',
  size: 32,
  sample: 'english',
  /** A file that was opened and is no font of the computer yet: { path, name, families }. */
  file: null,
};
/** Letters that were read from a file, by the place of the file: the name that the page uses. */
const faces = new Map();
const draw = () => renderWindow(APP);
const fail = (title) => (error) => notify(APP, title, error.message);

/* ---------- Reading ---------- */

/** Web pages see new fonts only after a new start, so these are given to the page by hand. */
async function readFace(key, request, value) {
  if (faces.has(key)) return;
  const name = `font-file-${faces.size + 1}`;
  faces.set(key, '');
  const data = await call(request, value);
  const face = new FontFace(name, `url(data:font/ttf;base64,${data})`);
  document.fonts.add(await face.load());
  faces.set(key, name);
}

async function readOwn() {
  const files = state.list.filter(isOwn).flatMap(ownFiles).slice(0, MOST_READ);
  for (const file of files)
    await readFace(file, 'fonts.own', file).catch(() => {
      // It is still in the list, only drawn with other letters.
    });
  if (files.length) draw();
}

async function load() {
  if (!system) return;
  try {
    state.list = await call('fonts.list');
    state.problem = '';
  } catch ({ message }) {
    Object.assign(state, { list: [], problem: message });
  }
  draw();
  await readOwn();
}

async function openFile(path) {
  const families = await call('fonts.look', path);
  state.file = { path, name: path.slice(path.lastIndexOf('/') + 1), families };
  openWindow(APP);
  draw();
  // Without its letters the page still shows the name and the styles.
  await readFace(path, 'fonts.read', path).catch(() => {});
  draw();
}

/* ---------- Adding and removing ---------- */

async function add(path) {
  const families = state.file?.path === path ? state.file.families : await call('fonts.look', path);
  await call('fonts.add', path);
  state.file = null;
  Object.assign(state, { group: 'own', query: '', family: families[0].family });
  notify(
    APP,
    `“${families[0].family}” was added`,
    'Apps that are open show it after they are restarted.',
  );
  await load();
}

async function choose() {
  const path = await chooseFile('Downloads', 'Choose a font', ({ name }) => isFontFile(name));
  if (path) await add(path);
}

const fontOf = (family) => state.list?.find((font) => font.family === family);

async function remove(family) {
  const files = ownFiles(fontOf(family) ?? { styles: [] });
  if (!files.length) return;
  const more =
    files.length > 1
      ? `Its ${files.length} files will be moved to the Trash.`
      : 'It will be moved to the Trash.';
  const answer = await ask(
    `Remove “${family}”?`,
    `${more} Documents that use it will be shown with another font.`,
    [
      ['', 'Cancel'],
      ['remove', 'Remove'],
    ],
    '',
    APP,
  );
  if (answer !== 'remove') return;
  for (const file of files) await call('fonts.remove', file);
  setPref('languageFonts', without(prefs.languageFonts, family));
  state.family = '';
  await load();
}

/* ---------- The window ---------- */

const familyFor = (family, style, path) =>
  [faces.get(path ?? style?.own), family].filter(Boolean).map(cssName).join(',');

const letters = (family, style, path) =>
  esc(
    `font-family:${familyFor(family, style, path)};font-weight:${cssWeight(style?.weight ?? 80)};font-style:${style?.slant > 0 ? 'italic' : 'normal'}`,
  );

function sidebar() {
  const list = state.list ?? [];
  return `<div class="search-field">${symbol('search', 2)}<input type="search" id="fonts-find" value="${esc(state.query)}" placeholder="Search" aria-label="Search fonts" autocomplete="off" spellcheck="false"></div>${sidebarNav(
    Object.entries(groups)
      .map(([id, [name, fits]]) =>
        navItem({
          action: 'fonts:group',
          value: id,
          name,
          icon: symbol(id === 'own' ? 'person' : id === 'mono' ? 'grid' : 'letters'),
          count: list.filter(fits).length,
          selected: state.group === id && !state.file,
        }),
      )
      .join(''),
  )}`;
}

const row = (font, selected) =>
  `<button class="font-row" data-key="${esc(font.family)}" data-family="${esc(font.family)}" ${on('fonts:show', font.family)} ${selected ? 'aria-current="true"' : ''}><b style="${letters(font.family, font.styles.find(({ weight, slant }) => weight === 80 && !slant) ?? font.styles[0])}">${esc(font.family)}</b><small>${font.styles.length} ${font.styles.length === 1 ? 'style' : 'styles'}</small></button>`;

function middle(list, current) {
  const empty =
    state.problem ||
    (state.list
      ? state.group === 'own' && !state.query
        ? 'Add a font file with the plus button, or open it in Files.'
        : 'No font with this name'
      : 'Searching…');
  return `<header class="bar"><div class="title"><b>${groups[state.group][0]}</b><small>${list.length} ${list.length === 1 ? 'family' : 'families'}</small></div><span class="grow"></span>${toolGroup([{ action: 'fonts:add', label: 'Add a font', icon: 'plus', disabled: !system }])}</header><div class="column-list" data-scroll="fonts-${state.group}">${list.map((font) => row(font, font === current)).join('') || `<p class="empty" data-key="none">${esc(empty)}</p>`}</div>`;
}

const sizeShare = () => `${((state.size - SIZES[0]) / (SIZES[1] - SIZES[0])) * 100}%`;
const textNow = () => state.text || samples[state.sample][1];

function page(font, path) {
  const styles = font.styles
    .map(
      (style) =>
        `<section><small>${esc(style.name)}</small><p class="font-sample" dir="auto" style="${letters(font.family, style, path)};font-size:${state.size}px">${esc(textNow())}</p></section>`,
    )
    .join('');
  const options = Object.entries(samples)
    .map(
      ([id, [name]]) =>
        `<option value="${id}" ${id === state.sample ? 'selected' : ''}>${name}</option>`,
    )
    .join('');
  return `<div class="font-tools"><label class="select"><select id="fonts-sample" aria-label="Sample">${options}</select>${symbol('select', 2.2)}</label><input id="fonts-text" value="${esc(state.text)}" placeholder="Your own text" aria-label="Your own text" maxlength="200" autocomplete="off" spellcheck="false" dir="auto"><input type="range" id="fonts-size" min="${SIZES[0]}" max="${SIZES[1]}" value="${state.size}" style="--value:${sizeShare()}" aria-label="Size"></div><h2 dir="auto">${esc(font.family)}</h2>${styles}<p class="font-note">Letters that a font does not have are shown in another one.</p>`;
}

function render() {
  const { file } = state;
  const list = fontsIn(state.list ?? [], state.group, state.query);
  const current = list.find(({ family }) => family === state.family) ?? list[0];
  const frame = {
    className: 'fonts',
    sidebar: sidebar(),
    middle: middle(list, file ? null : current),
  };
  if (!system)
    return {
      ...frame,
      body: '<p class="empty">Fonts can only be displayed in the installed system.</p>',
    };
  if (file)
    return {
      ...frame,
      page: file.path,
      title: esc(file.name),
      tools: `<button class="text-button" ${on('fonts:close-file')}>Not Now</button><button class="text-button primary" ${on('fonts:add-file')}>Add Font</button>`,
      body: file.families.map((font) => page(font, file.path)).join(''),
    };
  return {
    ...frame,
    page: current?.family,
    title: '',
    tools:
      current && isOwn(current)
        ? toolGroup([
            { action: 'fonts:remove', value: current.family, label: 'Remove', icon: 'trash' },
          ])
        : '',
    body: current ? page(current) : '',
  };
}

/** Changes the samples without drawing the window again, so that a slider follows the hand. */
function showSamples() {
  for (const sample of $$('.fonts .font-sample')) {
    sample.textContent = textNow();
    sample.style.fontSize = `${state.size}px`;
  }
}

const shownFont = () => {
  const list = fontsIn(state.list ?? [], state.group, state.query);
  return list.find(({ family }) => family === state.family) ?? list[0];
};

const fontMenu = (family) => {
  const font = fontOf(family);
  return item('Remove…', 'fonts:remove', family, {
    icon: 'trash',
    disabled: !font || !isOwn(font),
  });
};

export const fonts = {
  render,
  menus() {
    const family = shownFont()?.family ?? '';
    return {
      File:
        item('Add Font…', 'fonts:add', '', { keys: '⌘O', icon: 'plus', disabled: !system }) +
        line +
        fontMenu(family),
    };
  },
  init() {
    let wasOpen = false;
    onWindowsChange(() => {
      const isOpen = windows.has(APP);
      if (isOpen && !wasOpen) load();
      wasOpen = isOpen;
    });
    registerActions({
      'fonts:open': openFile,
      'fonts:group'(group) {
        Object.assign(state, { group, file: null, family: '' });
        draw();
      },
      'fonts:show'(family) {
        Object.assign(state, { family, file: null });
        draw();
      },
      'fonts:add': () => choose().catch(fail('The font was not added')),
      'fonts:add-file': () => add(state.file.path).catch(fail('The font was not added')),
      'fonts:close-file'() {
        state.file = null;
        draw();
      },
      'fonts:remove': (family) => remove(family).catch(fail('The font was not removed')),
    });
    addContextMenu('.font-row', ({ dataset }) => fontMenu(dataset.family));
    document.addEventListener('input', ({ target }) => {
      if (target.id === 'fonts-find') {
        state.query = target.value;
        draw();
      } else if (target.id === 'fonts-text') {
        state.text = target.value;
        showSamples();
      } else if (target.id === 'fonts-size') {
        state.size = Number(target.value);
        target.style.setProperty('--value', sizeShare());
        showSamples();
      }
    });
    document.addEventListener('change', ({ target }) => {
      if (target.id !== 'fonts-sample') return;
      state.sample = target.value;
      state.text = '';
      draw();
    });
  },
};
