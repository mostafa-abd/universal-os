/**
 * Remove Windows: the last yes after Universal OS has taken the place of Windows. Until then every
 * file can be compared once more, and the way back stays open. "Bring Your Things" opens this window.
 */
import { registerActions } from '../core/actions.js';
import { $, esc } from '../core/dom.js';
import { call, installed, system } from '../core/system.js';
import { formatBytes } from '../data/home-files.js';
import { comparedText, percentOf, requestOf, sampleOld, whyNot } from '../data/old-windows.js';
import { momentOf } from '../data/past.js';
import { systemApps } from '../data/system-apps.js';
import { notify } from '../shell/notifications.js';
import { onWindowsChange, renderWindow, windows } from '../shell/windows.js';
import { openForm, secret, send } from './password-dialog.js';
import { button, group, heading, LOOKING, problem, row, value } from './settings-rows.js';

const APP = 'old-windows';
const EVERY = 1000;

/** `old` is what the keeper says. Null before its first answer. */
const state = { old: null, problem: '', removed: false, timer: 0 };
let isOpen = false;
const draw = () => windows.has(APP) && renderWindow(APP);

async function look() {
  clearTimeout(state.timer);
  try {
    if (system) state.old = await call('windows-old.state');
    else state.old ??= { ...sampleOld };
    state.problem = '';
  } catch ({ message }) {
    state.problem = message;
  }
  draw();
  if (system && state.old?.compare?.running && windows.has(APP))
    state.timer = setTimeout(look, EVERY);
}

/** Without a keeper there is nothing to compare, so the numbers only run. */
function sampleRound(done = 0) {
  clearTimeout(state.timer);
  const all = 4200;
  const at = Math.floor(Date.now() / 1000);
  state.old.compare =
    done < all
      ? { running: true, done, all }
      : { files: all, compared: all, changed: 3, problems: [], stopped: false, at };
  state.old.ready = done >= all;
  draw();
  if (done < all) state.timer = setTimeout(sampleRound, 300, done + 600);
}

/** `asleep`: also when Windows was not shut down, because it cannot start any more. */
async function compare(isOn, asleep = false) {
  if (!system) {
    if (isOn) return sampleRound();
    clearTimeout(state.timer);
    state.old.compare = null;
    return draw();
  }
  let reason = '';
  try {
    await call('windows-old.compare', { on: isOn, asleep });
  } catch ({ message }) {
    reason = message;
  }
  await look();
  if (reason) {
    state.problem = reason;
    draw();
  }
}

/* ---------- The page ---------- */

const about = (text) => `<p class="setting-note">${text}</p>`;

function comparePart({ compare: now, moved }) {
  if (now?.running) {
    const percent = percentOf(now);
    return (
      heading('Comparison') +
      group(
        row(
          'Comparing every file…',
          button('old-windows:compare', 'stop', 'Stop'),
          `<span role="status">${percent}%</span>`,
        ),
      ) +
      `<div class="setup-bar" role="progressbar" aria-label="Comparison" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><i style="width:${percent}%"></i></div>`
    );
  }
  const found = comparedText(now);
  const again = found ? 'Compare Every File Again' : 'Compare Every File';
  return (
    heading('Comparison') +
    group(
      row(
        esc(found || 'The files have not been compared yet'),
        button('old-windows:compare', 'start', again, !moved),
        now?.at ? esc(momentOf(now.at)) : 'Each file in Windows is compared with its copy here',
      ),
      now?.changed
        ? row('Files that you have changed since then', value('', esc(String(now.changed))))
        : '',
      now?.asleep
        ? row(
            'Windows cannot start any more',
            button('old-windows:compare', 'asleep', 'Compare Anyway', !moved),
            'Only what is visible here is compared. If Windows may start again after you go back to it, do that first',
          )
        : '',
    ) +
    (now?.problems?.length
      ? heading('Files that are not correct') +
        group(...now.problems.map((text) => row(esc(text), '')))
      : '')
  );
}

function openPart({ open = [], openCount = 0 }) {
  if (!openCount) return '';
  const more = openCount - open.length;
  return (
    heading('Not in place yet') +
    group(
      ...open.map(({ from, why }) => row(`<bdi>${esc(from ?? '')}</bdi>`, '', esc(why ?? ''))),
      more > 0 ? row(`${more} more items`, '') : '',
    )
  );
}

