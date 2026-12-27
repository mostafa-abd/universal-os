/**
 * Office: starts the word processor, the tables, the slides and the PDF program, shows the newest
 * documents, and leads to everything else that an office needs.
 */
import { symbol } from '../art/icons.js';
import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { prefs } from '../core/prefs.js';
import { system } from '../core/system.js';
import { webApps, webId } from '../../../stores/web-apps.js';
import { appName, iconFor } from '../data/apps.js';
import { findApp } from '../data/catalog.js';
import { accept } from '../data/live-apps.js';
import {
  alsoHere,
  dayOf,
  documentsOf,
  folderOf,
  office,
  officeApps,
  online,
  openDocument,
  others,
  readOffice,
} from '../data/office.js';
import { isWebApp } from '../data/store-ids.js';
import { throughDoor } from '../shell/app-lock.js';
import { item, line } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { newDocumentRows, openDocuments } from '../shell/office-window.js';
import { onRealArrival, onRealWindows } from '../shell/real-windows.js';
import { onComingBack, renderWindow, windows } from '../shell/windows.js';
import { navGroup, sidebarNav } from './ui.js';

const APP = 'office';
const places = {
  home: { name: 'Home', icon: 'home' },
  online: { name: 'On the Web', icon: 'web' },
  others: { name: 'Other Programs', icon: 'applications' },
};
let place = 'home';
/** What was chosen and is on its way: the value of its button, or null. */
let starting = null;

async function read() {
  if (await readOffice()) renderWindow(APP);
}

/** The shell has to know an app before it can show and install it. */
function know(id, more) {
  if (findApp(id)) return id;
  const [name, maker, page] = webApps.find(([name]) => webId(name) === id) ?? [];
  const about = more.about ?? '';
  const [app] = page
    ? accept({ id, store: 'web', way: 'web', name, maker, about, page })
    : accept({ id, store: 'linux', way: 'direct', about, ...more });
  return app?.id;
}

/* ---------- Parts ---------- */

const programIcon = (id, extra = '') => `<span class="office-icon ${extra}">${iconFor(id)}</span>`;

const busy = (value) => (value === starting ? 'busy' : '');

const newCard = (id) => {
  const { make, opens } = officeApps[id];
  const title = make ? `New ${make}` : 'Open a PDF';
  return `<button ${on('office:start', id)} class="${busy(id)}">${programIcon(id)}<b>${title}</b><small>${opens}</small></button>`;
};

const documentRow = ({ name, path, app, modified }) =>
  `<button class="office-file ${busy(`${app}:${path}`)}" ${on('office:open', `${app}:${path}`)} title="${esc(name)}">${programIcon(app, 'small')}<span><b dir="auto">${esc(name)}</b><small dir="auto" data-ours>${esc(folderOf(path).split(' › ').map(t).join(' › '))}</small></span><time>${dayOf(modified)}</time></button>`;

/** Documents that wait behind this page, as it took the place of one of them. */
function openList(app) {
  const open = openDocuments().filter(({ program }) => app === 'home' || program === app);
  if (!open.length) return '';
  const row = ({ id, program, name }) =>
    `<button class="office-file" ${on('office:window', id)}>${programIcon(program, 'small')}<span><b dir="auto">${esc(name)}</b><small>${esc(appName(program))}</small></span></button>`;
  return `<h3>Open Now</h3><div class="office-files">${open.map(row).join('')}</div>`;
}

function documentList(app) {
  const files = documentsOf(app);
  if (files.length) return `<div class="office-files">${files.map(documentRow).join('')}</div>`;
  const what = app === 'home' ? 'Documents' : officeApps[app].docs;
  return `<p class="office-empty">${office.loaded ? `${what} that you save in your home folder appear here.` : 'Searching for documents…'}</p>`;
}

function getButton(id) {
  if (prefs.installed.includes(id))
    return `<button class="get" ${on('app:open', id)}>Open</button>`;
  // A web app is there at once. For a big program, the Store tells more first.
  return isWebApp(id)
    ? `<button class="get" ${on('install:choose', id)}>Get</button>`
    : `<button class="get" ${on('store:find', id)}>View</button>`;
}

const appRow = (id, text, end) =>
  `<div class="office-app">${programIcon(id, 'small')}<span><b>${esc(appName(id))}</b><small>${text}</small></span>${end}</div>`;

const missing = () =>
  `<div class="office-note">${symbol('info', 1.8)}<p><b>The programs of Office are not on this computer.</b> This version of Universal OS was made without them. Until an update adds them, LibreOffice opens and changes the same files.</p><button class="get" ${on('office:place', 'others')}>Show</button></div>`;

/* ---------- Places ---------- */

