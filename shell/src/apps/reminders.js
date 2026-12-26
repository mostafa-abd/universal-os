/** Reminders: things to do, with a day, a time, repeats and lists. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { fromClock, toClock } from '../core/events.js';
import { t } from '../core/language.js';
import { prefs, setPref } from '../core/prefs.js';
import {
  byTime,
  inDays,
  isLate,
  listColors,
  newId,
  readWhen,
  repeats,
  plan,
  stepsFrom,
  tick,
  tickStep,
  whenText,
  withBack,
  withIds,
} from '../data/reminders.js';
import { symbol } from '../art/icons.js';
import { addContextMenu } from '../shell/context-menu.js';
import { item as menuItem, line, submenu } from '../shell/menu.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';
import { onShowReminder, saveReminders } from '../shell/reminder-service.js';
import { openWindow, renderWindow } from '../shell/windows.js';
import { ask } from './archive-dialogs.js';
import { navGroup, sidebarNav, toolGroup } from './ui.js';

const APP = 'reminders';
const today = () => inDays(0);
const smart = {
  today: {
    ...{ name: 'Today', color: '#0a7aff', icon: 'calendar' },
    has: (item) => !item.done && Boolean(item.date) && item.date <= today(),
  },
  scheduled: {
    ...{ name: 'Scheduled', color: '#ff3b30', icon: 'clock' },
    has: (item) => !item.done && Boolean(item.date),
  },
  all: { name: 'All', color: '#5b626a', icon: 'inbox', has: (item) => !item.done },
  flagged: {
    ...{ name: 'Flagged', color: '#ff9500', icon: 'flag' },
    has: (item) => !item.done && Boolean(item.flag),
  },
};
const done = { name: 'Completed', color: '#74808c', has: (item) => item.done };
/** The list for everything that has no other. */
const FIRST = { id: 0, name: 'Reminders', color: '#0a7aff' };

const state = { selected: 'all', query: '', plain: false };

const lists = () => [FIRST, ...prefs.reminderLists];
const listOf = (item) => lists().find(({ id }) => id === (item.list ?? 0)) ?? FIRST;
const current = () => {
  if (state.selected === 'done') return done;
  if (smart[state.selected]) return smart[state.selected];
  const list = lists().find(({ id }) => `list:${id}` === state.selected) ?? FIRST;
  return { ...list, isOwn: true, has: (item) => !item.done && listOf(item).id === list.id };
};
const all = () => prefs.reminders;
const find = (id) => all().find((item) => item.id === Number(id));
const change = (id, how) =>
  saveReminders(all().map((item) => (item.id === Number(id) ? { ...item, ...how } : item)));

/* ---------- Markup ---------- */

const stepRows = ({ id, steps }) =>
  steps?.length
    ? `<ul class="reminder-steps">${steps.map(({ text, done: isDone }, at) => `<li><label><input type="checkbox" data-step="${id} ${at}" ${isDone ? 'checked' : ''}><span dir="auto">${esc(text)}</span></label></li>`).join('')}</ul>`
    : '';

function row(item, showsList) {
  const facts = [
    item.date && `<span class="${isLate(item) ? 'late' : ''}">${esc(whenText(item))}</span>`,
    showsList && item.list ? `<span dir="auto">${esc(listOf(item).name)}</span>` : '',
    item.note && `<span dir="auto">${esc(item.note.split('\n')[0])}</span>`,
  ].filter(Boolean);
  return `<div class="reminder" data-key="${item.id}" data-id="${item.id}" style="--color:${listOf(item).color}"><input type="checkbox" data-reminder="${item.id}" aria-label="Complete ${esc(item.text)}" ${item.done ? 'checked' : ''}><button class="about" ${on('reminders:edit', item.id)}><span dir="auto">${esc(item.text)}</span>${facts.length ? `<small>${facts.join('<i> · </i>')}</small>` : ''}</button>${item.flag ? `<em title="Flagged">${symbol('flag', 2)}</em>` : ''}${stepRows(item)}</div>`;
}

