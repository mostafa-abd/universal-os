/** Notes: folders, search, lists to tick off, pictures, and a place for what was deleted. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { picturesIn, plainLines, withPicture } from '../core/note-text.js';
import { t } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { readText } from '../core/text.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import {
  findNotes,
  freePictures,
  grouped,
  isEmpty,
  KEPT_DAYS,
  longDate,
  newId,
  notesIn,
  shortDate,
  summaryOf,
  titleOf,
  withoutOld,
  wordsOf,
} from '../data/notes.js';
import { isPlain } from '../data/font-look.js';
import { PICTURES } from '../data/picture-files.js';
import { isNoteText } from '../data/sharing.js';
import { openFile } from '../data/text-files.js';
import { addContextMenu, showContextMenu } from '../shell/context-menu.js';
import { useFontPanel } from '../shell/font-panel.js';
import { item, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { newTab, onMiddleClick, tabStates, useTabs } from '../shell/tabs.js';
import { openWindow, renderWindow } from '../shell/windows.js';
import {
  closedView,
  forget as forgetOpen,
  initNoteLocks,
  isClosed,
  lockItems,
  lockTool,
  readable,
  write,
} from './note-locks.js';
import { ask } from './archive-dialogs.js';
import { askText } from './ask-text.js';
import { chooseFile } from './file-dialog.js';
import {
  addPicture,
  keepPicture,
  NOTE_SIZE,
  focusSheet,
  format,
  formatNow,
  pictureUrl,
  saveNow,
  showNote,
  startSheet,
  stillNote,
} from './note-editor.js';
import { exportMenu, exportNotes, importNotes } from './note-files.js';
import { goneForEver, initNoteSync } from './note-sync.js';
import { printText } from './print-dialog.js';
import { navGroup, sidebarNav, toolGroup } from './ui.js';

const APP = 'notes';
/** What a tab shows. `held` is the note that somebody wrote in since the last search. */
const fresh = (values) => ({ place: 'all', selected: null, query: '', held: null, ...values });
const state = fresh();

const draw = () => renderWindow(APP);
const folders = () => prefs.noteFolders;
const find = (id) => prefs.notes.find((note) => note.id === Number(id));
const folderName = (id) => folders().find((folder) => folder.id === id)?.name ?? 'Notes';
const placeTitle = ({ place, query } = state) =>
  query
    ? 'Search'
    : ({ all: 'All Notes', deleted: 'Recently Deleted' }[place] ?? folderName(place));
const shown = () =>
  state.query
    ? findNotes(notesIn(prefs.notes, 'all', folders()), state.query, state.held)
    : notesIn(prefs.notes, state.place, folders());

function change(id, how) {
  setPref(
    'notes',
    prefs.notes.map((note) => (note.id === Number(id) ? { ...note, ...how } : note)),
  );
  draw();
}

/** The note that is open. When it is not in the list, it is the first one there. */
function current() {
  const groups = grouped(shown());
  const list = groups.flatMap(([, notes]) => notes);
  const note = list.find(({ id }) => id === state.selected) ?? list[0];
  state.selected = note?.id ?? null;
  return { groups, count: list.length, note };
}

/* ---------- Markup ---------- */

function row(note) {
  const [picture] = picturesIn(note);
  // It stands in front of the person's words, where nothing is looked up.
  const time = t(shortDate(note.deleted ?? note.changed));
  const inFolder = state.query || state.place === 'all';
  // "New Note" and "Picture" are words of ours, and all others are those of the person.
  const [title, more] = wordsOf(note);
  const ours = (isOwn) => (isOwn ? '' : 'data-ours');
  return `<button class="note-row" data-key="note-${note.id}" data-id="${note.id}" ${on('notes:open', note.id)} ${note.id === state.selected ? 'aria-current="page"' : ''}><span><b dir="auto" ${ours(title)}>${note.locked ? symbol(isClosed(note) ? 'lock' : 'unlock', 2) : ''}${esc(titleOf(note))}</b><small dir="auto" ${ours(more && !note.locked)}>${time ? `<time>${time}</time>` : ''}${esc(summaryOf(note))}</small>${inFolder ? `<small class="in-folder">${symbol('folder', 2)}<span dir="auto" ${ours(folders().some(({ id }) => id === note.folder))}>${esc(folderName(note.folder))}</span></small>` : ''}</span>${picture ? `<img src="${esc(pictureUrl(picture))}" alt="" loading="lazy">` : ''}</button>`;
}

