/**
 * What Search finds beside apps and settings: answers, files, things in the user's apps, and
 * actions. Files come later than the rest, because the computer looks for them while one waits.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { appIcon, symbol } from '../art/icons.js';
import { kindOf, smallPicture } from '../apps/previews.js';
import { appName, iconFor } from '../data/apps.js';
import { placeIdOf } from '../data/automation-apps.js';
import { askRates } from '../data/currencies.js';
import { readRecents } from '../apps/file-places.js';
import { findFiles } from '../data/find-files.js';
import { addPlace, fillPlace, folders, pathOf, refOf, wayOf } from '../data/folders.js';
import { asWritten, isGivenItem } from '../data/given-names.js';
import { findOwn } from '../data/own-things.js';
import { quickActions } from '../data/quick-actions.js';
import { answerTo } from '../data/quick-answers.js';
import { emptyQuery, fold, isBlank, readText, specOf } from '../data/searches.js';
import { addContextMenu } from './context-menu.js';
import { item as menuItem, line } from './menu.js';
import { notify } from './notifications.js';
import { closeLayer } from './overlays.js';

/** The kinds above the results. Their keys are ⌘1 to ⌘5. */
export const searchKinds = [
  ['all', 'All'],
  ['apps', 'Apps'],
  ['files', 'Files'],
  ['actions', 'Actions'],
  ['settings', 'Settings'],
];

const LETTERS = 2;
/** Somebody who types is waited for, so that not every letter starts a search. */
const WAIT = 160;
const MOST = 40;
/** What was found is a place like a folder, so that its files can be used as anywhere else. */
const PLACE = 'found-by-search';
const looking = { text: '', isBusy: false, stop: () => {}, timer: null };
let redraw = () => {};

/* ---------- Files ---------- */

const fileRows = (place, most) =>
  (folders[place]?.items ?? []).slice(0, most).map((item) => ({
    action: 'finds:open',
    value: refOf(place, item),
    icon: `<i class="find-icon">${smallPicture(item)}</i>`,
    title: item.name,
    isGiven: isGivenItem(item),
    detail: `${kindOf(item)} · ${wayOf(place, item)}`,
  }));

/** Looks for files with these words. What was found for the words before stays until then. */
function look(text) {
  if (looking.text === text) return;
  stopLooking();
  looking.text = text;
  const query = { ...emptyQuery, text, where: 'home', by: prefs.searchInside ? 'all' : 'name' };
  if (!prefs.searchFiles || text.length < LETTERS || isBlank(query)) {
    return fillPlace(PLACE, []);
  }
  looking.isBusy = true;
  looking.timer = setTimeout(() => {
    looking.stop = findFiles(
      specOf(query, { hidden: prefs.filesHidden, skip: prefs.searchSkips }),
      ({ items, isDone }) => {
        // The panel was closed, and nobody waits any more.
        if (!$('#results')) return stopLooking();
        if (items.length || isDone) fillPlace(PLACE, items);
        looking.isBusy = !isDone;
        redraw();
      },
      MOST,
    );
  }, WAIT);
}

export function stopLooking() {
  clearTimeout(looking.timer);
  looking.stop();
  Object.assign(looking, { text: '', isBusy: false, stop: () => {} });
}

/** The files that were opened last are there before anything is typed. */
export async function loadRecent() {
  addPlace(PLACE, { name: 'Search', mark: 'search', look: 'search' });
  if (!prefs.searchRecent) return;
  await readRecents();
  redraw();
}

/* ---------- Rows ---------- */

const mark = (name) => `<i class="find-icon mark">${symbol(name)}</i>`;
const answerRow = ({ kind, title, detail, copy }) => ({
  action: kind === 'ask' ? 'finds:rates' : 'finds:copy',
  value: copy ?? '',
  icon: kind === 'time' ? iconFor('clock') : iconFor('calculator'),
  title,
  detail: copy ? `${detail} · Return copies it` : detail,
  isAnswer: true,
});

