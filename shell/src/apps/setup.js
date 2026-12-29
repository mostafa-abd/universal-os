/**
 * "Install Universal OS": asks a few questions, says what will be erased, and then shows the
 * progress. A helper of the system does the work and checks every answer again. In a browser and
 * in the test app this is a demo with sample disks.
 */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { inRow, t } from '../core/language.js';
import { defaults, prefs, setPref } from '../core/prefs.js';
import { country } from '../core/region.js';
import { call, installed, onStatus, onSystem, status, system } from '../core/system.js';
import { iconFor } from '../data/apps.js';
import {
  SHORTEST_PASSWORD,
  asSystemName,
  canReplace,
  choiceAfter,
  describeDisk,
  firstChoice,
  describeNetwork,
  hasWindows,
  modeFor,
  regionOfWindows,
  problemWith,
  requestFor,
  sampleDisks,
  sampleNetworks,
  sizeOf,
  stepNames,
  systemNameOf,
  stepsFor,
  suggestUser,
  updateNews,
  warningFor,
  work,
} from '../data/setup.js';
import { helps, helpsIn } from '../data/first-start.js';
import { languages } from '../data/languages.js';
import { commonLayouts } from '../data/layouts.js';
import { problemWithLastGroup, sampleKey } from '../data/recovery-key.js';
import { countries, countryOfZone, zonesOf } from '../data/regions.js';
import { allZones, currentZone, systemName } from '../data/zones.js';
import { symbol } from '../art/icons.js';
import { LOGO } from '../art/logo.js';
import { setAlone } from '../shell/alone.js';
import {
  chosenLayouts,
  currentLayout,
  layoutName,
  onLayout,
  toggleLayout,
} from '../shell/input.js';
import { notify } from '../shell/notifications.js';
import { closeEyes, eyeIsOpen, withEye } from '../shell/secret-fields.js';
import { renderWindow, windows } from '../shell/windows.js';
import { loadNetworks, wifiPart } from './device-panes.js';
import { fitAnswer, loadFit } from './fit-part.js';
import {
  countSizes,
  forgetMove,
  initMove,
  isRestoring,
  lookAtWindows,
  moveAnswers,
  moveHint,
  movePages,
  countRoom,
  moveReady,
  lacksRoom,
  roomFits,
  roomHint,
  roomPart,
  windowsPart,
} from './setup-move.js';
import { keyView } from './recovery-key.js';
import { button, group, heading, menuRow, row, switchRow, value } from './settings-rows.js';
import { ask } from './archive-dialogs.js';
import { demoNote } from './ui.js';

/** Keyboards that can type every password. The installer has the same list. */
const FOR_PASSWORDS = ['us', 'gb', 'fr', 'de', 'es', 'tr', 'it', 'pt'];

/** A system that was never told where it is says UTC. */
const knownZone = () => (countryOfZone(currentZone()) ? currentZone() : '');

const fresh = () => ({
  disk: null,
  /** 'replace', 'whole' or 'beside', and '' while it is not decided. */
  mode: '',
  confirmed: false,
  name: '',
  user: '',
  password: '',
  again: '',
  encrypt: true,
  /** The recovery key, and what the user typed from the paper. */
  key: '',
  lastGroup: '',
  /** Load updates and drivers before the first start. Null until somebody decides. */
  updates: null,
  zone: knownZone(),
  host: 'universal-os',
});
let answers = fresh();
/** `step` is one of `stepsFor`, or 'progress', 'done' or 'failed'. */
const state = {
  step: 'language',
  disks: null,
  problem: '',
  work: 'check',
  percent: 0,
  sample: null,
  news: '',
  metered: false,
  skips: false,
  /** After the start from the medium the installation has the whole screen. */
  isAlone: false,
};

const draw = () => renderWindow('setup');
const wait = (time) => new Promise((resolve) => setTimeout(resolve, time));
const chosenDisk = () => state.disks?.find(({ id }) => id === answers.disk);

/** The password is typed with the first keyboard, so that one needs English letters. */
function keyboards() {
  const chosen = chosenLayouts();
  const ordered = [
    ...chosen.filter((id) => FOR_PASSWORDS.includes(id)),
    ...chosen.filter((id) => !FOR_PASSWORDS.includes(id)),
  ];
  return FOR_PASSWORDS.includes(ordered[0]) ? ordered : ['us', ...ordered].slice(0, 4);
}

