/** The settings of Mail, in its own window: signatures, automatic answers, filters and templates. */
import { registerActions } from '../core/actions.js';
import { dayKey } from '../core/events.js';
import { $, esc, on } from '../core/dom.js';
import { prefs, setPref } from '../core/prefs.js';
import { ruleFields, ruleWays } from '../data/mail-rules.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { applyToShown, startHere } from './mail-helper.js';
import { button, group, heading, menuRow, row, switchRow, toggle } from './settings-rows.js';

let desk = {};
/** The account whose signature and answer are shown. */
let chosen = null;
const account = () => {
  const ids = desk.accounts().map(({ id }) => id);
  return ids.includes(chosen) ? chosen : ids[0];
};

/* ---------- The page ---------- */

const area = (name, label, text, more = '') =>
  `<textarea data-mail-set="${name}" class="mail-area" dir="auto" aria-label="${label}" placeholder="${label}" maxlength="20000" ${more}>\n${esc(text)}</textarea>`;

function accountPart() {
  const list = desk.accounts();
  const id = account();
  const away = prefs.mailAway[id] ?? {};
  const menu =
    list.length > 1
      ? menuRow(
          'data-mail-set="account"',
          'Account',
          list.map((one) => [esc(one.id), esc(one.address)]),
          id,
        )
      : '';
  const day = (time) => (time ? dayKey(new Date(time)) : '');
  const date = (name, label, time) =>
    row(
      label,
      `<input type="date" class="setting-field" data-mail-set="${name}" value="${day(time)}" max="9999-12-31" aria-label="${label}">`,
    );
  const answer = away.on
    ? date('since', 'First Day', away.since) +
      date('until', 'Last Day', away.until && away.until - 1) +
      row(
        'Subject',
        `<input class="setting-field" data-mail-set="subject" dir="auto" value="${esc(away.subject ?? '')}" maxlength="200" placeholder="Automatic reply" aria-label="Subject">`,
      ) +
      area('text', 'Text of the reply', away.text ?? '')
    : '';
  return (
    (menu ? group(menu) : '') +
    heading('Signature') +
    group(area('signature', 'Stands below each new message', prefs.mailSignatures[id] ?? '')) +
    heading('Automatic Reply') +
    group(
      switchRow(
        'Reply by itself while I am away',
        Boolean(away.on),
        on('mail:away', id),
        'Each person gets it once in four days, while this computer is on. Mailing lists never get it.',
      ) + answer,
    )
  );
}

const quoted = (value) => `<q translate="no" dir="auto">${esc(value)}</q>`;
const saysParts = ({ parts, any }) =>
  parts
    .map(({ field, way, value }) => `${ruleFields[field]} ${ruleWays[way]} ${quoted(value)}`)
    .join(any ? ' <i>or</i> ' : ' <i>and</i> ');

function saysDone({ then: { move, read, flag, label } }) {
  const places = { archive: 'Archive', trash: 'Move to Trash', junk: 'Move to Junk' };
  return [
    move && (move.to ? places[move.to] : `Move to ${quoted(move.title)}`),
    label && 'Add a label',
    read && 'Mark as Read',
    flag && 'Flag',
  ]
    .filter(Boolean)
    .join(', ');
}

function rulesPart() {
  const isBlock = ({ id }) => id.startsWith('block:');
  const rules = prefs.mailRules.filter((rule) => !isBlock(rule));
  const blocked = prefs.mailRules.filter(isBlock);
  const rows = rules.map((rule) =>
    row(
      saysParts(rule),
      `<span class="buttons">${button('mail:rule-edit', rule.id, 'Edit…')}${button('mail:rule-remove', rule.id, 'Remove')}</span>`,
      saysDone(rule),
    ),
  );
  return (
    heading('Filters') +
    group(
      ...rows,
      row(
        'New Filter',
        button('mail:rule-new', '', 'Add…'),
        'Filters work on new messages while this computer is on, and for what came before that as soon as it is on.',
      ),
      rules.length
        ? row(
            'Use the filters for the messages in the list',
            button('mail:rules-now', '', 'Use Now'),
          )
        : '',
    ) +
    heading('Blocked Senders') +
    group(
      ...blocked.map(({ id, parts: [{ value }] }) =>
        row(
          `<span translate="no" dir="ltr">${esc(value)}</span>`,
          button('mail:rule-remove', id, 'Unblock'),
        ),
      ),
      blocked.length ? '' : row('Nobody is blocked', ''),
    )
  );
}

const templatesPart = () =>
  heading('Templates') +
  group(
    ...prefs.mailTemplates.map(({ id, name, text }) =>
      row(
        `<span translate="no" dir="auto">${esc(name)}</span>`,
        `<span class="buttons">${button('mail:template-edit', id, 'Edit…')}${button('mail:template-remove', id, 'Remove')}</span>`,
        `<span translate="no" dir="auto">${esc(text.slice(0, 80))}</span>`,
      ),
    ),
    row(
      'New Template',
      button('mail:template-new', '', 'Add…'),
      'A text that you write often. Insert it from the toolbar while you write.',
    ),
  );

