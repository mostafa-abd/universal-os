/**
 * Draws the pictures of the start-up screen for the real system, from the shell's own start-up
 * screen, and writes the Plymouth theme that moves them.
 *
 *   npm run build
 *   BROWSER="path to Chrome or Chromium" node scripts/boot-theme.mjs
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { iconFor } from '../shell/src/data/apps.js';
import { symbol } from '../shell/src/art/icons.js';
import { LOGO } from '../shell/src/art/logo.js';
import { close, run, send, wait } from './browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const NAME = 'universal-os';
const INSTALLED = `/usr/share/plymouth/themes/${NAME}`;
const target = join(root, 'image/config/includes.chroot', INSTALLED);
const DRAWING_STEPS = 16;
const LARGE = 1.7;
/** The page of the password: the two widths of its side, and the width of its card. */
const SIDES = [256, 320];
const CARD = 620;
/** What the start-up screen says. The language comes with the start: see the script below. */
const TEXTS = {
  en: {
    password: 'Password',
    title: 'Enter Your Password',
    about: 'The disk of this computer is encrypted. The recovery key opens it too.',
    hint: 'Press Enter to continue.',
    checking: 'Checking the password…',
    wrong: 'Wrong password. Try again.',
    upgrade: 'Upgrading. This can take an hour. Leave the computer on.',
  },
  ar: {
    password: 'كلمة السر',
    title: 'أدخل كلمة السر',
    about: 'قرص هذا الحاسوب مشفّر. يفتحه مفتاح الاسترداد أيضًا.',
    hint: 'اضغط مفتاح الإدخال للمتابعة.',
    checking: 'جارٍ التحقق من كلمة السر…',
    wrong: 'كلمة السر غير صحيحة. حاول مجددًا.',
    upgrade: 'جارٍ الترقية. قد يستغرق ذلك ساعة. اترك الحاسوب قيد التشغيل.',
    isTurned: true,
  },
};

/** Takes a picture of whole pixels around a box and says where it was. */
async function picture(name, box, margin = 1) {
  const x = Math.floor(box.x) - margin;
  const y = Math.floor(box.y) - margin;
  const width = Math.ceil(box.x + box.width) + margin - x;
  const height = Math.ceil(box.y + box.height) + margin - y;
  const { data } = await send('Page.captureScreenshot', {
    format: 'png',
    clip: { x, y, width, height, scale: 1 },
  });
  await writeFile(join(target, `${name}.png`), Buffer.from(data, 'base64'));
  return { x, y, width, height };
}

/* ---------- The pictures ---------- */

