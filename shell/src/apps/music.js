/**
 * Music: the songs of the Music folder by name, album, artist and genre, playlists by hand and by
 * rules, favorites, and what plays next. The player of the system plays them, without a window, so
 * it knows every kind of file and goes on when this window closes.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { choose } from '../data/albums.js';
import { setPlaying } from '../data/now-playing.js';
import {
  act,
  actAnywhere,
  changeQueue,
  enqueue,
  onPlaying,
  ownPlayer,
  position,
  queue,
  repeatAs,
  seek,
  whatPlays,
} from '../data/player.js';
import {
  change as changeList,
  entryOf,
  isSmart,
  moveRows,
  readList,
  renamed,
  withList,
  without,
  withoutRows,
  withSongs,
  writeList,
} from '../data/playlists.js';
import {
  hasHeart,
  library,
  lookElsewhere,
  needSongs,
  onSongs,
  readSongs,
  refreshSongs,
  rowsOf,
  setHeart,
  songAt,
  songsFrom,
  songsOf,
} from '../data/songs.js';
import { createFile, nameOf, openFile } from '../data/text-files.js';
import {
  albumsOf,
  byName,
  clockTime,
  colorsOf,
  findSongs,
  shelvesOf,
  songOf,
  sorted,
  sumOf,
} from '../data/tracks.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { layerIsOpen } from '../shell/overlays.js';
import { getActive, onComingBack, openWindow, renderWindow, windows } from '../shell/windows.js';
import { askText } from './ask-text.js';
import { askUser } from './editor-dialogs.js';
import { chooseFile, chooseFolder } from './file-dialog.js';
import { askRules, lessRules, moreRules, submitRules } from './music-dialogs.js';
import { initMusicDrag } from './music-drag.js';
import { emptyRows, fillRows, showRow } from './music-rows.js';
import { demoNote, navGroup, sidebarNav, toolGroup } from './ui.js';

const APP = 'music';
const GRAY = ['#9aa0ac', '#4a4f5a'];
const FILM = ['#c58bff', '#5a24dc'];
/** The player takes a list of this length. */
const MOST = 2000;

const view = {
  /** "songs", "albums", "artists", "genres", "hearts", "list 3", or "albums <id>" and so on. */
  place: 'albums',
  sort: 'name',
  isBack: false,
  query: '',
  chosen: new Set(),
  last: null,
  /** Whether what plays next is shown. */
  isNext: false,
};
const state = { mine: false, album: null };
/** The song that plays, or null. A film in the player is none. */
let song = null;

const isOpen = () => windows.has(APP);
const draw = () => isOpen() && renderWindow(APP);
const failed = (error) => notify(APP, 'Music', error.message);
const cover = (colors) => `<span class="cover" style="--a:${colors[0]};--b:${colors[1]}"></span>`;

/* ---------- What is shown ---------- */

/** Keeps the last answer while nothing that it was made of has changed. */
function once(make) {
  let known = [];
  let result;
  return (...from) => {
    if (from.length !== known.length || from.some((one, at) => one !== known[at])) {
      result = make(...from);
      known = from;
    }
    return result;
  };
}
const albums = once(albumsOf);
const artists = once((songs) => shelvesOf(songs, 'artist'));
const genres = once((songs) => shelvesOf(songs, 'genre'));
const shelves = {
  albums: () => albums(library.songs),
  artists: () => artists(library.songs),
  genres: () => genres(library.songs),
};

const [kindNow, idNow] = [
  () => view.place.split(' ')[0],
  () => view.place.slice(kindNow().length + 1),
];
const listNow = () =>
  kindNow() === 'list' ? prefs.playlists.find(({ id }) => id === Number(idNow())) : undefined;
const shelfNow = () =>
  view.place.includes(' ') ? shelves[kindNow()]?.().find(({ id }) => id === idNow()) : undefined;

const plainRows = (songs) => songs.map((one) => ({ song: one }));
/** The rows of the open place. Rows of a list by hand know their number in it. */
const makeRows = once((place, songs, lists, marks, sort, isBack, query) => {
  const list = listNow();
  const shelf = shelfNow();
  if (list && !isSmart(list)) {
    const wanted =
      query &&
      new Set(
        findSongs(
          rowsOf(list).map((row) => row.song),
          query,
        ),
      );
    return rowsOf(list).filter((row) => !wanted || wanted.has(row.song));
  }
  if (list) return plainRows(findSongs(songsOf(list), query));
  if (shelf) return plainRows(findSongs(shelf.tracks, query));
  const all = place === 'hearts' ? songs.filter(({ path }) => marks[path]?.heart) : songs;
  return plainRows(sorted(findSongs(all, query), sort, isBack));
});
const rows = () =>
  makeRows(
    view.place,
    library.songs,
    prefs.playlists,
    prefs.songMarks,
    view.sort,
    view.isBack,
    view.query,
  );
const showsRows = () => !['albums', 'artists', 'genres'].includes(view.place);

