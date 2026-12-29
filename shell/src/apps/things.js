/**
 * Bring Your Things: what comes along from Windows, and what goes from one browser here to another.
 * The bridge does the work (system/src/moving) and says the state of each thing. A thing is only
 * called ready when that was checked, or when the person has looked at it.
 */
import { symbol } from '../art/icons.js';
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { joined } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, onSystem, system } from '../core/system.js';
import { formatBytes } from '../data/home-files.js';
import { realStores } from '../data/live-apps.js';
import { installApp } from '../data/real-apps.js';
import {
  byHand,
  foldersOf,
  handSteps,
  hasSignIns,
  hasWork,
  laterOf,
  leftOf,
  mayRemoveWindows,
  newPlace,
  opens,
  pagesToAdd,
  passwordWay,
  progressOf,
  resultOf,
  shortenedOf,
  shortOf,
  sampleBrowsers,
  sampleThings,
  savers,
  sitesOf,
  sources,
  summary,
  targets,
  thingsOf,
  usedFile,
  wantsPassword,
  wordOf,
} from '../data/things.js';
import { notify } from '../shell/notifications.js';
import { onWindowsChange, openWindow, renderWindow, windows } from '../shell/windows.js';
import { chooseFile } from './file-dialog.js';
import { choice, openForm, secret, send } from './password-dialog.js';
import { withProof } from './proof.js';
import {
  button,
  group,
  heading,
  LOOKING,
  menuRow,
  problem,
  row,
  switchRow,
} from './settings-rows.js';

const APP = 'things';
const FILE = /\.uosmove$/;

const start = () => ({
  look: null,
  browsers: [],
  problem: '',
  live: {},
  result: null,
  between: {},
});
let state = start();
let isOpen = false;

const draw = () => windows.has(APP) && renderWindow(APP);

/** ChatGPT and others are web apps here. They get an icon like every other program. */
async function addPages(found) {
  const wanted = pagesToAdd(found, prefs.broughtPages);
  if (!wanted.length) return;
  const { webAppAt } = await realStores;
  // Another look can have added them meanwhile.
  const fresh = wanted.filter(({ id }) => !prefs.broughtPages.includes(id));
  if (!fresh.length) return;
  setPref('broughtPages', [...prefs.broughtPages, ...fresh.map(({ id }) => id)]);
  for (const app of fresh.map(({ page }) => webAppAt(page)).filter(Boolean))
    await installApp(app.id);
}

async function look() {
  try {
    const [found, browsers] = system
      ? await Promise.all([call('move.look'), call('move.browsers')])
      : [sampleThings, sampleBrowsers];
    Object.assign(state, { look: found, browsers });
    if (system) addPages(found).catch(() => {});
  } catch ({ message }) {
    state.problem = message;
  }
  draw();
}

/** Does something and shows the new state, or why it did not work. */
async function act(name, ...args) {
  state.problem = '';
  try {
    const answer = await call(name, ...args);
    await look();
    return answer;
  } catch ({ message }) {
    state.problem = message;
    draw();
    return undefined;
  }
}

/* ---------- News while it works ---------- */

function hear(news) {
  if (news.done || news.kept) {
    if (news.why) state.problem = news.why;
    state.live = {};
    look();
    return;
  }
  if (news.checked) state.live.checked = Math.round((news.checked / news.all) * 100);
  if (news.id) state.live[news.id] = { ...state.live[news.id], ...news };
  if (news.state && state.look)
    Object.assign((state.look.state.items[news.id] ??= {}), {
      state: news.state,
      why: news.why,
      look: news.look,
    });
  draw();
}

/* ---------- Rows ---------- */

const chip = (one) =>
  `<span class="thing-state ${one}">${one === 'ready' ? symbol('check', 2.4) : ''}${wordOf(one)}</span>`;

