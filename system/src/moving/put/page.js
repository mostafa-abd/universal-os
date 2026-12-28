/* global uosAddBookmarks, uosAddHistory */
import arabic from './ar.js';
import { open, putCookies } from './rules.js';

const FILE = 'sign-ins.uosmove';
const MOST = 10_000;
const $ = (id) => document.getElementById(id);
const about = await fetch('about.json').then((answer) => answer.json());

const plain = (text) => text.replace(/\s+/g, ' ').trim();
const isArabic = about.language === 'ar';
const t = (text, values = {}) =>
  Object.entries(values).reduce(
    (all, [name, value]) => all.replace(`{${name}}`, value),
    isArabic ? (arabic[text] ?? text) : text,
  );
const number = (value) => value.toLocaleString(isArabic ? 'ar' : 'en');

document.documentElement.lang = isArabic ? 'ar' : 'en';
document.documentElement.dir = isArabic ? 'rtl' : 'ltr';
document.title = t('Bring Your Sign-Ins');
const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
while (walker.nextNode()) {
  const words = plain(walker.currentNode.data);
  if (words) walker.currentNode.data = t(words);
}
if (about.name) {
  $('profile').textContent = t('Profile: {name}', { name: `\u2068${about.name}\u2069` });
  $('profile').hidden = false;
}

// The eye shows what was typed.
const eye = document.querySelector('.eye');
eye.title = t('Show password');
eye.ariaLabel = eye.title;
eye.addEventListener('click', () => {
  const isShown = eye.getAttribute('aria-pressed') !== 'true';
  eye.setAttribute('aria-pressed', isShown);
  $('password').type = isShown ? 'text' : 'password';
  $('password').focus();
});

function say(text, isBad = false) {
  $('state').textContent = text;
  $('state').className = isBad ? 'bad' : '';
}

const line = (text) => {
  const item = document.createElement('li');
  item.textContent = text;
  $('lines').append(item);
};

/** Everything that was asked for. Says whether all of it is there. */
async function add(data) {
  let isWhole = true;
  if ($('signins').checked) {
    const { ended, short, sites } = await putCookies(chrome, data.cookies ?? [], Date.now() / 1000);
    const bad = sites.filter(({ wanted, kept }) => kept < wanted);
    isWhole = !bad.length;
    line(
      t('Websites with all their sign-ins: {count}', { count: number(sites.length - bad.length) }),
    );
    if (bad.length) {
      const names = bad.map(({ site }) => `\u2068${site}\u2069`).join(isArabic ? '، ' : ', ');
      line(t('Not complete, please sign in there again: {names}', { names }));
    }
    if (ended) line(t('Expired sign-ins that were left out: {count}', { count: number(ended) }));
    // Edge has other words for it.
    $('short').textContent =
      about.browser === 'edge'
        ? t(
            'Some websites end your sign-in when the browser is closed. To prevent this, open the settings of this browser, go to “When Edge starts” and choose “Open tabs from the previous session”.',
          )
        : t(
            'Some websites end your sign-in when the browser is closed. To prevent this, open the settings of this browser, select “On startup” and choose “Continue where you left off”.',
          );
    $('short').hidden = !short;
  }
  if ($('bookmarks').checked) {
    const roots = (data.bookmarks?.[0]?.children ?? []).map(({ children }) => children ?? []);
    const { added, there, refused } = await uosAddBookmarks(roots);
    line(t('Bookmarks added: {count}', { count: number(added) }));
    if (there) line(t('Bookmarks that were already present: {count}', { count: number(there) }));
    if (refused) line(t('Bookmarks that were not accepted: {count}', { count: number(refused) }));
    isWhole &&= !refused;
  }
  if ($('history').checked) {
    // The newest ones, and the newest of them last.
    const pages = (data.history ?? [])
      .filter(({ url }) => /^https?:/.test(url))
      .sort((a, b) => a.lastVisitTime - b.lastVisitTime);
    const count = number(await uosAddHistory(pages.slice(-MOST)));
    line(t('Pages added to the history: {count}', { count }));
    const older = Math.max(pages.length - MOST, 0);
    if (older) line(t('Older pages that were not added: {count}', { count: number(older) }));
  }
  return isWhole;
}

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('go').disabled = true;
  say(t('Your data is being added. This may take several minutes.'));
  try {
    const file = new Uint8Array(await (await fetch(FILE)).arrayBuffer());
    const data = await open(file, $('password').value);
    if (!data || data.version !== 1) {
      say(t('This password does not open the file.'), true);
      $('go').disabled = false;
      $('password').select();
      return;
    }
    $('password').value = '';
    const isWhole = await add(data);
    $('result').textContent = isWhole
      ? t('Everything is in place')
      : t('Some items could not be added');
    $('form').hidden = true;
    $('done').hidden = false;
    say('');
    $('remove').focus();
  } catch {
    // The reason could name a website, so it is not shown or logged.
    say(t('This did not work. Please try again.'), true);
    $('go').disabled = false;
  }
});

$('remove').addEventListener('click', () => chrome.management.uninstallSelf());
