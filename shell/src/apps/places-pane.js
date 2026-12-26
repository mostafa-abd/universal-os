/** Saved Files: the folder of each kind of thing, and what older versions left on the desktop. */
import { registerActions, runAction } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { onPrefChange, prefs } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import {
  choosePlace,
  isMade,
  kinds,
  lookAtPlaces,
  placeName,
  placeOfKind,
  startPlaces,
  usualPlace,
} from '../data/places.js';
import { symbol } from '../art/icons.js';
import { follow } from '../shell/follow.js';
import { notify } from '../shell/notifications.js';
import { renderWindow, windows } from '../shell/windows.js';
import { chooseFolder } from './file-dialog.js';
import { button, group, heading, intro, row, toggle } from './settings-rows.js';

const OTHER = ':other';
/** How many pictures and films of the screen lie on the desktop. */
let old = 0;

const draw = () => windows.has('settings') && renderWindow('settings');
const fail = ({ message }) => notify('settings', 'The action failed', message);

/** The folders to choose from. One that was chosen before is among them. */
export function optionsFor(kind) {
  const paths = [usualPlace(kind), 'Desktop', 'Documents', 'Downloads', placeOfKind(kind)];
  return [
    ...[...new Set(paths)].map((path) => [path, placeName(path)]),
    [OTHER, 'Another Folder…'],
  ];
}

function placeRow(kind) {
  const now = placeOfKind(kind);
  const { name } = kinds[kind];
  const options = optionsFor(kind).map(
    ([path, label]) =>
      `<option value="${esc(path)}" ${path === now ? 'selected' : ''}>${esc(label)}</option>`,
  );
  const show = `<button class="text-button" ${on('places:show', kind)} ${isMade(kind) || !system ? '' : 'disabled title="The folder is created when the first file is saved"'}>Show</button>`;
  return row(
    name,
    `<span class="setting-buttons"><label class="select"><select data-place="${kind}" aria-label="${name}">${options.join('')}</select>${symbol('select', 2.2)}</label>${show}</span>`,
  );
}

const oldNote = () =>
  old
    ? group(
        row(
          old === 1
            ? 'One picture or recording is on the desktop'
            : `${old} pictures and recordings are on the desktop`,
          button('places:move-old', '', 'Move to Their Folder'),
          'Universal OS saved them there before each type had a folder. Nothing is moved unless you want it.',
        ),
      )
    : '';

export const placesPane = () =>
  intro(
    'places',
    'Every type of file has a folder of its own. It is created when the first file is saved.',
  ) +
  oldNote() +
  heading('Screen') +
  group(placeRow('screenshots'), placeRow('recordings')) +
  heading('Camera, microphone and scanner') +
  group(...['photos', 'films', 'voice', 'scans'].map(placeRow)) +
  heading('From a phone or a computer nearby') +
  group(placeRow('phonePictures'), placeRow('phone')) +
  heading('Documents') +
  group(placeRow('documents')) +
  heading('Mail and downloads') +
  group(
    placeRow('mail'),
    toggle(
      'sortDownloads',
      'Sort new downloads by type',
      'They go to Pictures, Music, Videos, Documents, Archives and Apps inside Downloads. The list in the Browser can no longer find them there.',
    ),
  ) +
  (system ? '' : '<p class="setting-note">In a browser nothing is saved to these folders.</p>');

/** What is asked when the page opens. */
export async function openPlacesPane() {
  if (!system) return;
  [old] = await Promise.all([call('places.old').catch(() => 0), lookAtPlaces().catch(() => {})]);
  draw();
}

async function choose(kind, path) {
  if (path === OTHER) {
    path = await chooseFolder(placeOfKind(kind), 'Choose');
    // The home folder itself would soon be full of small files.
    if (path === '') notify('settings', 'Choose a folder inside your files', '');
    if (!path) return draw();
    if (path.startsWith('/')) {
      notify('settings', 'This folder is on another disk', 'It must be on the disk of the system.');
      return draw();
    }
  }
  await choosePlace(kind, path).catch(fail);
  await openPlacesPane();
  draw();
}

async function moveOld() {
  try {
    const count = await call('places.moveOld');
    notify('settings', count === 1 ? 'One file was moved' : `${count} files were moved`, '', {
      actions: [['show', 'Show in Files']],
      act: () => showPlace('screenshots'),
    });
  } catch (error) {
    fail(error);
  }
  await openPlacesPane();
}

function showPlace(kind) {
  runAction('window:open', 'files');
  runAction('files:open-path', placeOfKind(kind));
}

async function keepOnDesktop() {
  await choosePlace('screenshots', 'Desktop').catch(fail);
  await choosePlace('recordings', 'Desktop').catch(fail);
}

/** Says it once, because nobody asked for the change. */
async function tellNews() {
  const count = await call('places.old').catch(() => 0);
  notify(
    'screenshot',
    'Screenshots have their own folder now',
    `New files are saved in ${placeName(placeOfKind('screenshots'))}, and recordings in ${placeName(placeOfKind('recordings'))}.`,
    {
      actions: [
        count ? ['move', 'Move Existing Files'] : ['more', 'Settings'],
        ['keep', 'Keep on Desktop'],
      ],
      act(name) {
        if (name === 'move') return moveOld();
        if (name === 'keep') return keepOnDesktop();
        runAction('settings:open', 'places');
      },
    },
  );
}

const sendSorting = () => call('places.sort', prefs.sortDownloads).catch(fail);

export function initPlaces() {
  registerActions({
    'places:show': showPlace,
    'places:move-old': moveOld,
  });
  document.addEventListener('change', ({ target }) => {
    const { place } = target.dataset;
    if (place) choose(place, target.value);
  });
  startPlaces().then((asks) => asks && system && tellNews(), fail);
  if (!system) return;
  onPrefChange(follow(['sortDownloads'], 'The setting was not changed', 'places.sort'));
  if (prefs.sortDownloads) sendSorting();
}