const keyOf = ({ song: { path }, at }) => (at === undefined ? path : `${at} ${path}`);
const chosenRows = () => (showsRows() ? rows().filter((row) => view.chosen.has(keyOf(row))) : []);
/** What a menu is about: the chosen rows, or only the one under the pointer. */
const rowsAbout = (key) =>
  !key || view.chosen.has(key) ? chosenRows() : rows().filter((row) => keyOf(row) === key);
const playable = (some) => some.filter(({ isGone }) => !isGone).map((row) => row.song);

/* ---------- Playing ---------- */

/** Puts together what is shown here and in Control Center, after each change of the player. */
function follow() {
  const player = ownPlayer();
  const now = whatPlays();
  song = null;
  if (player.open && player.kind === 'music' && player.name) {
    song = songAt(player.name) ?? songOf({ path: player.name });
    if (!song.isRead && player.title)
      song = { ...song, name: player.title, artist: player.artist || song.artist };
  }
  const colors = song ? colorsOf(song.album) : now?.kind === 'video' ? FILM : GRAY;
  Object.assign(state, { album: now, mine: Boolean(song && now?.playing) });
  setPlaying({
    // Control Center puts these words into its markup as they are.
    album: now && { name: esc(song?.name ?? now.title), artist: esc(song?.artist ?? ''), colors },
    playing: Boolean(now?.playing),
  });
  draw();
}

const isShuffled = () => (song ? Boolean(ownPlayer().shuffle) : prefs.musicShuffle);
const repeats = () => (song ? (ownPlayer().repeat ?? 'off') : prefs.musicRepeat);

function start(songs, first = songs[0], isMixed = prefs.musicShuffle) {
  if (!first) return;
  // A longer list is cut around the song that begins.
  const at = songs.indexOf(first);
  const from = Math.max(0, Math.min(at - MOST / 4, songs.length - MOST));
  const paths = songs.slice(from, from + MOST).map(({ path }) => path);
  const more = { shuffle: isMixed, repeat: prefs.musicRepeat };
  return queue(paths, at - from, false, more).catch(failed);
}
const startMixed = (songs) => start(songs, songs[Math.floor(Math.random() * songs.length)], true);

async function toggle() {
  if (song) return act('play-pause').catch(failed);
  await needSongs();
  const here = showsRows() ? playable(rows()) : library.songs;
  start(here.length ? here : library.songs);
}
const step = (direction) => song && act(direction < 0 ? 'previous' : 'next').catch(failed);

function shuffle() {
  setPref('musicShuffle', !isShuffled());
  if (song) act('shuffle').catch(failed);
  else draw();
}
function repeat(how) {
  const next = how || { off: 'all', all: 'one', one: 'off' }[repeats()];
  setPref('musicRepeat', next);
  if (song) repeatAs(next).catch(failed);
  else draw();
}

function playNext(songs, isNext) {
  if (!songs.length) return;
  const paths = songs.slice(0, MOST).map(({ path }) => path);
  enqueue(paths, isNext).then(() => {
    // The list is on the screen, or the song begins right now.
    if (!song || (view.isNext && isOpen())) return;
    notify(
      APP,
      isNext ? 'Plays next' : 'Added to Up Next',
      songs.length === 1 ? songs[0].name : sumOf(songs),
    );
  }, failed);
}

let clock = null;
/** Moves only the bar, because a new drawing every second would be waste. */
function drawTime() {
  const bar = $('[data-music-seek]');
  if (!bar || !song) return clearInterval(clock);
  const { duration } = ownPlayer();
  if (!bar.matches(':active')) bar.value = duration ? (position() / duration) * 1000 : 0;
  bar.style.setProperty('--value', `${bar.value / 10}%`);
  $('[data-music-time]').textContent = `${clockTime(position())} / ${clockTime(duration)}`;
}

/** The bar only moves while somebody can see it. */
function keepTime() {
  clearInterval(clock);
  if (state.mine && isOpen() && !document.hidden) clock = setInterval(drawTime, 500);
}

/* ---------- Drawing ---------- */

const heart = (path, isOn) =>
  `<button class="heart" ${on('music:heart', path)} aria-pressed="${isOn}" aria-label="Favorite" title="Favorite" tabindex="-1">${symbol('heart', 2)}</button>`;

function row(at, style) {
  const one = rows()[at];
  const { song: about, isGone } = one;
  const key = keyOf(one);
  const isNow = about.path === song?.path;
  const icon = isNow && state.mine ? 'pause' : 'play';
  const middle = isGone
    ? '<small class="gone">Not found</small>'
    : `<small dir="auto">${esc(about.artist)}</small><small dir="auto" class="from">${esc(about.album)}</small>`;
  return `<div class="song ${isNow ? 'playing' : ''} ${isGone ? 'missing' : ''}" role="option" data-key="${esc(key)}" data-row="${at}" aria-selected="${view.chosen.has(key)}" style="${style}"><button class="play" ${on(isNow ? 'music:toggle' : 'music:song', key)} aria-label="${isNow && state.mine ? 'Pause' : 'Play'}" tabindex="-1" ${isGone ? 'disabled' : ''}>${symbol(icon, 1)}</button><span dir="auto">${esc(about.name)}</span>${middle}${heart(about.path, hasHeart(about.path))}<time>${about.seconds ? clockTime(about.seconds) : ''}</time></div>`;
}

