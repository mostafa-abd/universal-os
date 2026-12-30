import { registerActions } from '../core/actions.js';
import { monthGrid, isSameDay } from '../core/calendar.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { dateText, firstDay, hoursBetween, timeText, weekNumber } from '../core/region.js';
import { status, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { skyIcon } from '../art/sky.js';
import { isAppLocked, locksAreKnown, onAppLocksChange } from '../data/app-locks.js';
import { byTime } from '../data/reminders.js';
import { currentWeather } from '../data/weather.js';
import { cityOf } from '../data/zones.js';
import { initMoreWidgets, moreWidgets } from './more-widgets.js';
import { closePopovers } from './overlays.js';

export function miniMonth(now, date = now) {
  const weeks = monthGrid(date.getFullYear(), date.getMonth(), firstDay());
  const number = (week) =>
    prefs.weekNumbers ? `<th class="week-number">${weekNumber(week[3].date)}</th>` : '';
  const rows = weeks
    .map(
      (week) =>
        `<tr>${number(week)}${week.map((c) => `<td class="${isSameDay(c.date, now) ? 'today' : ''} ${c.inMonth ? '' : 'outside'}"><span>${c.day}</span></td>`).join('')}</tr>`,
    )
    .join('');
  return `<table class="mini-month"><tr>${prefs.weekNumbers ? '<th></th>' : ''}${weeks[0].map(({ date: day }) => `<th>${dateText(day, { weekday: 'narrow' })}</th>`).join('')}</tr>${rows}</table>`;
}

export function calendarWidget() {
  const now = new Date();
  return `<button class="widget calendar-widget" ${on('window:open', 'calendar')} aria-label="Calendar"><b>${dateText(now, { month: 'long' }).toUpperCase()}</b>${miniMonth(now)}</button>`;
}

export function weatherWidget(wide = false) {
  const { city, now, condition, icon, hours, missing } = currentWeather();
  const open = `<button class="widget weather-widget ${wide ? 'wide' : ''}" ${on('window:open', 'weather')}`;
  if (missing)
    return `${open} aria-label="Weather"><b>${esc(city)}</b><span>${esc(missing)}</span></button>`;
  const strip = wide
    ? `<div class="hours">${hours.map(([time, sky, degrees]) => `<span>${time}${skyIcon(sky)}${degrees}°</span>`).join('')}</div>`
    : `${skyIcon(icon)}<span>${condition}</span>`;
  return `${open} aria-label="Weather${system ? '' : ', sample data'}"><b>${esc(city)}</b><strong>${now}°</strong>${strip}</button>`;
}

export function remindersWidget() {
  const locked = isAppLocked('reminders');
  if (locked || !locksAreKnown())
    return `<button class="widget reminders-widget wide" ${on('window:open', 'reminders')} aria-label="Reminders"><span class="count"><strong>${locked ? symbol('lock') : ''}</strong><b>Reminders</b></span><span class="items"><span class="none">${locked ? 'Locked' : ''}</span></span></button>`;
  const open = byTime(prefs.reminders.filter((item) => !item.done));
  return `<button class="widget reminders-widget wide" ${on('window:open', 'reminders')} aria-label="Reminders"><span class="count"><strong>${open.length}</strong><b>Reminders</b></span><span class="items">${
    open
      .slice(0, 4)
      .map((item) => `<span>${esc(item.text)}</span>`)
      .join('') || '<span class="none">All done</span>'
  }</span></button>`;
}

/** The hands are turned by CSS, so the clock costs no script time. */
function clockWidget() {
  const now = new Date();
  const seconds = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
  const hand = (name, period) =>
    `<i class="${name}" style="animation-delay:-${seconds % period}s"></i>`;
  const numbers = Array.from({ length: 12 }, (_, i) => {
    const angle = ((i + 1) * Math.PI) / 6;
    return `<span style="left:${50 + 39 * Math.sin(angle)}%;top:${50 - 39 * Math.cos(angle)}%">${i + 1}</span>`;
  }).join('');
  return `<button class="widget clock-widget" ${on('window:open', 'clock')} aria-label="Clock"><span class="dial">${numbers}${hand('hour', 43200)}${hand('minute', 3600)}${hand('second', 60)}</span></button>`;
}

function worldWidget() {
  const now = new Date();
  const cities = prefs.clocks.slice(0, 4).map((zone) => {
    const hours = hoursBetween(zone, now);
    const sign = hours > 0 ? '+' : hours < 0 ? '−' : '±';
    return `<span><b>${esc(cityOf(zone))}</b><time>${esc(timeText(now, { zone }))}</time><small>${sign}${Math.abs(hours)} h</small></span>`;
  });
  return `<button class="widget world-widget wide" ${on('settings:open', 'time')} aria-label="World Clock">${cities.join('') || '<span class="none">Choose cities in Date &amp; Time</span>'}</button>`;
}

function batteryWidget() {
  const charge = system ? status()?.battery?.charge : 86;
  const ring =
    charge == null
      ? ''
      : `<circle class="value" cx="40" cy="40" r="32" pathLength="100" style="stroke-dasharray:${charge} 100"/>`;
  const label = charge == null ? 'None' : `${charge}%`;
  return `<button class="widget battery-widget" ${on('settings:open', 'battery')} aria-label="Battery, ${system ? '' : 'sample level '}${label}"><svg viewBox="0 0 80 80"><circle cx="40" cy="40" r="32"/>${ring}</svg><strong>${label}</strong></button>`;
}

const gallery = {
  calendar: ['Calendar', calendarWidget],
  weather: ['Weather', () => weatherWidget()],
  reminders: ['Reminders', remindersWidget],
  clock: ['Clock', clockWidget],
  world: ['World Clock', worldWidget],
  battery: ['Battery', batteryWidget],
  ...moreWidgets,
};

let editing = false;

const shownWidgets = () => prefs.widgets.filter((id) => gallery[id]);

/** The markup of each widget as it was drawn. */
let drawn = [];

/** Only a widget that shows something else is drawn again, so the others never blink. */
export function renderDesktopWidgets() {
  const place = $('#widgets');
  const next = shownWidgets().map((id) => {
    const html = gallery[id][1]();
    if (!editing) return html;
    const wide = / wide["\s]/.test(html) ? 'wide' : '';
    return `<div class="widget-slot ${wide}">${html}<button class="remove" ${on('widgets:remove', id)} aria-label="Remove ${gallery[id][0]}">${symbol('minus', 3)}</button></div>`;
  });
  if (next.length !== drawn.length || place.children.length !== next.length)
    place.innerHTML = next.join('');
  else
    next.forEach((html, i) => {
      if (html !== drawn[i]) place.children[i].outerHTML = html;
    });
  drawn = next;
  if (editing) renderGallery();
}

function renderGallery() {
  const rest = Object.entries(gallery).filter(([id]) => !prefs.widgets.includes(id));
  $('#widget-gallery').innerHTML = `<div class="choices">${
    rest
      .map(
        ([id, [name, draw]]) =>
          `<div class="choice"><div inert>${draw()}</div><button ${on('widgets:add', id)} aria-label="Add ${name}">${symbol('plus', 3)}</button><small>${name}</small></div>`,
      )
      .join('') || '<p class="empty">Every widget is on the desktop</p>'
  }</div><footer><span>Choose a widget to put it on the desktop.</span><button class="primary" ${on('widgets:done')}>Done</button></footer>`;
}

function setEditing(value) {
  editing = value;
  document.body.classList.toggle('editing-widgets', value);
  $('#widget-gallery').hidden = !value;
  renderDesktopWidgets();
}

export function initWidgets() {
  onAppLocksChange(renderDesktopWidgets);
  initMoreWidgets(renderDesktopWidgets);
  registerActions({
    'widgets:edit': () => (closePopovers(), setEditing(true)),
    'widgets:done': () => setEditing(false),
    'widgets:add': (id) => setPref('widgets', [...prefs.widgets, id]),
    'widgets:remove': (id) =>
      setPref(
        'widgets',
        prefs.widgets.filter((other) => other !== id),
      ),
  });
  document.addEventListener('keydown', (event) => {
    if (editing && event.key === 'Escape') setEditing(false);
  });
}
