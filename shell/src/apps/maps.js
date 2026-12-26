/** Maps: places, what is where, and the way from one to another. The data is OpenStreetMap's. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { findPlaces, findWay, modes, placeAt, readLink } from '../data/map-ask.js';
import { distance, duration, toPlace, toPixels } from '../data/map-math.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { onWindowsChange, openWindow, renderWindow, windows } from '../shell/windows.js';
import {
  draw as drawMap,
  forgetPictures,
  goTo,
  goToAll,
  map,
  placeUnder,
  setLine,
  setPins,
  setView,
  startMap,
  viewNow,
  zoomBy,
} from './map-view.js';
import { segmented, sidebarNav, toolGroup } from './ui.js';

const APP = 'maps';
const SAVED = 200;

const state = {
  query: '',
  /** null while they are on their way. */
  found: [],
  asked: '',
  /** The place whose card is open. */
  place: null,
  /** Both ends of a way, as text and as places, or null when no way is wanted. */
  way: null,
  problem: '',
  offline: '',
};
let menuAt = null;
let saver = null;

const draw = () => renderWindow(APP);
const isSame = (a, b) => a.lat === b.lat && a.lon === b.lon;
const saved = (place) => prefs.mapPlaces.find((one) => isSame(one, place));
const plain = ({ name, more, lat, lon }) => ({ name, more, lat, lon });

/** Every place has one pin. The open one lies on top. */
function pinsNow() {
  const { way, place, found } = state;
  if (way) return [way.from && { ...way.from, kind: 'start' }, way.to].filter(Boolean);
  const own = prefs.mapPlaces.filter((one) => !place || !isSame(one, place));
  const others = (found ?? []).filter((one) => !saved(one) && (!place || !isSame(one, place)));
  return [
    ...others.map((one) => ({ ...one, kind: 'found' })),
    ...own.map((one) => ({ ...one, kind: 'saved' })),
    ...(place ? [place] : []),
  ];
}

function refreshPins() {
  setPins(pinsNow());
  setLine(state.way?.result?.line ?? []);
}

/* ---------- Places ---------- */

/** The corners of what is shown, so that places there come first. */
function shownPart() {
  const view = viewNow();
  const [x, y] = toPixels(view, view.zoom);
  const [w, h] = [map.clientWidth / 2, map.clientHeight / 2];
  return [toPlace([x - w, y - h], view.zoom), toPlace([x + w, y + h], view.zoom)];
}

async function search(words) {
  const wanted = words.trim();
  if (!wanted) return;
  Object.assign(state, { query: wanted, found: null, asked: wanted, place: null, way: null });
  state.problem = '';
  draw();
  refreshPins();
  let found = [];
  try {
    found = await findPlaces(wanted, shownPart());
  } catch ({ message }) {
    state.problem = message;
  }
  if (state.asked !== wanted) return;
  state.found = found;
  // Another place or the directions were opened meanwhile, and they stay.
  if (state.way || state.place) {
    refreshPins();
    return draw();
  }
  if (found.length === 1) show(found[0]);
  else {
    refreshPins();
    if (found.length) goToAll(found, 15);
    draw();
  }
}

function show(place, zoom) {
  Object.assign(state, { place, way: null });
  if (place.box && !zoom) goToAll(place.box, 17);
  else goTo({ lat: place.lat, lon: place.lon, zoom: zoom ?? Math.max(14, viewNow().zoom) });
  refreshPins();
  draw();
}

async function whatIsHere() {
  const point = menuAt;
  if (!point) return;
  const waiting = { name: 'Searching…', more: '', ...point };
  Object.assign(state, { place: waiting, way: null });
  refreshPins();
  draw();
  const place = await placeAt(point, viewNow().zoom).catch(() => ({
    ...{ name: `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`, more: '' },
    ...point,
  }));
  if (state.place !== waiting) return;
  state.place = place;
  refreshPins();
  draw();
}

function save() {
  const { place } = state;
  if (!place) return;
  const old = saved(place);
  setPref(
    'mapPlaces',
    old
      ? prefs.mapPlaces.filter((one) => one !== old)
      : [plain(place), ...prefs.mapPlaces].slice(0, SAVED),
  );
  refreshPins();
}