async function draw() {
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { recursive: true });
  await send('Page.enable');
  await send('Page.navigate', { url: pathToFileURL(join(root, 'dist/universal-os.html')).href });
  await wait(1500);
  await run(`sessionStorage.setItem('starting', 'yes'); location.reload()`).catch(() => {});
  await wait(1200);

  await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
  await run(`
    const word = document.querySelector('.wordmark');
    if (!word) throw new Error('The start-up screen is missing');
    const copy = word.cloneNode(true);
    copy.classList.remove('play');
    document.documentElement.style.background = 'none';
    document.body.className = '';
    document.body.style.background = 'none';
    document.body.innerHTML = '';
    document.body.append(copy);
    // Whole pixels, so nothing is drawn between two of them.
    copy.style.cssText = 'position:fixed;left:200px;top:200px;visibility:visible;color:#fff;font-size:60px';
    window.word = copy;
    window.box = (element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };`);

  const word = await run(`return box(word)`);
  const place = ({ x, y, width, height }) => ({
    x: x - Math.round(word.x),
    y: y - Math.round(word.y),
    width,
    height,
  });
  const show = (what) =>
    run(`
      word.querySelector('svg').style.visibility = ${what === 'u'} ? 'visible' : 'hidden';
      word.querySelectorAll('span').forEach((span, i) =>
        (span.style.visibility = i === ${Number(what)} ? 'visible' : 'hidden'));`);

  await show('u');
  const small = place(await picture('u', await run(`return box(word.querySelector('svg'))`)));

  await run(`word.querySelector('svg').style.transform = 'scale(${LARGE})'`);
  const large = await run(`return box(word.querySelector('svg'))`);
  for (let i = 1; i <= DRAWING_STEPS; i++) {
    const t = i / DRAWING_STEPS;
    const eased = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
    await run(`word.querySelector('path').style.strokeDashoffset = ${1 - eased}`);
    await picture(`draw-${i}`, large);
  }

  const letters = [];
  for (const [i, text] of (
    await run(`return [...word.querySelectorAll('span')].map((span) => span.textContent)`)
  ).entries()) {
    if (!text.trim()) continue;
    await show(i);
    const box = await run(`return box(word.querySelectorAll('span')[${i}])`);
    letters.push({ ...place(await picture(`letter-${letters.length}`, box, 2)), step: i });
  }

  const shape = async (name, css, width, height) => {
    await run(`
      word.style.visibility = 'hidden';
      word.querySelectorAll('*').forEach((part) => (part.style.visibility = 'hidden'));
      document.querySelector('#shape')?.remove();
      const shape = document.createElement('div');
      shape.id = 'shape';
      shape.style.cssText = 'position:fixed;left:20px;top:20px;box-sizing:border-box;width:${width}px;height:${height}px;${css}';
      document.body.append(shape);`);
    await picture(name, { x: 20, y: 20, width, height }, 0);
  };
  await shape('track', 'border-radius:2px;background:#ffffff38', 200, 4);
  await shape('fill', 'border-radius:2px;background:#fff', 200, 4);
  await shape('dot', 'border-radius:50%;background:#fff', 8, 8);
  await shape('side', 'background:#2a292d', 8, 8);
  await shape('side-line', 'background:#ffffff1c', 1, 8);

  // The question for the password looks like a page of the installation, so it is drawn with the
  // same styles. The start image has no fonts, therefore all text is part of the pictures, and each
  // language has its own.
  const part = async (name, dir, html, width, css = '') => {
    await run(`
      document.querySelector('#shape')?.remove();
      document.documentElement.dataset.theme = 'dark';
      document.body.className = 'installing';
      const shape = document.createElement('div');
      shape.id = 'shape';
      shape.className = 'setup';
      shape.dir = '${dir}';
      shape.style.cssText = 'position:fixed;left:20px;top:20px;width:${width}px;color:var(--text);${css}';
      shape.innerHTML = ${JSON.stringify(html)};
      document.body.append(shape);
      await Promise.all([...shape.querySelectorAll('img')].map((image) => image.decode()));`);
    const box = await run(`return box(document.querySelector('#shape'))`);
    await picture(name, box, 0);
  };
  for (const [language, texts] of Object.entries(TEXTS)) {
    const dir = texts.isTurned ? 'rtl' : 'ltr';
    for (const width of SIDES)
      await part(
        `side-${width}-${language}`,
        dir,
        `<div class="setup-brand">${LOGO}<b>Universal OS</b></div><ol class="setup-steps"><li><button aria-current="step"><i>${symbol('lock', 2.4)}</i>${texts.password}</button></li></ol>`,
        width,
        'padding:0 14px;box-sizing:border-box',
      );
    await part(
      `head-${language}`,
      dir,
      `<div class="setup-head" style="padding:0">${iconFor('setup')}<h2>${texts.title}</h2><p>${texts.about}</p></div>`,
      CARD,
    );
    await part(
      `card-${language}`,
      dir,
      `<div class="group" style="margin:0"><div class="setting" style="min-height:56px"><span>${texts.password}</span></div></div>`,
      CARD,
    );
    for (const name of ['hint', 'checking', 'wrong', 'upgrade'])
      await part(
        `${name}-${language}`,
        dir,
        texts[name],
        CARD,
        `text-align:center;line-height:22px;color:var(${name === 'wrong' ? '--bad' : '--text-soft'})`,
      );
  }
  await shape(
    'field',
    'border-radius:11px;background:#ffffff17;border:3px solid #0a7aff80;background-clip:padding-box',
    246,
    34,
  );
  return {
    word: { width: Math.round(word.width), height: Math.round(word.height) },
    small,
    letters,
  };
}