const pair = (value) =>
  `<span class="play-pair"><button class="text-button" ${on('music:play', value)}>${symbol('play', 1)}Play</button><button class="text-button" ${on('music:mix', value)}>${symbol('shuffle', 2)}Shuffle</button></span>`;

const head = (name, colors, about, more = '') =>
  `<header class="album-head" data-key="head">${cover(colors)}<div><h2 dir="auto">${esc(name)}</h2><p>${esc(about)}</p>${more}</div></header>`;

const hint = (icon, title, text, more = '') =>
  `<div class="empty-library">${symbol(icon, 1.4)}<h2>${title}</h2><p>${text}</p>${more}</div>`;

function emptyText() {
  const list = listNow();
  if (view.query) return hint('search', 'No Songs Found', 'Try another word.');
  if (view.place === 'hearts')
    return hint('heart', 'No Favorites Yet', 'Songs that you mark with the heart appear here.');
  if (list && isSmart(list))
    return hint(
      'smartList',
      'No Matching Songs',
      'The playlist is filled automatically as soon as a song matches its rules.',
      `<button class="text-button" ${on('music:rules', list.id)}>Edit Rules</button>`,
    );
  return hint(
    'songList',
    'No Songs in This Playlist',
    'Drag songs here from your library or from Files, or use “Add to Playlist” in the menu of a song.',
  );
}

const grid = (kind, list) =>
  `<div class="albums ${kind}">${list
    .map(
      ({ id, name, artist, colors, tracks }) =>
        `<button ${on('music:go', `${kind} ${id}`)}>${cover(colors)}<b dir="auto">${esc(name)}</b><small dir="auto">${esc(artist ?? t(sumOf(tracks)))}</small></button>`,
    )
    .join('')}</div>`;

const matching = (list) => {
  if (!view.query) return list;
  return list.filter(({ tracks }) => findSongs(tracks, view.query).length);
};

function body() {
  if (library.error && !library.songs.length) return `<p class="empty">${esc(library.error)}</p>`;
  if (!library.loaded) return '<p class="empty">Searching for music…</p>';
  const list = listNow();
  if (!library.songs.length && !list)
    return hint(
      'note',
      'No Music Yet',
      'Place songs in the Music folder to show them here.',
      `<button class="text-button" ${on('files:go', 'music')}>Open the Music Folder</button>`,
    );
  if (!showsRows()) {
    const found = matching(shelves[view.place]());
    return found.length ? grid(view.place, found) : emptyText();
  }
  const shelf = shelfNow();
  const all = rows();
  let top = '';
  if (shelf)
    top = head(
      shelf.name,
      shelf.colors,
      shelf.artist ? `${shelf.artist} · ${sumOf(shelf.tracks)}` : sumOf(shelf.tracks),
      pair(view.place),
    );
  else if (list)
    top = head(
      list.name,
      colorsOf(list.name),
      sumOf(playable(all)),
      all.length ? pair(view.place) : '',
    );
  else if (all.length) top = sorting(all.length);
  if (!all.length) return `${list ? top : ''}${emptyText()}`;
  return `${top}${emptyRows(all.length, 'Songs')}`;
}

const sorts = {
  name: 'Name',
  artist: 'Artist',
  album: 'Album',
  added: 'Added last',
  seconds: 'Length',
};
const sorting = () =>
  `<div class="song-head" data-key="head">${['name', 'artist', 'album', 'seconds']
    .map(
      (id) =>
        `<button ${on('music:sort', id)} class="${id}" aria-pressed="${view.sort === id}">${id === 'seconds' ? 'Time' : sorts[id]}${view.sort === id ? symbol(view.isBack ? 'down' : 'up', 2.6) : ''}</button>`,
    )
    .join('')}</div>`;

function nextPanel() {
  const { list = [], from = 1, at = 0, count = list.length } = ownPlayer();
  const here = song ? list.slice(Math.max(0, at - from)) : [];
  const shown = here.slice(0, 100);
  const line = (path, place) => {
    const about = path ? (songAt(path) ?? songOf({ path })) : null;
    const global = at - 1 + place;
    const name = about ? esc(about.name) : 'A file';
    return `<li data-key="${global} ${esc(path ?? '')}" data-queue="${global}" class="${place ? '' : 'playing'}"><button ${on('music:jump', global)}><b dir="auto">${name}</b><small dir="auto">${esc(about?.artist ?? '')}</small></button>${place ? `<button class="nav-side" ${on('music:drop', global)} aria-label="Remove" title="Remove">${symbol('close', 2.2)}</button>` : ''}</li>`;
  };
  const rest = count - at + 1 - shown.length;
  const more = song && rest > 0 ? `<p>${rest === 1 ? 'and 1 more' : `and ${rest} more`}</p>` : '';
  return `<aside class="up-next" data-key="next" aria-label="Up Next"><header><h3>Up Next</h3><button ${on('music:next-panel')} aria-label="Close" title="Close">${symbol('close', 2.2)}</button></header>${shown.length ? `<ol data-scroll="next">${shown.map(line).join('')}</ol>${more}` : '<p>The songs that you play appear here. Drag songs to change their order.</p>'}</aside>`;
}