function detailOf({ id, state: now, reason, bytes }) {
  const live = state.live[id];
  if (now === 'working') {
    if (live?.percent != null && live.step === 'install') return `Installing, ${live.percent}%`;
    if (live?.bytes) return `${formatBytes(live.bytes)} copied and compared`;
    return 'This may take several minutes';
  }
  return reason ? esc(reason) : bytes ? formatBytes(bytes) : '';
}

function buttonsOf(one) {
  const { id, state: now, look: asks, signin, reason, name, isLater } = one;
  const own = [];
  // Many rows have the same words, so a screen reader hears the name too.
  const act = (action, target, label) =>
    `<button class="text-button" ${on(action, target)} aria-label="${label} (${esc(name)})">${label}</button>`;
  if (now === 'no') return act('window:open', 'store', 'Store');
  if (now === 'waiting') return reason && !isLater ? act('things:again', id, 'Try Again') : '';
  if (now === 'working') return '';
  if (hasSignIns({ id, signin }, state.look?.package?.locked))
    own.push(act('things:signins', id, 'Sign-Ins…'));
  if (one.installer) own.push(act('things:installer', id, 'Choose Installer…'));
  else if (opens(id)) own.push(act('things:open', id, 'Open'));
  if (asks) {
    own.push(act('things:good', id, 'Everything Is Correct'));
    own.push(act('things:bad', id, 'Something Is Missing'));
  }
  return own.join('');
}

const programRow = (one) =>
  `<div class="setting thing" data-key="${esc(one.id)}"><span><b dir="auto">${esc(one.name)}</b><small>${detailOf(one)}</small></span>${chip(one.state)}<span class="setting-buttons">${buttonsOf(one)}</span></div>`;

const folderRow = (one) =>
  `<div class="setting thing" data-key="${esc(one.from)}"><span><b dir="auto" data-ours>${esc(newPlace(one.to))}</b><small><bdi>${esc(one.from)}</bdi>${one.bytes ? ` · ${formatBytes(one.bytes)}` : ''}</small></span>${chip(state.look.state.busy && state.live.files && one.state === 'waiting' ? 'working' : one.state)}</div>`;

/** Nobody has to look for the one row that moves: the top says how far it is, and what it is doing. */
function progressPart(things, folders) {
  const copied = state.live.files?.bytes ?? 0;
  const { done, all, percent, now } = progressOf(things, folders, copied);
  const name = now
    ? `<b dir="auto">${esc(now.name)}</b> · <span>${detailOf(now)}</span>`
    : copied
      ? `<b>Files</b> · <span>${formatBytes(copied)} copied and compared</span>`
      : '<span>This may take several minutes</span>';
  return `<div class="job-bar" role="progressbar" aria-label="Transfer" aria-valuenow="${percent}" aria-valuemin="0" aria-valuemax="100"><i style="width:${percent}%"></i></div><p class="things-now"><span>${done} of ${all} finished</span> · ${name}</p>`;
}

function leftPart(left) {
  if (!left.length) return '';
  const rows = left
    .slice(0, 200)
    .map(({ from, why }) =>
      row(`<bdi>${esc(from)}</bdi>`, button('things:give', from, 'Leave Behind…'), esc(why)),
    );
  return `${heading('Items still on the Windows drive')}${group(...rows)}<p class="setting-note">Windows is not erased while this list contains any items. To keep a file, please copy it to your home folder.</p>`;
}

/** Parts on other drives. This is no error, so it only says what is still to come, and when. */
function laterPart(later, busy) {
  if (!later.length) return '';
  const rows = later
    .slice(0, 200)
    .map(({ from, name, bytes, why }) =>
      row(
        `<bdi>${esc(from)}</bdi>`,
        bytes ? formatBytes(bytes) : '',
        `<span dir="auto">${esc(name)}</span> · <span>${esc(why)}</span>`,
      ),
    );
  const go = button('things:start', '', 'Transfer Now', busy);
  return `${heading('Still to Come')}${group(row('Parts of programs on other drives', go, 'They are transferred after everything else. The programs that require them can be opened after that'), ...rows)}<p class="setting-note">The removal of Windows does not change these drives.</p>`;
}

