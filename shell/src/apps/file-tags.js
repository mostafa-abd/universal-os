/**
 * Tags in Files: in the menus, in Get Info and in System Settings, and the dialog that makes and
 * changes one.
 */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { diskAt } from '../data/disks.js';
import { findItem } from '../data/folders.js';
import {
  allTags,
  colorOf,
  isGivenName,
  loadTags,
  onKeptApart,
  onTagsChange,
  removeTag,
  saveTag,
  tagColors,
  tagOf,
} from '../data/tags.js';
import { item as menuItem, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeDialog, closeLayer, openLayer } from '../shell/overlays.js';
import { hides } from './file-sidebar.js';
import { foldout } from './foldout.js';
import { tagDot, tagName } from './previews.js';
import { button, group, heading, row } from './settings-rows.js';

/** So many circles have room in a menu. */
const MOST_IN_ROW = 8;
/** What has to be done with the tags of files belongs to files.js. */
let hooks = { targets: (ref) => [ref], give: async () => {} };

const has = (refs, id) => refs.filter((ref) => findItem(ref)?.tags?.includes(id)).length;
/** Every tag, and those of the chosen files that this computer does not know. */
function tagsFor(refs) {
  const others = new Set(refs.flatMap((ref) => findItem(ref)?.tags ?? []));
  const known = allTags();
  return [...known, ...[...others].filter((id) => id.startsWith('=')).map(tagOf)];
}

/* ---------- Menus ---------- */

const plainName = ({ name }) => esc(name);

function circles(ref, refs) {
  const shown = allTags().filter(({ id }) => !hides(`tag-${id}`));
  return shown.length
    ? `<div class="tags">${shown
        .slice(0, MOST_IN_ROW)
        .map((tag) => {
          const count = has(refs, tag.id);
          const state = count === refs.length ? 'true' : count ? 'mixed' : 'false';
          return `<button class="${colorOf(tag) ? '' : 'no-color'}" ${on('files:tag', `${ref}=${tag.id}`)} aria-label="${plainName(tag)}" title="${plainName(tag)}" ${isGivenName(tag) ? '' : 'translate="no"'} aria-pressed="${state}" style="--color:${colorOf(tag) || 'var(--text-soft)'}"></button>`;
        })
        .join('')}</div>`
    : '';
}

/** Every tag with its name. A check says that all of the chosen files have it. */
export const tagMenu = (ref, refs, disabled = false) =>
  submenu(
    'Tags',
    refs.length
      ? tagsFor(refs)
          .map((tag) =>
            menuItem(`${tagDot(tag)}${tagName(tag)}`, 'files:tag', `${ref}=${tag.id}`, {
              checked: has(refs, tag.id) === refs.length,
            }),
          )
          .join('') +
          line +
          menuItem('New Tag…', 'tags:new', ref) +
          menuItem('Edit Tags…', 'settings:open', 'files')
      : '',
    { icon: 'tag', disabled },
  );

export const tagRows = (ref, refs) => circles(ref, refs) + tagMenu(ref, refs);

/** For a tag in the sidebar. */
export const tagActions = (id) =>
  menuItem('Edit Tag…', 'tags:edit', id, { icon: 'pen' }) +
  menuItem('Delete Tag…', 'tags:remove-ask', id, { icon: 'trash' });

/* ---------- Get Info ---------- */

export function tagPart(refs) {
  const chips = tagsFor(refs).map((tag) => {
    const count = has(refs, tag.id);
    const state = count === refs.length ? 'true' : count ? 'mixed' : 'false';
    return `<button class="tag-chip" ${on('files:tag-only', `${refs.join(' ')}=${tag.id}`)} aria-pressed="${state}">${tagDot(tag)}${tagName(tag)}</button>`;
  });
  return foldout(
    'Tags',
    `<div class="tag-chips">${chips.join('')}<button class="tag-chip new" ${on('tags:new-for', refs.join(' '))}>New Tag…</button></div>`,
  );
}

/* ---------- System Settings ---------- */