function sidebar() {
  const count = (place) => notesIn(prefs.notes, place, folders()).length;
  const nav = (place, name, icon, isOwn) => ({
    isOwn,
    ...{ action: 'notes:place', value: place, name, icon: symbol(icon), count: count(place) },
    selected: !state.query && state.place === place,
  });
  return sidebarNav(
    navGroup('On This Computer', [
      nav('all', 'All Notes', 'documents'),
      nav(0, 'Notes', 'folder'),
      ...folders().map(({ id, name }) => nav(id, name, 'folder', true)),
      ...(count('deleted') ? [nav('deleted', 'Recently Deleted', 'trash')] : []),
      { action: 'notes:folder-new', name: 'New Folder…', icon: symbol('plus') },
    ]),
  );
}

function middle({ groups, count, note }) {
  const rows = groups.map(
    ([title, notes]) =>
      `<h4 data-key="group-${esc(title)}">${title}</h4>${notes.map(row).join('')}`,
  );
  const none = state.query ? 'Nothing found' : 'No notes';
  return `<header class="bar"><div class="title"><b dir="auto" data-ours>${esc(placeTitle())}</b><small>${count} ${count === 1 ? 'note' : 'notes'}</small></div><span class="grow"></span>${toolGroup([lockTool(note), { action: 'notes:delete', label: 'Delete note', icon: 'trash', disabled: !note || isClosed(note) }])}</header><div class="search-field">${symbol('search', 2)}<input type="search" id="notes-find" value="${esc(state.query)}" placeholder="Search" aria-label="Search notes" autocomplete="off" spellcheck="false" maxlength="80"></div><div class="column-list" data-scroll="notes-${state.query ? 'search' : state.place}">${rows.join('') || `<p class="empty" data-key="none">${none}</p>`}</div>`;
}

function render() {
  const now = current();
  const { note } = now;
  const isGone = Boolean(note?.deleted);
  const compose = toolGroup([{ action: 'notes:new', label: 'New note', icon: 'compose' }]);
  const closed = isClosed(note);
  const disabled = !note || closed;
  return {
    className: 'notes three-columns',
    sidebar: sidebar(),
    middle: middle(now),
    page: 'note',
    heading: '',
    tools: isGone
      ? `<button class="text-button" ${on('notes:recover', note.id)}>Recover</button>`
      : toolGroup([
          { action: 'notes:format-menu', label: 'Format', icon: 'letters', disabled },
          {
            action: 'notes:format',
            value: 'check',
            label: 'Checklist',
            icon: 'checklist',
            disabled,
          },
          { action: 'notes:picture', label: 'Add a picture', icon: 'pictures', disabled },
        ]) + compose,
    body: closed
      ? closedView(note)
      : note
        ? `<div class="note-sheet"><p class="note-date">${isGone ? `Deleted ${longDate(note.deleted)}. It is kept for ${KEPT_DAYS} days.` : longDate(note.changed)}</p><div class="note-page"></div></div>`
        : '<p class="empty">No note selected</p>',
    still:
      note && !closed
        ? () =>
            `<div class="note-sheet"><p class="note-date">${longDate(note.deleted ?? note.changed)}</p>${stillNote(readable(note))}</div>`
        : undefined,
    ready: (element) =>
      note && !closed && showNote($('.note-page', element), readable(note), isGone),
  };
}

/* ---------- Menus ---------- */

