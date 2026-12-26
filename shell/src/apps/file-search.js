/**
 * Searching in Files. What a search finds is a place like a folder, so its files can be opened,
 * moved, dragged and thrown away as anywhere else. Tags and saved searches are such places too.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { numberText } from '../core/region.js';
import { symbol } from '../art/icons.js';
import { families } from '../data/file-families.js';
import { findFiles } from '../data/find-files.js';
import { addPlace, dropPlace, fillPlace, folderPath, folders } from '../data/folders.js';
import { dateFilters, emptyQuery, isBlank, sizeFilters, specOf } from '../data/searches.js';
import { allTags } from '../data/tags.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { segmented, toolGroup } from './ui.js';

let hooks = { current: () => 'home', go() {}, redraw() {}, leave() {} };
let nextId = 1;
/** True while the field shows and nothing was typed yet. */
let isOpen = false;
/** What stands in that field, until the search begins with it. */
let typed = '';
let timer;
/** By place: the function that stops its search. */
const stops = new Map();

const queryOf = (place) => folders[place]?.query;
const isSearch = (place) => Boolean(queryOf(place)) && !place.startsWith('tag-');
/** The search that is saved under this place. */
const savedOf = (place) => prefs.savedSearches.find(({ id }) => `saved-${id}` === place);

/* ---------- Looking ---------- */

function run(place) {
  const folder = folders[place];
  stops.get(place)?.();
  stops.delete(place);
  // The tab with this search was closed while the search waited for more letters.
  if (!folder) return;
  if (isBlank(folder.query)) {
    Object.assign(folder, { empty: 'Type a search text', isBusy: false });
    fillPlace(place, []);
    return hooks.redraw();
  }
  Object.assign(folder, { empty: 'Searching…', isBusy: true, more: false, isNew: true });
  const spec = specOf(folder.query, { hidden: prefs.filesHidden, skip: prefs.searchSkips });
  const stop = findFiles(spec, ({ items, isDone, more, problem }) => {
    if (!folders[place]) return;
    if (isDone) stops.delete(place);
    // What an earlier search found stays until there is something new, so that nothing flickers.
    if (items.length || isDone) fillPlace(place, items);
    Object.assign(folder, { isBusy: !isDone, more });
    folder.empty = problem ?? (isDone ? 'Nothing found' : 'Searching…');
    hooks.redraw();
  });
  if (folder.isBusy) stops.set(place, stop);
  hooks.redraw();
}

/** What the status bar says about a search, or nothing. */
export function searchStatus(place) {
  const folder = folders[place];
  if (!folder?.query) return '';
  const count = folder.items.length;
  const found = `${numberText(count)} found`;
  if (folder.isBusy) return count ? `Searching… ${found}` : 'Searching…';
  return folder.more ? `The first ${found}. Type more to narrow the results.` : found;
}

/** A place opens: tags and saved searches look again each time. */
export function enterSearch(place) {
  if (queryOf(place) && !place.startsWith('search-')) run(place);
}

/** Searches that no tab shows any more are forgotten. `shown` are the places of all tabs. */
export function sweepSearches(shown) {
  for (const id of Object.keys(folders).filter((one) => one.startsWith('search-'))) {
    if (shown.includes(id)) continue;
    stops.get(id)?.();
    stops.delete(id);
    dropPlace(id);
  }
}

/** Opens a new search. `query` may leave everything out. */
export function startSearch(query, base = hooks.current()) {
  const id = `search-${nextId++}`;
  const inFolder = folders[base]?.virtual || ['trash', 'applications'].includes(base) ? null : base;
  addPlace(id, {
    name: 'Search',
    mark: 'search',
    look: 'search',
    base,
    query: {
      ...emptyQuery,
      where: inFolder === null || inFolder === 'home' ? 'home' : 'here',
      in: inFolder === null ? '' : folderPath(inFolder),
      inName: inFolder === null ? '' : folders[inFolder].name,
      ...query,
    },
  });
  isOpen = false;
  hooks.go(id);
  run(id);
  return id;
}