/** What does not come along, and nobody has to decide about it any more. */
function knownPart(known) {
  if (!known?.length) return '';
  const rows = known
    .slice(0, 200)
    .map(({ from, why }) => row(`<bdi>${esc(from)}</bdi>`, '', esc(why)));
  return `${heading('Not transferred')}${group(...rows)}`;
}

function programsPart() {
  const { look: all, live } = state;
  if (!all) return group(LOOKING);
  if (!all.package)
    return group(
      row(
        'Nothing from Windows was found',
        button('things:look', '', 'Check Again'),
        'Please connect the disk that contains the folder “Universal OS Move”. The program “Move to Universal OS” creates this folder in Windows',
      ),
    );
  const [things, folders, left] = [thingsOf(all), foldersOf(all), leftOf(all)];
  const later = laterOf(all);
  const [shortened, short] = [shortenedOf(all), shortOf(all)];
  const { busy } = all.state;
  const go = busy
    ? button('things:stop', '', 'Stop')
    : hasWork(things, folders)
      ? `<button class="text-button primary" ${on('things:start')}>Start</button>`
      : button('things:start', '', 'Check for Files Again');
  return [
    `<div class="things-top" data-key="top"><h2 role="status">${busy ? 'Your things are being transferred…' : esc(summary(things, folders, left, later))}</h2>${busy ? progressPart(things, folders) : ''}<p>Existing files are never overwritten. They are kept next to the new files, with “before-move” in their names.</p><span class="setting-buttons">${go}${button('things:check', '', live.checked ? `Checking, ${live.checked}%` : 'Check All Files', busy || live.checked)}</span></div>`,
    all.hasWindows && !all.old
      ? group(
          row(
            'The Windows drive is not open',
            button('things:look', '', 'Check Again'),
            'Your files on it are safe. Please check again in a moment, or restart the computer',
          ),
        )
      : '',
    short
      ? group(
          row(
            'There is not enough free space',
            button('things:start', '', 'Try Again'),
            `Please free at least ${formatBytes(short)}. The transfer then continues automatically. Windows and all files on its drive are unchanged`,
          ),
        )
      : '',
    wantsPassword(all)
      ? group(
          row(
            'Protected items',
            button('things:unlock', '', 'Enter Password…', busy),
            'Files that open your accounts are locked with the password that you chose in Windows',
          ),
        )
      : '',
    things.length ? heading('Programs') + group(...things.map(programRow)) : '',
    folders.length ? heading('Files') + group(...folders.map(folderRow)) : '',
    shortened
      ? `<p class="setting-note">${shortened === 1 ? '1 name was too long for this system and was shortened' : `${shortened} names were too long for this system and were shortened`}. The content is unchanged.</p>`
      : '',
    leftPart(left),
    laterPart(later, busy),
    knownPart(all.package.known),
    mayRemoveWindows(all)
      ? group(
          row(
            'Remove Windows',
            button('window:open', 'old-windows', 'Continue…'),
            'Everything that you chose to keep is in place. Please check your programs and files first. Nothing is erased before you confirm it there',
          ),
        )
      : '',
  ].join('');
}

/* ---------- Sites and extensions ---------- */

function sitesPart() {
  const { result, look: all } = state;
  const chosen = Object.entries(all?.state?.sites ?? {});
  const sites = sitesOf(result?.sites);
  if (!chosen.length && !sites.length) return '';
  const rows = chosen.map(
    ([site, now]) =>
      `<div class="setting thing" data-key="${esc(site)}"><span><b dir="ltr">${esc(site)}</b><small>${now === 'waiting' ? 'Are you still signed in there?' : now === 'ready' ? 'You confirmed that you are signed in' : 'Please sign in there once'}</small></span>${chip(now)}<span class="setting-buttons">${button('things:site-yes', site, 'Yes')}${button('things:site-no', site, 'No')}</span></div>`,
  );
  const pick = sites.length
    ? row(
        `<label class="select"><select id="things-site" aria-label="Site">${sites.map(({ site, profile, isWhole }) => `<option value="${esc(`${profile}|${site}`)}">${esc(site)}${isWhole ? '' : ' (not complete)'}</option>`).join('')}</select>${symbol('select', 2.2)}</label>`,
        button('things:site', '', 'Open and Check'),
      )
    : '';
  return `${heading('Are you still signed in?')}${group(pick, ...rows)}<p class="setting-note">Only you can confirm this. Please open the sites that are important to you.</p>`;
}

