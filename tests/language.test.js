import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import {
  holdUntil,
  initLanguage,
  makeDictionary,
  onceTranslated,
  steady,
} from '../shell/src/core/language.js';
import {
  negative,
  partsOf,
  turnedBox,
  turnedMove,
  turnedOrigin,
} from '../shell/src/core/mirror.js';
import { prefs } from '../shell/src/core/prefs.js';
import { languages } from '../shell/src/data/languages.js';

const folder = new URL('../shell/languages/', import.meta.url);

test('a text is found whole, with holes, and in parts', () => {
  const look = makeDictionary('ar', {
    Open: 'فتح',
    Files: 'الملفات',
    'Quit {t}': 'إنهاء {}',
    'Move {} to {}': 'نقل إلى {2}: {1}',
    '{} left': 'بقي {}',
    'Quit {} now': 'إنهاء {} الآن',
    '{} GB': '{} غ.ب',
    'Needs {} of space': 'يحتاج إلى {}',
    'Done. {}': 'تم. {}',
    'Start it again.': 'أعد تشغيله.',
  });
  assert.equal(look('Open'), 'فتح');
  assert.equal(look('Opened'), null);
  assert.equal(look('Open…'), 'فتح…');
  assert.equal(look('Opened…'), null);
  assert.equal(look('Open.'), 'فتح.', 'a reason that is shown as a sentence');
  assert.equal(look('Quit Files. Start it again.'), 'إنهاء الملفات. أعد تشغيله.');
  assert.equal(look('Start it again. Nobody knows this.'), null, 'no half sentences');
  assert.equal(look('Opened.'), null);
  assert.equal(look('Quit Files'), 'إنهاء الملفات');
  assert.equal(look('Quit Krita'), 'إنهاء Krita');
  assert.equal(look('Quit Files now'), 'إنهاء Files الآن');
  assert.equal(look('Move a.txt to b'), 'نقل إلى b: a.txt');
  assert.equal(look('3 min left'), 'بقي 3 min');
  assert.equal(look('Open · 12 KB'), 'فتح · 12 KB');
  assert.equal(look('12 KB · 13 KB'), null);
  assert.equal(look('Files › Open › Mona'), 'الملفات › فتح › Mona');
  assert.equal(look('Mona › Open'), null);
  assert.equal(look('Needs 1.5 GB of space'), 'يحتاج إلى 1.5 غ.ب');
  assert.equal(look('Done. Start it again.'), 'تم. أعد تشغيله.');
  assert.equal(look('Done. Files'), 'تم. Files');
  assert.equal(look('مرحبا'), null);
});

test('a sentence in front of a button is found without the button', () => {
  const look = makeDictionary('ar', { 'It is off. {}': 'إنه متوقف. {}', 'Open {}': 'فتح {}' });
  assert.equal(look('It is off.'), 'إنه متوقف.');
  assert.equal(look('It is off. Now'), 'إنه متوقف. Now');
  assert.equal(look('Open'), null);
});

test('half a sentence is not translated', () => {
  const look = makeDictionary('ar', {
    '{} items': '{} عنصر',
    'Install {}': 'تثبيت {}',
    '{} and {}': '{} و{}',
  });
  assert.equal(look('8 and 2'), '8 و2');
  assert.equal(look('8 and 2 move. 5 clicks'), null);
  assert.equal(look('No items'), null);
  assert.equal(look('12 items'), '12 عنصر');
  assert.equal(look('Install the app now'), null);
  assert.equal(look('Install Krita'), 'تثبيت Krita');
  assert.equal(look('Install gimp'), 'تثبيت gimp');
});

test('short forms and words of ours stand in front of a word', () => {
  const look = makeDictionary('ar', {
    '{} image': 'صورة {}',
    '{} (default)': '{} (الافتراضي)',
    '{t} (detected)': '{} (تلقائيًا)',
    '{t} again': '{} مرة أخرى',
    Password: 'كلمة السر',
    English: 'الإنجليزية',
  });
  assert.equal(look('JPG image'), 'صورة JPG');
  assert.equal(look('Beautiful image'), null);
  assert.equal(look('Text Editor (default)'), 'Text Editor (الافتراضي)');
  assert.equal(look('English (detected)'), 'الإنجليزية (تلقائيًا)');
  assert.equal(look('Password again'), 'كلمة السر مرة أخرى');
  assert.equal(look('Try again'), null);
});

test('a name does not take the next words of a row with it', () => {
  const look = makeDictionary('ar', {
    'Connected over {}': 'متصل عبر {}',
    'Battery {}': 'البطارية {}',
    'Quit “{}”?': 'إنهاء «{}»؟',
  });
  assert.equal(look('Connected over Wi-Fi · Battery 82%'), 'متصل عبر Wi-Fi · البطارية 82%');
  assert.equal(look('Quit “A · B”?'), 'إنهاء «A · B»؟');
});