/* ---------- Ways ---------- */

function startWay(end = {}) {
  const to = end.to ?? null;
  const from = end.from ?? null;
  state.way = { from, to, fromText: from?.name ?? '', toText: to?.name ?? '', mode: 'car' };
  Object.assign(state, { place: null, problem: '' });
  refreshPins();
  draw();
  $(from ? '#maps-to' : '#maps-from')?.focus();
}

/** Someone can write "Home" when a place with this name is saved. */
async function endOf(text, known) {
  if (known && known.name === text) return known;
  const wanted = text.trim().toLowerCase();
  const own = prefs.mapPlaces.find(({ name }) => name.toLowerCase() === wanted);
  const place = own ?? (await findPlaces(text.trim(), shownPart()))[0];
  if (!place) throw new Error(`“${text.trim()}” was not found`);
  return place;
}

/** Changes what is asked for. An answer that is still on its way belongs to the old question. */
const changeWay = (parts) => Object.assign(state.way, parts, { busy: null, result: null });

async function getWay() {
  const { way } = state;
  if (!way?.fromText.trim() || !way.toText.trim() || way.busy) return;
  const mine = {};
  Object.assign(way, { busy: mine, result: null });
  state.problem = '';
  draw();
  let answer;
  try {
    const from = await endOf(way.fromText, way.from);
    if (way.busy !== mine) return;
    const to = await endOf(way.toText, way.to);
    if (way.busy !== mine) return;
    const result = await findWay(from, to, way.mode);
    answer = { from, to, fromText: from.name, toText: to.name, result };
  } catch ({ message }) {
    if (state.way === way && way.busy === mine) state.problem = message;
  }
  if (way.busy !== mine) return;
  Object.assign(way, answer, { busy: null });
  if (state.way !== way) return;
  refreshPins();
  if (way.result)
    goToAll(
      way.result.line.map(([lon, lat]) => ({ lat, lon })),
      17,
    );
  draw();
}

/* ---------- The window ---------- */

const row = (place, action, value, icon) =>
  `<button class="map-row" ${on(action, value)}>${symbol(icon)}<span><b dir="auto">${esc(place.name)}</b><small dir="auto">${esc(place.more)}</small></span></button>`;

function placeCard(place) {
  const isSaved = saved(place);
  return `<section class="map-card"><h2 dir="auto">${esc(place.name)}</h2><p dir="auto">${esc(place.more)}</p><div><button class="text-button primary" ${on('maps:way-to')}>Directions</button><button class="text-button" ${on('maps:save')}>${isSaved ? 'Remove' : 'Save'}</button><button class="text-button" ${on('maps:copy')} title="Copy a link to this place">Copy Link</button></div></section>`;
}

function wayCard(way) {
  const { result, busy, mode } = way;
  const field = (id, value, label) =>
    `<input id="maps-${id}" value="${esc(value)}" placeholder="${label}" aria-label="${label}" autocomplete="off" spellcheck="false" dir="auto">`;
  const steps = result?.steps
    .map(
      ({ text, meters }, i) =>
        `<li><button ${on('maps:step', i)}><span>${esc(text)}</span><small>${meters > 0 ? distance(meters) : ''}</small></button></li>`,
    )
    .join('');
  return `<section class="map-card way"><header><h2>Directions</h2><button ${on('maps:way-close')} aria-label="Close" title="Close">${symbol('close', 2)}</button></header><div class="map-ends"><div>${field('from', way.fromText, 'From')}${field('to', way.toText, 'To')}</div><button ${on('maps:way-turn')} aria-label="Swap" title="Swap">${symbol('swap', 2)}</button></div>${segmented(
    'maps:mode',
    Object.entries(modes).map(([id, [name]]) => [id, name]),
    mode,
  )}${result ? `<p class="map-sum"><b>${duration(result.seconds)}</b> ${distance(result.meters)}</p>${mode === 'car' ? '<p class="map-hint">Current traffic is not included.</p>' : ''}` : `<button class="text-button primary" ${on('maps:way-go')} ${busy ? 'disabled' : ''}>${busy ? 'Searching…' : 'Show the Way'}</button>`}</section>${steps ? `<ol class="map-steps">${steps}</ol>` : ''}`;
}

