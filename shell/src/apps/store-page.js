/** The page of one app: what it is, what it needs, what it may do, and which versions run here. */
import { symbol } from '../art/icons.js';
import { esc, on } from '../core/dom.js';
import { dateText, decimal, numberText } from '../core/region.js';
import { system } from '../core/system.js';
import { appName, iconFor } from '../data/apps.js';
import { describeRights, rightsOf, rightsOfWords } from '../data/app-rights.js';
import { arriving } from '../data/arrivals.js';
import { canStart, findApp, rate, sources, versionName, wayOf, ways } from '../data/catalog.js';
import { formatBytes } from '../data/home-files.js';
import { entryId, flathubId, windowsId } from '../data/store-ids.js';
import { otherVersions, storeDetails } from '../data/live-apps.js';
import { planApp, showWindowsProgram } from '../data/real-apps.js';
import { systemApps } from '../data/system-apps.js';
import { testOf } from '../data/tested.js';
import { uosEntry, uosKinds } from '../data/uos-store.js';
import {
  getButton,
  heart,
  installedAs,
  problem,
  rating,
  readable,
  rows,
  section,
  status,
} from './store-parts.js';

/** Paragraphs that are shown before "More". */
const SHORT = 4;
let isLong = false;
export const showAll = () => (isLong = true);
export const showLess = () => (isLong = false);

const day = (time) => dateText(new Date(time), { day: 'numeric', month: 'short', year: 'numeric' });
const count = (number) =>
  number >= 1e6
    ? `${decimal(number / 1e6, 1)}M`
    : number >= 1e4
      ? `${Math.round(number / 1e3)}K`
      : numberText(number);

/** Everything that is asked for the page, as far as it is there. */
function ask(id) {
  const app = findApp(id);
  if (!system || !app || systemApps[id]) return {};
  const winget = windowsId(id);
  const page = arriving(`page ${id}`, () =>
    wayOf(app) === 'web' || entryId(id) ? Promise.resolve(null) : storeDetails(id),
  );
  const program = winget ? arriving(`program ${id}`, () => showWindowsProgram(winget)) : {};
  const plan =
    flathubId(id) && !installedAs(id) ? arriving(`plan ${id}`, () => planApp(flathubId(id))) : {};
  const looks = app.source === 'apple' || !canStart(app);
  const others = looks ? arriving(`versions ${id}`, () => otherVersions(id)) : {};
  return { page, program, plan, others };
}

const fact = (title, value, detail = '') =>
  value
    ? `<div class="fact"><small>${title}</small><b>${esc(value)}</b>${detail ? `<small>${esc(detail)}</small>` : '<small>&nbsp;</small>'}</div>`
    : '';

/** The most important numbers in one line, as in every store. */
function facts(id, app, { page, program, plan }) {
  const about = page?.value;
  const test = testOf(id);
  const size = plan?.value?.disk ?? about?.disk ?? program?.value?.installer?.size;
  const load = plan?.value?.download ?? about?.download;
  const isInstaller = !plan?.value && !about?.disk && program?.value;
  const parts = plan?.value ? plan.value.disk - plan.value.app : 0;
  const { value: stars = 0, count: votes = 0 } = about?.rating ?? {};
  return [
    fact(
      isInstaller ? 'Installer' : 'Size',
      size ? formatBytes(size) : plan?.loading ? '…' : '',
      parts > 1e8
        ? `${formatBytes(parts)} of it shared parts`
        : load
          ? `${formatBytes(load)} to download`
          : '',
    ),
    test ? fact('Tested', test.works ? 'Works' : 'Has problems', test.when) : '',
    canStart(app) ? fact('Needs', `${app.memory} GB`, 'of memory') : '',
    fact(
      'Version',
      about?.version || program?.value?.version || test?.version || '',
      about?.updated ? day(about.updated) : '',
    ),
    stars ? fact('Rating', decimal(stars, 1), votes ? `${count(votes)} ratings` : 'out of 5') : '',
    about?.installs ? fact('Installs', count(about.installs), 'last month') : '',
  ].join('');
}

const pictures = (images) =>
  images?.length
    ? `<div class="shots" data-scroll="shots">${images.map((url) => `<img src="${esc(url)}" alt="" loading="lazy" decoding="async">`).join('')}</div>`
    : '';

function words(text) {
  if (!text.length) return '';
  const shown = isLong ? text : text.slice(0, SHORT);
  const more =
    text.length > shown.length ? `<button class="see-all" ${on('store:more')}>More</button>` : '';
  return `<div class="app-text">${shown.map((line) => `<p ${readable(line)}</p>`).join('')}${more}</div>`;
}

function rights(app, page, entry) {
  const list =
    entry?.from.type === 'bundle'
      ? rightsOfWords(entry.permissions ?? [])
      : page?.permissions
        ? rightsOf(page.permissions)
        : null;
  const way = wayOf(app);
  const own = {
    wine: ['It runs in a space of its own, with its own drive C, and cannot see your files'],
    container: [
      'It runs in the Android space and cannot see your files. Android asks you before it uses more',
    ],
    web: [
      'It has the same abilities as a website. The Browser asks you before it uses the camera or your location',
    ],
  }[way];
  const lines = list
    ? describeRights(list)
    : own?.map((text) => ({ icon: 'lock', text: `${text}.`.replace(/\.\.$/, '.') }));
  if (!lines) return '';
  return section(
    'What it may do',
    `<ul class="rights">${lines.map(({ icon, text, strong }) => `<li${strong ? ' class="strong"' : ''}>${symbol(icon, 1.7)}<span>${esc(text)}</span></li>`).join('')}</ul>`,
  );
}