function footer() {
  const playing = state.mine;
  const { duration } = ownPlayer();
  const done = song && duration ? (position() / duration) * 1000 : 0;
  const how = repeats();
  const small = (action, icon, label, pressed) =>
    `<button class="small" ${on(action)} aria-label="${label}" title="${label}" ${pressed === undefined ? '' : `aria-pressed="${pressed}"`}>${symbol(icon, 2)}</button>`;
  const about = song
    ? `${cover(colorsOf(song.album))}<span><b dir="auto">${esc(song.name)}</b><small data-music-time>${clockTime(position())} / ${clockTime(duration)}</small><input type="range" min="0" max="1000" value="${done}" style="--value:${done / 10}%" data-music-seek aria-label="Position in the song"></span>${heart(song.path, hasHeart(song.path))}`
    : '<span><b>Not Playing</b></span>';
  return `${view.isNext ? nextPanel() : ''}<div class="player-bar glass thick" data-key="bar">
      ${small('music:shuffle', 'shuffle', 'Shuffle', isShuffled())}
      <button ${on('music:step', -1)} aria-label="Previous">${symbol('prev', 1)}</button>
      <button ${on('music:toggle')} aria-label="${playing ? 'Pause' : 'Play'}">${symbol(playing ? 'pause' : 'play', playing ? 3.6 : 1)}</button>
      <button ${on('music:step', 1)} aria-label="Next">${symbol('next', 1)}</button>
      ${small('music:repeat', how === 'one' ? 'repeatOne' : 'repeat', { off: 'Repeat', all: 'Repeats the list', one: 'Repeats this song' }[how], how !== 'off')}
      ${about}${small('music:next-panel', 'queue', 'Up Next', view.isNext)}${song && system ? small('music:large', 'max', 'Lyrics and equalizer') : ''}</div>`;
}

const places = {
  songs: ['Songs', 'note'],
  albums: ['Albums', 'album'],
  artists: ['Artists', 'person'],
  genres: ['Genres', 'guitar'],
  hearts: ['Favorites', 'heart'],
};

function sidebar() {
  const entry = (value, name, icon, more = {}) => ({
    ...{ action: 'music:go', value, name, icon: symbol(icon) },
    selected: view.place === value || (value !== 'songs' && kindNow() === value),
    ...more,
  });
  return sidebarNav(
    navGroup(
      'Library',
      Object.entries(places).map(([id, [name, icon]]) => entry(id, name, icon)),
    ) +
      `<div class="nav-title"><h3>Playlists</h3><button class="nav-side" ${on('music:new')} aria-label="New playlist" title="New playlist">${symbol('plus', 2)}</button></div>` +
      navGroup(
        '',
        prefs.playlists
          .toSorted((a, b) => byName(a.name, b.name))
          .map((list) =>
            entry(`list ${list.id}`, list.name, isSmart(list) ? 'smartList' : 'songList', {
              selected: view.place === `list ${list.id}`,
              isOwn: true,
            }),
          ),
      ),
  );
}

function render() {
  needSongs();
  keepTime();
  const list = listNow();
  const shelf = shelfNow();
  if (view.place.includes(' ') && library.loaded && !list && !shelf) view.place = 'albums';
  const [title] = places[kindNow()] ?? [''];
  const own = list?.name ?? shelf?.name;
  const chosen = chosenRows().length;
  const all = rows();
  return {
    className: `music ${view.isNext ? 'with-next' : ''}`,
    title: esc(own ?? title),
    // Names that people or songs bring are not translated.
    heading: `<div class="title">${chosen > 1 ? `<b>${chosen} Selected</b>` : own ? `<b dir="auto">${esc(own)}</b>` : `<b>${title}</b>`}${library.left ? `<small>Reading ${library.left} songs…</small>` : ''}</div>`,
    page: view.place,
    leading: shelf
      ? toolGroup([
          { action: 'music:go', value: kindNow(), label: 'Back', icon: 'back', way: 'back' },
        ])
      : '',
    tools: `<label class="search-field">${symbol('search', 2)}<input type="search" data-music-search value="${esc(view.query)}" placeholder="Search" aria-label="Search songs" autocomplete="off" spellcheck="false" maxlength="80"></label>`,
    sidebar: sidebar(),
    body:
      body() +
      (system ? '' : demoNote('Sample songs. The player makes no sound in this prototype.')),
    footer: footer(),
    ready(element) {
      if (showsRows()) fillRows(element, all.length, row);
      readSongs(() => isOpen() && !document.hidden);
    },
  };
}

/* ---------- Menus ---------- */

