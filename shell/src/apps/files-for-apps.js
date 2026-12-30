/**
 * Installed apps ask for files through the portal, and the bridge passes that on (picker in
 * system/src). They get the window of the shell, one after the other. The window lies in the page,
 * so the shell comes in front of the app, and goes back with the keys when it closes.
 */
import { call, onSystem, screenIsLocked, system } from '../core/system.js';
import { $ } from '../core/dom.js';
import { endOfNames, fitsNames } from '../data/name-patterns.js';
import { onScreenLock } from '../shell/lock-screen.js';
import { closeLayer, layerIsOpen } from '../shell/overlays.js';
import { chooseForApp } from './file-dialog.js';

/** Questions in their order. The first one is on screen, or will be. */
let waiting = [];
let isAsking = false;
/** Also without a password, when the lock is only a cover of the page. */
let isCovered = false;
const isHidden = () => isCovered || screenIsLocked();

const TITLES = { open: 'Open', save: 'Save', 'save-many': 'Choose a folder' };

/** What the window is told. `note` says why the last answer was not good. */
function wishOf(question, note) {
  const { do: what, app, title, many, folders, name, count, kinds, kind, choices } = question;
  const own = title || (what === 'save-many' ? `Save ${count} files` : TITLES[what]);
  const isSave = what === 'save';
  return {
    title: own,
    about: app ? `${app}: ${own}` : own,
    go: question.go || (what === 'open' ? (folders ? 'Choose' : 'Open') : 'Save'),
    saves: isSave,
    files: what === 'open' && !folders,
    folders: folders || what === 'save-many',
    many,
    name,
    kinds: kinds.map(({ name: label, names, own: given, plain }) => [
      isSave && names.length === given ? endOfNames(names) : '',
      fitsNames(names, plain),
      label,
    ]),
    kind: kind ?? 0,
    choices,
    note,
  };
}

function answerOf({ do: what, many }, { value, kind, choices }) {
  if (what === 'save') {
    const { folder, name, replaces } = value;
    return { folder, name, replaces, kind, choices };
  }
  if (what === 'save-many') return { folder: value, choices };
  return { paths: many ? value.map(({ path }) => path) : [value], kind, choices };
}

/** Asks until there is an answer that the computer takes. */
async function ask(question) {
  // What an app saves without a place in mind is mostly a download.
  let folder = question.folder ?? (question.do === 'open' ? 'Documents' : 'Downloads');
  let note = '';
  while (waiting[0] === question) {
    const said = await chooseForApp(wishOf({ ...question }, note), folder);
    if (waiting[0] !== question) return;
    // The lock closes everything. The question comes back after it.
    if (!said && isHidden()) return;
    const answer = said && answerOf(question, said);
    try {
      await call('picker.answer', question.id, answer);
      return forget(question.id);
    } catch ({ message }) {
      if (!answer) return forget(question.id);
      note = message;
      folder = answer.folder ?? folder;
      question = keep(question, said);
    }
  }
}

/** What was chosen beside the file stays when the window comes a second time. */
function keep(question, { value, kind, choices }) {
  Object.assign(question, {
    kind,
    name: value.name ?? question.name,
    choices: question.choices.map((one) => ({ ...one, value: choices[one.id] })),
  });
  return question;
}

const forget = (id) => (waiting = waiting.filter((question) => question.id !== id));

/** Another window of the page is finished first. */
async function next() {
  if (isAsking || !waiting.length || layerIsOpen() || isHidden()) return;
  isAsking = true;
  await ask(waiting[0]).catch(() => forget(waiting[0]?.id));
  isAsking = false;
  // After the turn in which the last window went away.
  setTimeout(next);
}

async function add(question) {
  if (waiting.some(({ id }) => id === question.id)) return;
  waiting.push(question);
  const isWanted = await call('picker.seen', question.id).catch(() => false);
  if (isWanted) next();
  else drop(question.id);
}

/** The app does not wait any more. */
function drop(id) {
  const isOnScreen = isAsking && waiting[0]?.id === id;
  forget(id);
  if (isOnScreen) closeLayer();
}

export function initFilesForApps() {
  if (!system) return;
  onSystem('picker', add);
  onSystem('picker-closed', drop);
  onScreenLock((covered) => {
    isCovered = covered;
    next();
  });
  new MutationObserver(() => waiting.length && next()).observe($('#layer'), {
    attributes: true,
    attributeFilter: ['hidden'],
  });
  // After the page was loaded again.
  call('picker.list').then(
    (questions) => questions.forEach(add),
    () => {},
  );
}
