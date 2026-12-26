/**
 * Files, pictures and texts that are dragged here from the window of another app. They become
 * copies in a folder or on the desktop, or go into the app of the shell that they are dropped on.
 */
import { system, call } from '../core/system.js';
import { createFile, diskOf, findByPaths, findItem, folders, holderOf } from '../data/folders.js';
import { LARGEST, goodName, sortDropped } from '../data/dropped.js';
import { nameOf, packed } from '../data/picture-files.js';
import { pathIn } from '../data/text-files.js';
import { notify } from '../shell/notifications.js';
import { initOutsideDrag } from '../shell/outside-drag.js';
import { appZoneAt } from './drop-apps.js';
import { targetAt } from './file-drag.js';
import { makeSpring } from './file-spring.js';

const canTake = (place) =>
  folders[place] &&
  !folders[place].virtual &&
  !diskOf(place)?.readOnly &&
  !['trash', 'applications'].includes(place);

/** Asks where dropped files are. The bridge asks the browser, because a page is not told. */
async function placesOf(files) {
  globalThis.uosDropped = files;
  try {
    return await call('drag.dropped', files.length);
  } finally {
    delete globalThis.uosDropped;
  }
}

/** `put`, `change` and `place` work as in files.js, and `enter` opens a folder. */
export function initOutsideFiles({ put, change, place: toDesktop, enter }) {
  if (!system) return;
  let target = null;
  let last = null;
  const spring = makeSpring({ enter, after: () => last && aim(find(last) ?? null) });
  const aim = (next) => {
    target?.node?.classList.remove('drop-target');
    target = next;
    target?.node?.classList.add('drop-target');
  };
  const pointOf = ({ clientX, clientY, dataTransfer }) => ({
    ...{ clientX, clientY },
    hasFiles: dataTransfer.types.includes('Files'),
  });
  const leave = () => {
    aim(null);
    spring.leave();
    last = null;
  };
  /** Undefined where the browser puts a text in by itself. */
  function find({ clientX, clientY, hasFiles }) {
    const under = document.elementFromPoint(clientX, clientY);
    const isField = under?.closest('input, textarea, [contenteditable="true"]');
    if (under?.closest('.icon-dialog') || (isField && !hasFiles)) return undefined;
    const zone = hasFiles && appZoneAt(under);
    if (zone) return { zone, node: zone.node };
    const found = targetAt({ clientX, clientY });
    return found && canTake(found.place) ? found : null;
  }

  /** Each work makes one file in the folder and answers with its name. All are one step to undo. */
  async function makeAll(works, place) {
    const paths = [];
    await change(
      async (batch) => {
        for (const work of works) {
          const make = async (folder) => {
            const name = await work(folder);
            paths.push(pathIn(folder, name));
            return name;
          };
          await createFile(place, make, batch);
        }
      },
      'Copy',
      'Copy',
    );
    const refs = await findByPaths(paths);
    return refs.filter(Boolean);
  }

  /** Copies everything into a folder and answers with what is there now. */
  async function land({ known, outside, loose }, place) {
    const refs = [];
    const lost = [];
    for (const [at, ref] of (await findByPaths(known)).entries()) {
      if (!ref) lost.push(known[at]);
      else if (holderOf(ref) !== place) refs.push(ref);
    }
    const made = refs.length ? await put(refs, place, 'copy') : [];
    const works = [
      ...outside.map(
        ({ at }) =>
          (folder) =>
            call('drag.take', at, folder),
      ),
      ...loose.map(({ file }) => async (folder) => {
        if (file.size > LARGEST)
          throw new Error(`“${file.name}” is too large to be dragged. Save it from its app.`);
        return call('drag.write', folder, goodName(file.name), await packed(file));
      }),
    ];
    if (works.length) made.push(...(await makeAll(works, place)));
    if (lost.length) notify('files', 'Not copied', `“${nameOf(lost[0])}” was not found.`);
    return made;
  }

  /** An app gets files that have a place. Others are kept in Downloads first. */
  async function give(zone, { known, ...others }) {
    const refs = await findByPaths(known);
    if (others.outside.length || others.loose.length)
      refs.push(...(await land({ known: [], ...others }, 'downloads')));
    const list = refs.filter(Boolean).map(findItem).filter(Boolean);
    if (list.length && zone.fits(list)) return zone.give(list);
    notify('files', 'Not added', 'This app cannot accept the dropped item.');
  }

  const make = async (folder, text) =>
    (await call('text.create', folder, 'Dropped text.txt', text)).name;

  async function arrive({ zone, place }, files, text, point) {
    try {
      const places = files.length ? await placesOf(files) : [];
      const things = sortDropped(files, places);
      if (zone) return await give(zone, things);
      const made = files.length
        ? await land(things, place)
        : await makeAll([(folder) => make(folder, text)], place);
      if (place === 'desktop' && made.length) toDesktop(made, point);
    } catch ({ message }) {
      notify('files', 'Not copied', message);
    }
  }

  initOutsideDrag({
    over(event) {
      // The browser forgets what an event carries as soon as it is over.
      last = pointOf(event);
      const found = find(last);
      aim(found ?? null);
      spring.over(event, found?.place && found.node ? found : null);
      return found === undefined ? null : Boolean(found);
    },
    drop(event) {
      const found = find(pointOf(event));
      leave();
      if (!found) return found === undefined ? null : false;
      const { dataTransfer, clientX, clientY } = event;
      const files = [...dataTransfer.files];
      const text = dataTransfer.getData('text/plain') || dataTransfer.getData('text/uri-list');
      if (files.length || text) arrive(found, files, text, { clientX, clientY });
      return true;
    },
    leave,
  });
}
