import { registerActions, runAction } from '../core/actions.js';
import { $, $$, esc, isSmallScreen, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { patch } from '../core/patch.js';
import { prefs } from '../core/prefs.js';
import { iconFor, appName } from '../data/apps.js';
import { catalog, findApp } from '../data/catalog.js';
import { isAppHidden } from '../data/hidden.js';
import { allApps, builtIn, kindsOf, search, step, storesFor, wordsOf } from '../data/launcher.js';
import { settingsPanes } from '../data/settings-panes.js';
import { systemApps } from '../data/system-apps.js';
import { appIcon, symbol } from '../art/icons.js';
import { appOfRow } from './app-drag.js';
import { addContextMenu } from './context-menu.js';
import { appMenu } from './dock.js';
import { closeLayer, closePopovers, openLayer } from './overlays.js';
import {
  earlierSearch,
  findAll,
  hasWords,
  initFinds,
  isLooking,
  isStepping,
  kindChips,
  loadRecent,
  rememberSearch,
  rowMarkup,
  searchKinds,
  stopStepping,
  wordsOf as typedWords,
} from './search-finds.js';

let mode = null;
/** The chosen result or app. -1 is none, and the keyboard is still in the search field. */
let selected = 0;
let category = 'all';
/** What Search shows: all, or only files, apps, actions or settings. */
let kind = 'all';

/** One panel of glass. Its first row is the search field, and what it finds is below. */
const panel = (kind, title, hint, icon, list) =>
  `<div class="spotlight ${kind}" role="dialog" aria-label="${title}" data-backdrop="true"><div class="finder glass thick"><label class="finder-field">${symbol(icon, 2)}<input id="spotlight-input" placeholder="${hint}" aria-label="${hint}" role="combobox" aria-expanded="true" aria-controls="${list}" autocomplete="off" spellcheck="false"></label>`;

function openSearch() {
  closePopovers();
  mode = 'search';
  selected = 0;
  kind = 'all';
  openLayer(
    `${panel('search', 'Search', 'Search', 'search', 'results')}<div class="chips" id="search-kinds"></div><div id="results" hidden></div></div></div>`,
    { above: true },
  );
  renderResults();
  $('#spotlight-input').focus();
  loadRecent();
}

export function openLauncher() {
  closePopovers();
  if ($('#layer > .launcher')) return closeLayer();
  mode = 'apps';
  category = 'all';
  selected = -1;
  openLayer(
    `${panel('launcher', 'Apps', 'Search apps', 'search', 'app-grid')}<div class="chips" id="chips"></div><div id="app-grid"></div></div></div>`,
    { above: true },
  );
  renderLauncher();
  // Searching and other kinds show fewer apps, and the panel should not jump then.
  const finder = $('.launcher .finder');
  finder.style.height = `${finder.offsetHeight}px`;
  if (!isSmallScreen()) $('#spotlight-input').focus();
}

/* ---------- Apps ---------- */

const tile = (action, id, icon, name) =>
  `<button ${on(action, id)} title="${esc(name)}">${icon}<span>${esc(name)}</span></button>`;
const get = (icon) => `<i class="to-get">${icon}${symbol('download', 2.6)}</i>`;

function renderLauncher() {
  const query = $('#spotlight-input').value.trim().toLowerCase();
  const apps = allApps();
  const kinds = kindsOf(apps);
  if (!kinds.some(([id]) => id === category)) category = 'all';
  $('#chips').hidden = !kinds.length;
  $('#chips').innerHTML = kinds
    .map(
      ([id, name]) =>
        `<button ${on('launcher:category', id)} aria-pressed="${id === category}">${name}</button>`,
    )
    .join('');
  const found = search(apps, category, query);
  const stores = storesFor(category, query);
  $('#app-grid').innerHTML =
    (found.length
      ? `<div class="apps">${found.map((id) => tile('launch', id, iconFor(id), appName(id))).join('')}</div>`
      : `<p class="empty">No app with this name is installed.</p>`) +
    (stores.length
      ? `<h3>Get more apps</h3><div class="apps stores">${stores
          .map(({ id, name, glyph }) => tile('store:open', id, get(appIcon(glyph)), name))
          .join('')}</div>`
      : '');
  // Return opens the first app that was found.
  choose(query && found.length ? 0 : -1);
}

const tiles = () => $$('#app-grid button');

function choose(index) {
  selected = index;
  tiles().forEach((button, i) => {
    button.id = `app-tile-${i}`;
    button.classList.toggle('selected', i === index);
  });
  const field = $('#spotlight-input');
  if (index < 0) return field.removeAttribute('aria-activedescendant');
  field.setAttribute('aria-activedescendant', `app-tile-${index}`);
}

const ARROWS = ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];

function moveInGrid(event) {
  const buttons = tiles();
  const focused = buttons.indexOf(event.target.closest('button'));
  const from = focused < 0 ? selected : focused;
  // In the field the arrows belong to the text until one of the apps is chosen.
  if (from < 0 && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const places = buttons.map((button) => {
    const box = button.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y };
  });
  const next = step(places, from, event.key);
  choose(next);
  if (focused >= 0) (buttons[next] ?? $('#spotlight-input')).focus();
  buttons[next]?.scrollIntoView({ block: 'nearest' });
  if (next < 0) $('#app-grid').scrollTop = 0;
}

/* ---------- Search ---------- */