/** Rows for each playlist by hand, and one for a new one. `value` is what the action gets with it. */
const listItems = (action, value) => {
  const lists = prefs.playlists
    .filter((list) => !isSmart(list))
    .toSorted((a, b) => byName(a.name, b.name));
  const one = ({ id, name }) =>
    item(esc(name), action, JSON.stringify([id, value]), { icon: 'songList', isOwn: true });
  return (
    lists.map(one).join('') +
    (lists.length ? line : '') +
    item('New Playlist…', action, JSON.stringify([0, value]), { icon: 'plus' })
  );
};

/** For songs in Files: "Add to Playlist". */
export const playlistMenu = (paths) =>
  submenu('Add to Playlist', listItems('music:add-files', paths), { icon: 'songList' });

function songMenu(key) {
  const about = rowsAbout(key);
  const songs = playable(about);
  const one = about.length === 1 ? about[0].song : null;
  const none = !songs.length;
  const list = listNow();
  const loved = songs.length > 0 && songs.every(({ path }) => hasHeart(path));
  return (
    item('Play', 'music:song', key, { icon: 'play', disabled: none }) +
    item('Play Next', 'music:soon', JSON.stringify([true, key]), {
      keys: '⇧⌘P',
      icon: 'queue',
      disabled: none,
    }) +
    item('Add to Up Next', 'music:soon', JSON.stringify([false, key]), { disabled: none }) +
    line +
    item(loved ? 'Remove from Favorites' : 'Add to Favorites', 'music:love', key, {
      keys: '⌘L',
      icon: 'heart',
      disabled: none,
    }) +
    submenu('Add to Playlist', listItems('music:add', key), { icon: 'songList', disabled: none }) +
    (list && !isSmart(list)
      ? item('Remove from This Playlist', 'music:less', key, { keys: '⌫', icon: 'minus' })
      : '') +
    line +
    item('Go to Album', 'music:to-album', one?.path ?? '', { disabled: !one || none }) +
    item('Go to Artist', 'music:to-artist', one?.path ?? '', { disabled: !one?.artist || none }) +
    item('Show in Files', 'files:show-path', one?.path ?? '', {
      icon: 'folder',
      disabled: !one || none || !system,
    })
  );
}

function listMenu(value) {
  const [kind] = value.split(' ');
  const id = Number(value.slice(kind.length + 1));
  const list = kind === 'list' && prefs.playlists.find((one) => one.id === id);
  if (kind !== 'list' && !value.includes(' ')) return null;
  const about = JSON.stringify([true, value]);
  return (
    item('Play', 'music:play', value, { icon: 'play' }) +
    item('Shuffle', 'music:mix', value, { icon: 'shuffle' }) +
    item('Play Next', 'music:shelf-soon', about, { icon: 'queue' }) +
    (list
      ? line +
        (isSmart(list) ? item('Edit Rules…', 'music:rules', id, { icon: 'smartList' }) : '') +
        item('Rename…', 'music:rename', id, { icon: 'pen' }) +
        item('Duplicate', 'music:twin', id, { icon: 'copy' }) +
        item('Export…', 'music:export', id, { icon: 'share' }) +
        line +
        item('Delete Playlist…', 'music:delete', id, { icon: 'trash' })
      : submenu('Add to Playlist', listItems('music:add-shelf', value), { icon: 'songList' }))
  );
}

const menus = () => {
  const list = listNow();
  const isOn = state.mine;
  const how = repeats();
  const again = { off: 'Off', all: 'All Songs', one: 'This Song' };
  return {
    edits: [
      ...(showsRows() ? ['selectAll'] : []),
      ...(list && !isSmart(list) && chosenRows().length ? ['delete'] : []),
    ],
    File:
      item('New Playlist…', 'music:new', '', { keys: '⌘N', icon: 'plus' }) +
      item('New Smart Playlist…', 'music:new-smart', '', { keys: '⌥⌘N', icon: 'smartList' }) +
      line +
      item('Import Playlist…', 'music:import', '', { icon: 'download', disabled: !system }) +
      item('Export Playlist…', 'music:export', list?.id ?? '', { icon: 'share', disabled: !list }) +
      line +
      item('Open the Music Folder', 'files:go', 'music', { icon: 'folder' }),
    View:
      Object.entries(places)
        .map(([id, [name]], at) =>
          item(name, 'music:go', id, { keys: `⌘${at + 1}`, checked: view.place === id }),
        )
        .join('') +
      line +
      submenu(
        'Sort By',
        Object.entries(sorts)
          .map(([id, name]) => item(name, 'music:sort', id, { checked: view.sort === id }))
          .join(''),
        { disabled: !['songs', 'hearts'].includes(view.place) },
      ) +
      item('Up Next', 'music:next-panel', '', { keys: '⌥⌘U', checked: view.isNext }) +
      item('Find', 'music:find', '', { keys: '⌘F', icon: 'search' }),
    afterView: {
      Song: songMenu(''),
      Controls:
        item(isOn ? 'Pause' : 'Play', 'music:toggle', '', { icon: isOn ? 'pause' : 'play' }) +
        item('Next', 'music:step', '1', { keys: '⌘→' }) +
        item('Previous', 'music:step', '-1', { keys: '⌘←' }) +
        line +
        item('Shuffle', 'music:shuffle', '', { checked: isShuffled() }) +
        submenu(
          'Repeat',
          Object.entries(again)
            .map(([id, name]) => item(name, 'music:repeat', id, { checked: how === id }))
            .join(''),
        ),
    },
  };
};