function waiting(old) {
  const reason = whyNot(old);
  return [
    group(
      row(
        `Windows on drive ${esc(old.drive ?? 'C')}`,
        `<span class="value">${formatBytes(old.size + (old.start ?? 0))}</span>`,
        'It remains on this computer with all its files until you remove it',
      ),
      row(
        'Files, programs and sign-ins that you keep',
        old.moved
          ? '<span class="value">In place</span>'
          : button('window:open', 'things', 'Bring Your Things…'),
        old.moved ? '' : 'Not all of them are in place yet',
      ),
    ),
    openPart(old),
    comparePart(old),
    heading('Your decision'),
    group(
      row(
        'Go back to Windows',
        button('old-windows:back', '', 'Go Back to Windows…', !old.back || old.compare?.running),
        old.back
          ? 'This is possible until you remove Windows'
          : 'What is required for this is no longer available',
      ),
      row(
        'Remove Windows',
        button('old-windows:erase', '', 'Remove Windows…', Boolean(reason)),
        reason || 'Its space is then added to Universal OS. This cannot be undone',
      ),
    ),
  ].join('');
}

function body() {
  const { old, removed } = state;
  if (removed)
    return group(row('Windows was removed', '', 'Its space now belongs to Universal OS'));
  if (!old) return state.problem ? '' : group(LOOKING);
  if (old.state === 'erasing')
    return (
      group(
        row(
          'The removal of Windows is not finished',
          button('old-windows:erase', '', 'Continue…'),
          'It was interrupted. Your files in Universal OS are not affected',
        ),
      ) + about('It is no longer possible to go back to Windows.')
    );
  if (old.state === 'leaving')
    return group(
      row('This computer starts Windows the next time', '', 'Restart the computer to continue'),
    );
  if (old.state !== 'waiting')
    return group(row('There is no previous Windows on this computer', ''));
  return waiting(old);
}

const render = () => ({
  className: 'settings old-windows',
  heading: `<div class="title"><b>Remove Windows</b>${system ? '' : '<small>Sample data</small>'}</div>`,
  page: APP,
  body: `${problem(state.problem)}${body()}`,
});

/* ---------- Questions ---------- */

const askErase = () =>
  openForm('old-windows-erase', {
    title: 'Remove Windows permanently?',
    text:
      state.old.state === 'erasing'
        ? 'The removal continues where it was interrupted. Enter your password.'
        : 'Windows and everything that is still on its drive are deleted. This cannot be undone, and it is no longer possible to go back to Windows. Enter your password.',
    fields: secret('old-windows-password', 'Password'),
    go: 'Remove Windows',
  });

const askBack = () =>
  openForm('old-windows-back', {
    title: 'Go back to Windows?',
    text: 'The computer restarts and starts Windows. All files of Windows are kept. Everything that was created or changed in Universal OS is deleted, so copy new files to another drive first. The drive of Windows remains smaller than before until you start the installation medium and choose Go Back to Windows there as well. Enter your password.',
    fields: secret('old-windows-password', 'Password'),
    go: 'Go Back to Windows',
  });

async function erase(form) {
  const { value: password } = $('input', form);
  let answer = null;
  const isDone = await send(form, 'Removing Windows…', async () => {
    answer = system
      ? await call('windows-old.erase', requestOf(state.old, password))
      : { erased: true };
  });
  if (isDone && answer?.erased) {
    state.removed = true;
    systemApps[APP].hidden = true;
    notify('settings', 'Windows was removed', 'Its space now belongs to Universal OS.');
    return draw();
  }
  await look();
  if (isDone) {
    state.problem = `Nothing was removed. ${(answer?.problems ?? []).join('. ')}`;
    draw();
  }
  return undefined;
}

async function back(form) {
  const { value: password } = $('input', form);
  await send(form, 'Going back to Windows…', async () => {
    if (system) await call('windows-old.back', requestOf(state.old, password));
  });
  look();
}

function init() {
  registerActions({
    'old-windows:compare': (what) => compare(what !== 'stop', what === 'asleep'),
    'old-windows:erase': askErase,
    'old-windows:back': askBack,
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'old-windows-erase') erase(target);
    if (target.dataset.form === 'old-windows-back') back(target);
  });
  onWindowsChange(() => {
    if (windows.has(APP) === isOpen) return;
    isOpen = windows.has(APP);
    if (isOpen) look();
    else clearTimeout(state.timer);
  });
  // Only a computer that still has a Windows shows this app among the others.
  if (installed)
    call('windows-old.state').then(
      ({ state: now }) => (systemApps[APP].hidden = now === 'none'),
      () => {},
    );
}

export const oldWindows = { render, init };
