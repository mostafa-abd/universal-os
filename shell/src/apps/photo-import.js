/**
 * Copies pictures and films from a camera or a memory card, which has them in a folder called DCIM.
 * Each day gets a folder of its own in Pictures and in Videos. Nothing is deleted on the card.
 */
import { call } from '../core/system.js';
import { diskPath, listDisks } from '../data/disks.js';

const CARD = 'DCIM';
const day = (time) => new Date(time).toLocaleDateString('sv');

/** Which disks were looked at: id → true when it has pictures of a camera. */
const known = new Map();

/** The disks that come from a camera. `draw` is called when another one was found. */
export function cards(draw) {
  const open = listDisks().filter(({ state, disc }) => state === 'ready' && !disc);
  for (const id of known.keys()) if (!open.some((disk) => disk.id === id)) known.delete(id);
  for (const { id } of open) {
    if (known.has(id)) continue;
    known.set(id, false);
    call('files.list', diskPath(id)).then(
      (list) => {
        const isCard = list.some(
          ({ name, kind }) => name.toUpperCase() === CARD && kind === 'folder',
        );
        if (isCard) known.set(id, true);
        if (isCard) draw();
      },
      () => {},
    );
  }
  return open.filter(({ id }) => known.get(id));
}
export const cardFolder = (id) => `${diskPath(id)}/${CARD}`;

const QUARTER = 15 * 60_000;
/**
 * A copy keeps the time of its picture. A card has no time zone, so in another country its times
 * are some hours off, and some cards only know every second second.
 */
function isSameTime(one, other) {
  const apart = Math.abs(one - other);
  const rest = apart % QUARTER;
  return apart < 27 * 4 * QUARTER && Math.min(rest, QUARTER - rest) <= 2000;
}

/**
 * What is on the card and not here yet. Cameras begin again with 1, and pictures of some have all
 * the same size, so the time counts too. A picture too many is better than one that is missing.
 */
export function news(found, here) {
  const mark = ({ path, bytes }) => `${path.slice(path.lastIndexOf('/') + 1)} ${bytes}`;
  const old = Map.groupBy(here, mark);
  return found.filter(
    (item) => !old.get(mark(item))?.some(({ modified }) => isSameTime(modified, item.modified)),
  );
}

async function folderFor(top, name, made) {
  const path = `${top}/${name}`;
  if (made.has(path)) return path;
  const list = await call('files.list', top);
  if (!list.some((item) => item.name === name && item.kind === 'folder'))
    await call('files.folder', top, name);
  made.add(path);
  return path;
}

/** Copies the items. `tell(done, all)` hears how far it is. Returns { copied, problem, last }. */
export async function importItems(items, tell) {
  const made = new Set();
  const result = { copied: 0, problem: '', last: '' };
  for (const item of items) {
    try {
      const top = item.kind === 'video' ? 'Videos' : 'Pictures';
      const folder = await folderFor(top, `Imported ${day(item.modified)}`, made);
      const name = await call('files.copy', item.path, folder);
      result.copied++;
      result.last = `${folder}/${name}`;
    } catch ({ message }) {
      result.problem = message;
      // Without room or without the card, the rest cannot work either.
      if (/room|full|disk/i.test(message)) break;
    }
    tell(result.copied, items.length);
  }
  return result;
}