function sidebar() {
  const own = lists().map(({ id, name, color }) => ({
    ...{ action: 'reminders:list', value: `list:${id}`, name, isOwn: id !== FIRST.id },
    icon: `<i class="list-dot" style="--color:${color}">${symbol('list', 2.2)}</i>`,
    count: all().filter((item) => !item.done && listOf(item).id === id).length,
    selected: state.selected === `list:${id}`,
  }));
  return sidebarNav(
    `<div class="smart-lists">${Object.entries(smart)
      .map(
        ([id, l]) =>
          `<button ${on('reminders:list', id)} style="--color:${l.color}" ${id === state.selected ? 'aria-current="page"' : ''}>${symbol(l.icon, 2)}<strong>${all().filter(l.has).length}</strong><span>${l.name}</span></button>`,
      )
      .join('')}</div>${navGroup('My Lists', [
      ...own,
      { action: 'reminders:list-new', name: 'New List…', icon: symbol('plus') },
    ])}${navGroup('', [
      {
        ...{ action: 'reminders:list', value: 'done', name: 'Completed', icon: symbol('check') },
        count: all().filter(done.has).length,
        selected: state.selected === 'done',
      },
    ])}`,
  );
}

/** What was understood of the text in the field, as long as nobody said that it is only text. */
const understood = (text) => (state.plain ? null : readWhen(text));
const hintFor = (text) => {
  const when = understood(text);
  return when
    ? `${symbol('clock', 2)}<span>${esc(whenText(when))}</span><button type="button" ${on('reminders:plain')} aria-label="Keep it as text" title="Keep it as text">${symbol('close', 2.4)}</button>`
    : '';
};

function render() {
  const list = current();
  const wanted = state.query.trim().toLowerCase();
  const found = wanted
    ? all().filter((item) =>
        `${item.text}\n${item.note ?? ''}\n${(item.steps ?? []).map((step) => step.text).join('\n')}`
          .toLowerCase()
          .includes(wanted),
      )
    : all().filter(list.has);
  const rows =
    list === done && !wanted
      ? [...found].sort((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0))
      : byTime(found);
  const typed = $('#reminder-input')?.value ?? '';
  return {
    className: 'reminders',
    page: wanted ? 'search' : state.selected,
    heading: '',
    tools: `<label class="search-field">${symbol('search', 2)}<input type="search" id="reminder-search" value="${esc(state.query)}" placeholder="Search" aria-label="Search" autocomplete="off" spellcheck="false" maxlength="80"></label>${
      state.selected === 'done' && !wanted
        ? `<button class="text-button" ${on('reminders:clear')} ${rows.length ? '' : 'disabled'}>Clear</button>`
        : toolGroup([{ action: 'reminders:new', label: 'New reminder', icon: 'plus' }])
    }`,
    sidebar: sidebar(),
    body: `<div class="reminder-title" style="--color:${list.color}"><h2 dir="auto" ${list.isOwn && !wanted ? '' : 'data-ours'}>${wanted ? 'Search' : esc(list.name)}</h2><strong>${rows.length}</strong></div><div class="reminder-list">${rows
      .map((item) => row(item, !list.isOwn))
      .join('')}${
      wanted && !rows.length ? '<p class="empty" data-key="none">Nothing found</p>' : ''
    }</div>${
      wanted || list === done
        ? ''
        : `<form class="reminder new" data-form="reminder" style="--color:${list.color}"><i></i><input id="reminder-input" value="${esc(typed)}" placeholder="New reminder, such as “Call Mom tomorrow at 5”" aria-label="New reminder" dir="auto" autocomplete="off" maxlength="500"><span class="reminder-when">${hintFor(typed)}</span></form>`
    }`,
  };
}

/* ---------- The dialog for one reminder ---------- */

const options = (choices, chosen) =>
  choices
    .map(
      ([id, name]) =>
        `<option value="${id}" ${String(id) === String(chosen) ? 'selected' : ''}>${esc(name)}</option>`,
    )
    .join('');
const select = (name, choices, chosen) =>
  `<span class="select"><select name="${name}">${options(choices, chosen)}</select>${symbol('select', 2.2)}</span>`;

function openEdit(id) {
  const item = find(id);
  if (!item) return;
  openLayer(
    `<form class="dialog event-dialog reminder-dialog glass thick" data-form="reminder-edit" data-id="${item.id}" role="dialog" aria-label="Reminder"><input name="text" value="${esc(item.text)}" placeholder="Title" aria-label="Title" dir="auto" maxlength="500" autocomplete="off" required><textarea name="note" placeholder="Notes" aria-label="Notes" dir="auto" rows="3" maxlength="5000">${esc(item.note ?? '')}</textarea><textarea name="steps" placeholder="Steps, one on each line" aria-label="Steps, one on each line" dir="auto" rows="3" maxlength="9000">${esc((item.steps ?? []).map((step) => step.text).join('\n'))}</textarea><label>Date<input type="date" name="date" value="${item.date ?? ''}"></label><label>Time<input type="time" name="time" value="${item.time == null ? '' : toClock(item.time)}"></label><label>Repeat${select('repeat', Object.entries(repeats), item.repeat ?? 'never')}</label><label>List${select(
      'list',
      lists().map((list) => [list.id, list.name]),
      listOf(item).id,
    )}</label><label class="flag">Flag<input type="checkbox" name="flag" ${item.flag ? 'checked' : ''}></label><div><button type="button" ${on('reminders:delete', item.id)}>Delete</button><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Save</button></div></form>`,
    { dim: true, many: true },
  );
}