/* ---------- The questions ---------- */

const pages = {
  language: () => ({
    title: 'Welcome',
    text: 'Choose your language and the country in which you live. You can change all of this later.',
    html:
      group(...Object.entries(languages).map(languageRow)) +
      group(
        menuRow(
          'data-setup="region"',
          'Region',
          [...(isPlaceKnown() ? [] : [['', 'Choose…']]), ...countries(prefs.language)],
          isPlaceKnown() ? country() : '',
          'How dates, numbers and prices are written',
        ),
        zoneRow(),
      ),
    next: 'Continue',
    ready: Boolean(isPlaceKnown() && answers.zone),
    hint: isPlaceKnown() ? 'Choose your time zone to continue.' : 'Choose your region to continue.',
  }),

  keyboard: () => ({
    title: 'Your Keyboard',
    text: 'Choose every keyboard that you use.',
    html:
      group(
        ...[...new Set([...Object.keys(commonLayouts), ...chosenLayouts()])].map((id) =>
          switchRow(esc(layoutName(id)), chosenLayouts().includes(id), on('setup:layout', id)),
        ),
      ) +
      `<p class="setting-note">Passwords are always typed with the keyboard for ${esc(t(layoutName(keyboards()[0])))}. Press Alt and Shift together to change between keyboards for everything else.</p>`,
    next: 'Continue',
  }),

  access: () => ({
    title: 'Ease of Use',
    text: 'Choose what helps you, or continue. Each choice takes effect immediately, and System Settings offers more.',
    html: group(
      ...helps.map(([id, key, , name, detail]) =>
        switchRow(name, prefs[key] !== defaults[key], on('setup:help', id), detail),
      ),
    ),
    next: 'Continue',
  }),

  fit: () => ({
    ...fitAnswer(),
    next: 'Continue',
  }),

  network: () => {
    const network = networkNow();
    const { state: how, online } = describeNetwork(network);
    return {
      title: 'Connect to the Internet',
      text: 'The installation does not need an internet connection. The new system remembers the networks that you join here.',
      html:
        group(
          value('Internet', esc(how)),
          online
            ? switchRow(
                'Install updates and drivers as well',
                wantsUpdates(),
                on('setup:updates'),
                state.metered
                  ? 'This connection may cost money. If this is off, they are installed after the first start'
                  : 'The system is then up to date at its first start. The download can be several hundred megabytes, and you can skip it at any time',
              )
            : '',
        ) + wifiChoice(network),
      next: online ? 'Continue' : 'Skip',
    };
  },

  disk: () => ({
    title: 'Where to Install',
    text: 'No disk is changed until you confirm it at the end.',
    html: diskList(),
    next: 'Continue',
    ready: Boolean(chosenDisk() && answers.mode) && (answers.mode !== 'replace' || moveReady()),
    hint: diskHint(),
  }),

  ...movePages,

  user: () => ({
    title: 'Your Account',
    text: 'You manage this computer. Other people can receive their own accounts later.',
    html:
      group(
        field('name', 'Your name', { autocomplete: 'off', maxlength: 64 }),
        field('user', 'Account name', {
          maxlength: 31,
          detail: 'The name of your home folder',
          isEnglish: true,
        }),
        field('password', 'Password', {
          type: 'password',
          maxlength: 128,
          detail: `At least ${SHORTEST_PASSWORD} characters`,
        }),
        field('again', 'Repeat the password', { type: 'password', maxlength: 128 }),
      ) +
      group(
        switchRow(
          'Encrypt the disk',
          answers.encrypt,
          on('setup:encrypt'),
          answers.encrypt
            ? 'The password is requested before the system starts. The next page shows a recovery key in case you forget it'
            : 'Anyone who removes the disk can read all your files',
        ),
      ) +
      group(
        field('host', 'Computer name', {
          isEnglish: true,
          maxlength: 63,
          detail: 'The name that others see on the network',
        }),
      ),
    next: 'Continue',
  }),

  key: () => ({
    title: 'Write Down Your Recovery Key',
    text: 'If you forget your password, only this key opens the disk. If you lose both, your files cannot be recovered.',
    html:
      (answers.key ? keyView(answers.key) : group(value('Creating a key…', ''))) +
      '<p class="setup-text setup-key-note">Write the key on paper and keep it away from the computer. It is never shown again. If you forget the password, choose “Forgot your password?” when the computer starts, and type the key there. Dashes and capital letters do not matter.</p>' +
      group(
        field('lastGroup', 'Last group of the key', {
          isEnglish: true,
          maxlength: 8,
          detail: 'Type it as it is written on your paper',
        }),
      ),
    next: 'Continue',
    ready: Boolean(answers.key),
  }),

  summary: () => {
    const pointsOf = ({ points = [] }) =>
      points.length ? `<ul>${points.map((point) => `<li>${point}</li>`).join('')}</ul>` : '';
    const disk = chosenDisk();
    const warning = warningFor(disk, answers.mode);
    const isTooLarge = answers.mode === 'replace' && lacksRoom();
    return {
      title: isTooLarge ? 'More Space Is Required' : 'Ready to Install',
      text: 'Read this carefully. This is the last question.',
      html:
        `<div class="setup-warning" role="alert">${symbol('info', 2)}<div><b>${warning.title}</b><p>${esc(warning.text)}</p>${pointsOf(warning)}</div></div>` +
        (answers.mode === 'replace' ? roomPart() : '') +
        `<label class="setup-confirm"><input type="checkbox" data-setup="confirmed" ${answers.confirmed ? 'checked' : ''}><span>${warning.confirm}</span></label>` +
        group(
          value('Account', `${esc(answers.name.trim())} (${esc(answers.user)})`),
          value('Disk encryption', answers.encrypt ? 'On, with a recovery key' : 'Off'),
          value('Language', languages[prefs.language].name),
          value('Keyboards', esc(inRow(keyboards().map(layoutName)))),
          value('Time zone', esc(answers.zone.replaceAll('_', ' '))),
        ),
      next: warning.button,
      ready: canStart(),
      hint: startHint(),
      danger: true,
    };
  },

  /** The computer started from the medium again after installing, because it is still connected. */
  already: () => ({
    title: 'Universal OS Is Already Installed',
    text: 'This computer started from the installation medium. Restart the computer, and remove the medium as soon as the screen turns black.',
    html: `<div class="setup-other"><button class="text-button" ${on('setup:step', 'language')}>Open the Installation</button></div>`,
    next: restartWord(),
  }),

  progress: () => ({
    title: system ? 'Installing Universal OS' : 'Installing (Demo)',
    text: `${work[state.work] ?? 'Working'}…`,
    html: `<div class="setup-bar" role="progressbar" aria-label="Installation" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${state.percent}"><i style="width:${state.percent}%"></i></div><p class="setup-text">${state.work === 'updates' ? 'The system is installed. If the network is slow, you can skip this step. The updates are then installed after the first start.' : `This takes some time. Leave the computer switched on, and do not remove the installation medium.${state.isAlone ? '' : ' You can use other apps in the meantime.'}`}</p>`,
    next: state.work === 'updates' ? 'Skip the Updates' : undefined,
    ready: !state.skips,
  }),

  done: () => ({
    title: system ? 'Universal OS Is Installed' : 'The Demo Is Over',
    text: system
      ? 'Restart the computer, and remove the installation medium as soon as the screen turns black.'
      : 'Nothing was installed and nothing was changed.',
    html: system
      ? `<p class="setup-text">${answers.encrypt ? 'Your password is requested before the system starts. If you forget it, choose “Forgot your password?” there and type the recovery key.' : 'Your password is requested when the desktop appears.'} Files that you saved in this live system are not copied. ${updateNews[state.news] ?? ''} If you have a backup, connect its disk after the start, and choose Restore in System Settings, Backup.</p>` +
        (answers.mode === 'replace'
          ? '<p class="setup-text">The files and programs that you keep are moved after the first start. Windows remains on the disk until you remove it yourself.</p>'
          : '')
      : '',
    next: system ? restartWord() : 'Start Again',
  }),

  failed: () => ({
    title: 'Universal OS Was Not Installed',
    text: '',
    html: `<div class="setup-warning" role="alert">${symbol('info', 2)}<div><p>${esc(state.problem)}.</p></div></div>`,
    next: 'Return to the Disks',
  }),
};