/* ---------- What the person does ---------- */

function go(place) {
  Object.assign(view, { place: place || 'albums', query: '', chosen: new Set(), last: null });
  draw();
}

function sortBy(id) {
  view.isBack = view.sort === id && !view.isBack;
  view.sort = id;
  draw();
}

function pick(at, { isRange = false, isMore = false } = {}) {
  const all = rows().map(keyOf);
  const key = all[at];
  if (!key) return;
  const from = isMore || isRange ? view.chosen : new Set();
  view.chosen =
    isMore || isRange ? choose(all, from, key, { isRange, last: view.last }) : new Set([key]);
  if (!isRange) view.last = key;
  draw();
}

/** Songs of an album, an artist, a genre or a playlist, such as "albums <id>" or "list 3". */
function songsAt(place) {
  const [kind] = place.split(' ');
  const id = place.slice(kind.length + 1);
  if (kind === 'list') {
    const list = prefs.playlists.find((one) => one.id === Number(id));
    return list ? songsOf(list) : [];
  }
  return shelves[kind]?.().find((one) => one.id === id)?.tracks ?? [];
}

const said = (songs, name) =>
  notify(
    APP,
    songs.length === 1
      ? 'The song was added to the playlist'
      : `${songs.length} songs were added to the playlist`,
    `“${name}”`,
  );

/** Puts songs into a list by hand, or into a new one when `id` is 0. */
async function addTo(id, songs, at) {
  if (!songs.length) return notify(APP, 'There are no songs in it', 'Music plays songs only.');
  let list = prefs.playlists.find((one) => one.id === Number(id));
  if (!list) {
    list = await newList();
  }
  setPref('playlists', withSongs(prefs.playlists, list.id, songs, at));
  if (view.place !== `list ${list.id}`) said(songs, list.name);
  draw();
}

async function newList() {
  const called = await askText({ title: 'New Playlist', label: 'Name', done: 'Create' });
  setPref('playlists', withList(prefs.playlists, called));
  return prefs.playlists.at(-1);
}

async function newSmart() {
  setPref('playlists', withList(prefs.playlists, '', await askRules()));
  go(`list ${prefs.playlists.at(-1).id}`);
}

async function editRules(id) {
  const list = prefs.playlists.find((one) => one.id === Number(id));
  if (!isSmart(list)) return;
  const next = await askRules(list);
  setPref(
    'playlists',
    changeList(prefs.playlists, id, () => next),
  );
  draw();
}

async function rename(id) {
  const list = prefs.playlists.find((one) => one.id === Number(id));
  // The menu can still be open while the playlist goes away.
  if (!list) return;
  const name = await askText({ title: 'Rename Playlist', value: list.name, done: 'Rename' });
  setPref('playlists', renamed(prefs.playlists, id, name));
  draw();
}

async function remove(id) {
  const list = prefs.playlists.find((one) => one.id === Number(id));
  if (!list) return;
  const answer = await askUser(
    `Delete the playlist “${list.name}”?`,
    'The songs stay in their folder.',
    [
      ['no', 'Cancel'],
      ['yes', 'Delete'],
    ],
    APP,
  );
  if (answer !== 'yes') return;
  setPref('playlists', without(prefs.playlists, id));
  draw();
}

/** Takes the chosen rows out of the open playlist. The files stay. */
function less(key) {
  const list = listNow();
  if (!list || isSmart(list)) return;
  const gone = rowsAbout(key).map(({ at }) => at);
  view.chosen = new Set();
  setPref('playlists', withoutRows(prefs.playlists, list.id, gone));
  draw();
}

/** Rows of the open playlist to another place in it. */
function reorder(numbers, to) {
  const list = listNow();
  if (!list || isSmart(list) || view.query) return;
  setPref(
    'playlists',
    changeList(prefs.playlists, list.id, ({ songs }) => ({ songs: moveRows(songs, numbers, to) })),
  );
  view.chosen = new Set();
  draw();
}

function love(songs) {
  if (songs.length) setHeart(songs, !songs.every(({ path }) => hasHeart(path)));
  draw();
}

const tellLost = (count) =>
  count &&
  notify(
    APP,
    count === 1 ? 'One entry was left out' : `${count} entries were left out`,
    count === 1 ? 'Its file is not on this computer.' : 'Their files are not on this computer.',
  );

const isListFile = (name) => /\.m3u8?$/i.test(name);