const formatMenu = () => {
  const now = formatNow();
  const one = (style, name, keys) =>
    item(name, 'notes:format', style, { keys, checked: Boolean(now[style]) });
  return (
    one('head', 'Heading', '⇧⌘H') +
    one('subhead', 'Subheading', '⇧⌘J') +
    one('body', 'Body', '⇧⌘B') +
    line +
    one('bold', 'Bold', '⌘B') +
    one('italic', 'Italic', '⌘I') +
    one('underline', 'Underline', '⌘U') +
    one('strike', 'Strikethrough', '⇧⌘X') +
    line +
    one('check', 'Checklist', '⇧⌘L') +
    one('bullet', 'Bulleted List', '⇧⌘7') +
    one('number', 'Numbered List', '⇧⌘9') +
    line +
    item('Move Right', 'notes:format', 'indent') +
    item('Move Left', 'notes:format', 'outdent') +
    line +
    item('Fonts…', 'font:open', APP, { icon: 'letters' })
  );
};

const moveMenu = (note) =>
  submenu(
    'Move to',
    [{ id: 0, name: 'Notes' }, ...folders()]
      .map(({ id, name }) =>
        item(esc(name), 'notes:move', JSON.stringify([note.id, id]), {
          checked: folderName(note.folder) === name,
          isOwn: id !== 0,
        }),
      )
      .join(''),
  );

const tabRow = (action, value) => item('Open in New Tab', action, value);

const deletedMenu = (note) =>
  item('Recover', 'notes:recover', note.id) +
  line +
  item('Delete Now…', 'notes:delete', note.id, { icon: 'trash', disabled: isClosed(note) });

const noteMenu = (note, keys = {}) =>
  note.deleted
    ? deletedMenu(note)
    : item(note.pinned ? 'Unpin Note' : 'Pin Note', 'notes:pin', note.id, { icon: 'pin' }) +
      moveMenu(note) +
      // A copy of a locked note would be one that everybody can read.
      item('Duplicate', 'notes:copy', note.id, { icon: 'copy', disabled: Boolean(note.locked) }) +
      exportMenu('notes:export', note.id, { disabled: isClosed(note) }) +
      line +
      lockItems(note) +
      line +
      item('Delete', 'notes:delete', note.id, { icon: 'trash', ...keys, disabled: isClosed(note) });

function menus() {
  const note = find(state.selected);
  return {
    File:
      item('New Note', 'notes:new', '', { keys: '⌘N', icon: 'compose' }) +
      item('New Folder…', 'notes:folder-new', '', { keys: '⇧⌘N', icon: 'newFolder' }) +
      item('New Tab', 'tabs:new', APP, { keys: '⌘T' }) +
      (note ? line + noteMenu(note, { keys: '⌘⌫' }) : '') +
      line +
      item('Import…', 'notes:import') +
      exportMenu('notes:export-folder', state.place, { label: 'Export This Folder' }) +
      item('Print…', 'notes:print', '', {
        keys: '⌘P',
        icon: 'printer',
        disabled: !note || isClosed(note),
      }) +
      line +
      item('Notes on Other Devices…', 'settings:open', 'accounts'),
    Edit:
      item('Add a Picture…', 'notes:picture', '', {
        icon: 'pictures',
        disabled: !note || Boolean(note.deleted) || isClosed(note),
      }) + item('Find in All Notes', 'notes:find', '', { keys: '⌥⌘F', icon: 'search' }),
    beforeView: note && !note.deleted && !isClosed(note) ? { Format: formatMenu() } : {},
  };
}

/* ---------- What the user does ---------- */

/** Everything on the sheet is saved, and a note that nobody wrote anything in is not kept. */
function leave() {
  saveNow();
  // An empty note that waits in another tab is still wanted.
  const waiting = tabStates(APP)
    .filter((tab) => tab.state !== state)
    .map((tab) => tab.state.selected);
  const kept = prefs.notes.filter(
    (note) => note.id === state.selected || waiting.includes(note.id) || !isEmpty(note),
  );
  const now = find(state.selected);
  const isLeft = now && !now.deleted && isEmpty(now) && !waiting.includes(now.id);
  if (!isLeft && kept.length === prefs.notes.length) return;
  const stay = isLeft ? kept.filter((note) => note !== now) : kept;
  goneForEver(prefs.notes.filter((note) => !stay.includes(note)));
  setPref('notes', stay);
}