const settingRow = (tag) =>
  row(
    `<span class="tag-line">${tagDot(tag)}${tagName(tag)}</span>`,
    `<div class="setting-buttons">${button('tags:edit', tag.id, 'Edit…')}${button('tags:remove-ask', tag.id, 'Delete…')}<button class="switch" role="switch" aria-checked="${!hides(`tag-${tag.id}`)}" aria-label="In the sidebar" title="In the sidebar" ${on('files:hide-row', `tag-${tag.id}`)}><i></i></button></div>`,
  );

export const tagSettings = () =>
  heading('Tags') +
  group(...allTags().map(settingRow), row('', button('tags:new', '', 'New Tag…'))) +
  '<p class="setting-note">The switch shows a tag in the sidebar of Files. A new name or color applies to all files that have the tag.</p>';

/* ---------- The dialog ---------- */

/** For each open dialog the tag that is changed, and the files that get a new one: { id, refs }. */
const asked = new WeakMap();

function openDialog(id, refs = []) {
  const tag = id ? tagOf(id) : { name: '', color: 'red' };
  if (!tag) return;
  const colors = Object.entries(tagColors)
    .map(
      ([color, [name, value]]) =>
        `<label title="${name}"><input type="radio" name="color" value="${color}" aria-label="${name}" ${color === tag.color ? 'checked' : ''}><i class="tag ${value ? '' : 'no-color'}" style="--color:${value || 'transparent'}"></i></label>`,
    )
    .join('');
  const dialog = openLayer(
    `<form class="dialog tag-dialog glass thick" data-form="tag" role="dialog" aria-label="Tag"><h2>${id ? 'Edit the tag' : 'New tag'}</h2><input id="tag-name" class="text-field" name="name" value="${esc(tag.name)}" aria-label="Name" placeholder="Name" dir="auto" autocomplete="off" spellcheck="false" maxlength="40" required><fieldset class="tag-colors" aria-label="Color">${colors}</fieldset><p class="problem" role="alert" hidden></p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">${id ? 'Save' : 'Add'}</button></div></form>`,
    { dim: true, many: true },
  );
  asked.set(dialog, { id, refs });
  $('[name=name]', dialog).select();
}

async function save(form) {
  const { id, refs } = asked.get(form);
  const { name, color } = Object.fromEntries(new FormData(form));
  if (!name.trim()) return;
  try {
    const tag = await saveTag(id, name, color);
    closeDialog(form);
    if (refs.length) await hooks.give(refs, tag.id);
  } catch ({ message }) {
    const problem = $('.problem', form);
    Object.assign(problem, { hidden: false, textContent: message });
  }
}

function askRemove(id) {
  const tag = tagOf(id);
  if (!tag) return;
  openLayer(
    `<div class="dialog glass thick" role="alertdialog" aria-label="Delete the tag"><h2>Delete the tag “${esc(tag.name)}”?</h2><p>It will be removed from all files that have it. The files themselves stay.</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('tags:remove', id)}>Delete</button></div></div>`,
    { dim: true },
  );
}

/* ---------- Disks without a place for tags ---------- */

const told = new Set();
/** Said once for each disk. */
function sayApart(path) {
  const disk = diskAt(path);
  if (!disk || told.has(disk.id)) return;
  told.add(disk.id);
  notify(
    'files',
    `“${disk.name}” cannot hold tags`,
    'This computer stores them for you. Other computers do not show them.',
  );
}

/** `targets(ref)` are the files that a menu is about, and `give(refs, id)` gives them a tag. */
export function initTags(more) {
  hooks = more;
  registerActions({
    'tags:new': (ref) => openDialog('', ref ? hooks.targets(ref) : []),
    'tags:new-for': (refs) => openDialog('', refs.split(' ')),
    'tags:edit': (id) => openDialog(id),
    'tags:remove-ask': askRemove,
    'tags:remove': async (id) => {
      closeLayer();
      await removeTag(id).catch(({ message }) => notify('files', 'Not deleted', message));
    },
  });
  document.addEventListener('submit', (event) => {
    if (event.target.dataset.form !== 'tag') return;
    event.preventDefault();
    save(event.target);
  });
  onKeptApart(sayApart);
  onTagsChange(hooks.changed);
  loadTags().catch(({ message }) => console.error('The tags are not known:', message));
}