async function importList(given) {
  const path =
    given || (await chooseFile('Music', 'Import a playlist', ({ name }) => isListFile(name)));
  if (!path) return;
  try {
    const { name, songs, left } = readList((await openFile(path)).text);
    const found = await call(
      'songs.find',
      path,
      songs.map(({ route }) => route),
    );
    await needSongs();
    const known = await songsFrom(found.filter(Boolean));
    const byPath = new Map(known.map((one) => [one.path, one]));
    // A song that is not where the file says can still be in the library.
    const entries = songs.map((one, at) => byPath.get(found[at]) ?? { path: '', size: 0, ...one });
    const placed = entries.map((one) => (one.path ? one : findInLibrary(one))).filter(Boolean);
    if (!placed.length)
      return notify(APP, 'No song of this playlist was found', `“${nameOf(path)}”`);
    const called = name || nameOf(path).replace(/\.[^.]+$/, '');
    setPref('playlists', withList(prefs.playlists, called, { songs: placed.map(entryOf) }));
    openWindow(APP);
    go(`list ${prefs.playlists.at(-1).id}`);
    tellLost(songs.length - placed.length + left);
  } catch (error) {
    failed(error);
  }
}
const findInLibrary = (entry) =>
  entry.name
    ? library.songs.find(
        (one) =>
          byName(one.name, entry.name) === 0 &&
          (!entry.artist || byName(one.artist, entry.artist) === 0),
      )
    : null;

async function exportList(id) {
  const list = prefs.playlists.find((one) => one.id === Number(id || idNow()));
  if (!list) return;
  const folder = await chooseFolder('Music', 'Save Here');
  if (folder === null || folder === undefined) return;
  try {
    await needSongs();
    if (library.error) throw new Error(library.error);
    const songs = songsOf(list);
    const ways = await call(
      'songs.routes',
      folder,
      songs.map(({ path }) => path),
    );
    const there = songs
      .map((one, at) => ({ ...one, route: ways[at] }))
      .filter(({ route }) => route);
    const all = isSmart(list) ? songs.length : list.songs.length;
    if (all && !there.length)
      return notify(APP, 'No song of this playlist was found', `“${list.name}”`);
    const text = writeList(list.name, there);
    const name = `${
      list.name
        .replace(/[/\\:*?"<>|]/g, ' ')
        .replace(/^\.+/, '')
        .trim() || 'Playlist'
    }.m3u8`;
    const saved = await createFile(folder, name, text);
    notify(APP, 'The playlist was saved', `“${nameOf(saved.path)}”`);
    tellLost(all - there.length);
  } catch (error) {
    failed(error);
  }
}

/** A song from any folder, opened in Files. */
async function open(path) {
  if (isListFile(path)) return importList(path);
  openWindow(APP);
  await needSongs();
  const known = songAt(path);
  const album = known && albums(library.songs).find(({ tracks }) => tracks.includes(known));
  start(album?.tracks ?? [songOf({ path })], known ?? undefined);
}

/** Plays a playlist by its number, for other parts of the system. It fails when there is none. */
export async function playList(id, isMixed = false) {
  const list = prefs.playlists.find((one) => one.id === Number(id));
  if (!list) throw new Error('This playlist no longer exists');
  await needSongs();
  const songs = songsOf(list);
  if (!songs.length) throw new Error('There are no songs in this playlist');
  const first = isMixed ? songs[Math.floor(Math.random() * songs.length)] : songs[0];
  const paths = songs.slice(0, MOST).map(({ path }) => path);
  await queue(paths, Math.max(0, paths.indexOf(first.path)), false, { shuffle: isMixed });
}

const isMine = () => isOpen() && getActive() === APP && !layerIsOpen();

function onKey(event) {
  if (!event.target.closest?.('.music .song-list')) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const all = rows().map(keyOf);
  const at = all.indexOf(view.last);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
  if (to !== undefined) {
    const next = Math.min(all.length - 1, Math.max(0, to));
    pick(next, { isRange: event.shiftKey });
    if (event.shiftKey) view.last = all[next];
    showRow(next);
  } else if (event.key === 'Enter') playChosen(view.last);
  else if (['Backspace', 'Delete'].includes(event.key)) less('');
  else if (event.key === ' ') toggle();
  else return;
  event.preventDefault();
}

/** Plays the list from this row on. Several chosen songs are a list of their own. */
function playChosen(key) {
  const some = rowsAbout(key);
  if (some.length > 1) return start(playable(some));
  const one = some[0];
  if (one && !one.isGone) start(playable(rows()), one.song);
}

const two = (text, how) => {
  const [first, second] = JSON.parse(text);
  return how(first, second);
};