const profileOf = (page) =>
  state.result?.extensions?.find((one) => one.page === page)?.profile ?? '';

function extensionsPart() {
  const list = state.result?.extensions ?? [];
  if (!list.length) return '';
  const rows = list.map(({ page, name, enabled }) =>
    row(
      `<span dir="auto">${esc(name)}</span>`,
      button('things:extension', page, 'Add…'),
      enabled ? '' : 'It was turned off in Windows',
    ),
  );
  return `${heading('Extensions from your previous browser')}${group(...rows)}`;
}

const resultPart = () =>
  state.result
    ? `<div class="group things-result" role="status">${resultOf(state.result)
        .map((line) => `<p>${line}</p>`)
        .join(
          '',
        )}</div>${state.result.file ? group(row('The file with your sign-ins', button('things:forget', state.result.file, 'Delete…'), 'This file is no longer needed after you have checked your sites')) : ''}`
    : '';

/* ---------- The extension that the person adds ---------- */

function handPart() {
  const now = state.look?.hand;
  if (!now) return '';
  const { way, browserName, name, at, count, page } = now;
  const isAdding = way === 'add';
  const title = isAdding
    ? `Add your sign-ins to ${browserName}`
    : `Save the sign-ins of ${browserName}`;
  const steps = handSteps(now).map((step) => `<li>${esc(step)}</li>`);
  const profile =
    count > 1
      ? `<p>Profile ${at + 1} of ${count}${name ? `: <bdi>${esc(name)}</bdi>` : ''}. Every profile gets its own sign-ins.</p>`
      : '';
  return `${heading(esc(title))}<div class="group things-hand" data-key="hand">${profile}<ol>${steps.join('')}</ol><p>${
    isAdding
      ? 'The folder contains the file with your sign-ins, which only your password opens. The folder is deleted when you are finished.'
      : 'The file is saved in your Downloads folder. The folder with the extension is deleted when you are finished.'
  }</p><span class="setting-buttons"><button class="text-button primary" ${on('things:handed')}>It Is Done</button>${button('things:copy-page', page, 'Copy Address')}${button('things:hand-end', '', 'Cancel')}</span></div>`;
}

/* ---------- Between browsers ---------- */

function betweenPart() {
  const { browsers, between, look: all } = state;
  const [from, to] = [sources(browsers), targets(browsers)];
  const own = from.some(([id]) => id === between.from) ? between.from : from[0]?.[0];
  const possible = to.filter(([id]) => id !== own);
  const byItself = byHand(browsers).map(([, name]) => name);
  const names = byItself.length ? joined(byItself) : '';
  const move = possible.length
    ? group(
        menuRow('data-things="from"', 'From', from, own),
        menuRow('data-things="to"', 'To', possible, between.to),
        row(
          'Bookmarks and history',
          button('things:between', '', between.busy ? 'Transferring…' : 'Transfer…', between.busy),
          'Both browsers must be closed during the transfer',
        ),
      )
    : group(row('Bookmarks and history', '', 'This requires a second browser that accepts them'));
  return [
    heading('From one browser to another'),
    move,
    names
      ? `<p class="setting-note">These browsers accept data only from an extension that you add yourself: ${esc(names)}. Please use “Sign-ins” below. This also transfers bookmarks and history.</p>`
      : '',
    browsers.some(({ id, installed }) => id === 'firefox' && installed)
      ? '<p class="setting-note">Firefox accepts bookmarks and passwords only through the import function in its own settings.</p>'
      : '',
    group(
      row(
        'Sign-ins',
        savers(browsers).length
          ? button('things:save', '', 'Save…') + button('things:file', '', 'Open File…')
          : button('things:file', '', 'Open File…'),
        'First save the sign-ins of one browser in a file that only your password opens. Then open this file and choose the other browser',
      ),
      row(
        'Passwords',
        button('things:passwords', '', 'Show Instructions…'),
        'Each browser exports its passwords itself, after you confirm',
      ),
      switchRow(
        'Stay signed in after Brave is closed',
        all?.stays === true,
        on('things:stay'),
        'Some sites sign you out when the browser is closed. With this option you stay signed in, and so does everyone who uses this account',
      ),
    ),
  ].join('');
}