function field(key, name, { type = 'text', maxlength, detail = '', isEnglish = false }) {
  const isSecret = type === 'password';
  // The page is drawn again while somebody writes, and an eye that is open stays open.
  const shown = isSecret && eyeIsOpen(`setup-${key}`) ? 'text' : type;
  const input = `<input class="setup-field" data-setup="${key}" type="${shown}" value="${esc(answers[key])}" aria-label="${name}" maxlength="${maxlength}" autocomplete="off" autocapitalize="off" spellcheck="false" ${isEnglish ? 'data-english' : ''}>`;
  return row(name, isSecret ? withEye(input, `setup-${key}`) : input, detail);
}

const restartWord = () => (state.isAlone ? 'Restart' : 'Restart…');

const languageRow = ([id, { name }]) =>
  `<button class="setting setup-disk" ${on('setup:language', id)} aria-pressed="${id === prefs.language}"><span lang="${id}" dir="auto">${name}</span>${id === prefs.language ? symbol('check', 2.6) : ''}</button>`;

/** The shell speaks it at once. Its keyboard comes along, because nobody writes without one. */
function useLanguage(id) {
  const { layout } = languages[id];
  if (layout && !chosenLayouts().includes(layout)) toggleLayout(layout);
  setPref('language', id);
  draw();
}