function sidebar() {
  const { way, place, found, asked, problem } = state;
  const search = `<div class="search-field">${symbol('search', 2)}<input type="search" id="maps-find" value="${esc(state.query)}" placeholder="Search, then press Enter" aria-label="Search for a place" autocomplete="off" spellcheck="false" dir="auto"></div>`;
  const trouble = problem ? `<p class="empty">${esc(problem)}</p>` : '';
  // The two pages have a key, so that no part of one is taken for a part of the other.
  if (way) return `${search}${sidebarNav(`<div data-key="way">${wayCard(way)}${trouble}</div>`)}`;
  const results = asked
    ? found === null
      ? '<p class="empty">Searching…</p>'
      : found.map((one, i) => row(one, 'maps:found', i, 'place')).join('') ||
        trouble ||
        '<p class="empty">Nothing was found for these words.</p>'
    : '';
  const own = prefs.mapPlaces.map((one, i) => row(one, 'maps:saved', i, 'pin')).join('');
  return `${search}${sidebarNav(
    `<div data-key="places">${place ? placeCard(place) : ''}${results && !(place && found?.length === 1) ? `<h3>Found</h3>${results}` : ''}${own ? `<h3>Saved</h3>${own}` : ''}${!place && !results && !own ? '<p class="empty">Search for a town, a street or a shop. A right-click on the map says what is at that place.</p>' : ''}</div>`,
  )}`;
}

function render() {
  const { offline } = state;
  return {
    className: 'maps',
    sidebar: sidebar(),
    title: '',
    tools: `${toolGroup([{ action: 'maps:way', label: 'Directions', icon: 'route' }])}${toolGroup([
      { action: 'maps:zoom', value: -1, label: 'Zoom out', icon: 'minus' },
      { action: 'maps:zoom', value: 1, label: 'Zoom in', icon: 'plus' },
    ])}`,
    body: `${system ? '' : '<p class="empty map-off">The map only works in the installed system.</p>'}${offline ? `<p class="map-offline">${esc(offline)}<button class="text-button" ${on('maps:again')}>Try Again</button></p>` : ''}<p class="map-credit">© <a href="https://www.openstreetmap.org/copyright" ${on('mail:go', 'https://www.openstreetmap.org/copyright')}>OpenStreetMap</a> contributors</p>`,
    ready(element) {
      const body = $('.body', element);
      if (!system) return;
      if (map.parentElement === body) return drawMap();
      body.prepend(map);
      refreshPins();
    },
  };
}

const linkOf = ({ lat, lon }) =>
  `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=${Math.round(viewNow().zoom)}/${lat}/${lon}`;

/** What other apps ask for: words, or a link that names a place. */
function open(what) {
  const isOpen = windows.has(APP);
  openWindow(APP);
  const link = /^geo:/i.test(what) ? readLink(what) : { words: what };
  if (!link) throw new Error('This link does not contain a place.');
  // The window has its size only after it was drawn.
  const go = () => {
    if (!link.place) return search(link.words);
    Object.assign(state, { query: '', asked: '', found: [], problem: '' });
    show(link.place, link.zoom);
  };
  if (isOpen) go();
  else requestAnimationFrame(go);
}