function render() {
  return {
    className: 'settings things',
    heading: `<div class="title"><b>Bring Your Things</b>${system ? '' : '<small>Sample data</small>'}</div>`,
    page: APP,
    body: `${problem(state.problem || state.look?.problem)}${handPart()}${programsPart()}${resultPart()}${sitesPart()}${extensionsPart()}${betweenPart()}`,
  };
}

/* ---------- Questions ---------- */

function askSignIns(from, name) {
  const options = [...targets(state.browsers), ...byHand(state.browsers)];
  if (!options.length) {
    state.problem =
      'No installed browser accepts sign-ins. Please install a browser from the Store';
    draw();
    return;
  }
  const box = (id, text, isOn = true) =>
    `<label><input type="checkbox" id="things-${id}" ${isOn ? 'checked' : ''}> ${text}</label>`;
  openForm('things-signins', {
    title: 'Open the sign-ins',
    text: 'Please choose the browser that receives them. It must be closed.',
    data: `data-from="${esc(from)}"`,
    fields: `${choice('things-target', 'Destination browser', options, options.some(([id]) => id === name) ? name : '')}<fieldset class="things-direct" aria-label="What to transfer">${secret('things-password', 'File password')}${box('do-signins', 'Sign-ins')}${box('do-bookmarks', 'Bookmarks')}${box('do-history', 'History')}${from.endsWith('.uosmove') ? '' : box('do-passwords', 'Passwords')}${box('do-stay', 'Stay signed in after Brave is closed', state.look?.stays === true)}</fieldset><p id="things-by-hand" hidden>This browser accepts sign-ins only from an extension that you add yourself. The window then shows each step.</p>`,
    go: 'Transfer',
  });
  showWay();
}

const isByHand = (id) => byHand(state.browsers).some(([own]) => own === id);

/** Chrome and Edge ask for the password on their own page, so the dialog does not. */
function showWay() {
  const byItself = !isByHand($('#things-target').value);
  $('.things-direct').hidden = !byItself;
  $('#things-by-hand').hidden = byItself;
  $('#things-password').required = byItself;
}

/** The language of the page in the browser is the one of this system. */
const language = () => (prefs.language === 'ar' ? 'ar' : 'en');

async function takeSignIns(form) {
  const from = form.dataset.from;
  const password = $('#things-password').value;
  const target = $('#things-target').value;
  if (isByHand(target)) {
    const answer = withProof(() => call('move.hand', from, target, language()));
    await send(form, 'Preparing…', () => answer);
    return look();
  }
  const isOn = (id) => $(`#things-do-${id}`).checked;
  const wanted = {
    signins: isOn('signins'),
    bookmarks: isOn('bookmarks'),
    history: isOn('history'),
    stay: isOn('stay'),
    passwords: Boolean($('#things-do-passwords')?.checked),
  };
  // The question for the own password takes the place of this dialog.
  const answer = withProof(() => call('move.signins', from, password, target, wanted));
  await send(form, 'Transferring…', async () => {
    const result = await answer;
    if (result) state.result = { ...result, file: usedFile(from, wanted), target };
  });
  look();
}