const isPlaceKnown = () => Boolean(prefs.region ?? countryOfZone(currentZone()));

/** A country with one time zone leaves nothing to ask. In another one nobody can guess it. */
function useRegion(code) {
  if (!code) return;
  setPref('region', code);
  const zones = zonesOf(code).map(systemName);
  if (zones.length === 1) [answers.zone] = zones;
  else if (zones.length && !zones.includes(answers.zone)) answers.zone = '';
  draw();
}

function useZone(zone) {
  answers.zone = zone;
  const place = countryOfZone(zone);
  if (!isPlaceKnown() && place) setPref('region', place);
  draw();
}

function zoneRow() {
  const options = [...(answers.zone ? [] : ['']), ...allZones()].map(
    (id) =>
      `<option value="${esc(id)}" ${id === answers.zone ? 'selected' : ''}>${esc(id.replaceAll('_', ' ')) || 'Choose…'}</option>`,
  );
  return row(
    'Time zone',
    `<label class="select"><select class="setup-zone" data-setup="zone" aria-label="Time zone">${options.join('')}</select>${symbol('select', 2.2)}</label>`,
  );
}

/** Nobody pays for a download that they did not choose. */
const wantsUpdates = () => answers.updates ?? !state.metered;

async function lookAtCost() {
  if (!system) return;
  const used = (await call('net.list').catch(() => [])).filter((link) => link.on);
  const all = await Promise.all(used.map(({ id }) => call('net.details', id).catch(() => null)));
  state.metered = all.some((link) => link?.now?.metered?.startsWith('yes'));
  if (state.step === 'network') draw();
}

/** In the demo, joining only changes a word on the page. */
const networkNow = () => (system ? status()?.network : { wifi: true, name: state.sample });

function wifiChoice(network) {
  if (!system)
    return (
      heading('Networks') +
      group(
        ...sampleNetworks.map(({ name, secured }) =>
          row(
            name,
            button('setup:sample', name, name === state.sample ? 'Disconnect' : 'Connect'),
            secured ? '' : 'This network has no password, so others can read what is sent',
          ),
        ),
      )
    );
  if (!network) return '';
  if (network.adapter) return wifiPart(network.wifi, true);
  return '<p class="setting-note">No Wi-Fi device was found, or its driver is not available yet. Connect a network cable, or share the internet connection of a phone through a USB cable.</p>';
}

function diskRow(disk) {
  const picked = disk.id === answers.disk;
  const about = disk.problem ?? describeDisk(disk);
  return `<button class="setting setup-disk" ${on('setup:disk', disk.id)} aria-pressed="${picked}" ${disk.problem || isRestoring() ? 'disabled' : ''}><span>${esc(disk.model)} · ${sizeOf(disk.size)}<small>${esc(about)}</small></span>${picked ? symbol('check', 2.6) : `<span class="value">${esc(disk.name)}</span>`}</button>`;
}