export const editForm = {
  submit(form) {
    const { text, note, steps, date, time, repeat, list, flag } = form.elements;
    const isTimed = Boolean(time.value);
    const when = date.value || (isTimed || repeat.value !== 'never' ? today() : null);
    const item = find(form.dataset.id);
    const wish = {
      date: when,
      time: isTimed ? fromClock(time.value) : null,
      repeat: repeat.value,
    };
    change(form.dataset.id, {
      text: text.value.trim() || t('Reminder'),
      note: note.value.trim(),
      steps: stepsFrom(steps.value, item?.steps),
      list: Number(list.value),
      flag: flag.checked,
      ...plan(item ?? {}, wish),
    });
    closeLayer();
    draw();
  },
};

/* ---------- Lists ---------- */

function askList(id) {
  const list = prefs.reminderLists.find((one) => one.id === Number(id));
  const color = list?.color ?? listColors[prefs.reminderLists.length % listColors.length];
  openLayer(
    `<form class="dialog event-dialog list-dialog glass thick" data-form="reminder-list" data-id="${list?.id ?? ''}" role="dialog" aria-label="List"><h2>${list ? 'Change the List' : 'New List'}</h2><input name="name" value="${esc(list?.name ?? '')}" placeholder="Name" aria-label="Name" dir="auto" maxlength="80" autocomplete="off" required><div class="list-colors" role="radiogroup" aria-label="Color">${listColors.map((one) => `<input type="radio" name="color" value="${one}" style="--color:${one}" aria-label="${one}" ${one === color ? 'checked' : ''}>`).join('')}</div><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">${list ? 'Save' : 'Create'}</button></div></form>`,
    { dim: true, many: true },
  );
  $('.list-dialog [name=name]').focus();
}

export const listForm = {
  submit(form) {
    const name = form.elements.name.value.trim();
    const color = form.elements.color.value;
    if (!name) return;
    const id = Number(form.dataset.id) || newId(prefs.reminderLists);
    const isNew = !form.dataset.id;
    closeLayer();
    if (isNew) state.selected = `list:${id}`;
    setPref(
      'reminderLists',
      isNew
        ? [...prefs.reminderLists, { id, name, color }]
        : prefs.reminderLists.map((list) => (list.id === id ? { id, name, color } : list)),
    );
  },
};

async function deleteList(id) {
  const list = prefs.reminderLists.find((one) => one.id === Number(id));
  if (!list) return;
  const inside = all().filter((item) => item.list === list.id);
  const answer =
    !inside.length ||
    (await ask(
      `Delete the list “${list.name}”?`,
      `Its ${inside.length === 1 ? 'reminder is' : `${inside.length} reminders are`} deleted with it.`,
      [
        ['', 'Cancel'],
        ['go', 'Delete'],
      ],
      '',
      APP,
    ));
  if (!answer) return;
  state.selected = 'all';
  if (inside.length) saveReminders(all().filter((item) => item.list !== list.id));
  setPref(
    'reminderLists',
    prefs.reminderLists.filter((one) => one !== list),
  );
}

/* ---------- What the user does ---------- */

const draw = () => renderWindow(APP);

/** Takes reminders away, and offers to bring them back. */
function remove(gone, title) {
  const at = gone.map((item) => item.id);
  saveReminders(all().filter((item) => !at.includes(item.id)));
  notify(APP, title, 'This can be undone.', {
    actions: [['undo', 'Undo']],
    act(how) {
      if (how === 'undo') saveReminders(withBack(all(), gone));
    },
  });
}

function menuFor(id) {
  const item = find(id);
  if (!item) return '';
  const to = (name, days) =>
    menuItem(name, 'reminders:day', JSON.stringify([item.id, days]), {
      checked: days != null && item.date === inDays(days),
    });
  return (
    menuItem('Details…', 'reminders:edit', item.id, { icon: 'info' }) +
    menuItem(item.flag ? 'Remove Flag' : 'Flag', 'reminders:flag', item.id, { icon: 'flag' }) +
    submenu(
      'Remind Me',
      to('Today', 0) + to('Tomorrow', 1) + to('In a Week', 7) + line + to('No Date', null),
    ) +
    submenu(
      'Move to List',
      lists()
        .map((list) =>
          menuItem(esc(list.name), 'reminders:move', JSON.stringify([item.id, list.id]), {
            checked: listOf(item).id === list.id,
            isOwn: list.id !== FIRST.id,
          }),
        )
        .join(''),
    ) +
    line +
    menuItem('Delete', 'reminders:delete', item.id, { icon: 'trash' })
  );
}