/** The password is asked for before the work, because programs look for their accounts at the start. */
function askPassword(id = '') {
  openForm('things-unlock', {
    title: 'Open the protected items',
    text: 'Please enter the password that you chose in Windows. It opens the files that give access to your accounts. To continue without them, please leave the field empty. They stay on the list.',
    // Without the password, everything else can still come along.
    fields: secret('things-word', 'Password from Windows').replace(' required', ''),
    go: 'Start',
    data: `data-value="${esc(id)}"`,
  });
}

function begin(id) {
  if (state.look && wantsPassword(state.look)) askPassword(id);
  else act('move.start', id ? [id] : []);
}

/** The last answer closes the list, so everything is counted once more. */
async function give(from) {
  await act('move.give', from);
  if (state.look && !leftOf(state.look).length) await act('move.start', []);
}

function confirm(name, title, text, go, value) {
  openForm(name, { title, text, fields: '', go, data: `data-value="${esc(value)}"` });
}

async function between(form) {
  const { from, to } = form.dataset;
  state.between.busy = true;
  draw();
  const wanted = { bookmarks: true, history: true };
  await send(form, 'Transferring…', async () => {
    const result = await withProof(() => call('move.between', from, to, wanted));
    if (result) state.result = result;
  });
  state.between.busy = false;
  look();
}

function askSave() {
  openForm('things-save', {
    title: 'Save the sign-ins of a browser',
    text: 'Please choose the browser that you are signed in with. The window then shows each step.',
    fields: choice('things-saver', 'Browser', savers(state.browsers)),
    go: 'Continue',
  });
}

/** After the last step: the next profile, or the file that was saved. */
async function handed() {
  if (!state.look?.hand) return;
  const { way, from, at } = state.look.hand;
  const next = await call('move.handed', language(), at).catch(({ message }) => {
    state.problem = message;
    return false;
  });
  if (next === null && way === 'add')
    // The file is still there, and the person can delete it now.
    state.result = { file: from, isConfirmed: true };
  await look();
  if (next === null && way === 'save') openSignIns();
}

async function openSignIns() {
  const path = await chooseFile('Downloads', 'Open the sign-ins', FILE);
  if (path) askSignIns(path, '');
}

function askBetween() {
  const [from, to] = ['from', 'to'].map((name) => $(`[data-things="${name}"]`)?.value);
  const nameOf = (id) => state.browsers.find((one) => one.id === id)?.name;
  if (!from || !to) return;
  openForm('things-between', {
    title: 'Transfer bookmarks and history?',
    text: `They are added to ${esc(nameOf(to))}. Nothing is changed in ${esc(nameOf(from))}.`,
    fields: '',
    go: 'Transfer',
    data: `data-from="${from}" data-to="${to}"`,
  });
}

function showPasswords() {
  const [from, to] = ['from', 'to'].map((name) => $(`[data-things="${name}"]`)?.value ?? 'brave');
  confirm(
    'things-csv',
    'Transfer your passwords',
    `1. In the previous browser: ${esc(passwordWay(from)[0])}. 2. In the new browser: ${esc(passwordWay(to)[1])}. 3. Choose the exported file here and delete it, because anyone can read the passwords in it.`,
    'Choose the File…',
    '',
  );
}

/** The files of a program did not come along. Its installer opens like every other Windows program. */
async function chooseInstaller() {
  const path = await chooseFile('Downloads', 'Choose the installer', /\.(exe|msi)$/i);
  if (path) runAction('windows:open', path);
}

/** The file with passwords goes away at once, and not to the trash. */
async function deletePasswords() {
  const path = await chooseFile('Downloads', 'The file with passwords', /\.csv$/i, 'Choose');
  if (path)
    confirm(
      'things-csv-delete',
      'Delete this file?',
      `“${esc(path.split('/').at(-1))}” is deleted permanently. Please do this only after the new browser has imported the passwords.`,
      'Delete',
      path,
    );
}