function homePage() {
  const apps = Object.keys(officeApps).filter((id) => office.apps?.includes(id));
  return `${office.loaded && !apps.length ? missing() : `<div class="office-new">${apps.map(newCard).join('')}</div>`}${openList('home')}<h3>Recent</h3>${office.problem ? `<p class="office-empty">${esc(office.problem)}</p>` : documentList('home')}`;
}

const kindPage = (id) =>
  office.apps?.includes(id)
    ? `<div class="office-new one">${newCard(id)}</div>${openList(id)}<h3>Recent</h3>${documentList(id)}`
    : missing() + documentList(id);

const onlinePage = () =>
  online
    .map(({ title, text, apps }) => {
      const rows = Object.entries(apps).map(([id, about]) => {
        const known = know(id, { about });
        return known ? appRow(known, about, getButton(known)) : '';
      });
      return `<h3>${title}</h3><p class="office-text">${text}</p><div class="office-apps">${rows.join('')}</div>`;
    })
    .join('');

function othersPage() {
  const built = Object.entries(alsoHere).map(([id, text]) =>
    appRow(id, text, `<button class="get" ${on('window:open', id)}>Open</button>`),
  );
  const more = others.map(({ id, size, text, ...about }) => {
    const known = know(id, about);
    return appRow(known, `${text}<br>${size}`, getButton(known));
  });
  return `<h3>Built in</h3><div class="office-apps">${built.join('')}</div><h3>A Second Office</h3><p class="office-text">Our own programs are still new. They warn you before they save a file with parts that they cannot keep. For such files, one of these is the better choice, and both can be on the computer at the same time.</p><div class="office-apps">${more.join('')}</div>`;
}

function render() {
  if (!office.loaded) read();
  const pages = { home: homePage, online: onlinePage, others: othersPage };
  const name = places[place]?.name ?? officeApps[place].docs;
  const nav = (id, about) => ({
    action: 'office:place',
    value: id,
    selected: id === place,
    ...about,
  });
  return {
    className: 'office',
    heading: '',
    sidebar: sidebarNav(
      navGroup('', [nav('home', { name: places.home.name, icon: symbol(places.home.icon) })]) +
        navGroup(
          'Files',
          Object.entries(officeApps).map(([id, { docs }]) =>
            nav(id, { name: docs, icon: iconFor(id) }),
          ),
        ) +
        navGroup(
          'More',
          ['online', 'others'].map((id) =>
            nav(id, { name: places[id].name, icon: symbol(places[id].icon) }),
          ),
        ),
    ),
    body: `<h2>${place === 'home' ? 'Office' : name}</h2>${(pages[place] ?? (() => kindPage(place)))()}`,
  };
}

/* ---------- Actions ---------- */

function setStarting(value) {
  if (value === starting) return;
  starting = value;
  renderWindow(APP);
}

async function start(app, path) {
  const value = path ? `${app}:${path}` : app;
  if (value === starting) return;
  setStarting(value);
  // The window of the program ends this page, so it is only long when something is wrong.
  setTimeout(() => value === starting && setStarting(null), 12_000);
  try {
    if (!system) throw new Error('This program only runs on Universal OS');
    await throughDoor(() => openDocument(app, path));
  } catch ({ message }) {
    setStarting(null);
    notify(app, appName(app), message);
  }
}

const go = (id) => {
  place = places[id] || officeApps[id] ? id : 'home';
  renderWindow(APP);
};

const menus = () => ({
  File:
    newDocumentRows() +
    openDocuments()
      .map(
        ({ id, name }, i) =>
          (i ? '' : line) + item(esc(name), 'office:window', id, { isOwn: true }),
      )
      .join(''),
  View: [
    ...Object.entries(officeApps).map(([id, { docs }]) => [id, docs]),
    ...Object.entries(places).map(([id, { name }]) => [id, name]),
  ]
    .map(([id, name]) => item(name, 'office:place', id, { checked: id === place }))
    .join(''),
});

/** The programs have windows of their own, so this is only seen in the prototype in a browser. */
export const officeProgram = (id) => ({
  render: () => ({
    className: 'installed-app',
    body: `<div class="placeholder">${iconFor(id)}<h2>${appName(id)}</h2><p>A separate program. It runs on Universal OS and not in this preview.</p><button class="text-button" ${on('window:open', APP)}>Open Office</button></div>`,
  }),
});

export const officeHome = {
  render,
  menus,
  init() {
    registerActions({
      'office:place': go,
      'office:start': (id) => start(id),
      'office:open': (value) => {
        const at = value.indexOf(':');
        start(value.slice(0, at), value.slice(at + 1));
      },
    });
    // Coming back from a program, there is mostly a new document.
    addEventListener('focus', () => windows.has(APP) && read());
    // Also when it opens again, or after Files was in front.
    onComingBack(APP, () => office.loaded && read());
    onRealWindows(() => windows.has(APP) && renderWindow(APP));
    onRealArrival(({ key }) => key === APP && (starting = null));
  },
};
