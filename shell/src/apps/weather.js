import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import {
  dateText,
  degrees,
  distanceText,
  speedText,
  temperature,
  timeText,
} from '../core/region.js';
import { system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { skyIcon } from '../art/sky.js';
import { findCities } from '../data/cities.js';
import {
  currentWeather,
  initWeather,
  isSamePlace,
  onWeather,
  refreshPlaces,
  reloadWeather,
} from '../data/weather.js';
import { rainfall, speed } from '../data/weather-units.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line } from '../shell/menu.js';
import { renderDesktopWidgets } from '../shell/widgets.js';
import { renderWindow, windows } from '../shell/windows.js';
import { demoNote } from './ui.js';

let query = '';
let found = [];
/** The day whose hours are shown, or null for the next 24 hours. */
let chosenDay = null;

const cityList = () =>
  found
    .map(
      ({ name, country }, i) =>
        `<button ${on('weather:choose', i)}><span>${esc(name)}, ${esc(country)}</span></button>`,
    )
    .join('') || (query.length > 1 ? '<p class="empty">No city with this name was found</p>' : '');

/** The list of cities. Someone who had one before there was a list has it there too. */
function places() {
  const { weatherPlace: now } = prefs;
  // An earlier version could write an empty place into the list.
  const list = prefs.weatherPlaces.filter(Boolean);
  return now && !list.some((place) => isSamePlace(place, now)) ? [now, ...list] : list;
}

function cityCard(place, i) {
  const { condition, now, missing, failed } = currentWeather(place);
  const words = failed ? 'No forecast' : missing || condition;
  return `<button class="city" data-place="${i}" ${isSamePlace(place, prefs.weatherPlace) ? 'aria-current="page"' : ''} ${on('weather:show', i)}><span><b>${esc(place.name)}</b><small>${esc(words)}</small></span><strong>${missing ? '' : `${now}°`}</strong></button>`;
}

function sidebar({ city, condition, now }) {
  const search = system
    ? `<label class="search-field">${symbol('search', 2)}<input id="weather-search" placeholder="Search for a city" aria-label="Search for a city" autocomplete="off" value="${esc(query)}"></label>`
    : '';
  const card = system
    ? places().map(cityCard).join('')
    : `<button class="city" aria-current="page" ${on('window:open', 'weather')}><span><b>${esc(city)}</b><small>${esc(condition)}</small></span><strong>${now}°</strong></button>`;
  return `${search}<nav><div id="weather-cities">${cityList()}</div>${card}</nav>`;
}

function missingBody({ city, missing, failed }) {
  const text = prefs.weatherPlace
    ? esc(missing)
    : 'Search for a city on the left. The system never determines your location automatically.';
  const again = failed
    ? `<p><button class="text-button" ${on('weather:reload')}>Try Again</button></p>`
    : '';
  return `<div class="weather-now"><h2>${esc(city)}</h2></div><p class="empty">${text}</p>${again}`;
}

function credit({ time, error }) {
  if (!system) return demoNote('Sample forecast. No weather service is connected.');
  const at = timeText(new Date(time));
  const old = error ? ` ${esc(error)}, so this may be out of date.` : '';
  return demoNote(
    `Weather data from MET Norway (CC BY 4.0), rounded. Updated ${at}, in the time of this computer.${old}`,
  );
}

/** The way of the sun over the day, with a dot where it is now. */
function sunCard({ rise, set, always }) {
  const frame = (value, text, picture = '') =>
    `<section class="weather-card sun-card"><h3>${symbol('sunrise', 2)}Sunrise and sunset</h3><strong>${value}</strong>${picture}<p>${text}</p></section>`;
  if (always)
    return always === 'day'
      ? frame('No sunset', 'The sun does not set here today.')
      : frame('No sunrise', 'The sun does not rise here today.');
  const part = (Date.now() - rise) / (set - rise);
  const isUp = part > 0 && part < 1;
  const angle = Math.PI * (1 - part);
  const dot = isUp
    ? `<circle cx="${(60 + 50 * Math.cos(angle)).toFixed(1)}" cy="${(34 - 30 * Math.sin(angle)).toFixed(1)}" r="4" fill="#ffd23f"/>`
    : '';
  return frame(
    timeText(isUp ? set : rise),
    isUp ? `Sunset. The sun rose at ${timeText(rise)}.` : `Sunrise. Sunset is at ${timeText(set)}.`,
    `<svg viewBox="0 0 120 40" aria-hidden="true"><path d="M10 34a50 30 0 0 1 100 0" fill="none" stroke="#ffffff80" stroke-width="2"/><path d="M2 34h116" stroke="#ffffff59"/>${dot}</svg>`,
  );
}

/** The hours of the chosen day, or the next 24. */
function hourCard(view) {
  const { hours, full } = view;
  const day = full?.find(({ date }) => date.toDateString() === chosenDay);
  const steps =
    day?.steps ??
    full?.flatMap(({ steps: all }) => all).slice(0, 24) ??
    hours.map(([time, icon, degrees]) => ({ time, icon, heat: degrees, text: '' }));
  const title = day
    ? dateText(day.date, { weekday: 'long', month: 'long', day: 'numeric' })
    : 'Hourly forecast';
  const wetter = steps.some(({ wet }) => wet > 0);
  const rows = steps
    .map(
      ({ time, icon, heat, text, wet, wind }) =>
        `<span title="${esc(text)}${wind == null ? '' : `, wind ${speed(wind)}`}">${time}${skyIcon(icon)}<b>${heat}°</b>${wetter ? `<small>${wet > 0 ? rainfall(wet) : ''}</small>` : ''}</span>`,
    )
    .join('');
  const back = day
    ? `<button class="weather-back" ${on('weather:day', '')}>Next 24 Hours</button>`
    : '';
  return `<section class="weather-card full-width"><h3>${symbol('clock', 2)}${title}${back}</h3><div class="hours" data-scroll="weather-hours">${rows}</div></section>`;
}

function render() {
  const view = currentWeather();
  if (system) refreshPlaces(places());
  const frame = { className: 'weather', heading: '', sidebar: sidebar(view) };
  if (view.missing) return { ...frame, body: missingBody(view) };

  const { city, now, condition, high, low, days, full, feels } = view;
  const today = new Date();
  const coldest = Math.min(...days.map(([, from]) => from));
  const range = Math.max(1, Math.max(...days.map(([, , to]) => to)) - coldest);
  const dayRow = ([icon, from, to], i) => {
    const name = i
      ? dateText(new Date(today.getFullYear(), today.getMonth(), today.getDate() + i), {
          weekday: 'short',
        })
      : 'Today';
    const key = full?.[i]?.date.toDateString();
    const wet = full?.[i]?.wet ?? 0;
    const tag = key ? 'button' : 'div';
    return `<${tag} class="day-row" ${key ? `${on('weather:day', key)} aria-pressed="${chosenDay === key}" title="Show the hours of this day"` : ''}><b>${name}</b>${skyIcon(icon)}<span>${from}°</span><i><u style="left:${((from - coldest) / range) * 100}%;right:${100 - ((to - coldest) / range) * 100}%"></u></i><span>${to}°</span>${full ? `<small>${wet >= 0.1 ? rainfall(wet) : ''}</small>` : ''}</${tag}>`;
  };
  const card = ([icon, title, value, text]) =>
    `<section class="weather-card"><h3>${symbol(icon, 2)}${title}</h3><strong>${value}</strong><p>${text}</p></section>`;
  const cards = view.cards ?? [
    ['sun', 'UV index', '4', 'Moderate until evening.'],
    ['wind', 'Wind', speedText(12), 'From the north west.'],
    ['drop', 'Humidity', '48%', `The dew point is ${degrees(11)}°.`],
    ['eye', 'Visibility', distanceText(18), 'Clear view.'],
  ];
  return {
    ...frame,
    body: `<div class="weather-now"><h2>${esc(city)}</h2><strong>${now}°</strong><p>${condition}</p><p>H:${high}°  L:${low}°${feels == null || feels === now ? '' : `  Feels like ${feels}°`}</p></div><div class="weather-grid">
      ${hourCard(view)}
      <section class="weather-card tall"><h3>${symbol('grid', 2)}${days.length}-day forecast</h3>${days.map(dayRow).join('')}</section>
      ${cards.map(card).join('')}${view.sun ? sunCard(view.sun) : ''}
    </div>${credit(view)}`,
  };
}

const cityMenu = (place) =>
  item('Remove City', 'weather:remove', places().indexOf(place), { icon: 'trash' });

export const weather = {
  render,
  menus() {
    const unit = (id, name) => item(name, 'weather:unit', id, { checked: temperature() === id });
    const { weatherPlace: now } = prefs;
    const place = places().find((one) => isSamePlace(one, now));
    return {
      File:
        item('Load Again', 'weather:reload', '', { icon: 'reload', disabled: !now }) +
        (place ? line + cityMenu(place) : ''),
      View: unit('c', 'Celsius') + unit('f', 'Fahrenheit'),
    };
  },
  init() {
    registerActions({
      'weather:choose': (index) => {
        const place = found[index];
        // The second of two quick clicks on the same city.
        if (!place) return;
        query = '';
        found = [];
        chosenDay = null;
        if (!places().some((one) => isSamePlace(one, place)))
          setPref('weatherPlaces', [...places(), place]);
        setPref('weatherPlace', place);
        // Choosing the city that is shown changes nothing, and the list of results has to go too.
        renderWindow('weather');
      },
      'weather:show': (index) => {
        const place = places()[index];
        if (!place) return;
        chosenDay = null;
        setPref('weatherPlace', place);
      },
      'weather:remove': (index) => {
        const gone = places()[index];
        const left = places().filter((place) => place !== gone);
        setPref('weatherPlaces', left);
        if (isSamePlace(gone, prefs.weatherPlace)) setPref('weatherPlace', left[0] ?? null);
      },
      'weather:day': (day) => {
        chosenDay = day === chosenDay ? null : day || null;
        renderWindow('weather');
      },
      'weather:unit': (unit) => setPref('temperature', unit),
      'weather:reload': reloadWeather,
    });
    document.addEventListener('input', ({ target }) => {
      if (target.id !== 'weather-search') return;
      query = target.value;
      found = findCities(query);
      $('#weather-cities').innerHTML = cityList();
    });
    document.addEventListener('keydown', ({ target, key }) => {
      if (target.id === 'weather-search' && key === 'Enter' && found.length)
        runAction('weather:choose', 0);
    });
    addContextMenu('.weather .city[data-place]', ({ dataset }) =>
      cityMenu(places()[dataset.place]),
    );
    onWeather(() => {
      if (windows.has('weather')) renderWindow('weather');
      renderDesktopWidgets();
    });
    initWeather();
  },
};
