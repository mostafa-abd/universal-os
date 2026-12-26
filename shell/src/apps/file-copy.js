/**
 * Moves and copies files. When names are taken there, both files are shown next to each other and
 * the user chooses. Long work shows how far it is, see job-panel.js.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { momentText, numberText } from '../core/region.js';
import { call, onSystem, system } from '../core/system.js';
import {
  carryFiles,
  diskOf,
  findItem,
  fitsInto,
  folders,
  fullTitleOf,
  holderOf,
  isProtected,
  planFiles,
  titleOf,
} from '../data/folders.js';
import { formatBytes } from '../data/home-files.js';
import { carrySamples, chooseAll, makeGauge, planSamples } from '../data/transfer.js';
import { notify } from '../shell/notifications.js';
import { cancel, give, show } from './file-ask.js';
import { endJob, findJob, initJobs, isFromBefore, startJob, tellJob } from './job-panel.js';
import { kindOf, smallPicture } from './previews.js';

const STOPPED = 'Stopped';
const verbs = { move: 'Moving', copy: 'Copying', duplicate: 'Copying' };

/* ---------- The question ---------- */

const when = (date) => momentText(new Date(date));

/** One of the two items with the same name. `other` is what it is compared with. */
function card(item, other, title) {
  const both = [item, other].every(({ kind, bytes }) => kind !== 'folder' && bytes !== undefined);
  const time = (one) => new Date(one.modified ?? one.created).getTime();
  const isNewer = time(item) > time(other);
  const isLarger = both && item.bytes > other.bytes;
  const size = item.kind === 'folder' ? '' : (item.size ?? formatBytes(item.bytes));
  return `<figure><figcaption>${title}</figcaption>${smallPicture(item)}<small>${esc(kindOf(item))}</small>${size && `<b ${isLarger ? 'class="more"' : ''}>${esc(size)}${isLarger ? ' · larger' : ''}</b>`}<b ${isNewer ? 'class="more"' : ''}>${when(time(item))}${isNewer ? ' · newer' : ''}</b></figure>`;
}

/** What the buttons say about the one that is there already. */
function fate(clash, trash) {
  if (clash.folders)
    return 'Merge combines the contents of both into one folder. You will be asked about files with the same name.';
  return trash
    ? 'The replaced item will be moved to the Trash.'
    : 'This disk has no Trash, so the replaced item will be deleted permanently.';
}

async function askClash(clash, more, { place, trash, count }) {
  const { from, to, folders: both, fixed } = clash;
  const inside = clash.key.split('/').slice(0, -1).pop();
  const where = inside ?? folders[place].name;
  const name = fullTitleOf(from);
  const buttons = [
    ['skip', 'Skip'],
    ...(fixed ? [] : [['replace', 'Replace']]),
    ['both', 'Keep Both'],
    ...(both ? [['merge', 'Merge']] : []),
  ];
  const row = buttons.map(
    ([value, label], i) =>
      `<button type="button" ${i === buttons.length - 1 ? 'class="primary" autofocus' : ''} ${on('files:choose', value)}>${label}</button>`,
  );
  const all = more
    ? `<label class="for-all"><input type="checkbox" name="all"> Do the same with ${more} more ${both ? 'folder' : 'item'}${more === 1 ? '' : 's'}</label>`
    : '';
  const answered = show(
    `<div class="dialog clash glass thick" role="alertdialog" aria-label="This name is already in use"><h2 dir="auto" data-ours>“${esc(name)}” is already in “${esc(where)}”</h2><div class="pair">${card(to, from, 'Already there')}${card(from, to, count > 1 ? 'Coming now' : 'The new one')}</div><p class="same" role="status" hidden></p><p>${fate(clash, trash)}</p>${all}<div class="buttons">${cancel}<span></span>${row.join('')}</div></div>`,
  );
  compare(clash);
  return answered;
}

/** Says whether two files of one size hold the same, as soon as that is known. */
async function compare({ from, to }) {
  const line = $('.clash .same');
  if (!system || from.kind === 'folder' || from.bytes !== to.bytes) return;
  const same = await call('files.same', from.path, to.path).catch(() => null);
  if (same === null || !line.isConnected) return;
  line.textContent = same
    ? 'The contents of both files are exactly the same.'
    : 'Their contents are different.';
  line.hidden = false;
}