/** What the window shows in the place of a letter. */
export const settingsPage = () => ({
  heading: '<div class="title"><b>umails Settings</b></div>',
  tools: '',
  body: `<div class="mail-settings">${group(
    toggle(
      'mailThreads',
      'Show conversations',
      'Messages that answer each other stand in one row.',
    ),
    toggle('mailFormatted', 'Show messages as their sender designed them'),
    menuRow(
      'data-mail-set="undo"',
      'Time to take back a sent message',
      [
        [0, 'None'],
        [5, '5 seconds'],
        [10, '10 seconds'],
        [20, '20 seconds'],
        [30, '30 seconds'],
      ],
      prefs.mailUndo,
    ),
    row('Accounts', button('window:open', 'settings:accounts', 'Open…')),
  )}${accountPart()}${rulesPart()}${templatesPart()}</div>`,
});

/* ---------- Changing ---------- */

const setAway = (id, more) =>
  setPref('mailAway', { ...prefs.mailAway, [id]: { ...prefs.mailAway[id], ...more } });
/** The beginning of a day, or of the one after it. */
const dayStart = (value, more = 0) => {
  if (!value) return null;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day + more).getTime();
};

function change(name, value) {
  const id = account();
  const ways = {
    account: () => (chosen = value),
    undo: () => setPref('mailUndo', Number(value)),
    signature: () => setPref('mailSignatures', { ...prefs.mailSignatures, [id]: value }),
    subject: () => setAway(id, { subject: value }),
    text: () => setAway(id, { text: value }),
    since: () => setAway(id, { since: dayStart(value) }),
    until: () => setAway(id, { until: dayStart(value, 1) }),
  };
  ways[name]?.();
}

/* ---------- Filters ---------- */

const options = (list, now) =>
  Object.entries(list)
    .map(([id, name]) => `<option value="${id}" ${id === now ? 'selected' : ''}>${name}</option>`)
    .join('');

const partRow = ({ field = 'from', way = 'has', value = '' } = {}) =>
  `<p class="rule-part"><select name="field" aria-label="Where">${options(ruleFields, field)}</select><select name="way" aria-label="How">${options(ruleWays, way)}</select><input name="value" dir="auto" value="${esc(value)}" maxlength="200" autocomplete="off" spellcheck="false" aria-label="Text"></p>`;

/** The mailboxes of one's own, of all accounts or of one. */
function ownBoxes(only) {
  const list = desk.accounts().filter(({ id }) => !only || id === only);
  return list.flatMap(({ id }) =>
    desk
      .boxesOf(id)
      .filter(({ role }) => !role)
      .map(({ name, title, labels }) => ({ account: id, name, title, labels })),
  );
}

function askRule(rule = { parts: [{}], then: {} }) {
  const parts = [...rule.parts, {}, {}].slice(0, Math.max(3, rule.parts.length));
  const { move, read, flag, label } = rule.then;
  const list = desk.accounts();
  const now = move?.to ?? (move?.into ? JSON.stringify([rule.account, move.into]) : '');
  const places = [
    ['', 'Leave it in the inbox'],
    ['archive', 'Archive'],
    ['trash', 'Move to Trash'],
    ['junk', 'Move to Junk'],
  ];
  const own = ownBoxes();
  const ownOption = ({ account: id, name, title }, chosenOne) => {
    const value = JSON.stringify([id, name]);
    const text = list.length > 1 ? `${title} (${id})` : title;
    return `<option translate="no" value="${esc(value)}" ${value === chosenOne ? 'selected' : ''}>${esc(text)}</option>`;
  };
  const labels = own.filter((one) => one.labels);
  const labelNow = label ? JSON.stringify([rule.account, label]) : '';
  openLayer(
    `<form class="dialog mail-dialog mail-rule glass thick" data-form="mail-rule" data-id="${esc(rule.id ?? '')}" role="dialog" aria-label="Filter"><h2>Filter</h2><label>Applies when<select name="any" aria-label="Applies when"><option value="">all of these are true</option><option value="any" ${rule.any ? 'selected' : ''}>one of these is true</option></select></label>${parts.map(partRow).join('')}${list.length > 1 ? `<label>Account<select name="account"><option value="">All accounts</option>${list.map(({ id }) => `<option value="${esc(id)}" ${id === rule.account ? 'selected' : ''}>${esc(id)}</option>`).join('')}</select></label>` : ''}<h3>What happens with the message</h3><label>Place<select name="move">${places.map(([id, name]) => `<option value="${id}" ${id === now ? 'selected' : ''}>${name}</option>`).join('')}${own.map((one) => ownOption(one, now)).join('')}</select></label>${labels.length ? `<label>Label<select name="label"><option value="">None</option>${labels.map((one) => ownOption(one, labelNow)).join('')}</select></label>` : ''}<label class="tick"><input type="checkbox" name="read" ${read ? 'checked' : ''}>Mark as Read</label><label class="tick"><input type="checkbox" name="flag" ${flag ? 'checked' : ''}>Flag</label><p class="problem" role="alert"></p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Save</button></div></form>`,
    { dim: true },
  );
  $('.mail-rule [name="value"]')?.focus();
}