function modeRows(disk) {
  const choice = (id, name, detail, disabled) =>
    `<button class="setting setup-disk" ${on('setup:mode', id)} aria-pressed="${answers.mode === id}" ${disabled || isRestoring() ? 'disabled' : ''}><span>${name}<small>${esc(detail)}</small></span>${answers.mode === id ? symbol('check', 2.6) : ''}</button>`;
  const { free, problem } = disk.beside;
  const reason = disk.replace?.back
    ? 'An earlier installation has changed this disk. You can go back to Windows'
    : disk.replace?.problem && `${disk.replace.problem}.`;
  return (
    heading('Type of installation') +
    group(
      hasWindows(disk)
        ? choice(
            'replace',
            'Replace Windows and keep what you choose',
            disk.replace?.problem
              ? reason
              : 'You choose the files and programs that you keep. Windows remains until you remove it yourself',
            !canReplace(disk),
          )
        : '',
      choice('whole', 'Erase the whole disk', 'Everything on it is deleted'),
      choice(
        'beside',
        'Install next to the existing system',
        free ? `Uses ${sizeOf(free)} of free space and changes nothing else` : `${problem}.`,
        !free,
      ),
    ) +
    (disk.bitlocker && free
      ? '<p class="setting-note">Windows on this disk is encrypted with BitLocker. Keep its recovery key at hand, because Windows may request it once.</p>'
      : '') +
    (answers.mode === 'replace' ? windowsPart() : '')
  );
}

function diskList() {
  if (state.problem)
    return `<p class="setting-problem" role="alert">${esc(state.problem)}</p>${again()}`;
  if (!state.disks) return group(value('Searching for disks…', ''));
  const inside = state.disks.filter(({ removable }) => !removable);
  const outside = state.disks.filter(({ removable }) => removable);
  const disk = chosenDisk();
  return (
    heading('Disks in this computer') +
    group(...(inside.length ? inside.map(diskRow) : [value('No disk was found', '')])) +
    (outside.length ? heading('Removable disks') + group(...outside.map(diskRow)) : '') +
    again() +
    (disk ? modeRows(disk) : '')
  );
}

const again = () =>
  `<div class="setting-end"><button class="text-button" ${on('setup:look')} ${isRestoring() ? 'disabled' : ''}>Look Again</button></div>`;

/** A button that does nothing yet always says what it waits for. */
function diskHint() {
  if (!state.disks) return '';
  if (!chosenDisk()) return 'Choose a disk to continue.';
  if (!answers.mode) return 'Choose the type of installation.';
  return answers.mode === 'replace' ? moveHint() : '';
}

const startHint = () =>
  (answers.mode === 'replace' && roomHint()) ||
  (answers.confirmed ? '' : 'Select the confirmation above.');

/* ---------- The whole screen ---------- */

/** The way through the installation. Whoever wants to change an answer goes back to its step. */
function stepList() {
  const steps = stepsFor(answers);
  const at = steps.indexOf(state.step);
  // While it installs, and after it, the questions are over.
  const now = state.step === 'already' ? 0 : at < 0 ? steps.length - 1 : at;
  const isOver = state.step === 'done';
  const rows = steps.map((step, i) => {
    const isPast = i < now || isOver;
    const isNow = i === now && !isOver;
    return `<li><button ${on('setup:step', step)} ${isPast && at >= 0 && !isRestoring() ? '' : 'disabled'} ${isNow ? 'aria-current="step"' : ''} ${isPast ? 'data-past' : ''}><i>${isPast ? symbol('check', 2.8) : i + 1}</i>${stepNames[step]}</button></li>`;
  });
  return `<ol class="setup-steps" aria-label="Steps of the installation">${rows.join('')}</ol>`;
}