function open(id) {
  if (Number(id) !== state.selected) {
    leave();
    Object.assign(state, { selected: Number(id), held: null });
    // The search of the system finds notes in every folder.
    if (!shown().some((note) => note.id === state.selected))
      Object.assign(state, { place: find(id)?.deleted ? 'deleted' : 'all', query: '' });
    draw();
  }
  $('.app-door input', $('[data-window="notes"]'))?.focus();
}

/** Another tab, with a note of the list that is shown now or with a whole place. */
const inTab = (values) => newTab(APP, { place: state.place, ...values });
const placeOf = (value) => (['all', 'deleted'].includes(value) ? value : Number(value));

function add(note = {}) {
  leave();
  if (['all', 'deleted'].includes(state.place) || state.query)
    Object.assign(state, { place: state.place === 'deleted' ? 'all' : state.place, query: '' });
  const now = Date.now();
  state.selected = newId(prefs.notes);
  const folder = Number(state.place) || 0;
  setPref('notes', [
    {
      ...{ id: state.selected, text: '', format: 1, made: now, changed: now },
      ...(folder && { folder }),
      ...note,
    },
    ...prefs.notes,
  ]);
  openWindow(APP);
  draw();
  focusSheet(true);
}

/** A new note from the Share menu, with pictures or with the words of one text. */
async function addFiles(files) {
  try {
    if (isNoteText(files[0])) {
      const { text } = readText((await openFile(files[0].path)).text);
      return add({ text, format: undefined });
    }
    const names = [];
    for (const { path } of files) names.push(await keepPicture(path));
    add({ text: names.map((name) => `![](${name})`).join('\n') });
  } catch ({ message }) {
    notify(APP, 'The note could not be created', message);
  }
}

/** Pictures that no note shows any more go with the last one. */
function forget(gone) {
  const names = freePictures(gone, prefs.notes);
  if (system) names.forEach((name) => call('notes.drop', name).catch(() => {}));
}

async function remove(id = state.selected) {
  saveNow();
  const note = find(id);
  // Nobody deletes what they cannot read.
  if (!note || isClosed(note)) return;
  if (!note.deleted) {
    if (isEmpty(note)) {
      goneForEver([note]);
      setPref(
        'notes',
        prefs.notes.filter((one) => one !== note),
      );
      return draw();
    }
    return change(note.id, { deleted: Date.now(), pinned: false });
  }
  const answer = await ask(
    `Delete “${titleOf(note)}” now?`,
    'It cannot be restored afterwards.',
    [
      ['', 'Cancel'],
      ['go', 'Delete'],
    ],
    '',
    APP,
  );
  if (!answer) return;
  goneForEver([note]);
  setPref(
    'notes',
    prefs.notes.filter((one) => one.id !== note.id),
  );
  forgetOpen(note.id);
  forget([note]);
  if (!prefs.notes.some((one) => one.deleted)) state.place = 'all';
  draw();
}

async function nameFolder(id) {
  const folder = folders().find((one) => one.id === Number(id));
  const name = await askText({
    title: folder ? 'Rename Folder' : 'New Folder',
    label: 'Name',
    value: folder?.name ?? '',
    done: folder ? 'Rename' : 'Create',
  });
  if (folder) {
    return setPref(
      'noteFolders',
      folders().map((one) => (one === folder ? { ...folder, name } : one)),
    );
  }
  const made = { id: newId(folders()), name };
  leave();
  Object.assign(state, { place: made.id, query: '' });
  setPref('noteFolders', [...folders(), made]);
}