const actionRow = ({ name, symbol: picture, action, value, app }) => ({
  action: 'finds:do',
  value: [action, app ?? '', value].join(' '),
  icon: app ? iconFor(app) : mark(picture),
  title: name,
  detail: app ? appName(app) : 'Action',
});

/** Whether a text has all words, however they are written: "wifi" is also "Wi-Fi". */
export function hasWords(text, words) {
  const folded = fold(text);
  const letters = folded.replace(/[^\p{L}\p{N}]/gu, '');
  return words.every((word) => folded.includes(word) || letters.includes(word));
}

export const wordsOf = (text) => fold(text).split(/\s+/).filter(Boolean);

/** The automations of the user, which Return starts. */
const findAutomations = (words) =>
  prefs.automations
    .filter(({ name, steps }) => steps.length && hasWords(name, words))
    .map((one) => ({
      action: 'finds:do',
      value: `automations:run  ${one.id}`,
      icon: iconFor(placeIdOf(one)),
      title: one.name,
      detail: 'Automation',
    }));

function findActions(words) {
  const has = ({ name, words: more }) => hasWords(`${name} ${more}`, words);
  const start = ({ name }) => (name.toLowerCase().startsWith(words[0] ?? '') ? 0 : 1);
  const actions = quickActions()
    .filter(has)
    .sort((a, b) => start(a) - start(b));
  return [...findAutomations(words), ...actions.map(actionRow)];
}

const ownRow = ({ app, title, detail, action, value }) => ({
  action: 'finds:do',
  value: [action, app, value].join(' '),
  icon: iconFor(app),
  title,
  detail,
});

