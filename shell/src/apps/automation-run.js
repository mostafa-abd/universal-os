/** Runs automations, one step after the other, and starts them by themselves. */
import { registerActions, runAction } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { isFresh } from '../core/fresh.js';
import { onPrefChange, prefs } from '../core/prefs.js';
import { call, onStatus, onSystem, screenIsLocked, system } from '../core/system.js';
import {
  dueAt,
  kinds,
  needsFiles,
  nextMoment,
  problemOf,
  startedBy,
  startsAlone,
} from '../data/automations.js';
import { modesOf } from '../data/focus-modes.js';
import { systemApps } from '../data/system-apps.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { onBegin } from '../shell/startup.js';
import { does } from './automation-steps.js';
import { chooseAnything } from './file-dialog.js';

/** The clock is looked at this often while one waits for a time, because timers sleep too. */
const LOOK = 20_000;
/** One that something starts, and that causes the same again, does not go round and round. */
const AGAIN = 60_000;

export const has = {
  app: (id) => Boolean(systemApps[id]) || prefs.installed.includes(id),
  list: (id) => prefs.playlists.some((list) => list.id === Number(id)),
  focus: (id) => modesOf(prefs.focusModes).some((mode) => mode.id === id),
};

export const automationAt = (id) => prefs.automations.find((one) => one.id === Number(id)) ?? null;

/** Those that run now: id → { at, stop }. */
const runs = new Map();
const listeners = [];
/** Hears when one starts, goes on to its next step, or ends. */
export const onRuns = (listener) => listeners.push(listener);
const tell = () => listeners.forEach((listener) => listener());
/** The number of the step that runs now, or -1. */
export const stepNow = (id) => runs.get(Number(id))?.at ?? -1;

const show = (id) => runAction('automations:open', id);

/** Whoever pressed gets the answer at once, also with a Focus that keeps messages away. */
function failed(one, at, { message }, byHand) {
  const title = `“${one.name}” stopped`;
  const text = `Step ${at + 1}, ${kinds[one.steps[at].do]?.name ?? 'unknown'}: ${message}`;
  if (byHand)
    return openLayer(
      `<div class="dialog glass thick" role="alertdialog" aria-label="The automation stopped"><h2>${esc(title)}</h2><p>${esc(text)}</p><div><button ${on('automations:show', one.id)}>Show</button><button class="primary" ${on('layer:close')}>OK</button></div></div>`,
      { dim: true, above: true },
    );
  notify('automations', title, text, {
    actions: [['show', 'Show']],
    act: (name) => ['show', 'default'].includes(name) && show(one.id),
  });
}

/**
 * Runs one. `files` are paths that were chosen, and `byHand` says that a person started it. Returns
 * whether everything was done.
 */
export async function run(id, { files = null, byHand = true } = {}) {
  const one = automationAt(id);
  if (!one)
    return void notify('automations', 'This automation no longer exists', 'It was deleted.');
  if (runs.has(one.id)) return false;
  if (!one.steps.length) return void runAction('automations:open', one.id);
  // Nothing begins when a later step cannot work.
  const wrong = one.steps.findIndex((step) => problemOf(step, has));
  if (wrong >= 0)
    return void failed(one, wrong, new Error(problemOf(one.steps[wrong], has)), byHand);
  const isAsked = needsFiles(one) && !files?.length;
  const chosen = isAsked ? await chooseAnything('') : null;
  if (isAsked && chosen === null) return false;
  const stopper = new AbortController();
  const { signal } = stopper;
  const stopped = new Promise((_, stop) =>
    signal.addEventListener('abort', () => stop(signal.reason), { once: true }),
  );
  stopped.catch(() => {});
  const mine = { at: 0, stop: () => stopper.abort(new Error('It was stopped.')) };
  runs.set(one.id, mine);
  const now = { files: files ?? [chosen], signal, byHand, opened: [], name: one.name };
  try {
    for (const [at, step] of one.steps.entries()) {
      mine.at = at;
      tell();
      const made = await Promise.race([does[step.do](step, now), stopped]);
      if (kinds[step.do].files) now.files = made;
    }
    return true;
  } catch (error) {
    if (!signal.aborted) failed(one, mine.at, error, byHand);
    return false;
  } finally {
    runs.delete(one.id);
    tell();
  }
}

export const stop = (id) => runs.get(Number(id))?.stop();

/* ---------- By themselves ---------- */

/** When each one started by itself last. */
const lately = new Map();
/** Those whose moment came while the screen was locked: id → when. */
const waiting = new Map();

function startAlone(list) {
  const now = Date.now();
  for (const { id } of list) {
    if (screenIsLocked()) waiting.set(id, now);
    else if (!isFresh(lately.get(id), AGAIN, now)) {
      lately.set(id, now);
      run(id, { byHand: false });
    }
  }
}

/** An hour behind the lock is too late for what belongs to a moment. */
function afterLock() {
  const soon = [...waiting].filter(([, at]) => isFresh(at, 3_600_000)).map(([id]) => id);
  waiting.clear();
  startAlone(prefs.automations.filter(({ id }) => soon.includes(id)));
}

let timer = null;
let looked = 0;
function look() {
  const now = Date.now();
  startAlone(dueAt(prefs.automations, looked, now));
  looked = now;
  wait();
}
/** Nothing runs here while no automation waits for a time. */
function wait() {
  clearTimeout(timer);
  const moments = prefs.automations
    .filter((one) => startsAlone(one) === 'time')
    .map((one) => nextMoment(one.when, looked))
    .filter(Boolean);
  if (!moments.length) return;
  timer = setTimeout(look, Math.min(LOOK, Math.max(0, Math.min(...moments) - Date.now()) + 20));
}

let seen = { displays: null, network: null, charge: null, isEmptying: false };
function hear(news) {
  const before = seen;
  seen = { ...seen, ...news };
  startAlone(startedBy(prefs.automations, before, seen));
}
const hearDisplays = (view) =>
  view?.displays && hear({ displays: view.displays.filter(({ on }) => on !== false).length });

export function initAutomationRuns() {
  registerActions({
    // A second press stops one that takes long.
    'automations:run': (id) => (stepNow(id) >= 0 ? stop(id) : run(id)),
    'automations:run-files'(value) {
      const [id, files] = JSON.parse(value);
      return run(id, { files });
    },
    'automations:stop': stop,
    'automations:show': (id) => (closeLayer(), show(id)),
  });
  looked = Date.now();
  wait();
  onPrefChange((key) => {
    if (key !== 'automations') return;
    // A time that is over already does not count for one that was just changed.
    looked = Date.now();
    wait();
  });
  if (!system) return;
  onBegin(() => startAlone(prefs.automations.filter((one) => startsAlone(one) === 'login')));
  onSystem('locked', (isLocked) => !isLocked && waiting.size && afterLock());
  onStatus(({ battery, network }) =>
    hear({
      network: network?.name ?? '',
      charge: battery?.charge ?? null,
      isEmptying: battery?.state === 'Discharging',
    }),
  );
  onSystem('displays', hearDisplays);
  call('displays.list').then(hearDisplays, () => {});
}