test('words of ours are not marked as those of a person', async () => {
  const folder = new URL('../shell/src/', import.meta.url);
  for (const file of (await readdir(folder, { recursive: true })).filter((one) =>
    one.endsWith('.js'),
  )) {
    const code = await readFile(new URL(file.replaceAll('\\', '/'), folder), 'utf8');
    // The title of a question: whoever asks gives it as a whole sentence.
    for (const [found] of code.matchAll(
      /<h2 dir="auto"(?! data-ours)[^>]*>(\$\{esc\((title|text)\)\}|[A-Z][a-z]+ )/g,
    ))
      assert.fail(`${file}: ${found}`);
  }
});

test('Arabic has six kinds of numbers', () => {
  const look = makeDictionary('ar', {
    '{} files': { one: 'ملف واحد', two: 'ملفان', few: '{} ملفات', other: '{} ملف' },
  });
  assert.equal(look('1 files'), 'ملف واحد');
  assert.equal(look('2 files'), 'ملفان');
  assert.equal(look('7 files'), '7 ملفات');
  assert.equal(look('1,200 files'), '1,200 ملف');
});

test('styles are turned around, and twice is the beginning', () => {
  assert.deepEqual(partsOf('calc(1px + 2px)  0 var(--a, 3px) 4px'), [
    'calc(1px + 2px)',
    '0',
    'var(--a, 3px)',
    '4px',
  ]);
  assert.equal(turnedBox('1px 2px 3px 4px'), '1px 4px 3px 2px');
  assert.equal(turnedBox('1px 2px'), '1px 2px');
  assert.equal(turnedMove('translateX(-50%) scale(2)'), 'translateX(50%) scale(2)');
  assert.equal(turnedMove('translate(0, 4px)'), 'translate(0, 4px)');
  assert.equal(turnedMove('translate(-50%, -50%)'), 'translate(50%, -50%)');
  assert.equal(turnedOrigin('85% 0'), '15% 0');
  assert.equal(turnedOrigin('left top'), 'right top');
  for (const value of ['var(--pull, 0)', '3px', '-3px', '0'])
    assert.equal(negative(negative(value)), value);
  for (const value of ['30px 0', '20% 100%', 'center top'])
    assert.equal(turnedOrigin(turnedOrigin(value)), value);
});

test('every language has its file, and each translation has the holes of its text', async () => {
  const files = (await readdir(folder)).map((file) => file.replace('.json', ''));
  assert.deepEqual(
    files.sort(),
    Object.keys(languages)
      .filter((id) => id !== 'en')
      .sort(),
  );
  for (const id of files) {
    const { dir, words } = JSON.parse(await readFile(new URL(`${id}.json`, folder), 'utf8'));
    assert.equal(dir, languages[id].dir);
    for (const [text, translation] of Object.entries(words)) {
      const most = text.match(/\{t?\}/g)?.length ?? 0;
      for (const one of typeof translation === 'string'
        ? [translation]
        : Object.values(translation)) {
        assert.ok(one.trim(), text);
        const used = [...one.matchAll(/\{(\d?)\}/g)].map(([, at]) => Number(at));
        assert.ok(used.length <= most && used.every((at) => at <= most), `${id}: ${text}`);
        if (typeof translation === 'string') assert.equal(used.length, most, `${id}: ${text}`);
      }
    }
  }
});

test('a language that cannot be read is asked for once, and never again and again', async (t) => {
  let asked = 0;
  t.mock.method(globalThis, 'fetch', () => {
    asked += 1;
    return Promise.reject(new Error('no answer'));
  });
  const before = prefs.language;
  prefs.language = 'ar';
  const problems = [];
  let isSaid = false;
  initLanguage(
    () => {},
    (error) => problems.push(error.message),
  );
  onceTranslated(() => (isSaid = true));
  assert.equal(isSaid, false, 'a message waits for the words');
  await new Promise((done) => setTimeout(done, 20));
  prefs.language = before;
  assert.deepEqual([asked, problems], [1, ['no answer']]);
  assert.equal(isSaid, true, 'but not for ever');
});