const webRows = (text) => [
  {
    action: 'finds:web',
    value: text,
    icon: appIcon('look', '#0a84ff', true),
    title: `Search the web for “${text}”`,
    detail: 'Opens in your browser',
  },
  ...(/^\p{L}[\p{L}'’-]+$/u.test(text)
    ? [
        {
          action: 'finds:word',
          value: text,
          icon: appIcon('look', '#ff9500', true),
          title: `Look up “${text}”`,
          detail: 'Wiktionary, a free dictionary on the web',
        },
      ]
    : []),
];

/**
 * Everything that is shown, in parts: [{ name, rows }]. `own` are the apps and settings that were
 * found already.
 */
export function findAll(text, kind, own) {
  const query = text.trim();
  const words = wordsOf(query);
  const is = (...kinds) => kinds.includes(kind);
  const apps = own.filter(({ action }) => action !== 'settings:open');
  const settings = own.filter(({ action }) => action === 'settings:open');
  if (is('all', 'files')) look(query);
  else stopLooking();
  if (!query) {
    if (is('actions')) return [{ name: 'Actions', rows: findActions([]) }];
    if (is('apps')) return [{ name: 'Apps', rows: apps }];
    if (is('settings')) return [{ name: 'Settings', rows: settings }];
    const rows = prefs.searchRecent ? fileRows('recents', is('files') ? 12 : 5) : [];
    return [{ name: 'Recent', rows }];
  }
  const actions = findActions(words);
  if (is('apps')) return [{ name: 'Apps', rows: apps }];
  if (is('settings')) return [{ name: 'Settings', rows: settings }];
  if (is('actions')) return [{ name: 'Actions', rows: actions }];
  const most = is('files') ? 20 : 5;
  const hasMore = is('files') || (folders[PLACE]?.items.length ?? 0) > most;
  const all = {
    action: 'finds:all',
    value: query,
    icon: iconFor('files'),
    title: 'Show All in Files',
    detail: 'With filters for kind, date, size and tag',
  };
  const files = [...fileRows(PLACE, most), ...(hasMore && prefs.searchFiles ? [all] : [])];
  if (is('files')) return [{ name: 'Files', rows: files }];
  const answer = answerTo(query);
  // Typed filters such as "kind:pdf" are only about files.
  const isFilter = readText(query).words.length < words.length;
  return [
    { name: '', rows: answer ? [answerRow(answer)] : [] },
    { name: 'Apps and Settings', rows: own.slice(0, answer ? 3 : 5) },
    { name: 'Actions', rows: actions.slice(0, 3) },
    { name: 'Files', rows: files },
    { name: 'In Your Apps', rows: prefs.searchOwn && !isFilter ? findOwn(words).map(ownRow) : [] },
    { name: 'On the Web', rows: prefs.searchWeb && !isFilter ? webRows(query) : [] },
  ];
}
export const isLooking = () => looking.isBusy;

/* ---------- Earlier searches ---------- */

/** Only until the computer is turned off, and nowhere on the disk. */
const earlier = [];
let step = -1;
export function rememberSearch(text) {
  const words = text.trim();
  step = -1;
  if (!words) return;
  const at = earlier.indexOf(words);
  if (at >= 0) earlier.splice(at, 1);
  earlier.unshift(words);
  earlier.length = Math.min(earlier.length, 30);
}
/** What was typed before, or null. `way` is 1 for older ones. */
export function earlierSearch(way) {
  const next = step + way;
  if (next < -1 || next >= earlier.length) return null;
  step = next;
  return earlier[step] ?? '';
}
export const isStepping = () => step >= 0;
export const stopStepping = () => (step = -1);

/* ---------- Doing it ---------- */

const web = (address) =>
  system
    ? call('web.open', address).catch(({ message }) => notify('browser', 'The web', message))
    : window.open(address, '_blank', 'noopener');

const fileMenu = ({ dataset: { value } }) =>
  menuItem('Open', 'finds:open', value) +
  menuItem('Show in Folder', 'finds:show', value, { keys: '⌘↩', icon: 'folder' }) +
  menuItem('Quick Look', 'finds:look', value, { icon: 'eye' }) +
  line +
  menuItem('Copy Path', 'finds:copy-path', value, { icon: 'copy' });

export function initFinds(draw) {
  redraw = draw;
  addContextMenu('#results [data-action="finds:open"]', fileMenu);
  registerActions({
    'finds:open': (ref) => (closeLayer(), runAction('files:open-one', ref)),
    'finds:show': (ref) => (closeLayer(), runAction('files:show-path', pathOf(ref))),
    'finds:look': (ref) => runAction('files:look', ref),
    'finds:copy-path': (ref) => (closeLayer(), runAction('files:copy-path', ref)),
    'finds:all': (text) => {
      closeLayer();
      runAction('files:search', text);
    },
    'finds:copy': (text) => {
      closeLayer();
      navigator.clipboard?.writeText(text).catch(() => {});
      notify('calculator', text, 'Copied');
    },
    'finds:rates': async () => {
      setPref('askRates', true);
      const isKnown = await askRates();
      if (!isKnown) notify('calculator', 'Exchange rates', 'open.er-api.com does not respond.');
      redraw();
    },
    'finds:do': (what) => {
      const [action, app, ...value] = what.split(' ');
      closeLayer();
      if (app) runAction('dock:open', app);
      // The window has to be on the page before something in it is used.
      setTimeout(() => runAction(action, value.join(' ')), app ? 60 : 0);
    },
    'finds:web': (text) => (
      closeLayer(),
      web(`https://www.google.com/search?q=${encodeURIComponent(text)}`)
    ),
    'finds:word': (text) => (
      closeLayer(),
      web(`https://en.wiktionary.org/wiki/${encodeURIComponent(text.toLowerCase())}`)
    ),
  });
}

export const kindChips = (now) =>
  searchKinds
    .map(
      ([id, name], i) =>
        `<button ${on('finds:kind', id)} aria-pressed="${id === now}" title="${name} (⌘${i + 1})">${name}</button>`,
    )
    .join('');
export const rowMarkup = (row, isChosen) =>
  `<button ${on(row.action, row.value)} class="${isChosen ? 'selected' : ''}${row.isAnswer ? ' answer' : ''}">${row.icon}<span><span${asWritten(row.isGiven)}>${esc(row.title)}</span><small>${esc(row.detail)}</small></span></button>`;