const submits = {
  'things-signins': takeSignIns,
  'things-between': between,
  'things-save': async (form) => {
    const browser = $('#things-saver').value;
    const answer = withProof(() => call('move.saver', browser));
    await send(form, 'Preparing…', () => answer);
    look();
  },
  'things-give': (form) => send(form, 'One moment…', () => give(form.dataset.value)),
  'things-unlock': (form) =>
    send(form, 'Opening…', async () => {
      const id = form.dataset.value;
      await call('move.start', id ? [id] : [], $('#things-word').value);
      await look();
    }),
  'things-forget': (form) =>
    send(form, 'Deleting…', async () => {
      await withProof(() => call('move.forget', form.dataset.value));
      state.result.file = '';
      draw();
    }),
  'things-csv': deletePasswords,
  'things-csv-delete': (form) =>
    send(form, 'Deleting…', () => call('files.erase', form.dataset.value)),
};

/* ---------- Start ---------- */

/** Opens by itself, once for each package: on the first desktop that finds it. */
async function greet() {
  const found = await call('move.look').catch(() => null);
  if (!found?.package || found.state.finished || found.state.seen === found.package.mark) return;
  openWindow(APP);
  call('move.seen').catch(() => {});
}

export const things = {
  render,
  init() {
    registerActions({
      'things:look': look,
      'things:start': () => begin(''),
      'things:again': begin,
      'things:unlock': () => askPassword(),
      'things:stop': () => act('move.stop'),
      'things:check': async () => {
        state.live.checked = 1;
        draw();
        const answer = await act('move.check');
        state.live.checked = 0;
        if (answer)
          notify('settings', 'All files are correct', `${answer.files} files were compared.`);
        draw();
      },
      'things:open': (id) => act('move.open', id),
      'things:installer': chooseInstaller,
      'things:good': (id) => act('move.say', id, true),
      'things:bad': (id) => act('move.say', id, false),
      'things:signins': (id) => askSignIns(id, id),
      'things:file': openSignIns,
      'things:save': askSave,
      'things:handed': handed,
      'things:hand-end': () => act('move.handEnd'),
      'things:copy-page': (page) => call('clipboard.put', page),
      'things:site': () => {
        const [profile, site] = $('#things-site').value.split('|');
        act('move.site', site, state.result.target, profile);
      },
      'things:site-yes': (site) => act('move.siteSay', site, true),
      'things:site-no': (site) => act('move.siteSay', site, false),
      'things:extension': (page) =>
        act('move.extension', page, state.result.target, profileOf(page)),
      'things:between': askBetween,
      'things:passwords': showPasswords,
      'things:stay': () => act('move.stay', state.look?.stays !== true),
      'things:give': (from) =>
        confirm(
          'things-give',
          'Leave this item behind?',
          `“${esc(from)}” will be erased together with Windows. Nothing is erased now.`,
          'Leave Behind',
          from,
        ),
      'things:forget': (file) =>
        confirm(
          'things-forget',
          'Delete the file with your sign-ins?',
          'The file is deleted permanently. Please do this only after you have checked your sites.',
          'Delete',
          file,
        ),
    });
    document.addEventListener('submit', ({ target }) => submits[target.dataset.form]?.(target));
    document.addEventListener('change', ({ target }) => {
      if (target.id === 'things-target') showWay();
      const name = target.dataset.things;
      if (!name) return;
      state.between[name] = target.value;
      draw();
    });
    onSystem('move', hear);
    onWindowsChange(() => {
      if (windows.has(APP) === isOpen) return;
      isOpen = windows.has(APP);
      if (isOpen) look();
      else if (!state.look?.state?.busy) state = start();
    });
    if (system) greet();
  },
};

/** The page in System Settings only leads to the window. */
export const thingsPane = () =>
  group(
    row(
      'Transfer from Windows and from other browsers',
      button('window:open', APP, 'Open…'),
      'This includes programs with their data, files, sign-ins, bookmarks and passwords',
    ),
  );
