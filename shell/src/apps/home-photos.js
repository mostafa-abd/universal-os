/** Shows the pictures in the Pictures folder of the user. The samples are in photos.js. */
import { runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { along, t } from '../core/language.js';
import { beforeEnd, beforeLoss, prefs, setPref } from '../core/prefs.js';
import { dateText } from '../core/region.js';
import { call } from '../core/system.js';
import { symbol } from '../art/icons.js';
import {
  choose,
  foldersOf,
  movedPaths,
  movedPhotos,
  renamed,
  withAlbum,
  withoutAlbum,
  withoutPhotos,
  withPhotos,
} from '../data/albums.js';
import { findDisk } from '../data/disks.js';
import { onFileMove } from '../data/folders.js';
import { fileUrl, findHome, formatBytes } from '../data/home-files.js';
import { library } from '../data/library.js';
import { fileOf, formatOf, markNow, nameOf, packed, readPicture } from '../data/picture-files.js';
import { vaultAround } from '../data/vaults.js';
import { useAsWallpaper } from '../shell/appearance.js';
import { addContextMenu, showContextMenu } from '../shell/context-menu.js';
import { item, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { somethingIsOnTop } from '../shell/overlays.js';
import {
  closeTab,
  newTab,
  onMiddleClick,
  pickTab,
  tabStates,
  thisTab,
  useTabs,
} from '../shell/tabs.js';
import {
  closeWindow,
  getActive,
  guardClose,
  onComingBack,
  openWindow,
  renderWindow,
  windowsOf,
} from '../shell/windows.js';
import { ask } from './archive-dialogs.js';
import { askText } from './ask-text.js';
import { shareMenu } from './share.js';
import {
  close,
  doneSoFar,
  edit,
  editorView,
  follow,
  initEditor,
  isEditing,
  mayLeave,
  settle,
  turnPicture,
  unsaved,
  unsavedEdit,
} from './photo-editor.js';
import { askExport, initExport } from './photo-export.js';
import { cardFolder, cards, importItems, news } from './photo-import.js';
import { showIsOpen, startShow } from './photo-show.js';
import { printFile } from './print-dialog.js';
import { navGroup, sidebarNav, toolGroup } from './ui.js';

const APP = 'photos';
const day = (time) => dateText(new Date(time), { dateStyle: 'full' });
/** So many pictures are on the page at first. More come when the end of them comes near. */
const PAGE = 300;
const many = (count) => `${count} photo${count === 1 ? '' : 's'}`;

/** Groups a list that is sorted by time into days: [['Monday, …', [photo, …]], …]. */
export function byDay(photos) {
  const days = [];
  for (const photo of photos) {
    const name = day(photo.modified);
    if (days.at(-1)?.[0] !== name) days.push([name, []]);
    days.at(-1)[1].push(photo);
  }
  return days;
}

export function homePhotos() {
  const draw = () => renderWindow(APP);
  /** What a tab shows. `editing` says that the picture is being changed in it. */
  const fresh = (values) => ({
    ...{ open: null, section: 'library', query: '', sides: '', editing: false },
    ...{ chosen: new Set(), last: null, most: PAGE },
    ...values,
  });
  const state = fresh();
  /** How far the import from a card is. */
  let busy = '';
  const pictures = library('Pictures', 'picture', draw);
  /** What is on the card that was chosen: { id, items } */
  let card = null;

  const favorites = () => prefs.favoritePhotos ?? [];
  const fail = ({ message }) => notify(APP, 'The action failed', message);
  // A section is "library", "favorites", "album:3", "folder:Holiday" or "card:2".
  const kindNow = ({ section } = state) => section.split(':')[0];
  const valueNow = ({ section } = state) => section.slice(section.indexOf(':') + 1);
  const albumNow = (tab = state) =>
    kindNow(tab) === 'album'
      ? prefs.photoAlbums.find(({ id }) => id === Number(valueNow(tab)))
      : null;

  function inSection() {
    const { items } = pictures.state;
    if (state.section === 'favorites')
      return items.filter(({ path }) => favorites().includes(path));
    if (kindNow() === 'folder')
      return items.filter(({ path }) => path.startsWith(`Pictures/${valueNow()}/`));
    if (kindNow() === 'card') return card?.id === valueNow() ? (card.items ?? []) : [];
    const album = albumNow();
    if (!album) return items;
    const known = new Map(items.map((photo) => [photo.path, photo]));
    return album.paths.map((path) => known.get(path)).filter(Boolean);
  }
  function shown() {
    const wanted = state.query.trim().toLowerCase();
    const list = inSection();
    return wanted ? list.filter(({ path }) => path.toLowerCase().includes(wanted)) : list;
  }
  /** A picture from outside of the library is not known here, and its size is found out later. */
  const aboutOf = (path) =>
    pictures.state.items.find((photo) => photo.path === path) ?? {
      ...{ path, name: nameOf(path), kind: 'picture', bytes: 0 },
    };
  /** What a menu is about: everything chosen, when the picture is one of them. */
  const targets = (path) => {
    if (!path) return state.open ? [state.open] : [...state.chosen];
    return state.chosen.has(path) ? [...state.chosen] : [path];
  };
  const isCard = () => kindNow() === 'card';

  /* ---------- Markup ---------- */

  const picture = ({ path, name, kind }) =>
    `<div class="photo" data-photo="${esc(path)}" data-key="${esc(path)}" ${state.chosen.has(path) ? 'data-chosen' : ''}><button ${on('photos:pick', path)} aria-label="${esc(name)}" title="${esc(name)}">${kind === 'video' ? `<span class="photo-film">${symbol('play', 2)}<small>${esc(name)}</small></span>` : `<img src="${esc(fileUrl(path))}" alt="" loading="lazy" decoding="async">`}</button><button class="photo-check" ${on('photos:choose', path)} role="checkbox" aria-checked="${state.chosen.has(path)}" aria-label="Select ${esc(name)}">${symbol('check', 3)}</button></div>`;

  function nothing() {
    const { loaded, error } = pictures.state;
    if (isCard())
      return `<p class="empty">${card?.items ? 'Everything on it is already here' : 'Searching for pictures…'}</p>`;
    if (error) return `<p class="empty">${esc(error)}</p>`;
    if (!loaded) return '<p class="empty">Searching for pictures…</p>';
    if (state.query) return '<p class="empty">No picture has this name</p>';
    if (state.section === 'favorites') return '<p class="empty">No favorites yet</p>';
    if (albumNow())
      return `<div class="empty-library">${symbol('images', 1.4)}<h2>This Album Is Empty</h2><p>Right-click a picture and choose “Add to Album”.</p></div>`;
    return `<div class="empty-library">${symbol('pictures', 1.4)}<h2>No Pictures Yet</h2><p>Place pictures in the Pictures folder to show them here.</p><button class="text-button" ${on('files:go', 'pictures')}>Open the Pictures Folder</button></div>`;
  }

  function grid() {
    const all = shown();
    if (!all.length) return nothing();
    const photos = all.slice(0, state.most);
    // An album keeps the order in which its pictures were added.
    const groups = albumNow() ? [['', photos]] : byDay(photos);
    return groups
      .map(
        ([name, list]) =>
          `${name ? `<h3 class="photo-day" data-key="day ${name}">${name}</h3>` : ''}<div class="photo-grid" data-key="of ${name}">${list.map(picture).join('')}</div>`,
      )
      .join('')
      .concat(all.length > photos.length ? '<p class="photo-more" data-key="more"></p>' : '');
  }

  let watcher = null;
  function followEnd(element) {
    watcher?.disconnect();
    const end = $('.photo-more', element);
    if (!end) return;
    watcher = new IntersectionObserver(
      ([{ isIntersecting }]) => {
        if (!isIntersecting) return;
        state.most += PAGE;
        draw();
      },
      { root: end.closest('.body'), rootMargin: '800px' },
    );
    watcher.observe(end);
  }

  function sidebar() {
    const section = (id, name, icon, count) => ({
      ...{ action: 'photos:section', value: id, name, icon: symbol(icon), count },
      selected: id === state.section,
    });
    const albums = prefs.photoAlbums.map(({ id, name }) => section(`album:${id}`, name, 'images'));
    const folders = foldersOf(pictures.state.items).map(([name, count]) =>
      section(`folder:${name}`, name, 'pictures', count),
    );
    const found = cards(draw).map(({ id, name }) => section(`card:${id}`, name, 'camera'));
    return sidebarNav(
      navGroup('', [
        section('library', 'Library', 'pictures'),
        section('favorites', 'Favorites', 'star'),
      ]) +
        (found.length ? navGroup('Cameras and Cards', found) : '') +
        navGroup('Albums', [
          ...albums,
          { action: 'photos:album-new', name: 'New Album…', icon: symbol('plus') },
        ]) +
        (folders.length ? navGroup('Folders', folders) : ''),
    );
  }

  function titleOf(tab) {
    if (tab.section === 'library') return 'Library';
    if (tab.section === 'favorites') return 'Favorites';
    if (kindNow(tab) === 'card') return findDisk(valueNow(tab))?.name ?? 'Camera';
    return albumNow(tab)?.name ?? valueNow(tab);
  }

  function listView() {
    const count = shown().length;
    const chosen = state.chosen.size;
    const button = (action, text, value = '', disabled = false) =>
      `<button class="text-button" ${on(action, value)} ${disabled ? 'disabled' : ''}>${text}</button>`;
    const search = `<label class="search-field">${symbol('search', 2)}<input type="search" data-photo-search value="${esc(state.query)}" placeholder="Search" aria-label="Search by name" autocomplete="off" spellcheck="false" maxlength="80"></label>`;
    const forChosen = toolGroup([
      { action: 'photos:album-menu', label: 'Add to Album', icon: 'images' },
      { action: 'photos:favorite', label: 'Favorite', icon: 'star' },
      { action: 'photos:export', label: 'Save As…', icon: 'share' },
      { action: 'photos:trash', label: 'Move to Trash', icon: 'trash' },
    ]);
    const forAll = toolGroup([
      { action: 'photos:slideshow', label: 'Slideshow', icon: 'play', disabled: !count },
    ]);
    const importing = isCard()
      ? button(
          'photos:import',
          busy || (chosen ? `Import ${chosen}` : 'Import All'),
          '',
          Boolean(busy) || !count,
        )
      : '';
    return {
      className: 'photos',
      sidebar: sidebar(),
      title: chosen ? `${chosen} Selected` : esc(titleOf(state)),
      page: state.section,
      subtitle: pictures.state.loaded ? (isCard() ? `${count} new` : many(count)) : '',
      tools: chosen
        ? `${isCard() ? importing : forChosen}${button('photos:none', 'Done')}`
        : isCard()
          ? importing
          : search + forAll,
      body: `<div class="photo-list ${chosen ? 'choosing' : ''}">${grid()}</div>`,
      ready: followEnd,
    };
  }

  function pictureView() {
    const path = state.open;
    const list = shown();
    const at = list.findIndex((photo) => photo.path === path);
    const about = list[at];
    const facts = about
      ? [day(about.modified), state.sides, about.bytes ? formatBytes(about.bytes) : '']
      : [state.sides];
    return {
      className: 'photos',
      sidebar: sidebar(),
      title: esc(nameOf(path)),
      subtitle: facts.filter(Boolean).join(' · '),
      leading: toolGroup([
        { action: 'photos:show', label: 'All photos', icon: 'back', way: 'back' },
        { action: 'photos:step', value: '-1', label: 'Previous', icon: 'prev', disabled: at < 1 },
        {
          ...{ action: 'photos:step', value: '1', label: 'Next', icon: 'next' },
          disabled: at < 0 || at === list.length - 1,
        },
      ]),
      tools:
        toolGroup([
          {
            ...{ action: 'photos:favorite', label: 'Favorite', icon: 'star' },
            ...{ pressed: favorites().includes(path), disabled: at < 0 },
          },
          {
            action: 'photos:rotate',
            value: 'right',
            label: 'Rotate Right',
            icon: 'turnRight',
            disabled: !formatOf(path),
          },
          { action: 'photos:trash', label: 'Move to Trash', icon: 'trash' },
        ]) + `<button class="text-button" ${on('photos:edit')}>Edit</button>`,
      body: `<div class="photo-view" data-photo="${esc(path)}"><img src="${esc(fileUrl(path))}" alt="${esc(nameOf(path))}"></div>`,
      ready(element) {
        const image = $('.photo-view img', element);
        const measure = () => {
          const sides = image.naturalWidth ? `${image.naturalWidth} × ${image.naturalHeight}` : '';
          if (sides === state.sides || state.open !== path) return;
          state.sides = sides;
          draw();
        };
        if (image?.complete) measure();
        else image?.addEventListener('load', measure, { once: true });
      },
    };
  }

  function render() {
    pictures.need();
    if (isEditing()) return { ...editorView(), sidebar: '' };
    return state.open ? pictureView() : listView();
  }

  /* ---------- Menus ---------- */

  const albumItems = (paths) =>
    prefs.photoAlbums
      .map(({ id, name }) =>
        item(esc(name), 'photos:album-add', JSON.stringify([id, paths]), {
          icon: 'images',
          isOwn: true,
        }),
      )
      .join('') +
    (prefs.photoAlbums.length ? line : '') +
    item('New Album…', 'photos:album-new', JSON.stringify(paths), { icon: 'plus' });

  const tabRow = (action, value) => item('Open in New Tab', action, value);

  function photoMenu(path) {
    const paths = targets(path);
    const one = paths.length === 1;
    if (isCard()) return item(one ? 'Import' : `Import ${paths.length}`, 'photos:import', path);
    const isFavorite = paths.every((each) => favorites().includes(each));
    return (
      (one && !state.open ? item('Open', 'photos:show', path) : '') +
      (one ? tabRow('photos:show-tab', path) : '') +
      item('Edit', 'photos:edit', path, { keys: '⌘E', icon: 'pen', disabled: !one }) +
      item('Open in Drawing', 'photos:draw', path, { icon: 'brush', disabled: !one }) +
      item('Rotate Right', 'photos:rotate', JSON.stringify(['right', path]), {
        keys: '⌘R',
        icon: 'turnRight',
      }) +
      item('Rotate Left', 'photos:rotate', JSON.stringify(['left', path]), {
        keys: '⇧⌘R',
        icon: 'turnLeft',
      }) +
      line +
      item(isFavorite ? 'Remove from Favorites' : 'Add to Favorites', 'photos:favorite', path, {
        icon: 'star',
      }) +
      submenu('Add to Album', albumItems(paths), { icon: 'images' }) +
      (albumNow() ? item('Remove from This Album', 'photos:album-less', path) : '') +
      line +
      item('Copy', 'photos:copy', path, { icon: 'copy', disabled: !one }) +
      item('Save As…', 'photos:export', path, { keys: '⇧⌘S', icon: 'share' }) +
      shareMenu(paths.map(aboutOf)) +
      item('Set as Wallpaper', 'photos:wallpaper', path, { disabled: !one }) +
      item('Show in Files', 'files:show-path', path, { disabled: !one }) +
      line +
      item('Move to Trash', 'photos:trash', path, { keys: '⌘⌫', icon: 'trash' })
    );
  }

  const menus = () => {
    const none = !targets('').length || isCard() || isEditing();
    const one = targets('').length === 1 && !none;
    const has = shown().length > 0;
    return {
      edits: isEditing()
        ? ['undo', 'redo']
        : isCard()
          ? []
          : [...(one ? ['copy'] : []), 'selectAll'],
      File:
        item('New Album…', 'photos:album-new') +
        item('New Tab', 'tabs:new', APP, { keys: '⌘T' }) +
        line +
        item('Save As…', 'photos:export', '', { keys: '⇧⌘S', disabled: none }) +
        item('Show in Files', 'photos:reveal', '', { disabled: !one }) +
        item('Print…', 'photos:print', '', {
          keys: '⌘P',
          icon: 'printer',
          disabled: !state.open || isCard() || isEditing(),
        }) +
        line +
        item('Move to Trash', 'photos:trash', '', { keys: '⌘⌫', icon: 'trash', disabled: none }),
      beforeView: {
        Image:
          item('Edit', 'photos:edit', '', { keys: '⌘E', icon: 'pen', disabled: !one }) +
          item('Open in Drawing', 'photos:draw', '', { icon: 'brush', disabled: !one }) +
          item('Rotate Right', 'photos:rotate', 'right', { keys: '⌘R', disabled: none }) +
          item('Rotate Left', 'photos:rotate', 'left', { keys: '⇧⌘R', disabled: none }) +
          line +
          item(
            !none && targets('').every((path) => favorites().includes(path))
              ? 'Remove from Favorites'
              : 'Add to Favorites',
            'photos:favorite',
            '',
            { icon: 'star', disabled: none },
          ) +
          (none ? '' : submenu('Add to Album', albumItems(targets('')), { icon: 'images' })) +
          item('Set as Wallpaper', 'photos:wallpaper', state.open ?? '', { disabled: !state.open }),
      },
      View:
        item('Library', 'photos:section', 'library', { keys: '⌘1' }) +
        item('Favorites', 'photos:section', 'favorites', { keys: '⌘2' }) +
        line +
        item('Slideshow', 'photos:slideshow', '', {
          icon: 'play',
          disabled: !has || isCard() || isEditing(),
        }),
    };
  };

  /* ---------- What the user does ---------- */

  function show(path) {
    if (isEditing()) return;
    Object.assign(state, { open: path || null, sides: '', chosen: new Set() });
    openWindow(APP);
    draw();
  }

  /** A picture that Files opens. The one that is being changed stays in its tab. */
  function showFile(path) {
    if (isEditing()) newTab(APP, fresh({ open: path }));
    else show(path);
  }

  function step(direction) {
    const list = shown();
    const at = list.findIndex(({ path }) => path === state.open);
    const next = at >= 0 && list[at + Number(direction)];
    if (next) show(next.path);
  }

  function pick(path, isRange = false) {
    const list = shown().map((photo) => photo.path);
    state.chosen = choose(list, state.chosen, path, { isRange, last: state.last });
    state.last = path;
    draw();
  }
  const letGo = () => {
    state.chosen = new Set();
    draw();
  };

  function favorite(path) {
    const paths = targets(path);
    if (!paths.length || isEditing()) return;
    const list = favorites();
    const all = paths.every((each) => list.includes(each));
    const others = list.filter((each) => !paths.includes(each));
    setPref('favoritePhotos', all ? others : [...others, ...paths]);
    draw();
  }

  async function trash(path) {
    const paths = targets(path);
    if (!paths.length || isCard() || isEditing()) return;
    const mine = thisTab(APP);
    const list = shown().map((photo) => photo.path);
    let gone = 0;
    for (const each of paths)
      await call('files.trash', each).then(
        () => gone++,
        (error) => fail(error),
      );
    const tab = mine();
    if (tab) {
      const left = list.filter((each) => !paths.includes(each));
      if (gone && paths.includes(tab.open))
        tab.open = left[Math.min(list.indexOf(tab.open), left.length - 1)] ?? null;
      Object.assign(tab, { sides: '', chosen: new Set() });
    }
    // Other tabs cannot show it any more.
    if (gone)
      for (const { state: other } of tabStates(APP))
        if (paths.includes(other.open)) other.open = null;
    await pictures.refresh();
    if (gone)
      notify(
        APP,
        gone === 1
          ? `${nameOf(paths[0])} was moved to the Trash`
          : `${many(gone)} were moved to the Trash`,
        'You can restore them in Files.',
      );
    draw();
  }

  /** The value is a side, and in a menu of a picture also which one: '["left","Pictures/a.jpg"]'. */
  async function rotate(value) {
    const [side, path] = value.startsWith('[') ? JSON.parse(value) : [value, ''];
    if (isEditing()) return runAction('photos:turn', side);
    const paths = targets(path);
    for (const path of paths) await turnPicture(path, side !== 'left').catch(fail);
    state.sides = '';
    draw();
  }

  async function copy(path) {
    const [one] = targets(path);
    if (!one) return;
    try {
      const image = await readPicture(one);
      const scale = Math.min(1, 4096 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      Object.assign(canvas, { width: image.width * scale, height: image.height * scale });
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      image.close?.();
      await call('capture.copy', await packed(await fileOf(canvas, 'png')));
      notify(APP, 'Copied', 'The picture can now be pasted in any app.');
    } catch (error) {
      fail(error);
    }
  }

  /** The tab in which a picture is being changed. There is one editor for all of them. */
  const editingTab = () => tabStates(APP).find((tab) => tab.state.editing);

  function startEdit(path, before) {
    // The changes of the last time come first. There is only one place for them.
    if (comesBack && !before) return comesBack.then(() => startEdit(path));
    const [one] = targets(path);
    if (!one || isCard()) return;
    const busyTab = editingTab();
    if (busyTab) {
      if (busyTab.state === state && one === state.open) return;
      pickTab(APP, busyTab.id);
      return notify(APP, 'One picture at a time', 'First finish the changes to this picture.');
    }
    Object.assign(state, { open: one, editing: true });
    openWindow(APP);
    const mine = thisTab(APP);
    return edit(
      one,
      (saved) => {
        const tab = mine() ?? state;
        tab.editing = false;
        if (prefs.photoEdit) setPref('photoEdit', null);
        if (!saved) return;
        Object.assign(tab, { open: saved, sides: '' });
        pictures.refresh();
      },
      before,
    );
  }

  /** What is made of a picture in a locked folder is never kept outside of it. */
  function keepEdit(made = unsavedEdit()) {
    if (made && !vaultAround(made.path)) setPref('photoEdit', made);
  }
  function keepSoFar() {
    const made = doneSoFar();
    if (made && !vaultAround(made.path)) keepEdit(made);
    else if (prefs.photoEdit) setPref('photoEdit', null);
  }

  /** So whoever turns the computer off has to know that. */
  function lostEdit() {
    const made = unsavedEdit();
    return made && vaultAround(made.path)
      ? `The changes to “${nameOf(made.path)}” are not saved, and will be lost.`
      : '';
  }

  /** Until the changes of the last time are on their picture again. */
  let comesBack = null;
  function goOn() {
    comesBack = bringBack().finally(() => (comesBack = null));
    return comesBack;
  }

  /**
   * Changes that were not saved when the desktop stopped. It can stop again at any moment.
   */
  async function bringBack() {
    const made = prefs.photoEdit;
    if (!made) return;
    const { path, mark, isSaving, edit: before } = made;
    await findHome();
    // They were made for this version of the picture, and fit no other one.
    if ((await markNow(path)) !== mark) {
      setPref('photoEdit', null);
      if (isSaving) return;
      return notify(
        APP,
        'Your unsaved changes to a picture could not be restored',
        `${nameOf(path)} was moved, deleted or changed in the meantime.`,
      );
    }
    show(path);
    await startEdit(path, before);
    // The picture could not be read this time, and the reason was said.
    if (!editingTab()) return setPref('photoEdit', made);
    // They stay kept until they are saved or not wanted any more.
    keepSoFar();
    notify(
      APP,
      'Your unsaved changes to a picture have been restored',
      'Press Done to save them, or Cancel if you do not need them.',
    );
  }

  /** Asks before changes are lost, and runs `then` when the picture was left. */
  function leaveEditor(id, then) {
    pickTab(APP, id);
    mayLeave().then((may) => {
      if (!may) return;
      close();
      then();
    });
    return true;
  }

  async function newAlbum(value) {
    const paths = value ? JSON.parse(value) : [];
    const name = await askText({
      title: 'New Album',
      label: 'Name',
      value: t('New Album'),
      done: 'Create',
    });
    const albums = withAlbum(prefs.photoAlbums, name, paths);
    setPref('photoAlbums', albums);
    if (paths.length) return letGo();
    Object.assign(state, { section: `album:${albums.at(-1).id}`, open: null });
    draw();
  }

  async function deleteAlbum(id) {
    const album = prefs.photoAlbums.find((one) => one.id === Number(id));
    // The menu can still be open when the album is gone already.
    if (!album) return;
    const answer = await ask(
      `Delete the album “${album.name}”?`,
      'The pictures stay where they are.',
      [
        ['', 'Cancel'],
        ['go', 'Delete'],
      ],
      '',
      APP,
    );
    if (answer !== 'go') return;
    // By its number: a picture can have been moved or added while the question was open.
    setPref('photoAlbums', withoutAlbum(prefs.photoAlbums, id));
    for (const { state: tab } of tabStates(APP))
      if (tab.section === `album:${id}`) tab.section = 'library';
    draw();
  }

  /** A tab came to the front. Another card can have been looked at meanwhile. */
  function wake() {
    if (isCard() && card?.id !== valueNow()) openCard(valueNow());
  }

  async function openCard(id) {
    card = { id, items: null };
    const mine = card;
    try {
      const [photos, films, ours, oursToo] = await Promise.all([
        call('files.collect', cardFolder(id), 'picture'),
        call('files.collect', cardFolder(id), 'video'),
        call('files.collect', 'Pictures', 'picture'),
        call('files.collect', 'Videos', 'video'),
      ]);
      const all = [...photos, ...films].sort((a, b) => b.modified - a.modified);
      mine.items = news(all, [...ours, ...oursToo]);
    } catch (error) {
      mine.items = [];
      fail(error);
    }
    if (card === mine) draw();
  }

  async function importNow(path) {
    if (busy) return;
    const mine = thisTab(APP);
    const from = valueNow();
    const chosen = path || state.chosen.size ? new Set(targets(path)) : null;
    const items = shown().filter((one) => !chosen || chosen.has(one.path));
    const tell = (done, all) => {
      busy = `${done} of ${all}`;
      draw();
    };
    tell(0, items.length);
    const { copied, problem, last } = await importItems(items, tell);
    busy = '';
    if (mine()) mine().chosen = new Set();
    if (copied)
      notify(
        APP,
        `${copied} of ${items.length} imported`,
        'They are in Pictures and Videos, sorted by day. The card was not changed.',
        {
          actions: [['show', 'Show in Files']],
          act: () => runAction('files:show-path', last),
        },
      );
    if (problem) notify(APP, 'Not everything was copied', problem);
    pictures.refresh();
    if (isCard() && valueNow() === from) openCard(from);
    else if (card?.id === from) card = null;
  }

  function openSection(id) {
    if (isEditing()) return;
    Object.assign(state, fresh({ section: id }));
    if (isCard()) openCard(valueNow());
    draw();
  }

  /** A picture stays in its albums, and open, when Files gives it another name or place. */
  onFileMove((from, to) => {
    const keep = (key, value) => value !== prefs[key] && setPref(key, value);
    keep('favoritePhotos', movedPaths(favorites(), from, to));
    keep('photoAlbums', movedPhotos(prefs.photoAlbums, from, to));
    for (const { state: tab } of tabStates(APP)) {
      const [path] = tab.open ? movedPaths([tab.open], from, to) : [];
      if (!path || path === tab.open) continue;
      tab.open = path;
      if (tab.editing) follow(path);
    }
    if (pictures.state.loaded) pictures.refresh();
  });
  // Files can have deleted or added pictures meanwhile.
  onComingBack(APP, () => pictures.state.loaded && pictures.refresh());
  pictures.follow(() => windowsOf(APP).length > 0);
  initEditor(() => state.editing, keepSoFar);
  initExport();
  beforeEnd(() => keepEdit());
  beforeLoss(lostEdit);
  addEventListener('pagehide', () => keepEdit());
  guardClose(APP, () => {
    const tab = editingTab();
    if (!tab) return false;
    settle();
    if (unsaved()) return leaveEditor(tab.id, () => closeWindow(APP));
    close();
    return false;
  });
  useTabs(APP, {
    state,
    fresh,
    title: (tab) => (tab.open ? nameOf(tab.open) : titleOf(tab)),
    ready: wake,
    leaves: settle,
    holds(tab, id) {
      if (!tab.editing) return false;
      settle();
      if (unsaved()) return leaveEditor(id, () => closeTab(APP, id));
      close();
      return false;
    },
    keeps: ({ open, section }) => (section.startsWith('card:') ? null : { open, section }),
    takes: ({ open, section }) => ({
      open: typeof open === 'string' ? open : null,
      section: typeof section === 'string' ? section : 'library',
    }),
  });

  addContextMenu('.photos [data-photo]', ({ dataset }) =>
    isEditing() ? null : photoMenu(dataset.photo),
  );
  addContextMenu('.photos .sidebar [data-action="photos:section"]', ({ dataset }) =>
    dataset.value.startsWith('album:') ? null : tabRow('photos:section-tab', dataset.value),
  );
  onMiddleClick('.photos .photo', ({ dataset }) => runAction('photos:show-tab', dataset.photo));
  onMiddleClick('.photos .sidebar [data-action="photos:section"]', ({ dataset }) =>
    runAction('photos:section-tab', dataset.value),
  );
  addContextMenu('.photos .sidebar [data-value^="album:"]', ({ dataset }) => {
    const id = dataset.value.slice(6);
    return (
      tabRow('photos:section-tab', dataset.value) +
      line +
      item('Rename…', 'photos:album-name', id) +
      item('Slideshow', 'photos:album-play', id) +
      line +
      item('Delete Album', 'photos:album-drop', id, { icon: 'trash' })
    );
  });
  document.addEventListener(
    'click',
    (event) => {
      // Shift and ⌘ choose, as in Files.
      const photo = event.target.closest?.('.photos .photo');
      if (!photo || !(event.shiftKey || event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      event.stopPropagation();
      pick(photo.dataset.photo, event.shiftKey);
    },
    true,
  );
  document.addEventListener('edit', (event) => {
    if (getActive() !== APP || isEditing() || event.target.matches?.('input, textarea')) return;
    if (event.detail === 'copy') copy('');
    else if (event.detail === 'selectAll' && !state.open) {
      state.chosen = new Set(shown().map(({ path }) => path));
      draw();
    } else return;
    event.preventDefault();
  });
  document.addEventListener('input', ({ target }) => {
    if (!target.matches?.('[data-photo-search]')) return;
    state.query = target.value;
    draw();
  });
  document.addEventListener('keydown', (event) => {
    if (
      getActive() !== APP ||
      event.defaultPrevented ||
      isEditing() ||
      showIsOpen() ||
      somethingIsOnTop()
    )
      return;
    if (event.ctrlKey || event.altKey || event.metaKey || event.target.closest('input, .dialog'))
      return;
    const direction = along(event.key);
    if (state.open && direction) step(direction);
    else if (state.open && event.key === 'Escape') show(null);
    else if (state.chosen.size && event.key === 'Escape') letGo();
    else if (event.key === 'Delete' && targets('').length) trash('');
    else return;
    event.preventDefault();
  });

  return {
    render,
    menus,
    goOn,
    actions: {
      'photos:refresh': pictures.refresh,
      'photos:show': show,
      'photos:show-tab': (path) =>
        !isCard() && newTab(APP, fresh({ section: state.section, query: state.query, open: path })),
      'photos:section-tab': (id) => newTab(APP, fresh({ section: id })),
      'photos:pick': (path) => (state.chosen.size || isCard() ? pick(path) : show(path)),
      'photos:choose': (path) => pick(path),
      'photos:none': letGo,
      'photos:step': step,
      'photos:section': openSection,
      'photos:favorite': favorite,
      'photos:trash': trash,
      'photos:rotate': rotate,
      'photos:copy': copy,
      'photos:edit': (path) => startEdit(path),
      'photos:draw': (path) => {
        const [one] = targets(path);
        if (one && !isCard() && !isEditing()) runAction('drawing:open', one);
      },
      /** From Files: a picture in any folder. */
      'photos:edit-file': (path) =>
        findHome().then(() => {
          if (isEditing()) openWindow(APP);
          openSection('library');
          show(path);
          return startEdit(path);
        }),
      'photos:export': (path) => !isEditing() && !isCard() && askExport(targets(path)).catch(fail),
      'photos:reveal': () => runAction('files:show-path', targets('')[0]),
      'photos:slideshow'() {
        if (isEditing() || isCard()) return;
        const list = shown().map((photo) => photo.path);
        const paths = state.chosen.size ? list.filter((path) => state.chosen.has(path)) : list;
        startShow(
          paths,
          Math.max(0, paths.indexOf(state.open)),
          (path) => state.open && show(path),
        );
      },
      'photos:album-new': newAlbum,
      'photos:album-menu': () => {
        const button = $('.photos [data-action="photos:album-menu"]');
        const box = button.getBoundingClientRect();
        showContextMenu(box.left, box.bottom + 6, albumItems([...state.chosen]));
      },
      'photos:album-add'(value) {
        const [id, paths] = JSON.parse(value);
        const album = prefs.photoAlbums.find((one) => one.id === Number(id));
        if (!album) return;
        setPref('photoAlbums', withPhotos(prefs.photoAlbums, id, paths));
        notify(APP, `Added to “${album.name}”`, many(paths.length));
        letGo();
      },
      'photos:album-less'(path) {
        setPref('photoAlbums', withoutPhotos(prefs.photoAlbums, valueNow(), targets(path)));
        state.open = null;
        letGo();
      },
      async 'photos:album-name'(id) {
        const name = prefs.photoAlbums.find((album) => album.id === Number(id))?.name;
        if (name === undefined) return;
        const next = await askText({
          title: 'Rename the Album',
          label: 'Name',
          value: name,
          done: 'Rename',
        });
        setPref('photoAlbums', renamed(prefs.photoAlbums, id, next));
        draw();
      },
      'photos:album-drop': deleteAlbum,
      'photos:album-play'(id) {
        if (!prefs.photoAlbums.some((album) => album.id === Number(id))) return;
        openSection(`album:${id}`);
        runAction('photos:slideshow');
      },
      'photos:import': importNow,
      'photos:print': () =>
        state.open &&
        printFile('photos', {
          path: state.open,
          name: state.open.split('/').at(-1),
          kind: 'picture',
        }),
      'photos:wallpaper': (path) =>
        useAsWallpaper(path || state.open).catch(({ message }) =>
          notify(APP, 'Wallpaper', message),
        ),
      /** A picture from any folder, opened in Files. */
      'photos:open': (path) => findHome().then(() => showFile(path)),
      /** The disk with this path is leaving. */
      'photos:leave': (path) => {
        for (const { state: tab } of tabStates(APP)) {
          if (kindNow(tab) === 'card' && path.endsWith(`:${valueNow(tab)}`))
            Object.assign(tab, fresh());
          if (tab.open?.startsWith(`${path}/`)) tab.open = null;
        }
        draw();
      },
    },
  };
}