export const maps = {
  render,
  menus: () => ({
    File:
      item('Directions', 'maps:way', '', { keys: '⌘R', icon: 'route' }) +
      item(
        state.place && saved(state.place) ? 'Remove from Saved' : 'Save Place',
        'maps:save',
        '',
        {
          keys: '⌘D',
          disabled: !state.place,
        },
      ),
    Edit:
      item('Find a Place', 'maps:find', '', { keys: '⌥⌘F', icon: 'search' }) +
      item('Copy Link', 'maps:copy', '', { disabled: !state.place }),
    View:
      item('Zoom In', 'maps:zoom', 1, { keys: '⌘+' }) +
      item('Zoom Out', 'maps:zoom', -1, { keys: '⌘-' }) +
      line +
      item('Open in Browser', 'maps:browser', ''),
  }),
  init() {
    setView(prefs.mapView);
    startMap({
      moved(view) {
        clearTimeout(saver);
        const { lat, lon, zoom } = view;
        saver = setTimeout(() => setPref('mapView', { lat, lon, zoom }), 800);
      },
      pin(i) {
        const place = pinsNow()[i];
        if (place && !state.way) show({ ...place, box: undefined }, viewNow().zoom);
      },
      problem(text) {
        if (state.offline === text) return;
        state.offline = text;
        draw();
      },
    });
    let wasOpen = false;
    onWindowsChange(() => {
      const isOpen = windows.has(APP);
      if (isOpen && !wasOpen && system) call('maps.tidy').catch(() => {});
      if (!isOpen && wasOpen) forgetPictures();
      wasOpen = isOpen;
    });
    registerActions({
      'maps:go': open,
      'maps:find': () => $('#maps-find')?.select(),
      'maps:found': (i) => show(state.found[i]),
      'maps:saved': (i) => show(prefs.mapPlaces[i]),
      'maps:save': save,
      'maps:zoom': (steps) => zoomBy(Number(steps)),
      'maps:again'() {
        state.offline = '';
        draw();
        drawMap();
      },
      'maps:here': whatIsHere,
      'maps:way': () => (state.way ? $('#maps-from')?.focus() : startWay({ to: state.place })),
      'maps:way-to': () => startWay({ to: state.place }),
      'maps:way-here': (which) => {
        const point = {
          name: menuAt.lat.toFixed(5) + ', ' + menuAt.lon.toFixed(5),
          more: '',
          ...menuAt,
        };
        const { way } = state;
        if (!way) return startWay({ [which]: point });
        changeWay({ [which]: point, [`${which}Text`]: point.name });
        refreshPins();
        draw();
        getWay();
      },
      'maps:way-turn'() {
        const { way } = state;
        const { from, to, fromText, toText } = way;
        const had = way.result || way.busy;
        changeWay({ from: to, to: from, fromText: toText, toText: fromText });
        draw();
        if (had) getWay();
      },
      'maps:way-close'() {
        state.way = null;
        state.problem = '';
        refreshPins();
        draw();
      },
      'maps:way-go': getWay,
      'maps:mode'(mode) {
        const had = state.way.result || state.way.busy;
        changeWay({ mode });
        draw();
        if (had) getWay();
      },
      'maps:step'(i) {
        const { lat, lon } = state.way.result.steps[i];
        goTo({ lat, lon, zoom: Math.max(16, viewNow().zoom) });
      },
      'maps:copy': () =>
        navigator.clipboard.writeText(linkOf(state.place)).then(
          () => notify(APP, 'The link was copied', state.place.name),
          () => notify(APP, 'It was not copied', 'The link could not be copied.'),
        ),
      'maps:browser': () => call('web.open', linkOf(state.place ?? viewNow())).catch(() => {}),
    });
    addContextMenu('.map-view', () => {
      if (!menuAt) return '';
      return (
        item('What Is Here?', 'maps:here', '', { icon: 'info' }) +
        line +
        item('Directions from Here', 'maps:way-here', 'from') +
        item('Directions to Here', 'maps:way-here', 'to')
      );
    });
    map.addEventListener('contextmenu', (event) => (menuAt = placeUnder(event)), true);
    document.addEventListener('input', ({ target }) => {
      if (target.id === 'maps-find') state.query = target.value;
      for (const end of ['from', 'to'])
        if (target.id === `maps-${end}` && state.way) {
          const had = state.way.result || state.way.busy;
          changeWay({ [`${end}Text`]: target.value });
          if (had) {
            setLine([]);
            draw();
          }
        }
    });
    document.addEventListener('keydown', ({ key, target }) => {
      if (key !== 'Enter') return;
      if (target.id === 'maps-find') search(target.value);
      if (target.id === 'maps-from' || target.id === 'maps-to') getWay();
    });
  },
};