/** Beside the questions: the way, and what the menu bar would offer. */
function sidePart() {
  const charge = status()?.battery?.charge;
  const layout = layoutName(currentLayout());
  const isAtWork = state.step === 'progress';
  return (
    `<div class="setup-brand">${LOGO}<b translate="no">Universal OS</b></div>${stepList()}<span class="grow"></span>` +
    (charge == null
      ? ''
      : `<p class="setup-fact"><span>Battery</span><span>${charge}%</span></p>`) +
    (chosenLayouts().length > 1 && !isAtWork
      ? `<button class="setup-side" ${on('input:next')} title="Changes to the next one">${symbol('letters')}<span>${esc(layout)}</span></button>`
      : '') +
    (state.step === 'done'
      ? ''
      : `<button class="setup-side setup-cancel" ${on('setup:cancel')} ${isRestoring() ? 'disabled' : ''}>${symbol('desktop')}<span>${isAtWork ? 'Show the Desktop' : 'Try Without Installing'}</span></button>`) +
    (isAtWork
      ? ''
      : `<button class="setup-side" ${on('power:ask-off')}>${symbol('power')}<span>Shut Down…</span></button>`)
  );
}

/** The desktop appears, and the installation is an app like any other from now on. */
function showDesktop() {
  if (!state.isAlone) return;
  state.isAlone = false;
  setAlone(false);
  setPref('wasWelcomed', true);
}

async function leave() {
  // The work goes on in its window.
  if (state.step === 'progress') {
    showDesktop();
    return draw();
  }
  if (state.isAlone && stepsFor(answers).indexOf(state.step) > 0) {
    const yes = await ask(
      'Try Universal OS without installing it?',
      'The desktop opens, and nothing on this computer is changed. Your answers are not kept. “Install Universal OS” on the desktop starts the installation again.',
      [
        ['', 'Continue Installing'],
        ['try', 'Try Without Installing'],
      ],
      '',
      'setup',
    );
    // It can have changed while the question was open.
    if (yes !== 'try' || state.step === 'progress') return;
  }
  showDesktop();
  answers = fresh();
  // The next time begins with a new look at the disks.
  state.disks = null;
  forgetMove();
  goTo('language');
  runAction('window:close', 'setup');
}

/* ---------- Window ---------- */

function render() {
  const { title, text, html, next, ready = true, hint, danger } = pages[state.step]();
  const place = stepsFor(answers).indexOf(state.step);
  const back =
    place > 0
      ? `<button class="text-button setup-back" ${on('setup:back')} ${isRestoring() ? 'disabled' : ''}>Back</button>`
      : '';
  const cancel =
    place >= 0 && !state.isAlone
      ? `<button class="text-button setup-cancel" ${on('setup:cancel')} ${isRestoring() ? 'disabled' : ''}>Cancel</button>`
      : '';
  const go = next
    ? `<button class="text-button ${danger ? 'setup-danger' : 'setup-go'}" ${on('setup:next')} ${ready ? '' : 'disabled'}>${next}</button>`
    : '';
  const problem =
    state.problem && ['user', 'key'].includes(state.step)
      ? `<p class="setting-problem" role="alert">${esc(state.problem)}</p>`
      : hint && !ready
        ? `<span class="setup-hint" role="status">${hint}</span>`
        : '';
  return {
    className: 'setup',
    sidebar: state.isAlone ? sidePart() : '',
    title: 'Install Universal OS',
    page: state.step,
    row: place >= 0 ? 'questions' : undefined,
    place,
    body: `<div class="setup-head">${iconFor('setup')}<h2>${title}</h2><p>${text}</p></div>${html}${system ? '' : demoNote('This is a demo with sample disks. It cannot install anything.')}`,
    footer: `<div class="setup-buttons">${back}<span class="grow"></span>${problem}${cancel}${go}</div>`,
  };
}

function goTo(step) {
  Object.assign(state, { step, problem: '' });
  answers.confirmed = false;
  closeEyes();
  draw();
  if (step === 'disk' && !state.disks) loadDisks();
  if (step === 'files') countSizes();
  if (step === 'summary' && answers.mode === 'replace') countRoom();
  if (step === 'fit') loadFit();
  if (step === 'network') {
    if (status()?.network?.wifi) loadNetworks(true);
    lookAtCost();
  }
  // Nothing is erased by pressing Enter too often.
  if (step === 'summary') $('.setup-back')?.focus({ preventScroll: true });
  // The page is still moving in. A field that is brought into view would move everything with it.
  if (step === 'user') $('[data-setup=name]')?.focus({ preventScroll: true });
  if (step === 'key') showKey();
}