function findResults(query) {
  const results = [];
  for (const id of builtIn())
    results.push({
      action: 'launch',
      value: id,
      icon: iconFor(id),
      title: appName(id),
      detail: 'App',
      words: wordsOf(id),
    });
  for (const app of catalog) {
    const installed = prefs.installed.includes(app.id);
    results.push({
      action: installed ? 'launch' : 'store:find',
      value: app.id,
      icon: installed ? iconFor(app.id) : get(iconFor(app.id)),
      title: installed ? appName(app.id) : app.name,
      words: installed ? wordsOf(app.id) : undefined,
      detail: installed ? 'App' : `${app.about} · Store`,
    });
  }
  for (const id of prefs.installed.filter((id) => !catalog.some((app) => app.id === id)))
    results.push({
      action: 'launch',
      value: id,
      icon: iconFor(id),
      title: appName(id),
      detail: 'App',
    });
  for (const pane of settingsPanes) {
    results.push({
      action: 'settings:open',
      value: pane.id,
      icon: appIcon(pane.glyph, pane.color, true),
      title: pane.name,
      detail: 'System Settings',
      words: `${pane.name} ${t(pane.name)} ${pane.words ?? ''}`.toLowerCase(),
    });
  }
  const words = typedWords(query);
  const rank = (title) => (title.toLowerCase().startsWith(query) ? 0 : 1);
  return results
    .filter((r) => hasWords(r.words ?? r.title, words))
    .filter((r) => r.action !== 'launch' || !isAppHidden(r.value))
    .sort((a, b) => rank(a.title) - rank(b.title));
}

/** Files are found while one waits. The row that was chosen stays chosen then. */
function renderResults(isLater = false) {
  const list = $('#results');
  if (!list) return;
  const text = $('#spotlight-input').value;
  const parts = findAll(text, kind, findResults(text.trim().toLowerCase()));
  const rows = parts.flatMap((part) => part.rows);
  const { action, value } = (isLater && $('#results .selected')?.dataset) || {};
  const same = selected ? rows.findIndex((r) => r.action === action && r.value === value) : -1;
  selected = Math.max(0, Math.min(same < 0 ? selected : same, rows.length - 1));
  $('#search-kinds').innerHTML = kindChips(kind);
  list.hidden = !rows.length && !text.trim() && kind === 'all';
  const html = parts
    .filter((part) => part.rows.length)
    .map(
      (part) =>
        (part.name ? `<h3>${part.name}</h3>` : '') +
        part.rows.map((r) => rowMarkup(r, rows.indexOf(r) === selected)).join(''),
    )
    .join('');
  patch(list, html || `<p class="empty">${isLooking() ? 'Searching…' : 'No results'}</p>`);
}

/** ⌘1 to ⌘5 choose what is shown. */
function setKind(id) {
  kind = id;
  selected = 0;
  renderResults();
  $('#spotlight-input').focus();
}

/** Keys of the search field that need ⌘, Ctrl or an empty field. Returns whether it was one. */
function searchKey(event) {
  const { key, target } = event;
  const hasCommand = event.ctrlKey || event.altKey || event.metaKey;
  const id = hasCommand && searchKinds[Number(key) - 1]?.[0];
  if (id) setKind(id);
  else if (hasCommand && key === 'Enter') {
    const row = $('#results .selected');
    if (row?.dataset.action !== 'finds:open') return false;
    rememberSearch(target.value);
    runAction('finds:show', row.dataset.value);
  } else if (key === 'ArrowUp' && selected === 0 && (!target.value || isStepping())) older(1);
  else if (key === 'ArrowDown' && isStepping()) older(-1);
  else return false;
  event.preventDefault();
  return true;
}
function older(way) {
  const text = earlierSearch(way);
  if (text === null) return;
  const field = $('#spotlight-input');
  field.value = text;
  field.select();
  renderResults();
}

export function initSpotlight() {
  addContextMenu('#app-grid .apps button', ({ dataset }) =>
    findApp(dataset.value) || systemApps[dataset.value] ? appMenu(dataset.value) : null,
  );
  addContextMenu('#results button[data-action="launch"]', ({ dataset }) => appMenu(dataset.value));
  addContextMenu('.store-row', (row) => (appOfRow(row) ? appMenu(appOfRow(row)) : null));
  initFinds(() => renderResults(true));
  registerActions({
    'finds:kind': setKind,
    search: () => ($('#layer > .search') ? closeLayer() : openSearch()),
    launcher: openLauncher,
    launch: (id) => (closeLayer(), runAction('dock:open', id)),
    'launcher:category': (id) => ((category = id), renderLauncher()),
  });
  document.addEventListener('input', (event) => {
    if (event.target.id !== 'spotlight-input') return;
    selected = 0;
    if (mode === 'apps') return renderLauncher();
    stopStepping();
    renderResults();
  });
  document.addEventListener('keydown', (event) => {
    if (mode === 'search' && event.target.id === 'spotlight-input' && searchKey(event)) return;
    if (!event.target.closest?.('.spotlight') || event.ctrlKey || event.altKey || event.metaKey)
      return;
    if (mode === 'apps' && ARROWS.includes(event.key)) return moveInGrid(event);
    if (event.target.id !== 'spotlight-input') return;
    const way = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (way && mode === 'search') {
      event.preventDefault();
      selected += way;
      renderResults();
      $('#results .selected')?.scrollIntoView({ block: 'nearest' });
    }
    if (event.key !== 'Enter') return;
    // A dialog that opens now must not get the same key.
    event.preventDefault();
    if (mode === 'search') rememberSearch(event.target.value);
    $('.spotlight .selected')?.click();
  });
  // The icons are ready before the list opens for the first time.
  (globalThis.requestIdleCallback ?? setTimeout)(() => allApps().forEach(iconFor));
}