const actions = {
  'music:go': go,
  'music:sort': sortBy,
  'music:find': () => $('[data-music-search]')?.focus(),
  'music:play': (place) => start(songsAt(place)),
  'music:mix': (place) => startMixed(songsAt(place)),
  'music:song': playChosen,
  'music:soon': (text) => two(text, (isNext, key) => playNext(playable(rowsAbout(key)), isNext)),
  'music:shelf-soon': (text) => two(text, (isNext, place) => playNext(songsAt(place), isNext)),
  'music:toggle': toggle,
  'music:step': (direction) => step(Number(direction)),
  'music:shuffle': shuffle,
  'music:repeat': repeat,
  'music:next-panel'() {
    view.isNext = !view.isNext;
    draw();
  },
  'music:jump': (at) => changeQueue('play', Number(at)).catch(failed),
  'music:drop': (at) => changeQueue('remove', Number(at)).catch(failed),
  'music:heart'(path) {
    const one = songAt(path) ?? songOf({ path });
    love([one]);
  },
  'music:love': (key) => love(playable(rowsAbout(key))),
  'music:add': (text) => two(text, (id, key) => addTo(id, playable(rowsAbout(key)))),
  'music:add-shelf': (text) => two(text, (id, place) => addTo(id, songsAt(place))),
  'music:add-files': (text) =>
    two(text, async (id, paths) => addTo(id, await songsFrom(paths))).catch(failed),
  'music:less': less,
  'music:new': async () => go(`list ${(await newList()).id}`),
  'music:new-smart': newSmart,
  'music:rules': editRules,
  'music:rule-more': moreRules,
  'music:rule-less': lessRules,
  'music:rename': rename,
  'music:twin'(id) {
    const found = prefs.playlists.find((one) => one.id === Number(id));
    if (!found) return;
    const { name, ...list } = found;
    delete list.id;
    setPref('playlists', withList(prefs.playlists, t(`Copy of ${name}`), structuredClone(list)));
    draw();
  },
  'music:delete': remove,
  'music:import': () => importList(),
  'music:export': exportList,
  'music:to-album'(path) {
    const album = albums(library.songs).find(({ tracks }) =>
      tracks.some((one) => one.path === path),
    );
    if (album) go(`albums ${album.id}`);
  },
  'music:to-artist'(path) {
    const shelf = artists(library.songs).find(({ tracks }) =>
      tracks.some((one) => one.path === path),
    );
    if (shelf) go(`artists ${shelf.id}`);
  },
  /** The cover, the words of the song and the equalizer are in the window of the player. */
  'music:large': () => call('player.show').catch(failed),
  'playing:toggle': () => (state.album ? actAnywhere('play-pause').catch(failed) : toggle()),
  'playing:step': (direction) =>
    state.album && actAnywhere(Number(direction) < 0 ? 'previous' : 'next').catch(failed),
  /** The disk with this path is leaving. */
  'music:leave'(path) {
    lookElsewhere();
    if (ownPlayer().name?.startsWith(`${path}/`)) act('stop').catch(() => {});
  },
  'music:open': open,
};

function init() {
  registerActions(actions);
  onPlaying(follow);
  onSongs(follow);
  if (system)
    addEventListener('focus', () => {
      // Files can have come or gone while another program was in front.
      if (library.loaded && isOpen()) refreshSongs();
    });
  // Files is a window of the same page.
  onComingBack(APP, () => library.loaded && refreshSongs());
  document.addEventListener('visibilitychange', () => {
    keepTime();
    if (!document.hidden && isOpen()) readSongs(() => isOpen() && !document.hidden);
  });
  document.addEventListener('input', ({ target }) => {
    if (target.matches('[data-music-seek]')) drawTime();
    if (!target.matches('[data-music-search]')) return;
    Object.assign(view, { query: target.value, chosen: new Set() });
    draw();
  });
  document.addEventListener('change', ({ target }) => {
    const { duration } = ownPlayer();
    if (!target.matches('[data-music-seek]') || !song || !duration) return;
    seek((target.value / 1000) * duration).catch(failed);
  });
  document.addEventListener('keydown', onKey);
  document.addEventListener('edit', (event) => {
    if (!isMine() || !['delete', 'selectAll'].includes(event.detail) || !showsRows()) return;
    event.preventDefault();
    if (event.detail === 'delete') return less('');
    view.chosen = new Set(rows().map(keyOf));
    draw();
  });
  addContextMenu('.music .song', ({ dataset }) => {
    if (!view.chosen.has(dataset.key)) pick(Number(dataset.row));
    return songMenu(dataset.key);
  });
  addContextMenu('.music :is(.sidebar, .albums) [data-action="music:go"]', ({ dataset }) =>
    listMenu(dataset.value),
  );
  initMusicDrag({
    pick,
    play: (at) => playChosen(keyOf(rows()[at])),
    /** What goes along with a row that is dragged. */
    together(at) {
      const key = keyOf(rows()[at]);
      if (!view.chosen.has(key)) pick(at);
      return rowsAbout(key);
    },
    name: (row) => row.song.name,
    canReorder: () => Boolean(listNow()) && !isSmart(listNow()) && !view.query,
    canTake: (place) => {
      const list = prefs.playlists.find(({ id }) => `list ${id}` === place);
      return Boolean(list) && !isSmart(list);
    },
    placeNow: () => view.place,
    reorder: (some, to) =>
      reorder(
        some.map(({ at }) => at),
        to,
      ),
    addRows: (some, place, at) => addTo(place.split(' ')[1], playable(some), at),
    addFiles: (files, folders, place, at) =>
      songsFrom(files, folders)
        .then((songs) => addTo(place.split(' ')[1], songs, at))
        .catch(failed),
    queue: (some) => playNext(playable(some), true),
    moveInQueue: (from, to) => changeQueue('move', from, to).catch(failed),
  });
}

export const music = {
  render,
  menus,
  init,
  submit: submitRules,
};