test('a message waits until the language is known and its words are there', async (t) => {
  const { words } = JSON.parse(await readFile(new URL('ar.json', folder), 'utf8'));
  let answer;
  t.mock.method(globalThis, 'fetch', () => new Promise((resolve) => (answer = resolve)));
  const said = [];
  const say = (name) => onceTranslated(() => said.push(name));
  const tick = () => new Promise((done) => setTimeout(done, 5));
  say('before');
  // The first start finds out the language, and only then its words are read.
  let found;
  holdUntil(new Promise((resolve) => (found = resolve)));
  say('first');
  holdUntil(fetch('ar').then(() => assert.ok(words)));
  found();
  await tick();
  say('second');
  assert.deepEqual(said, ['before']);
  answer();
  await tick();
  assert.deepEqual(said, ['before', 'first', 'second'], 'in their order');
  await holdUntil(Promise.reject(new Error('no answer')));
  say('after');
  assert.equal(said.at(-1), 'after', 'a failure holds nothing up');
});

test('what our own store says about its apps is translated', async () => {
  const read = async (file) => JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'));
  const { words } = await read('../shell/languages/ar.json');
  const { apps } = await read('../stores/uos/index.json');
  const look = makeDictionary('ar', words);
  const said = apps.flatMap(({ summary, description = [], limits, insteadOf }) => [
    summary,
    ...description,
    ...[limits, insteadOf?.why].flat().filter(Boolean),
  ]);
  assert.ok(said.length > 100);
  assert.deepEqual(
    said.filter((text) => !look(text)),
    [],
  );
});

test('two sentences that are known are not taken for one with a long name', () => {
  const look = makeDictionary('ar', {
    'It is only for Windows. Use this instead: {}': 'هو لنظام Windows فقط. استخدم هذا: {}',
    'This is {}': 'هذا هو {}',
    'This is a page': 'هذه صفحة',
    'Its data is here': 'بياناته هنا',
  });
  assert.equal(look('This is a page. Its data is here'), 'هذه صفحة. بياناته هنا');
  assert.equal(
    look('It is only for Windows. Use this instead: Ark. Its data is here'),
    'هو لنظام Windows فقط. استخدم هذا: Ark. بياناته هنا',
  );
  assert.equal(look('This is Dr. Sam'), 'هذا هو Dr. Sam');
});

test('two whole sentences with a full stop at the end are not taken for a pattern', () => {
  const look = makeDictionary('ar', {
    'It has {}.': 'فيه {}.',
    'It has what a website has. The Browser asks you first':
      'يستطيع ما يستطيعه الموقع. يسألك المتصفح أولًا',
  });
  assert.equal(
    look('It has what a website has. The Browser asks you first.'),
    'يستطيع ما يستطيعه الموقع. يسألك المتصفح أولًا.',
  );
  assert.equal(look('It has Mail.'), 'فيه Mail.');
});

test('a very long text is nobody’s sentence and costs nothing', () => {
  const look = makeDictionary('ar', {
    '{} is ready': '{} جاهز',
    'Its data is here': 'بياناته هنا',
  });
  const long = 'This is a page. Its data is here. '.repeat(80_000);
  const before = performance.now();
  assert.equal(look(`${long}Sam is ready`), null);
  assert.ok(performance.now() - before < 200);
});

test('a name that begins with a number stays in one piece among Arabic words', () => {
  assert.equal(steady('يبدأ 7-Zip الآن'), 'يبدأ \u200e7-Zip الآن');
  assert.equal(steady('«2048Game»'), '«\u200e2048Game»');
  assert.equal(steady(steady('7-Zip')), steady('7-Zip'));
  assert.equal(steady('E:'), 'E:\u200e');
  assert.equal(steady('القرص E: ممتلئ'), 'القرص E:\u200e ممتلئ');
  assert.equal(steady('فتح Notepad++'), 'فتح Notepad++\u200e');
  assert.equal(steady('C#'), 'C#\u200e');
  const parts = steady('Virtual Disk · 256 غ.ب');
  assert.equal(parts, 'Virtual Disk\u200f · \u200f256 غ.ب');
  assert.equal(steady(parts), parts);
  const list = steady('Virtual Disk, 256 غ.ب');
  assert.equal(list, 'Virtual Disk,\u200f 256 غ.ب');
  assert.equal(steady(list), list);
  assert.equal(steady('Virtual Disk، 256 غ.ب'), 'Virtual Disk،\u200f 256 غ.ب');
  assert.equal(steady('Windows 11 يعمل'), 'Windows 11 يعمل');
  assert.equal(steady(steady('E: وNotepad++')), steady('E: وNotepad++'));
  for (const text of ['Wi-Fi: متصل', 'C:\\Windows', 'A+B', 'ctrl+c'])
    assert.equal(steady(text), text);
  for (const text of ['بقي 7 دقائق', '12:30', 'Windows 11', 'v7-Zip', 'C:\\3dfiles', '5 م.ب'])
    assert.equal(steady(text), text);
});