/** What stands in the form, or the text of what is missing. */
function ruleFrom(form) {
  const get = (name) => form.elements[name]?.value ?? '';
  const parts = [...form.querySelectorAll('.rule-part')]
    .map((line) => ({
      field: line.querySelector('[name="field"]').value,
      way: line.querySelector('[name="way"]').value,
      value: line.querySelector('[name="value"]').value.trim(),
    }))
    .filter(({ value }) => value);
  if (!parts.length) return 'Enter a text that the filter looks for.';
  const then = {};
  let only = get('account');
  const place = get('move');
  const label = get('label');
  if (place.startsWith('[')) {
    const [id, into] = JSON.parse(place);
    then.move = { into, title: ownBoxes(id).find(({ name }) => name === into)?.title ?? into };
    if (only && only !== id) return 'This mailbox belongs to another account.';
    only = id;
  } else if (place) then.move = { to: place };
  if (label) {
    const [id, name] = JSON.parse(label);
    if (only && only !== id) return 'This label belongs to another account.';
    then.label = name;
    only = id;
  }
  if (form.elements.read.checked) then.read = true;
  if (form.elements.flag.checked) then.flag = true;
  if (!Object.keys(then).length) return 'Choose what happens with the message.';
  return { parts, then, any: get('any') === 'any', ...(only && { account: only }) };
}

async function saveRule(form) {
  const rule = ruleFrom(form);
  if (typeof rule === 'string') return (form.querySelector('.problem').textContent = rule);
  const id = form.dataset.id || String(Date.now());
  // The place in the row stays, because the first filter that moves a message wins.
  const isKnown = prefs.mailRules.some((one) => one.id === id);
  const list = isKnown
    ? prefs.mailRules.map((one) => (one.id === id ? { ...rule, id } : one))
    : [...prefs.mailRules, { ...rule, id }];
  closeLayer();
  await begin();
  setPref('mailRules', list);
  desk.draw();
}

/** What came before the first filter stays as it is. */
const begin = () =>
  Promise.allSettled(desk.accounts().map(({ id }) => startHere(id))).then(() => {});

/* ---------- Templates ---------- */

export function askTemplate({ id = '', name = '', subject = '', text = '' } = {}) {
  openLayer(
    `<form class="dialog mail-dialog glass thick" data-form="mail-template" data-id="${esc(id)}" role="dialog" aria-label="Template"><h2>Template</h2><label>Name<input name="name" dir="auto" value="${esc(name)}" maxlength="80" autocomplete="off" required></label><label>Subject<input name="subject" dir="auto" value="${esc(subject)}" maxlength="500" autocomplete="off"></label><textarea name="text" class="mail-area" dir="auto" aria-label="Text" maxlength="100000">\n${esc(text)}</textarea><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Save</button></div></form>`,
    { dim: true },
  );
  $('[data-form="mail-template"] [name="name"]')?.focus();
}

function saveTemplate(form) {
  const { name, subject, text } = form.elements;
  if (!name.value.trim()) return;
  const id = form.dataset.id || String(Date.now());
  const one = { id, name: name.value.trim(), subject: subject.value.trim(), text: text.value };
  const others = prefs.mailTemplates.filter((own) => own.id !== id);
  setPref(
    'mailTemplates',
    [...others, one].sort((a, b) => a.name.localeCompare(b.name)),
  );
  closeLayer();
  desk.draw();
}

export function initMailSettings(lent) {
  desk = lent;
  const without = (key) => (id) => {
    setPref(
      key,
      prefs[key].filter((one) => one.id !== id),
    );
    desk.draw();
  };
  registerActions({
    'mail:settings': () => {
      desk.state.settings = true;
      desk.draw();
    },
    'mail:away': async (id) => {
      const isOn = !prefs.mailAway[id]?.on;
      if (isOn) await startHere(id).catch(() => {});
      setAway(id, { on: isOn, ...(isOn && { begun: Date.now(), told: {} }) });
      desk.draw();
    },
    'mail:rule-new': () => askRule(),
    'mail:rule-from': (value) => {
      const { address } = desk.rowOf(desk.uidOf(value))?.from ?? {};
      if (address) askRule({ parts: [{ field: 'from', way: 'has', value: address }], then: {} });
    },
    'mail:rule-edit': (id) => askRule(prefs.mailRules.find((one) => one.id === id)),
    'mail:rule-remove': without('mailRules'),
    'mail:rules-now': async () => {
      const count = await applyToShown().catch(({ message }) =>
        notify('mail', 'The filters did not finish', message),
      );
      if (count === undefined) return;
      notify('mail', 'The filters are done', `Messages that they were about: ${count}`);
      desk.refresh();
    },
    'mail:template-new': () => askTemplate(),
    'mail:template-edit': (id) => askTemplate(prefs.mailTemplates.find((one) => one.id === id)),
    'mail:template-remove': without('mailTemplates'),
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'mail-rule') saveRule(target);
    if (target.dataset.form === 'mail-template') saveTemplate(target);
  });
  document.addEventListener('change', ({ target }) => {
    if (!target.dataset?.mailSet) return;
    change(target.dataset.mailSet, target.value);
    desk.draw();
  });
}