async function deleteFolder(id) {
  const folder = folders().find((one) => one.id === Number(id));
  if (!folder) return;
  saveNow();
  const all = notesIn(prefs.notes, folder.id, folders());
  // Nobody deletes what they cannot read, so closed notes only leave the folder.
  const closed = all.filter(isClosed);
  const inside = all.filter((note) => !isClosed(note));
  const stay = closed.length ? ' Locked notes are kept, outside of folders.' : '';
  const answer =
    !inside.length ||
    (await ask(
      `Delete the folder “${folder.name}”?`,
      `Its ${inside.length === 1 ? 'note goes' : `${inside.length} notes go`} to Recently Deleted and can be restored for ${KEPT_DAYS} days.${stay}`,
      [
        ['', 'Cancel'],
        ['go', 'Delete'],
      ],
      '',
      APP,
    ));
  if (!answer) return;
  const deleted = Date.now();
  setPref(
    'notes',
    prefs.notes.map((note) =>
      inside.includes(note)
        ? { ...note, deleted, pinned: false }
        : closed.includes(note)
          ? { ...note, folder: 0 }
          : note,
    ),
  );
  state.place = 'all';
  setPref(
    'noteFolders',
    folders().filter((one) => one !== folder),
  );
}

export const notes = {
  render,
  menus,
  init() {
    const { notes: kept, gone } = withoutOld(prefs.notes);
    if (gone.length) {
      setPref('notes', kept);
      forget(gone);
    }
    useTabs(APP, {
      state,
      fresh: () => fresh({ place: state.place === 'deleted' ? 'all' : state.place }),
      title(tab) {
        const note = find(tab.selected);
        return note ? titleOf(note) : placeTitle(tab);
      },
      isGiven({ selected }) {
        const note = find(selected);
        return Boolean(note) && !isEmpty(note);
      },
      leaves: saveNow,
      keeps: ({ place, selected }) => ({ place, note: selected }),
      takes: ({ place, note }) => ({
        place: ['all', 'deleted'].includes(place) || Number.isInteger(place) ? place : 'all',
        selected: find(note)?.id ?? null,
      }),
    });
    const put = (id, text) => {
      if (find(id)?.locked) write(id, text);
      else change(id, { text, format: 1, changed: Date.now() });
    };
    startSheet(
      (id, text) => {
        state.held = id;
        put(id, text);
      },
      (id, picture) => {
        const note = find(id);
        if (!note) return;
        if (isClosed(note)) throw new Error('This note is locked');
        put(id, withPicture(readable(note), picture));
      },
    );
    useFontPanel(APP, {
      title: 'For this whole note',
      ...{ least: 10, most: 48, size: NOTE_SIZE },
      read() {
        const note = find(state.selected);
        return note && !note.deleted && !isClosed(note) ? (note.look ?? {}) : null;
      },
      write(look) {
        saveNow();
        change(state.selected, { look: isPlain(look) ? undefined : look });
      },
    });
    registerActions({
      'notes:place'(value) {
        leave();
        Object.assign(state, fresh({ place: placeOf(value) }));
        draw();
      },
      'notes:open': open,
      'notes:open-tab': (id) => inTab({ selected: Number(id) }),
      'notes:place-tab': (value) => inTab({ place: placeOf(value) }),
      'notes:new': () => add(),
      'notes:with-files': (list) => addFiles(JSON.parse(list)),
      /** Pictures go into the note that is open, and a text becomes a note. */
      async 'notes:add-files'(list) {
        const files = JSON.parse(list);
        if (isNoteText(files[0])) return addFiles(files);
        for (const { path } of files) await addPicture(path);
      },
      // As it was written, so no sign in it becomes a list or a heading.
      'notes:new-with': (text) => add({ text, format: undefined }),
      'notes:delete': (id) => remove(id || undefined),
      'notes:recover': (id) => change(id, { deleted: null }),
      // A menu can still be there for a moment when its note is gone.
      'notes:pin': (id) => change(id, { pinned: !find(id)?.pinned }),
      'notes:copy'(id) {
        saveNow();
        const note = find(id);
        if (!note || note.locked) return;
        const { text, format: signs, folder, look } = note;
        add({ text, format: signs, ...(folder && { folder }), ...(look && { look }) });
      },
      'notes:move'(value) {
        const [id, folder] = JSON.parse(value);
        change(id, { folder });
      },
      'notes:print'() {
        saveNow();
        const note = find(state.selected);
        if (!note || isClosed(note)) return;
        const whole = readable(note);
        printText(APP, titleOf(whole), plainLines(whole).join('\n'));
      },
      'notes:export'(value) {
        const [kind, id] = value.split(' ');
        saveNow();
        const note = find(id || state.selected);
        if (note && !isClosed(note)) exportNotes([readable(note)], kind, titleOf(note));
      },
      'notes:export-folder'(value) {
        const [kind, place] = value.split(' ');
        saveNow();
        const known = notesIn(prefs.notes, Number(place) || place, folders());
        const folder = folders().find((one) => one.id === Number(place));
        exportNotes(
          known.filter((note) => !isClosed(note)).map(readable),
          kind,
          folder?.name ?? 'Notes',
          {
            closed: known.filter(isClosed).length,
          },
        );
      },
      'notes:import': () =>
        importNotes(({ notes: news, folder }) => {
          leave();
          const inside = folder ? { id: newId(folders()), name: folder } : null;
          if (inside) setPref('noteFolders', [...folders(), inside]);
          const now = Date.now();
          let id = newId(prefs.notes);
          const all = news.map((note) => ({
            ...{ id: id++, made: now, changed: now },
            ...note,
            ...(inside
              ? { folder: inside.id }
              : Number(state.place) && { folder: Number(state.place) }),
          }));
          setPref('notes', [...all, ...prefs.notes]);
          Object.assign(state, { query: '', selected: all[0].id });
          if (inside) state.place = inside.id;
          else if (state.place === 'deleted') state.place = 'all';
          openWindow(APP);
          draw();
        }),
      'notes:format': format,
      'notes:format-menu'(_value, button) {
        const { left, bottom } = button.getBoundingClientRect();
        showContextMenu(left, bottom + 6, formatMenu());
      },
      async 'notes:picture'() {
        const path = system && (await chooseFile('Pictures', 'Choose a Picture', PICTURES, 'Add'));
        if (path || !system) addPicture(path);
      },
      'notes:find'() {
        openWindow(APP);
        $('#notes-find').select();
      },
      'notes:folder-new': () => {
        openWindow(APP);
        nameFolder();
      },
      'notes:folder-name': nameFolder,
      'notes:folder-delete': deleteFolder,
    });
    addContextMenu('.notes .note-row', ({ dataset }) => {
      saveNow();
      const note = find(dataset.id);
      return note && tabRow('notes:open-tab', note.id) + line + noteMenu(note);
    });
    onMiddleClick('.notes .note-row', ({ dataset }) => runAction('notes:open-tab', dataset.id));
    onMiddleClick('.notes .sidebar [data-action="notes:place"]', ({ dataset }) =>
      runAction('notes:place-tab', dataset.value),
    );
    addContextMenu('.notes .sidebar [data-action="notes:place"]', ({ dataset }) => {
      const id = Number(dataset.value);
      const first = tabRow('notes:place-tab', dataset.value);
      if (!id) return first;
      return (
        first +
        line +
        item('Rename…', 'notes:folder-name', id, { icon: 'pen' }) +
        exportMenu('notes:export-folder', id) +
        line +
        item('Delete Folder', 'notes:folder-delete', id, { icon: 'trash' })
      );
    });
    // The words stay chosen while a button above them is pressed.
    document.addEventListener('mousedown', (event) => {
      if (event.target.closest('.notes [data-action^="notes:format"]')) event.preventDefault();
    });
    document.addEventListener('input', ({ target }) => {
      if (target.id !== 'notes-find') return;
      saveNow();
      Object.assign(state, { query: target.value.trimStart(), held: null });
      draw();
    });
    initNoteLocks();
    initNoteSync();
  },
};