/** The same key stays until the end, also when the user goes back to another question. */
async function showKey() {
  try {
    answers.key ||= system ? await call('install.key') : sampleKey;
  } catch (error) {
    state.problem = error.message;
  }
  draw();
  $('[data-setup=lastGroup]')?.focus({ preventScroll: true });
}

async function loadDisks() {
  Object.assign(state, { disks: null, problem: '' });
  draw();
  try {
    state.disks = system ? await call('install.disks') : sampleDisks;
  } catch (error) {
    state.problem = error.message;
  }
  // Only at the first look. What is not possible any more is never replaced by another answer.
  const choice = answers.disk
    ? choiceAfter(chosenDisk(), answers.mode)
    : firstChoice(state.disks ?? []);
  Object.assign(answers, choice);
  const disk = chosenDisk();
  // The partitions can be others than before.
  if (answers.mode === 'replace' && disk) await lookAtWindows();
  else forgetMove();
  draw();
}

/* ---------- Installing ---------- */

function onWork({ step, percent }) {
  // Whoever comes back later sees how far it is, and not a black screen.
  if (system && state.step !== 'progress') call('idle.set', {}, {}).catch(() => {});
  Object.assign(state, { step: 'progress', work: step, percent });
  draw();
}

function finish(problem = '', news = '') {
  Object.assign(state, { step: problem ? 'failed' : 'done', problem, news, disks: null });
  Object.assign(answers, { password: '', again: '', key: '', lastGroup: '', confirmed: false });
  draw();
  if (!windows.has('setup') && !state.isAlone && system)
    notify(
      'setup',
      'Install Universal OS',
      problem || 'Universal OS is installed. Restart the computer now.',
    );
}

async function playDemo() {
  const names = Object.keys(work);
  for (const [i, step] of names.entries()) {
    onWork({ step, percent: Math.round((i / names.length) * 100) });
    await wait(700);
  }
}

/** What does not fit never starts. */
const canStart = () => answers.confirmed && (answers.mode !== 'replace' || roomFits());

async function start() {
  const request = requestFor(
    {
      ...answers,
      ...moveAnswers(),
      language: prefs.language,
      region: country(),
      helps: helpsIn(prefs, defaults),
      updates: wantsUpdates(),
      online: describeNetwork(networkNow()).online,
    },
    chosenDisk(),
    keyboards(),
  );
  state.skips = false;
  onWork({ step: 'check', percent: 0 });
  try {
    const result = await (system ? call('install.start', request) : playDemo());
    finish('', result?.updates);
  } catch (error) {
    finish(error.message);
  }
}

/** The desktop can start again while the installation goes on. */
async function follow() {
  try {
    const { state: result, updates } = await call('install.watch');
    if (result === 'done') finish('', updates);
  } catch (error) {
    // An error before any step only says that there is no installer here.
    if (state.step === 'progress') finish(error.message);
  }
}

/** Without the desktop no app is open that could lose something, so there is nothing to ask. */
const restart = () => runAction(state.isAlone ? 'power:restart' : 'power:ask-restart');

function next() {
  if (state.step === 'user')
    Object.assign(answers, { user: systemNameOf(answers.user), host: systemNameOf(answers.host) });
  if (['user', 'key'].includes(state.step)) {
    const problem =
      state.step === 'user'
        ? problemWith(answers)
        : problemWithLastGroup(answers.key, answers.lastGroup);
    if (problem) {
      state.problem = problem;
      return draw();
    }
  }
  if (state.step === 'progress') {
    state.skips = true;
    draw();
    if (system) call('install.skip').catch(() => {});
    return;
  }
  if (state.step === 'summary') return canStart() && start();
  if (state.step === 'failed') {
    state.disks = null;
    return goTo('disk');
  }
  if (state.step === 'already') return restart();
  if (state.step === 'done') {
    if (system) return restart();
    answers = fresh();
    return goTo('language');
  }
  move(1);
}

/** The Windows that is there knows where the computer is, so nobody has to choose it again. */
function takeRegion(disks) {
  if (isPlaceKnown() || answers.zone) return;
  // A disk inside the computer says more than one that was only connected to it.
  const inside = [...disks].sort((one, other) => one.removable - other.removable);
  const found = inside.map(({ region }) => regionOfWindows(region)).find(Boolean);
  if (!found) return;
  setPref('region', found.country);
  answers.zone = found.zone;
  draw();
}