/* ---------- The theme ---------- */

function script({ word, small, letters }) {
  const places = letters
    .map(
      ({ x, y, step }, i) =>
        `letter_x[${i}] = ${x}; letter_y[${i}] = ${y}; letter_step[${i}] = ${step};`,
    )
    .join('\n');
  return `# Made by scripts/boot-theme.mjs. Change the shell's start-up screen or that file instead.
#
# A U draws itself in the middle, moves aside and becomes "Universal OS". Plymouth ends the
# screen as soon as the desktop is ready, so the animation never holds up the start.

Window.SetBackgroundTopColor(0, 0, 0);
Window.SetBackgroundBottomColor(0, 0, 0);

# The start menu passes on the language that was chosen last. A script of the start image
# (scripts/init-top/universal-os-language) leaves a picture with its name in /run, because a theme
# can look for nothing but pictures.
language = "en";
turned = 0;
${Object.entries(TEXTS)
  .filter(([id]) => id !== 'en')
  .map(
    ([id, { isTurned }]) =>
      `if (Image("../../../../../run/universal-os/start-language-${id}.png")) {\n  language = "${id}";\n  turned = ${isTurned ? 1 : 0};\n}`,
  )
  .join('\n')}
fun picture_of(name) {
  return Image(name + "-" + language + ".png");
}

DRAWING_STEPS = ${DRAWING_STEPS};
LETTERS = ${letters.length};
WORD_WIDTH = ${word.width};
WORD_HEIGHT = ${word.height};
U_X = ${small.x};
U_Y = ${small.y};
${places}

middle_x = Window.GetWidth() / 2;
word_x = Math.Int(middle_x - WORD_WIDTH / 2);
word_y = Math.Int(Window.GetHeight() / 2 - WORD_HEIGHT);
bar_y = word_y + WORD_HEIGHT + 64;

for (i = 1; i <= DRAWING_STEPS; i++)
  drawing[i] = Image("draw-" + i + ".png");
large = drawing[DRAWING_STEPS];
small = Image("u.png");
u = Sprite();
u.SetZ(10);
u_middle_y = word_y + U_Y + small.GetHeight() / 2;

for (i = 0; i < LETTERS; i++) {
  letter[i] = Sprite(Image("letter-" + i + ".png"));
  letter[i].SetOpacity(0);
  letter_shown[i] = 0;
}

track = Sprite(Image("track.png"));
track.SetPosition(Math.Int(middle_x - 100), bar_y, 1);
fill_image = Image("fill.png");
fill = Sprite();
fill.SetPosition(Math.Int(middle_x - 100), bar_y, 2);

time = 0;
done = 0;
shaking = 0;
# Going down there is nothing to wait for, so the name is simply there: the end of the animation, for a
# few pictures.
if (Plymouth.GetMode() == "shutdown") {
  time = 2.9;
  track.SetOpacity(0);
  fill.SetOpacity(0);
}
# A start that only puts in the next big version. The keeper says how far it is.
upgrading = 0;
if (Plymouth.GetMode() == "system-upgrade") {
  # The end of the animation too.
  time = 2.9;
  upgrading = 1;
  upgrade_image = picture_of("upgrade");
  upgrade_line = Sprite(upgrade_image);
  upgrade_line.SetPosition(Math.Int(middle_x - upgrade_image.GetWidth() / 2), bar_y + 30, 20);
}

# From 0 to 1, fast at first and soft at the end.
fun settle(value) {
  left = 1 - Math.Clamp(value, 0, 1);
  return 1 - left * left * left;
}

fun draw_u() {
  if (time < 0.85) {
    step = Math.Clamp(Math.Int((time - 0.1) / 0.7 * DRAWING_STEPS), 0, DRAWING_STEPS);
    if (step > 0) {
      u.SetImage(drawing[step]);
      u.SetPosition(
        Math.Int(middle_x - large.GetWidth() / 2),
        Math.Int(u_middle_y - large.GetHeight() / 2),
        10
      );
    }
    return;
  }
  moved = settle((time - 0.85) / 0.6);
  if (moved >= 1) {
    u.SetImage(small);
    u.SetPosition(word_x + U_X, word_y + U_Y, 10);
    return;
  }
  width = large.GetWidth() + (small.GetWidth() - large.GetWidth()) * moved;
  height = large.GetHeight() + (small.GetHeight() - large.GetHeight()) * moved;
  end_x = word_x + U_X + small.GetWidth() / 2;
  center = middle_x + (end_x - middle_x) * moved;
  u.SetImage(large.Scale(Math.Int(width), Math.Int(height)));
  u.SetPosition(Math.Int(center - width / 2), Math.Int(u_middle_y - height / 2), 10);
}

fun draw_letters() {
  for (i = 0; i < LETTERS; i++) {
    shown = settle((time - 1.12 - letter_step[i] * 0.035) / 0.45);
    letter[i].SetPosition(word_x + letter_x[i] - (1 - shown) * 27, word_y + letter_y[i], 5);
    letter[i].SetOpacity(shown * (1 - page));
    global.letter_shown[i] = shown;
  }
}

# The question for the password covers the name while it is there. From 0 to 1.
fun show_page(part) {
  global.page = part;
  Window.SetBackgroundTopColor(0.118 * part, 0.118 * part, 0.126 * part);
  Window.SetBackgroundBottomColor(0.118 * part, 0.118 * part, 0.126 * part);
  for (i = 0; i < PARTS; i++) part_of_page[i].SetOpacity(part);
  for (i = 0; i < MOST_DOTS; i++) {
    if (i < dots) dot[i].SetOpacity(part);
    else dot[i].SetOpacity(0);
  }
  u.SetOpacity(1 - part);
  for (i = 0; i < LETTERS; i++) letter[i].SetOpacity(letter_shown[i] * (1 - part));
  track.SetOpacity(1 - part);
  fill.SetOpacity(1 - part);
  if (upgrading) upgrade_line.SetOpacity(1 - part);
}

fun place_field(moved) {
  field.SetX(field_x + moved);
  for (i = 0; i < dots; i++) {
    x = 13 + i * 14;
    if (turned) x = field_image.GetWidth() - 21 - i * 14;
    dot[i].SetPosition(field_x + x + moved, field_y + 13, 23);
  }
}

fun refresh() {
  if (time < 3) {
    draw_u();
    draw_letters();
  }
  global.time = time + 0.02;
  # The page stays while the disk checks the answer, so a wrong one does not make it blink.
  if (asking) global.staying = 4;
  else if (staying > 0) global.staying = staying - 0.02;
  if (asking || staying > 0) {
    if (page < 1) show_page(Math.Min(1, page + 0.08));
  } else if (page > 0) show_page(Math.Max(0, page - 0.05));
  if (shaking > 0) {
    global.shaking = Math.Max(0, shaking - 0.02);
    place_field(Math.Int(Math.Sin(shaking * 42) * shaking * 28));
  }
}
Plymouth.SetRefreshFunction(refresh);

# The bar follows the real start and never goes back.
fun progress(seconds, part) {
  if (part <= done) return;
  global.done = part;
  fill.SetImage(fill_image.Scale(Math.Max(4, Math.Int(200 * Math.Min(part, 1))), 4));
}
fun upgrade_progress(percent) {
  progress(0, percent / 100);
}
if (upgrading) Plymouth.SetSystemUpdateFunction(upgrade_progress);
else Plymouth.SetBootProgressFunction(progress);

# The password of an encrypted disk is asked on a page like those of the installation.
asking = 0;
answers = 0;
dots = 0;
staying = 0;
page = 0;
side = ${SIDES[0]};
if (Window.GetWidth() >= 1280) side = ${SIDES[1]};
if (Window.GetWidth() < 900) side = 0;
page_x = Math.Int((Window.GetWidth() + side) / 2);
if (turned) page_x = Math.Int((Window.GetWidth() - side) / 2);
page_y = Math.Int(Math.Clamp(Window.GetHeight() * 0.06, 16, 72)) + 4;

head_image = picture_of("head");
card_image = picture_of("card");
card_y = page_y + head_image.GetHeight() + 26;
part_of_page[0] = Sprite(head_image);
part_of_page[0].SetPosition(Math.Int(page_x - head_image.GetWidth() / 2), page_y, 21);
part_of_page[1] = Sprite(card_image);
part_of_page[1].SetPosition(Math.Int(page_x - card_image.GetWidth() / 2), card_y, 21);
field_image = Image("field.png");
field = Sprite(field_image);
# At the end of the card.
field_x = Math.Int(page_x + card_image.GetWidth() / 2) - field_image.GetWidth() - 10;
if (turned) field_x = Math.Int(page_x - card_image.GetWidth() / 2) + 10;
field_y = Math.Int(card_y + (card_image.GetHeight() - field_image.GetHeight()) / 2);
field.SetPosition(field_x, field_y, 22);
part_of_page[2] = field;
line = Sprite();
part_of_page[3] = line;
PARTS = 4;
if (side > 0) {
  side_x = 0;
  line_x = side - 1;
  if (turned) {
    side_x = Window.GetWidth() - side;
    line_x = side_x;
  }
  part_of_page[4] = Sprite(Image("side.png").Scale(side, Window.GetHeight()));
  part_of_page[4].SetPosition(side_x, 0, 21);
  part_of_page[5] = Sprite(Image("side-line.png").Scale(1, Window.GetHeight()));
  part_of_page[5].SetPosition(line_x, 0, 22);
  part_of_page[6] = Sprite(picture_of("side-" + side));
  part_of_page[6].SetPosition(side_x, Math.Int(Math.Clamp(Window.GetHeight() * 0.04, 18, 44)), 23);
  PARTS = 7;
}
for (i = 0; i < PARTS; i++) part_of_page[i].SetOpacity(0);
dot_image = Image("dot.png");
MOST_DOTS = 14;
for (i = 0; i < MOST_DOTS; i++) {
  dot[i] = Sprite(dot_image);
  dot[i].SetOpacity(0);
}

# The line under the card. After an answer, the same question again means that it was wrong.
hint_image = picture_of("hint");
checking_image = picture_of("checking");
wrong_image = picture_of("wrong");
fun show_line(image) {
  line.SetImage(image);
  line.SetPosition(
    Math.Int(page_x - image.GetWidth() / 2),
    card_y + card_image.GetHeight() + 14,
    21
  );
}

fun show_dots(typed) {
  global.dots = Math.Min(typed, MOST_DOTS);
  place_field(0);
  for (i = 0; i < MOST_DOTS; i++) {
    if (i < dots) dot[i].SetOpacity(page);
    else dot[i].SetOpacity(0);
  }
}

fun ask_password(prompt, typed) {
  if (asking == 0) {
    global.asking = 1;
    if (answers > 0) {
      show_line(wrong_image);
      global.shaking = 0.4;
    } else show_line(hint_image);
  } else if (typed > 0) show_line(hint_image);
  show_dots(typed);
}
Plymouth.SetDisplayPasswordFunction(ask_password);

fun back_to_normal() {
  if (asking == 0) return;
  global.answers = answers + 1;
  global.asking = 0;
  show_line(checking_image);
}
Plymouth.SetDisplayNormalFunction(back_to_normal);
`;
}

const description = `[Plymouth Theme]
Name=Universal OS
Description=A U that opens into Universal OS
ModuleName=script

[script]
ImageDir=${INSTALLED}
ScriptFile=${INSTALLED}/${NAME}.script
`;

try {
  await readFile(join(root, 'dist/universal-os.html'));
  const layout = await draw();
  await writeFile(join(target, `${NAME}.script`), script(layout));
  await writeFile(join(target, `${NAME}.plymouth`), description);
  console.log(`Theme written with ${layout.letters.length} letters`);
} finally {
  await close();
}
