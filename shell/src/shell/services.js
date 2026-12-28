/**
 * The services in the menu of an app: they do something with the text that is marked, in our own
 * apps and in others, or with the files that are chosen.
 */
import { registerActions, runAction } from '../core/actions.js';
import { isSecret } from '../core/dom.js';
import { numberText } from '../core/region.js';
import { call, system } from '../core/system.js';
import { canText } from '../apps/share.js';
import { countOf, searchFor, wordIn } from '../data/services.js';
import { usedMessengers } from '../data/sharing.js';
import { item, line, submenu } from './menu.js';
import { notify } from './notifications.js';
import { frontApp } from './real-windows.js';
import { prepareSpeech, speak } from './speech.js';
import { getActive } from './windows.js';

const number = (value, name) => `${numberText(value)} ${name}${value === 1 ? '' : 's'}`;

/** The marked text of our own page. What is in a field for passwords stays there. */
function markedHere() {
  const field = document.activeElement;
  if (field?.matches?.('input, textarea')) {
    if (isSecret(field)) return '';
    // Some kinds of fields, such as numbers, do not tell what is marked.
    if (field.selectionStart == null) return '';
    return field.value.slice(field.selectionStart, field.selectionEnd);
  }
  const selection = getSelection();
  const place = selection?.anchorNode?.parentElement;
  // A window behind keeps what is marked in it, and that is not what is meant.
  const window = place?.closest('.window')?.dataset.window ?? null;
  return place && window === getActive() ? String(selection) : '';
}

/** What was marked when the menu opened, or null for an app that only tells it when asked. */
let marked = '';

async function textNow() {
  const text = marked ?? (system ? await call('speech.chosen').catch(() => '') : '');
  if (text.trim()) return text;
  notify('settings', 'No text is selected', 'First select some text, then choose the service.');
  return null;
}

/** The window of an app has to be on the page before something in it is used. */
const openWith = (app, action, value) => {
  runAction('dock:open', app);
  setTimeout(() => runAction(action, value), 60);
};

const doing = {
  web: (text) => runAction('finds:web', searchFor(text)),
  word(text) {
    const word = wordIn(text);
    if (word) openWith('dictionary', 'dictionary:open', word);
    else notify('dictionary', 'This is more than one word', 'Select one word to look it up.');
  },
  translate: (text) => openWith('dictionary', 'dictionary:put', text),
  note: (text) => runAction('notes:new-with', text),
  sticky: (text) => runAction('stickies:new-with', text),
  mail: (text) => runAction('mail:write-text', text),
  sms: (text) => runAction('share:sms', text),
  async speak(text) {
    if (await prepareSpeech()) speak(text);
  },
  count(text) {
    const { words, letters, lines } = countOf(text);
    notify(
      'editor',
      number(words, 'word'),
      `${number(letters, 'character')}, ${number(lines, 'line')}`,
    );
  },
};

const textRows = (isSentence) =>
  [
    ['web', 'Search the Web', 'search'],
    ['word', 'Look Up in Dictionary', '', isSentence],
    ['translate', 'Translate'],
    ['note', 'Make New Note'],
    ['sticky', 'Make Sticky Note'],
    ['mail', 'New Mail with the Text', 'compose'],
    ...(canText() ? [['sms', 'New Text Message with It', 'phone']] : []),
    ...usedMessengers().map(({ id, name }) => [`to ${id}`, `Send with ${name}`, 'bubble']),
    ['speak', 'Speak'],
    ['count', 'Count Words'],
  ]
    .map(([name, label, icon = '', no]) =>
      item(label, 'services:do', name, { icon, disabled: Boolean(no) }),
    )
    .join('');

/** `rows` is what the app offers by itself for the things that are chosen in it. */
export function servicesMenu(rows = '') {
  // The arrow keys move into the menu, and what is marked stays as it was.
  if (!document.activeElement?.closest('#menu, #submenu'))
    marked = frontApp() ? null : markedHere();
  const isText = marked === null || Boolean(marked.trim());
  const text = isText ? textRows(marked !== null && !wordIn(marked)) : '';
  const all = [text, rows].filter(Boolean).join(line);
  return submenu(
    'Services',
    all || item('First select a text or choose a file', 'menu:none', '', { disabled: true }),
  );
}

export const initServices = () =>
  registerActions({
    'services:do': async (name) => {
      const messenger = name.startsWith('to ') && name.slice(3);
      const text = (messenger || doing[name]) && (await textNow());
      if (!text) return;
      if (messenger) runAction('share:text', JSON.stringify({ id: messenger, text }));
      else await doing[name](text);
    },
  });