/** Nobody who forgot the medium in the computer should begin again on the disk of the new system. */
async function lookForEarlier() {
  const disks = await call('install.disks').catch(() => []);
  takeRegion(disks);
  const own = disks.find(({ installed }) => typeof installed === 'string');
  if (!own || !state.isAlone || state.step !== 'language') return;
  // The page is in the language of the system that is there.
  if (Object.hasOwn(languages, own.installed) && own.installed !== prefs.language)
    useLanguage(own.installed);
  goTo('already');
}

const startsAlone = Boolean(system) && !installed;
let tellOpen = () => {};
/** When the first picture is complete: at once, or as soon as the installation is in front. */
export const whenSetupIsOpen = startsAlone
  ? new Promise((resolve) => (tellOpen = resolve))
  : Promise.resolve();

/**
 * The start from the medium leads straight to the installation, without the desktop. Whoever wants to
 * try the system first is not asked again. An installation that goes on already is shown as it is:
 * its news come one after the other, and the answer to `follow` only at its end.
 */
export async function welcome(onOpen = () => {}) {
  if (prefs.wasWelcomed) {
    onOpen();
    return follow();
  }
  state.isAlone = true;
  setAlone(true);
  const end = follow();
  await Promise.race([end, wait(1200)]);
  runAction('window:open', 'setup');
  onOpen();
  lookForEarlier();
  return end;
}

function move(by) {
  const steps = stepsFor(answers);
  goTo(steps[steps.indexOf(state.step) + by]);
}

/** Keeps what was typed. Only the parts that depend on it are drawn again. */
function onInput({ target }) {
  const key = target.dataset?.setup;
  if (!key) return;
  if (key === 'confirmed') {
    answers.confirmed = target.checked;
    return draw();
  }
  if (key === 'region') return useRegion(target.value);
  if (key === 'zone') return useZone(target.value);
  const wasSuggested = answers.user === suggestUser(answers.name);
  if (['user', 'host'].includes(key)) {
    const fitting = asSystemName(target.value);
    if (fitting !== target.value) {
      const place = target.selectionStart;
      target.value = fitting;
      target.setSelectionRange?.(place, place);
    }
  }
  answers[key] = target.value;
  if (key === 'name' && wasSuggested) {
    answers.user = suggestUser(answers.name);
    $('[data-setup=user]').value = answers.user;
  }
}

export const setup = {
  render,
  init() {
    registerActions({
      'setup:next': next,
      'setup:back': () => move(-1),
      'setup:cancel': leave,
      'setup:step': goTo,
      'setup:look': loadDisks,
      'setup:language': useLanguage,
      'setup:help': (id) => {
        const [, key, wanted] = helps.find(([help]) => help === id);
        setPref(key, prefs[key] === defaults[key] ? wanted : defaults[key]);
        draw();
      },
      'setup:layout': (id) => {
        toggleLayout(id);
        draw();
      },
      'setup:disk': (id) => {
        // The disk that is chosen already keeps what was chosen for it.
        if (id === answers.disk) return;
        answers.disk = id;
        answers.mode = modeFor(chosenDisk());
        forgetMove();
        if (answers.mode === 'replace') lookAtWindows();
        draw();
        // What is still to be decided is below the disks.
        if (!answers.mode)
          $('[data-action="setup:mode"]:last-of-type')?.scrollIntoView({ block: 'nearest' });
      },
      'setup:updates': () => {
        answers.updates = !wantsUpdates();
        draw();
      },
      'setup:sample': (name) => {
        state.sample = state.sample === name ? null : name;
        draw();
      },
      'setup:mode': (mode) => {
        if (mode === answers.mode) return;
        answers.mode = mode;
        if (mode === 'replace') lookAtWindows();
        draw();
      },
      'setup:encrypt': () => {
        answers.encrypt = !answers.encrypt;
        draw();
      },
    });
    initMove(draw, chosenDisk, loadDisks);
    document.addEventListener('input', onInput);
    if (!startsAlone) return;
    onSystem('install', onWork);
    onLayout(() => state.isAlone && draw());
    onStatus(() => {
      if (state.isAlone) draw();
      if (state.step !== 'network') return;
      draw();
      lookAtCost();
    });
    welcome(tellOpen);
  },
};
