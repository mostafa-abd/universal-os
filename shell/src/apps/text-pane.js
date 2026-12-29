/** Text & Clipboard: what was copied, signs, and short words that turn into longer ones. */
import { registerActions } from '../core/actions.js';
import { $, $$, esc, on } from '../core/dom.js';
import { beforeEnd, prefs, setPref } from '../core/prefs.js';
import { call, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { clearCopies, copies, onClipboard } from '../data/clipboard.js';
import { goodRules } from '../data/replacements.js';
import { spellLanguages, withoutSpelling } from '../data/spelling.js';
import { chosenLayouts, layoutName } from '../shell/input.js';
import { notify } from '../shell/notifications.js';
import { addOwnWord, newDictionary, spellingProblem } from '../shell/spelling.js';
import { renderWindow } from '../shell/windows.js';
import {
  button,
  group,
  heading,
  intro,
  problem,
  row,
  switchRow,
  toggle,
  value,
} from './settings-rows.js';

let count = null;
/** Why it is not known how many there are. */
let unread = '';
/** The rows that are being written, also those that are not complete. */
let rows = null;
/** Whether something was typed in them that is not kept yet. */
let isTyped = false;

const TONES = ['', '🏻', '🏼', '🏽', '🏾', '🏿'];

const historyRows = (keys) => {
  const things = count === 1 ? '1 item' : `${count} items`;
  const text = esc(unread) || (count ? things : 'Empty');
  return group(
    toggle(
      'clipboardHistory',
      'Keep copied items',
      'The last 25 texts, pictures and files, until you sign out. Pinned ones stay',
    ),
    ...(prefs.clipboardHistory
      ? [
          row('Open it', keys + button('insert:copies', '', 'Show')),
          row(
            'Currently kept',
            `<span class="value nowrap">${text}</span>${button('text:clear', '', 'Clear', !count && !unread)}`,
            'Pinned items stay. Passwords from password managers are never kept',
          ),
        ]
      : []),
  );
};

const signRows = (keys) =>
  group(
    row('Open it', keys + button('insert:emoji', '', 'Show')),
    row(
      'Skin color',
      `<div class="look-choice tone-choice">${TONES.map((tone, at) => `<button ${on('text:tone', at)} aria-pressed="${prefs.skinTone === at}" aria-label="Skin color ${at + 1}">✋${tone}</button>`).join('')}</div>`,
    ),
  );

function ruleRow({ from, to }, at) {
  const field = (key, value, hint, most) =>
    `<input class="setting-field" data-rule="${key}" value="${esc(value)}" placeholder="${hint}" maxlength="${most}" dir="auto" autocomplete="off" spellcheck="false" aria-label="${hint}">`;
  return `<div class="setting rule">${field('from', from, 'Short', 40)}${symbol('chevron', 2)}${field('to', to, 'Long', 500)}<button class="drop" ${on('text:drop', at)} aria-label="Remove">${symbol('minus', 2.4)}</button></div>`;
}

/** One switch for both, because one listener does both. */
const everywhere = () =>
  system
    ? [
        toggle(
          'replaceEverywhere',
          'Also in other apps',
          'Works in apps that share the written text with the system, so not in web pages or Terminal. Passwords are never read',
        ),
      ]
    : [];

const ruleRows = () => {
  rows ??= prefs.replacements.map((rule) => ({ ...rule }));
  const list = rows.length ? group(...rows.map(ruleRow)) : '';
  return (
    group(
      toggle(
        'replaceText',
        'Replace short words',
        'When you finish them with a space or a punctuation mark',
      ),
      ...(prefs.replaceText ? everywhere() : []),
    ) +
    (prefs.replaceText
      ? `${list}<div class="setting-end">${button('text:add', '', 'Add…')}</div>`
      : '')
  );
};

const CORRECTED = { ar: 'Arabic', en: 'English' };

const correctionRows = () => {
  const isOn = prefs.correctWords;
  const languages = Object.entries(CORRECTED).map(([id, name]) =>
    switchRow(name, prefs.correctLanguages.includes(id), on('text:language', id)),
  );
  return group(
    toggle(
      'correctWords',
      'Correct misspelled words',
      'When a word ends, and only if the mistake is clear. Backspace or ⌘Z immediately after it restores what you wrote, and the word is not corrected again',
    ),
    ...(isOn ? [...languages, ...everywhere()] : []),
  );
};

/* ---------- Spelling ---------- */

const names = new Intl.DisplayNames('en', { type: 'language' });
/** Language → whether its dictionary is there. Null until the computer has answered. */
let dictionaries = null;
/** The language whose dictionary comes now, and why the last one did not. */
let coming = '';
let failed = '';

function languageRow(id) {
  const name = names.of(id);
  if (!dictionaries || dictionaries[id]) return value(name, 'Checked');
  if (coming === id) return value(name, 'Downloading…');
  return row(
    name,
    button('text:dictionary', id, 'Get Dictionary', Boolean(coming)),
    'Not checked yet. The dictionary comes from Debian and has 1 to 3 MB',
  );
}

const spellingRows = () =>
  group(
    toggle(
      'spelling',
      'Check spelling',
      'A red line under misspelled words in Text Editor, Notes, umails and all other places where you write in our apps. Right-click a word for suggestions',
    ),
    ...(prefs.spelling
      ? [
          ...spellLanguages(chosenLayouts()).map(languageRow),
          ...withoutSpelling(chosenLayouts()).map((id) =>
            value(esc(layoutName(id)), 'No dictionary'),
          ),
        ]
      : []),
  ) +
  problem(failed || (prefs.spelling ? spellingProblem() : '')) +
  (prefs.spelling ? '<p class="setting-note">The languages are those of your keyboards.</p>' : '');

function ownRows() {
  const own = prefs.ownWords.map(
    (word, at) =>
      `<button class="own-word" ${on('text:forget', at)} title="Remove" aria-label="Remove ${esc(word)}"><span dir="auto">${esc(word)}</span>${symbol('close', 2.4)}</button>`,
  );
  const add =
    '<form class="word-form" data-form="own-word"><input class="setting-field" name="word" maxlength="40" dir="auto" autocomplete="off" spellcheck="false" placeholder="A word or a name" aria-label="A word or a name"><button class="text-button">Add</button></form>';
  return `${heading('Your own text')}${group(...(own.length ? [`<div class="setting own-words">${own.join('')}</div>`] : []), add)}<p class="setting-note">They are never marked and never changed. Many other apps also use them.</p>`;
}

async function loadDictionaries() {
  if (!system) return;
  dictionaries = await call('spell.state', spellLanguages(chosenLayouts())).catch(() => null);
  renderWindow('settings');
}

async function getDictionary(id) {
  coming = id;
  failed = '';
  renderWindow('settings');
  try {
    await call('spell.get', [id]);
    newDictionary();
  } catch ({ message }) {
    failed = message;
  }
  coming = '';
  loadDictionaries();
}

/** `keysOf` draws the keys of a shortcut, as the other panes do. */
export const textPane = (keysOf) =>
  intro('text', 'Copied items, emoji, and short forms for longer texts.') +
  heading('Clipboard history') +
  historyRows(keysOf('insert-copies')) +
  heading('Emoji &amp; symbols') +
  signRows(keysOf('insert-emoji')) +
  heading('Text replacements') +
  ruleRows() +
  heading('Spelling') +
  spellingRows() +
  heading('Correction') +
  correctionRows() +
  (prefs.spelling || prefs.correctWords ? ownRows() : '');

export async function openTextPane() {
  loadDictionaries();
  await showCount();
}

async function showCount() {
  const [next, reason] = await copies().then(
    ({ length }) => [length, ''],
    ({ message }) => [count, message],
  );
  if (next === count && reason === unread) return;
  [count, unread] = [next, reason];
  renderWindow('settings');
}

function keepRules() {
  isTyped = false;
  setPref('replacements', goodRules(rows));
}
/** The page can end while a row still has the cursor, and it says nothing of a change then. */
const keepTyped = () => isTyped && keepRules();

export function initTextPane() {
  registerActions({
    'text:clear': () =>
      clearCopies().catch(({ message }) =>
        notify('settings', 'The clipboard was not changed', message),
      ),
    'text:tone': (tone) => {
      setPref('skinTone', Number(tone));
      renderWindow('settings');
    },
    'text:add': () => {
      rows.push({ from: '', to: '' });
      renderWindow('settings');
      $$('[data-rule="from"]').at(-1)?.focus();
    },
    'text:language': (id) => {
      const now = prefs.correctLanguages;
      setPref(
        'correctLanguages',
        now.includes(id) ? now.filter((one) => one !== id) : [...now, id],
      );
      renderWindow('settings');
    },
    'text:dictionary': getDictionary,
    'text:forget': (at) => {
      setPref('ownWords', prefs.ownWords.toSpliced(Number(at), 1));
      renderWindow('settings');
    },
    'text:drop': (at) => {
      rows.splice(Number(at), 1);
      keepRules();
      renderWindow('settings');
    },
  });
  document.addEventListener('input', ({ target }) => {
    const { rule } = target.dataset ?? {};
    if (!rule) return;
    const at = $$('.setting.rule').indexOf(target.closest('.rule'));
    if (!rows?.[at]) return;
    rows[at][rule] = target.value;
    isTyped = true;
  });
  document.addEventListener('change', ({ target }) => {
    if (target.dataset?.rule) keepRules();
  });
  beforeEnd(keepTyped);
  addEventListener('pagehide', keepTyped);
  document.addEventListener('submit', (event) => {
    if (event.target.dataset.form !== 'own-word') return;
    event.preventDefault();
    const word = event.target.elements.word.value.trim();
    if (!word) return;
    // Mistakes of two words, such as "ان شاء", have one space.
    event.target.reset();
    addOwnWord(word.replace(/\s+/gu, ' '));
    renderWindow('settings');
  });
  onClipboard(() => count != null && $('.settings') && showCount());
}