/* ---------- The field and the filters ---------- */

/** The empty field is only open in the window in front. */
export function searchField(place, isFront) {
  if (!(isOpen && isFront) && !isSearch(place))
    return toolGroup([{ action: 'files:find', label: 'Search', icon: 'search' }]);
  const text = isSearch(place) ? queryOf(place).text : typed;
  return `<label class="search-field files-find">${symbol('search', 2)}<input type="search" id="files-find" value="${esc(text)}" placeholder="Search" aria-label="Search for files" autocomplete="off" spellcheck="false" maxlength="300"></label>`;
}

const pick = (key, name, options, value) =>
  `<label class="select ${value ? 'is-set' : ''}"><select data-find="${key}" aria-label="${name}"><option value="">${name}</option>${options.map(([id, label]) => `<option value="${id}" ${id === value ? 'selected' : ''}>${label}</option>`).join('')}</select>${symbol('select', 2.2)}</label>`;

/** The bar over what was found: where to look, in what, and the filters. */
export function searchBar(place) {
  if (!isSearch(place)) return '';
  const { where, by, kind, date, size, tag, inName } = queryOf(place);
  const saved = savedOf(place);
  const places = inName && inName !== 'Home' ? [['here', `“${esc(inName)}”`]] : [];
  return `<div class="filter-bar">${
    places.length ? segmented('files:find-where', [...places, ['home', 'Everywhere']], where) : ''
  }${segmented(
    'files:find-by',
    [
      ['all', 'Names and Content'],
      ['name', 'Names'],
    ],
    by,
  )}${pick(
    'kind',
    'Any Kind',
    Object.entries(families).filter(([id]) => id !== 'other'),
    kind,
  )}${pick(
    'date',
    'Any Date',
    Object.entries(dateFilters).map(([id, [name]]) => [id, name]),
    date,
  )}${pick(
    'size',
    'Any Size',
    Object.entries(sizeFilters).map(([id, [name]]) => [id, name]),
    size,
  )}${pick(
    'tag',
    'Any Tag',
    allTags().map(({ id, name }) => [id, esc(name)]),
    tag,
  )}<span class="grow"></span><button class="text-button" ${on('searches:save', place)} ${isBlank(queryOf(place)) || (saved && !folders[place].isChanged) ? 'disabled' : ''}>Save</button></div>`;
}

function changeQuery(change) {
  const place = hooks.current();
  const folder = folders[place];
  if (!isSearch(place)) return;
  folder.query = { ...folder.query, ...change };
  folder.isChanged = true;
  run(place);
}

function onType(text) {
  clearTimeout(timer);
  typed = text;
  const place = hooks.current();
  if (isSearch(place)) {
    folders[place].query = { ...folders[place].query, text };
    folders[place].isChanged = true;
  }
  timer = setTimeout(() => {
    if (isSearch(hooks.current())) run(hooks.current());
    else if (text.trim()) {
      startSearch({ text });
      focusField(true);
    }
  }, 180);
}

function focusField(atEnd = false) {
  const field = $('#files-find', hooks.window());
  if (!field) return;
  field.focus();
  if (atEnd) field.setSelectionRange(field.value.length, field.value.length);
  else field.select();
}

/** Shows the field, with the caret in it. */
function openField() {
  if (!isSearch(hooks.current()) && !isOpen) [isOpen, typed] = [true, ''];
  hooks.redraw();
  focusField();
}

/** Escape first empties the field and then leaves the search. */
function leave() {
  clearTimeout(timer);
  isOpen = false;
  const place = hooks.current();
  if (place.startsWith('search-')) hooks.leave(folders[place].base);
  else hooks.redraw();
}

/* ---------- Tags ---------- */