function information(id, app, { page, program }, entry) {
  const about = page?.value;
  const test = testOf(id);
  const maker = entry?.developer || app.maker;
  const website = about?.site || entry?.website || program?.value?.page;
  const from = {
    entry: 'Its developer, or Debian',
    linux: 'Flathub',
    microsoft: 'Microsoft Store',
    winget: 'winget, the list of Microsoft with open entries',
    apple: 'App Store',
    android: 'Google Play',
    web: 'The website of its developer',
  }[entryId(id) ? 'entry' : app.store];
  const link = (url) =>
    /^https:\/\//.test(url ?? '')
      ? `<button class="link" ${on('store:site', url)}>${esc(new URL(url).hostname.replace(/^www\./, ''))}</button>`
      : '';
  const lines = [
    ['Developer', maker && `${esc(maker)}${about?.verified ? ' · confirmed by Flathub' : ''}`],
    ['Website', link(website)],
    [
      'Comes from',
      esc(
        entry?.from.type === 'bundle' ? 'Its own release at GitHub, with a checksum' : (from ?? ''),
      ),
    ],
    [
      'Kind',
      esc(
        [
          `${sources[app.source]} app`,
          ways[wayOf(app)].short ?? (system ? '' : ways[wayOf(app)].reason),
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    ],
    ['Category', esc(uosKinds[entry?.category] ?? '')],
    ['License', esc(entry?.license || about?.license || program?.value?.license || '')],
    ['Price', esc(about?.price ?? '')],
    [
      'Test',
      test &&
        esc(
          `${test.when} · ${test.version ? `Version ${test.version} · ` : ''}On Debian 13 without a graphics card${test.memory ? ` · ${formatBytes(test.memory * 1e6)} of memory used` : ''}`,
        ),
    ],
  ].filter(([, value]) => value);
  return section(
    'Information',
    `<dl class="app-info">${lines.map(([name, value]) => `<dt>${name}</dt><dd>${value}</dd>`).join('')}</dl>`,
  );
}

/** For apps that cannot run here themselves: the versions that can, or plain words. */
function versions(id, app, { others, page }) {
  if (!system || (app.source !== 'apple' && canStart(app))) return '';
  if (others?.loading)
    return section(
      'On this computer',
      '<p class="soft">Searching for a version that runs here…</p>',
    );
  // One message is enough when nothing could be loaded.
  if (others?.error) return page?.error ? '' : problem(others.error, `versions ${id}`);
  const list = (others?.value ?? []).filter((other) => rate(other).level !== 'no');
  const named = (other) =>
    `${versionName(wayOf(other))}${other.similar ? ' · a similar app' : ''}${other.limits ? ` · ${other.limits}` : ''}`;
  if (list.length)
    return section(
      'Runs on this computer',
      `<div class="app-list">${list.map((other) => rows([other.id], { note: named(other) })).join('')}</div>`,
    );
  const device = { iphone: 'an iPhone or iPad', mac: 'a Mac' }[wayOf(app)];
  const text = device
    ? `No version of this app for this computer was found. It runs only on ${device}.`
    : 'This app is a package that only Windows itself can open, and no other version of it was found.';
  return section('On this computer', `<p class="soft">${text}</p>`);
}

export function renderPage(id) {
  const own = systemApps[id];
  const app = findApp(id) ?? { source: 'linux', memory: 2, ...own };
  const entry = uosEntry(id);
  const asked = ask(id);
  const { page, program } = asked;
  const about = page?.value;
  const text =
    about?.text?.length && !entry
      ? about.text
      : (entry?.description ?? about?.text ?? program?.value?.text?.split('\n') ?? []);
  const summary = entry?.summary ?? about?.summary ?? program?.value?.about ?? app.about ?? '';
  const maker = own ? 'Universal OS' : entry?.developer || app.maker;
  const state = own ? { level: '', label: 'A part of Universal OS', reason: '' } : status(app);
  const notes = [about?.warning, entry?.limits, entry?.insteadOf && !own ? entry.insteadOf.why : '']
    .flat()
    .filter(Boolean);
  const head = `<header class="app-head">${iconFor(id)}<div><h2>${esc(appName(id))}</h2><p class="maker">${esc(maker ?? '')}${about?.verified ? `<span title="Flathub has verified that it comes from its developer">${symbol('check', 2.4)}</span>` : ''}</p><p ${readable(summary)}</p>${rating(state)}</div><span class="app-buttons">${own ? '' : heart(id)}${getButton(id)}</span></header>`;
  const known = own ? '' : facts(id, app, asked);
  const strip = known && `<div class="facts">${known}</div>`;
  const failed = page?.error && !entry ? problem(page.error, `page ${id}`) : '';
  return `<div class="app-page">${head}${strip}${versions(id, app, asked)}${failed}${pictures(entry?.screenshots ?? about?.images)}${words(text)}${notes.map((note) => `<p class="app-note">${symbol('info', 1.8)}<span>${esc(`${note}.`.replace(/([.!?])\.$/, '$1'))}</span></p>`).join('')}${own ? '' : rights(app, about, entry)}${own ? '' : information(id, app, asked, entry)}</div>`;
}
