import { registerActions } from '../core/actions.js';
import { esc, on } from '../core/dom.js';
import { around } from '../core/language.js';
import { dateText, timeText } from '../core/region.js';
import { appName } from '../data/apps.js';
import { nameTag } from '../data/given-names.js';
import {
  findItem,
  holderOf,
  isLoaded,
  onFoldersChange,
  placeOf,
  refreshFolders,
  titleOf,
  wayTo,
} from '../data/folders.js';
import { openWindow, renderWindow } from '../shell/windows.js';
import {
  factParts,
  forgetFacts,
  generalRows,
  manyBody,
  row as line,
  sizeText,
} from './file-facts.js';
import { turnButtons } from './file-quick.js';
import { tagPart } from './file-tags.js';
import { foldout, initFoldouts } from './foldout.js';
import { forgetApps, infoPart, initOpenWith } from './open-with.js';
import { countItems, kindOf, largePreview, smallPicture } from './previews.js';

/** The Get Info window of a file, or of several. */
let refs = [];

/** Where an alias leads to. */
function originalLine({ kind, target, alias, original, gone }) {
  if (kind === 'launcher') return line('Opens', appName(target));
  if (!alias) return '';
  const way = original === '' ? 'Home' : original;
  return line('Original', gone ? 'Deleted' : esc(way ?? 'Outside your folders'));
}

/** A click on the icon changes it, and a picture can be dropped on it. */
const iconButton = (ref, item) =>
  placeOf(ref) === 'trash'
    ? smallPicture(item)
    : `<button class="own-icon" ${on('files:icon', ref)} aria-label="Change icon" title="Change icon">${smallPicture(item)}</button>`;

export const info = {
  render() {
    refs = refs.filter(findItem);
    const [ref] = refs;
    const item = findItem(ref);
    if (!item)
      return {
        className: 'info',
        title: 'Info',
        body: '<p class="empty">This item no longer exists here.</p>',
      };
    if (refs.length > 1)
      return {
        className: 'info',
        title: `${refs.length} Items Info`,
        body: manyBody(refs) + tagPart(refs),
      };
    const size = item.kind === 'folder' ? countItems(item) : (item.size ?? '--');
    const time = (date) => `${dateText(date, { dateStyle: 'long' })} at ${timeText(date)}`;
    return {
      className: 'info',
      title: around('{} Info', esc(titleOf(item))),
      body: `<header>${iconButton(ref, item)}<div>${nameTag('b', item, titleOf(item))}<small>${size}</small></div></header>
        ${foldout('General', `<dl>${line('Kind', kindOf(item))}${line('Size', sizeText(refs) ?? size)}${line('Where', esc(wayTo(holderOf(ref) ?? 'home')))}${line('Created', time(item.created))}${item.modified ? line('Modified', time(item.modified)) : ''}${originalLine(item)}${generalRows(ref)}</dl>`)}
        ${item.kind === 'app' || placeOf(ref) === 'trash' ? '' : tagPart(refs)}
        ${factParts(ref)}
        ${infoPart(ref, () => renderWindow('info'))}
        ${foldout('Preview', `<div class="preview">${largePreview(item)}</div>${turnButtons(ref)}`)}`,
    };
  },
  init() {
    // The number of items in a folder and the text of a file arrive a moment later.
    onFoldersChange(() => renderWindow('info'));
    initOpenWith(() => renderWindow('info'));
    initFoldouts();
    registerActions({
      /** The disk with this path is leaving. */
      'info:leave': (path) => {
        if (!refs.some((ref) => findItem(ref)?.path?.startsWith(`${path}/`))) return;
        refs = [];
        forgetFacts();
        renderWindow('info');
      },
      'info:show': (value) => {
        refs = value.split(' ');
        // Whoever opens it again wants to see what is true now.
        forgetFacts();
        forgetApps();
        openWindow('info');
        renderWindow('info');
        const { target, kind } = findItem(refs[0]) ?? {};
        if (kind === 'folder' && target && !isLoaded(target)) refreshFolders(target);
      },
    });
  },
};
