/**
 * Which names a person gave. They stay as they were written in every language, and a long one is
 * cut at its own end. Names that the system gave are translated, such as Documents or Screenshots.
 */
import { esc } from '../core/dom.js';
import { folders, isEntry, isProtected } from './folders.js';
import { kinds, usualPlace } from './places.js';

const isUsual = (path) => Object.keys(kinds).some((kind) => usualPlace(kind) === path);

/** For a place of Files. Disks, tags and the places of the system have other ids. */
export const isGivenPlace = (place) =>
  /^(folder|saved)-/.test(place) && !isUsual(folders[place]?.path);

/** "Documents" on the desktop, which only leads to the real one. */
const isWayToOurs = ({ alias, target, name }) =>
  Boolean(alias && folders[target]) && !isGivenPlace(target) && folders[target].name === name;

/** For a file or a folder. An app keeps the name that it has everywhere else. */
export const isGivenItem = (item) =>
  !isProtected(item) && !isEntry(item) && !isUsual(item.path) && !isWayToOurs(item);

export const asWritten = (isGiven) => (isGiven ? ' dir="auto" translate="no"' : '');
/** The name of a file as it is shown, between the marks of `tag`. */
export const nameTag = (tag, item, name, before = '') =>
  `<${tag}${asWritten(isGivenItem(item))}>${before}${esc(name)}</${tag}>`;