const views = () => [...Object.entries(smart), ['done', done]];
const menus = () => ({
  File:
    menuItem('New Reminder', 'reminders:new', '', { keys: '⌘N', icon: 'plus' }) +
    menuItem('New List…', 'reminders:list-new', '', { keys: '⇧⌘N' }) +
    line +
    menuItem('Delete Completed', 'reminders:clear', '', { disabled: !all().some(done.has) }),
  View: views()
    .map(([id, { name }], i) =>
      menuItem(name, 'reminders:list', id, { keys: `⌘${i + 1}`, checked: id === state.selected }),
    )
    .join(''),
});

export const reminders = {
  render,
  menus,
  init() {
    registerActions({
      'reminders:new'() {
        openWindow(APP);
        if (state.selected === 'done' || state.query) {
          Object.assign(state, { selected: 'all', query: '' });
          draw();
        }
        $('#reminder-input').focus();
      },
      'reminders:list'(id) {
        Object.assign(state, { selected: id, query: '' });
        draw();
      },
      'reminders:edit': openEdit,
      'reminders:flag': (id) => change(id, { flag: !find(id).flag }),
      'reminders:day'(value) {
        const [id, days] = JSON.parse(value);
        const day =
          days == null ? { date: null, time: null, repeat: 'never' } : { date: inDays(days) };
        change(id, { ...day, start: null, told: null, later: null });
      },
      'reminders:move'(value) {
        const [id, list] = JSON.parse(value);
        change(id, { list });
      },
      'reminders:delete'(id) {
        closeLayer();
        const item = find(id);
        if (item) remove([item], `“${item.text}” was deleted`);
      },
      'reminders:clear'() {
        const gone = all().filter(done.has);
        if (gone.length) remove(gone, 'The completed reminders were deleted');
      },
      'reminders:plain'() {
        state.plain = true;
        $('.reminder-when').innerHTML = '';
        $('#reminder-input').focus();
      },
      'reminders:list-new': () => {
        openWindow(APP);
        askList();
      },
      'reminders:list-edit': askList,
      'reminders:list-delete': deleteList,
    });
    onShowReminder((id) => {
      Object.assign(state, { selected: 'all', query: '' });
      openWindow(APP);
      draw();
      openEdit(id);
    });
    addContextMenu('.reminders .reminder[data-id]', ({ dataset }) => menuFor(dataset.id));
    addContextMenu('.reminders .sidebar [data-value^="list:"]', ({ dataset }) => {
      const id = dataset.value.slice(5);
      if (id === '0') return null;
      return (
        menuItem('Name and Color…', 'reminders:list-edit', id) +
        line +
        menuItem('Delete List', 'reminders:list-delete', id, { icon: 'trash' })
      );
    });
    document.addEventListener('change', ({ target }) => {
      const { reminder, step } = target.dataset;
      if (step != null) {
        const [id, at] = step.split(' ').map(Number);
        saveReminders(tickStep(all(), id, at, target.checked));
      }
      if (reminder == null) return;
      const isDone = target.checked;
      // Leave the tick visible for a moment before the row moves to another list.
      setTimeout(() => saveReminders(tick(all(), Number(reminder), isDone)), 350);
    });
    document.addEventListener('input', ({ target }) => {
      if (target.id === 'reminder-search') {
        state.query = target.value;
        draw();
      }
      if (target.id !== 'reminder-input') return;
      if (!target.value) state.plain = false;
      $('.reminder-when').innerHTML = hintFor(target.value);
    });
  },
  submit(form) {
    const input = $('#reminder-input', form);
    const typed = input.value.trim();
    if (!typed) return;
    const when = understood(typed);
    const list = current();
    const isToday = state.selected === 'today' && !when;
    const old = withIds(all());
    input.value = '';
    state.plain = false;
    saveReminders([
      ...old,
      {
        ...{ id: newId(old), text: typed, done: false },
        ...(when ?? {}),
        ...(isToday && { date: today() }),
        ...(state.selected === 'flagged' && { flag: true }),
        ...(list.isOwn && list.id && { list: list.id }),
      },
    ]);
    $('#reminder-input').focus();
  },
};