/* ---------- The work ---------- */

const nameOf = (refs) =>
  refs.length === 1 ? `“${titleOf(findItem(refs[0]))}”` : `${refs.length} items`;

function refuseLack({ needs, free }, place) {
  const disk = diskOf(place)?.name;
  const where = disk ? `“${disk}”` : 'this computer';
  throw new Error(
    `There is not enough space on ${where}. This requires ${formatBytes(needs)}, and ${formatBytes(free)} are free. Nothing was changed.`,
  );
}

const ways = {
  stop: (id) => call('files.stop', id).catch(() => {}),
  pause: (id, rests) => call('files.pause', id, rests).catch(() => {}),
};

/**
 * The page was loaded again, and the bridge still works for the one before. Its answer reaches nobody,
 * so all that is known is in the news.
 */
function follow({ job: id, kind, name, rests, ended, failed }) {
  const known = findJob(id);
  if (!ended) {
    const title = kind === 'move' ? 'Moving files' : 'Copying files';
    if (!known) startJob({ id, title, ...ways }).rests = rests;
    return tellJob(id, ({ rests: now }) => ({ note: name, line: now ? 'Paused' : 'Working…' }));
  }
  if (known) endJob(known);
  if (failed)
    notify(
      'files',
      'Some files were left out',
      'They could not be copied or moved to their new place.',
    );
}

/**
 * Moves or copies items into a folder. Answers with { problems, stopped }, or with null when the
 * user did not want it. What it did is in the batch, see folders.js.
 */
export async function carry(kind, refs, place, batch) {
  const goes = (item) => item && item.kind !== 'app' && (kind === 'copy' || !isProtected(item));
  const items = refs.filter((ref) => goes(findItem(ref)));
  if (!items.length) return null;
  if (items.some((ref) => !fitsInto(findItem(ref), place)))
    throw new Error(
      folders[place] && !diskOf(place)?.readOnly
        ? 'A folder cannot be placed in itself'
        : 'Items cannot be placed there',
    );
  if (kind === 'move' && items.every((ref) => holderOf(ref) === place)) return null;
  const goal = kind === 'duplicate' ? '' : ` to “${folders[place].name}”`;
  const job = startJob({ title: `${verbs[kind]} ${nameOf(items)}${goal}`, ...ways });
  try {
    const plan = system
      ? await planFiles(kind, items, place, job.id)
      : planSamples(kind, items, place);
    if (job.stopping) return null;
    if (plan.needs) refuseLack(plan, place);
    let choices = {};
    if (plan.clashes.length) {
      job.asks = true;
      const more = { place, trash: plan.trash, count: items.length };
      choices = await chooseAll(plan.clashes, (clash, rest) => askClash(clash, rest, more));
      job.asks = false;
      if (!choices) return null;
    }
    job.gauge = makeGauge(plan.bytes);
    job.several = items.length > 1;
    Object.assign(job, { line: 'Working…', percent: 0 });
    return await (system
      ? carryFiles(kind, items, place, choices, job.id, batch)
      : carrySamples(kind, items, place, choices, batch));
  } catch (error) {
    if (error.message === STOPPED) return null;
    throw error;
  } finally {
    endJob(job);
  }
}

export function initCopies() {
  initJobs();
  registerActions({
    'files:choose': (choice) => give({ choice, all: Boolean($('.clash [name="all"]')?.checked) }),
  });
  if (!system) return;
  // What was pressed last counts, because news from before can still be on their way.
  onSystem('transfer', (news) => {
    if (isFromBefore(news.job)) return follow(news);
    const { job, bytes, items, name, rests: rested, ended } = news;
    if (ended) return;
    tellJob(job, ({ gauge, several, rests = rested }) =>
      gauge
        ? { note: several ? name : '', ...gauge({ bytes, rests }, performance.now() / 1000) }
        : { line: `Counting… ${numberText(items)} items` },
    );
  });
}
