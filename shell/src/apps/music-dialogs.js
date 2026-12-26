/** Dialogs of Music: the rules of a smart playlist. */
import { $, esc, on } from '../core/dom.js';
import { patch } from '../core/patch.js';
import { symbol } from '../art/icons.js';
import { prefs } from '../core/prefs.js';
import { fields, goodRules, orders, smartSongs, wantsValue, ways } from '../data/playlists.js';
import { library } from '../data/songs.js';
import { sumOf } from '../data/tracks.js';
import { closeDialog, openLayer } from '../shell/overlays.js';

/** What is chosen in each open dialog: { draft, answer }. Another one can lie above it. */
const lists = new WeakMap();
/** The one on top, whose buttons can be pressed. */
const top = () => $('.music-rules');

const option =
  (chosen) =>
  ([id, name]) =>
    `<option value="${id}" ${id === String(chosen) ? 'selected' : ''}>${name}</option>`;
const choice = (name, label, options, chosen) =>
  `<select name="${name}" aria-label="${label}">${options.map(option(chosen)).join('')}</select>`;

function valueField({ field, how, value }, at) {
  if (!wantsValue({ field, how })) return '<span></span>';
  const isText = fields[field].kind === 'text';
  return isText
    ? `<input name="value-${at}" value="${esc(String(value ?? ''))}" aria-label="${fields[field].name}" dir="auto" autocomplete="off" maxlength="100" placeholder="${fields[field].name}">`
    : `<input name="value-${at}" type="number" min="0" max="9999" value="${esc(String(value ?? ''))}" aria-label="${fields[field].name}">`;
}

const ruleRow = (rule, at, { length }) =>
  `<div class="rule">${choice(
    `field-${at}`,
    'What',
    Object.entries(fields).map(([id, { name }]) => [id, name]),
    rule.field,
  )}${choice(`how-${at}`, 'How', Object.entries(ways[fields[rule.field].kind]), rule.how)}${valueField(rule, at)}<button type="button" ${on('music:rule-less', at)} aria-label="Remove this rule" title="Remove this rule" ${length === 1 ? 'disabled' : ''}>${symbol('minus', 2.2)}</button></div>`;

function draw(form) {
  const { name, rules, every, sort, most, isNew } = lists.get(form).draft;
  const good = goodRules(rules);
  const found = good.length
    ? smartSongs({ rules: good, every, sort, most }, library.songs, prefs.songMarks)
    : [];
  patch(
    form,
    `<h2>${isNew ? 'New Smart Playlist' : 'Edit Smart Playlist'}</h2><p>It is filled automatically with the songs that match, including those added later.</p><label class="line"><span>Name</span><input name="name" value="${esc(name)}" dir="auto" autocomplete="off" maxlength="80" required></label><label class="line"><span>Matching songs</span>${choice(
      'every',
      'Matching songs',
      [
        ['true', 'all of the rules'],
        ['false', 'any of the rules'],
      ],
      every,
    )}</label><section>${rules.map(ruleRow).join('')}<button type="button" class="more" ${on('music:rule-more')} ${rules.length > 9 ? 'disabled' : ''}>${symbol('plus', 2.2)}<span>Add a Rule</span></button></section><label class="line"><span>Order</span>${choice('sort', 'Order', Object.entries(orders), sort)}</label><label class="line"><span>Not more than</span><input name="most" type="number" min="0" max="2000" value="${most || ''}" placeholder="All songs"></label><p role="status">Now: ${sumOf(found)}</p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">${isNew ? 'Create' : 'Save'}</button></div>`,
  );
}

/** Takes over what was typed. A new field begins with its own way to compare. */
function read(form) {
  const { elements } = form;
  const { draft } = lists.get(form);
  Object.assign(draft, {
    name: elements.name.value,
    every: elements.every.value === 'true',
    sort: elements.sort.value,
    most: Math.min(2000, Math.max(0, Math.floor(Number(elements.most.value) || 0))),
    rules: draft.rules.map((rule, at) => {
      const field = elements[`field-${at}`].value;
      const { kind } = fields[field];
      if (field !== rule.field)
        return {
          field,
          how: Object.keys(ways[kind])[0],
          value: { days: 30, count: 5 }[kind] ?? '',
        };
      const how = elements[`how-${at}`].value;
      return { field, how, value: elements[`value-${at}`]?.value ?? rule.value };
    }),
  });
}

/** Answers with { name, rules, every, sort, most }. Without an answer nothing happens. */
export function askRules(list = {}) {
  const draft = {
    ...{ name: '', every: true, sort: 'name', most: 0, isNew: !list.id },
    ...structuredClone(list),
    rules: list.rules?.length ? structuredClone(list.rules) : [{ field: 'genre', how: 'has' }],
  };
  const form = openLayer(
    '<form class="dialog music-rules glass thick" data-form="music-rules" role="dialog" aria-label="Smart playlist"></form>',
    { dim: true, many: true },
  );
  return new Promise((answer) => {
    lists.set(form, { draft, answer });
    draw(form);
    $('[name=name]', form).focus();
  });
}

export function submitRules(form) {
  read(form);
  const { draft, answer } = lists.get(form);
  const { name, every, sort, most } = draft;
  const rules = goodRules(draft.rules);
  if (!name.trim() || !rules.length) return $('[name^=value]', form)?.focus();
  closeDialog(form);
  answer({ name: name.trim(), every, sort, most, rules });
}

export function changeRules(how) {
  const form = top();
  read(form);
  const { draft } = lists.get(form);
  draft.rules = how(draft.rules);
  draw(form);
}
export const moreRules = () =>
  changeRules((rules) => [...rules, { field: 'artist', how: 'has', value: '' }]);
export const lessRules = (at) => changeRules((rules) => rules.toSpliced(Number(at), 1));

document.addEventListener('input', ({ target }) => {
  const form = target.closest('.music-rules');
  if (!lists.has(form)) return;
  // Drawing again while somebody types a word would be work for nothing but the number below.
  read(form);
  draw(form);
});
