/* global chrome, document, NodeFilter */
import arabic from './ar.js';
import { browserName, collect, fileName } from './collect.js';
import { lock } from './lock.js';

const LEAST = 10;
const $ = (id) => document.getElementById(id);
const browser = browserName(navigator);
let language = navigator.language.startsWith('ar') ? 'ar' : 'en';

/** The words of a text without its line breaks, which is how the list of Arabic texts names it. */
const plain = (text) => text.replace(/\s+/g, ' ').trim();
const t = (text) => (language === 'ar' ? (arabic[text] ?? text) : text);

// Every text of the page with its English words.
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
const texts = [];
while (walker.nextNode())
  if (plain(walker.currentNode.data) && walker.currentNode.parentElement.id !== 'language')
    texts.push([walker.currentNode, plain(walker.currentNode.data)]);

let state = () => ['', false];
let counts = () => '';
function show() {
  document.documentElement.lang = language;
  document.documentElement.dir = language === 'ar' ? 'rtl' : 'ltr';
  for (const [node, text] of texts) node.data = t(text);
  document.title = t('Move to Universal OS');
  $('language').textContent = language === 'ar' ? 'English' : 'العربية';
  $('language').lang = language === 'ar' ? 'en' : 'ar';
  for (const eye of document.querySelectorAll('.eye')) {
    eye.title = t('Show password');
    eye.ariaLabel = eye.title;
  }
  const [text, bad] = state();
  $('state').textContent = text;
  $('state').className = bad ? 'bad' : '';
  $('counts').textContent = counts();
}
function say(text, bad = false) {
  state = () => [text && t(text), bad];
  show();
}

// The eye shows what was typed.
for (const eye of document.querySelectorAll('.eye'))
  eye.addEventListener('click', () => {
    const isShown = eye.getAttribute('aria-pressed') !== 'true';
    eye.setAttribute('aria-pressed', isShown);
    const field = eye.previousElementSibling;
    field.type = isShown ? 'text' : 'password';
    field.focus();
  });

function download(file, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([file], { type: 'application/octet-stream' }));
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

$('language').addEventListener('click', () => {
  language = language === 'ar' ? 'en' : 'ar';
  show();
});

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = $('password').value;
  if (password.length < LEAST) return say('The password must have at least 10 characters.', true);
  if (password !== $('again').value) return say('The two passwords do not match.', true);
  $('save').disabled = true;
  say('The file is being created. This takes a moment.');
  try {
    const profile = $('profile').value.trim();
    const name = fileName(browser, profile);
    const data = await collect(chrome, browser, profile);
    download(await lock(data, password), name);
    const sites = new Set(data.cookies.map(({ domain }) => domain.replace(/^\./, ''))).size;
    const number = (value) => value.toLocaleString(language);
    counts = () =>
      t('{file} is in your Downloads folder. Websites: {sites}. Pages in the history: {pages}.')
        .replace('{file}', `\u2068${name}\u2069`)
        .replace('{sites}', number(sites))
        .replace('{pages}', number(data.history.length));
    $('password').value = '';
    $('again').value = '';
    $('done').hidden = false;
    say('');
    $('done').scrollIntoView();
  } catch {
    // The reason could name a website, so it is not shown or logged.
    say('The file could not be created. Close other programs and try again.', true);
  }
  $('save').disabled = false;
});

$('remove').addEventListener('click', () => chrome.management.uninstallSelf());

show();