/** Every tag is a place, with the name that it has now. */
export function showTagPlaces() {
  const all = allTags();
  const isGone = (place) =>
    place.startsWith('tag-') && !all.some(({ id }) => place === `tag-${id}`);
  for (const place of Object.keys(folders).filter(isGone)) {
    if (hooks.current() === place) hooks.go('home');
    stops.get(place)?.();
    stops.delete(place);
    dropPlace(place);
  }
  for (const { id, name } of all) {
    const query = { ...emptyQuery, where: 'home', tag: id };
    addPlace(`tag-${id}`, { name, mark: 'tag', look: 'tag', query });
    folders[`tag-${id}`].name = name;
  }
}

/* ---------- Saved searches ---------- */

const addSaved = ({ id, name, query }) =>
  addPlace(`saved-${id}`, { name, mark: 'search', look: `saved-${id}`, query });

function askName(place) {
  if (!folders[place]) return;
  const saved = savedOf(place);
  const { query } = folders[place];
  const first = saved?.name ?? (query.text.trim() || 'New Search');
  openLayer(
    `<form class="dialog search-name glass thick" data-form="search-name" data-place="${place}" role="dialog" aria-label="Save the search"><h2>${saved ? 'Rename the search' : 'Save this search'}</h2><p>It stays in the sidebar and searches again each time you open it.</p><input id="search-name" class="text-field" value="${esc(first)}" aria-label="Name" autocomplete="off" maxlength="80" required><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Save</button></div></form>`,
    { dim: true },
  );
  $('#search-name').select();
}

function saveAs(place, name) {
  const saved = savedOf(place);
  closeLayer();
  if (!folders[place]) return;
  if (saved) {
    folders[place].name = name;
    keepSaved(place, { name });
    return hooks.redraw();
  }
  const id = 1 + Math.max(0, ...prefs.savedSearches.map((one) => one.id));
  const next = { id, name, query: folders[place].query };
  setPref('savedSearches', [...prefs.savedSearches, next]);
  addSaved(next);
  hooks.go(`saved-${id}`);
}

const keepSaved = (place, change) =>
  setPref(
    'savedSearches',
    prefs.savedSearches.map((one) => (`saved-${one.id}` === place ? { ...one, ...change } : one)),
  );

function save(place) {
  if (!savedOf(place)) return askName(place);
  folders[place].isChanged = false;
  keepSaved(place, { query: folders[place].query });
  hooks.redraw();
}

function remove(place) {
  if (hooks.current() === place) hooks.go('home');
  setPref(
    'savedSearches',
    prefs.savedSearches.filter(({ id }) => `saved-${id}` !== place),
  );
  dropPlace(place);
  hooks.redraw();
}

/** `current()`, `window()`, `go(place)`, `leave(place)` and `redraw()` belong to Files. */
export function initSearch(more) {
  hooks = more;
  showTagPlaces();
  prefs.savedSearches.forEach(addSaved);
  registerActions({
    'files:find': openField,
    'files:find-where': (where) => changeQuery({ where }),
    'files:find-by': (by) => changeQuery({ by }),
    'files:search': (text) => startSearch({ text, where: 'home' }),
    'searches:save': save,
    'searches:rename': askName,
    'searches:delete': remove,
  });
  document.addEventListener('input', ({ target }) => {
    if (target.id === 'files-find') onType(target.value);
  });
  document.addEventListener('change', ({ target }) => {
    if (target.dataset.find) changeQuery({ [target.dataset.find]: target.value });
  });
  document.addEventListener('submit', (event) => {
    const { form, place } = event.target.dataset;
    if (form !== 'search-name') return;
    event.preventDefault();
    const name = $('#search-name').value.trim();
    if (name) saveAs(place, name);
  });
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.target.id !== 'files-find' || event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.target.value && isSearch(hooks.current())) {
        event.target.value = '';
        onType('');
      } else leave();
    },
    true,
  );
  // An empty field that nobody uses goes back into its button.
  document.addEventListener('focusout', ({ target }) => {
    if (target.id !== 'files-find' || target.value || !isOpen) return;
    setTimeout(() => {
      if (!isOpen || document.activeElement?.id === 'files-find') return;
      isOpen = false;
      hooks.redraw();
    }, 150);
  });
}
