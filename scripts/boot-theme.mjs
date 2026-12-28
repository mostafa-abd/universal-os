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
import { close, run, send, wait } from './browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const NAME = 'universal-os';
const INSTALLED = `/usr/share/plymouth/themes/${NAME}`;
const target = join(root, 'image/config/includes.chroot', INSTALLED);
const DRAWING_STEPS = 16;
const LARGE = 1.7;
/** What the start-up screen says. The language comes with the start: see the script below. */
const TEXTS = {
  en: {
    password: 'Enter your password',
    'password-wrong': 'Wrong password. Try again.',
    'password-link': 'Forgot your password?',
    key: 'Enter your recovery key',
    'key-mistake': 'There is a mistake in this box. Compare it with your key.',
    'key-wrong': 'This key does not open this disk.',
    'key-link': 'Use your password instead',
    upgrade: 'Upgrading. This can take an hour. Leave the computer on.',
  },
  ar: {
    password: 'اكتب كلمة السر',
    'password-wrong': 'كلمة السر غير صحيحة. حاول مجددًا.',
    'password-link': 'هل نسيت كلمة السر؟',
    key: 'اكتب مفتاح الاسترداد',
    'key-mistake': 'يوجد خطأ في هذه الخانة. قارنها بالمفتاح لديك.',
    'key-wrong': 'هذا المفتاح لا يفتح هذا القرص.',
    'key-link': 'العودة إلى كلمة السر',
    upgrade: 'جارٍ الترقية. قد يستغرق ذلك ساعة. اترك الحاسوب قيد التشغيل.',
  },
};
const COLORS = { '-wrong': '#ff6961', '-mistake': '#ff6961', '-link': '#fff' };
/** The letters of a recovery key, in the order of their numbers: system/src/recovery_key.rs */
const KEY_LETTERS = 'bcdefhjklnprstux';
const POINTER =
  '<svg width="20" height="26" viewBox="0 0 20 26"><path d="M2 2v18.500l4.700-4.400 3 7 3.300-1.400-3-6.900h6.500z" fill="#fff" stroke="#000" stroke-width="1.500" stroke-linejoin="round"/></svg>';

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
  await shape(
    'field',
    'border-radius:17px;background:#ffffff1f;border:1px solid #ffffff38',
    240,
    34,
  );

  const part = async (name, html, css) => {
    await run(`
      document.querySelector('#shape')?.remove();
      const shape = document.createElement('div');
      shape.id = 'shape';
      shape.style.cssText = ${JSON.stringify(`position:fixed;left:20px;top:20px;${css}`)};
      shape.innerHTML = ${JSON.stringify(html)};
      document.body.append(shape);`);
    await picture(name, await run(`return box(document.querySelector('#shape'))`), 0);
  };
  await part('pointer', POINTER, 'line-height:0');
  // One box for each group of a recovery key, with its number, as the key stands on paper.
  for (const [name, border] of [
    ['box', '#ffffff38'],
    ['box-now', '#ffffffcc'],
    ['box-mistake', '#ff6961'],
  ])
    await shape(
      name,
      `border-radius:10px;background:#ffffff1f;border:1px solid ${border}`,
      118,
      36,
    );
  const glyph = (name, text, css) =>
    part(name, text, `width:16px;text-align:center;line-height:24px;${css}`);
  for (const letter of KEY_LETTERS)
    await glyph(
      `key-${letter}`,
      letter.toUpperCase(),
      "color:#fff;font-family:ui-monospace,'DejaVu Sans Mono',monospace;font-size:17px;font-weight:600",
    );
  for (let i = 0; i < 8; i++)
    await glyph(`number-${i}`, String(i + 1), 'color:#ffffff80;font-size:11px');
  // Pictures of text, so the start image needs no fonts. Each language has its own.
  for (const [language, texts] of Object.entries(TEXTS))
    for (const [name, text] of Object.entries(texts))
      await part(
        `${name}-${language}`,
        `<div dir="auto">${text}</div>`,
        `white-space:nowrap;text-align:center;font:400 14px/22px var(--font, Inter), Inter, sans-serif;color:${COLORS[name.match(/-\w+$/)?.[0]] ?? '#ffffffb3'}`,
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
${Object.keys(TEXTS)
  .filter((id) => id !== 'en')
  .map(
    (id) =>
      `if (Image("../../../../../run/universal-os/start-language-${id}.png")) language = "${id}";`,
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
    letter[i].SetOpacity(shown);
  }
}

fun refresh() {
  if (time < 3) {
    draw_u();
    draw_letters();
  }
  global.time = time + 0.02;
  if (shaking > 0) {
    global.shaking = Math.Max(0, shaking - 0.02);
    place_page(Math.Int(Math.Sin(shaking * 42) * shaking * 28));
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

# ---------- The password of an encrypted disk ----------
#
# It takes the place of the bar. Under its field, "Forgot your password?" opens a second page with a box
# for each group of the recovery key. /usr/lib/universal-os/unlock asks for one or the other. Tab chooses
# the line under the field and Enter opens it, so there is always a way without a mouse. The answer then
# has a Tab in it, and that is how the other side knows.

# A Tab, because the language of this file has no sign for it.
TAB = "\t";
TITLE_Y = 30;
FIELD_Y = 62;
# In the program for the mouse too: system/src/bin/universal-os-pointer
LINK_Y[0] = 110;
LINK_Y[1] = 158;
LINK_REACH = 130;
under = word_y + WORD_HEIGHT;

GROUPS = 8;
GROUP = 5;
KEY = "${KEY_LETTERS}";
KEY_CAPITALS = "${KEY_LETTERS.toUpperCase()}";
for (i = 0; i < 16; i++) {
  key_number[KEY.CharAt(i)] = i;
  key_number[KEY_CAPITALS.CharAt(i)] = i;
  key_image[i] = Image("key-" + KEY.CharAt(i) + ".png");
}

asking = 0;
answers = 0;
# 0: the password. 1: the recovery key.
page = 0;
# Whether Tab has chosen the line under the field.
is_on_link = 0;
was_clicked = 0;
has_mouse = 0;
mouse_x = 0;
mouse_y = 0;
# From one page to the other: nothing in between.
is_turning = 0;
typed_now = 0;
letters_now = 0;
has_mistake = 0;
# A name that only a function knows is forgotten when it ends.
is_tab[0] = 0;
key_typed[0] = 0;

title = Sprite();
link = Sprite();
field = Sprite(Image("field.png"));
field_x = Math.Int(middle_x - 120);
field.SetPosition(field_x, under + FIELD_Y, 20);
field.SetOpacity(0);
dot_image = Image("dot.png");
MOST_DOTS = 14;
for (i = 0; i < MOST_DOTS; i++) {
  dot[i] = Sprite(dot_image);
  dot[i].SetOpacity(0);
}
box_image = Image("box.png");
box_now_image = Image("box-now.png");
box_mistake_image = Image("box-mistake.png");
for (i = 0; i < GROUPS; i++) {
  box_x[i] = Math.Int(middle_x - 251) + (i % 4) * 128;
  box_y[i] = under + FIELD_Y + Math.Int(i / 4) * 46;
  box[i] = Sprite(box_image);
  box[i].SetPosition(box_x[i], box_y[i], 20);
  box[i].SetOpacity(0);
  number[i] = Sprite(Image("number-" + i + ".png"));
  number[i].SetPosition(box_x[i] + 5, box_y[i] + 6, 21);
  number[i].SetOpacity(0);
}
for (i = 0; i < GROUPS * GROUP; i++) {
  key_letter[i] = Sprite();
  key_letter[i].SetOpacity(0);
}

# Loops of functions have names of their own, because every name of the top is the same one in them.

fun show_title(name) {
  image = picture_of(name);
  title.SetImage(image);
  title.SetPosition(Math.Int(middle_x - image.GetWidth() / 2), under + TITLE_Y, 20);
}

fun show_link() {
  far = Math.Max(mouse_x - middle_x, middle_x - mouse_x);
  from_top = mouse_y - (under + LINK_Y[page]);
  is_over = has_mouse && far <= LINK_REACH && from_top >= -6 && from_top <= 28;
  if (asking == 0) link.SetOpacity(0);
  else if (is_on_link || is_over) link.SetOpacity(1);
  else link.SetOpacity(0.6);
}

fun place_page(moved) {
  if (page == 0) {
    field.SetX(field_x + moved);
    return;
  }
  now = Math.Min(Math.Int(letters_now / GROUP), GROUPS - 1);
  if (has_mistake) now = Math.Int(letters_now / GROUP) - 1;
  box[now].SetX(box_x[now] + moved);
}

fun show_page() {
  track.SetOpacity(1 - asking);
  fill.SetOpacity(1 - asking);
  if (upgrading) upgrade_line.SetOpacity(1 - asking);
  title.SetOpacity(asking);
  field.SetOpacity(asking * (1 - page));
  pointer.SetOpacity(asking * has_mouse);
  for (place = 0; place < GROUPS; place++) {
    box[place].SetX(box_x[place]);
    box[place].SetOpacity(asking * page);
    number[place].SetOpacity(asking * page);
  }
  if (asking == 0 || page == 1) for (place = 0; place < MOST_DOTS; place++) dot[place].SetOpacity(0);
  if (asking == 0 || page == 0)
    for (place = 0; place < GROUPS * GROUP; place++) key_letter[place].SetOpacity(0);
  show_link();
}

fun open_page(wanted) {
  global.asking = 1;
  global.page = wanted;
  global.is_on_link = 0;
  global.was_clicked = 0;
  global.is_turning = 0;
  global.letters_now = 0;
  global.has_mistake = 0;
  if (page) name = "key";
  else name = "password";
  # After an answer, the same question again means that it was wrong.
  if (answers > 0) {
    show_title(name + "-wrong");
    global.shaking = 0.4;
  } else show_title(name);
  image = picture_of(name + "-link");
  link.SetImage(image);
  link.SetPosition(Math.Int(middle_x - image.GetWidth() / 2), under + LINK_Y[page], 20);
  show_page();
}

fun ask_password(prompt, typed) {
  if (asking == 0 || page == 1) open_page(0);
  else if (typed > 0) show_title("password");
  global.typed_now = typed;
  tabs = 0;
  for (place = 0; place < typed; place++) if (is_tab[place]) tabs = tabs + 1;
  global.is_on_link = tabs % 2;
  show_link();
  count = Math.Min(typed - tabs, MOST_DOTS);
  for (place = 0; place < MOST_DOTS; place++) {
    dot[place].SetPosition(Math.Int(middle_x - count * 7 + 3 + place * 14), under + FIELD_Y + 13, 21);
    if (place < count) dot[place].SetOpacity(1);
    else dot[place].SetOpacity(0);
  }
}
Plymouth.SetDisplayPasswordFunction(ask_password);

# The last letter of each group checks the others: see system/src/recovery_key.rs. These two count as it
# does, in the field with 16 elements.
fun without_carry(one, other) {
  rest_one = one + 0;
  rest_other = other + 0;
  sum = 0;
  for (bit = 8; bit >= 1; bit = bit / 2) {
    if (rest_one >= bit) {
      rest_one = rest_one - bit;
      if (rest_other >= bit) rest_other = rest_other - bit;
      else sum = sum + bit;
    } else if (rest_other >= bit) {
      rest_other = rest_other - bit;
      sum = sum + bit;
    }
  }
  return sum;
}
fun twice(one) {
  if (one < 8) return one * 2;
  return without_carry(one * 2 - 16, 3);
}
fun check_of(group) {
  first = key_typed[group * GROUP];
  second = key_typed[group * GROUP + 1];
  third = key_typed[group * GROUP + 2];
  fourth = key_typed[group * GROUP + 3];
  result = without_carry(group, twice(first));
  result = without_carry(result, without_carry(twice(second), second));
  result = without_carry(result, twice(twice(third)));
  return without_carry(result, without_carry(twice(twice(fourth)), fourth));
}

fun ask_key(prompt, typed) {
  if (asking == 0 || page == 0) open_page(1);
  length = typed.Length();
  tabs = 0;
  count = 0;
  for (at = 0; at < length; at++) {
    letter_typed = typed.CharAt(at);
    if (letter_typed == TAB) tabs = tabs + 1;
    else if (key_number[letter_typed] >= 0 && count < GROUPS * GROUP) {
      key_typed[count] = key_number[letter_typed] + 0;
      count = count + 1;
    }
  }
  global.is_on_link = tabs % 2;
  global.letters_now = count;
  group = Math.Int(count / GROUP);
  global.has_mistake = 0;
  if (count > 0 && count % GROUP == 0) {
    if (check_of(group - 1) != key_typed[count - 1]) global.has_mistake = 1;
  }
  if (has_mistake) show_title("key-mistake");
  else if (length > 0) show_title("key");
  for (place = 0; place < GROUPS; place++) {
    if (has_mistake && place == group - 1) box[place].SetImage(box_mistake_image);
    else if (has_mistake == 0 && place == group) box[place].SetImage(box_now_image);
    else box[place].SetImage(box_image);
  }
  for (place = 0; place < GROUPS * GROUP; place++) {
    if (place < count) {
      in_box = Math.Int(place / GROUP);
      key_letter[place].SetImage(key_image[key_typed[place]]);
      key_letter[place].SetPosition(box_x[in_box] + 23 + (place % GROUP) * 17, box_y[in_box] + 6, 21);
      key_letter[place].SetOpacity(1);
    } else key_letter[place].SetOpacity(0);
  }
  show_link();
}
Plymouth.SetDisplayQuestionFunction(ask_key);

# Says whether a key counts. Of a recovery key only its own letters do, without the dashes, and only until
# there is a mistake. It goes on when all of it is there.
fun validate(typed, more) {
  if (more == TAB) {
    # A click chooses the line, also when Tab has done it already.
    if (was_clicked && is_on_link) return 0;
    is_tab[typed_now] = 1;
    return 1;
  }
  if (more == "\\n") {
    if (is_on_link) {
      global.is_turning = 1;
      return 1;
    }
    if (page == 0) return 1;
    if (letters_now == GROUPS * GROUP && has_mistake == 0) return 1;
    global.shaking = 0.4;
    return 0;
  }
  if (is_on_link) return 0;
  if (page == 0) {
    is_tab[typed_now] = 0;
    return 1;
  }
  if (key_number[more] >= 0) {
    if (has_mistake == 0 && letters_now < GROUPS * GROUP) return 1;
    global.shaking = 0.4;
  }
  return 0;
}
Plymouth.SetValidateInputFunction(validate);

fun back_to_normal() {
  if (is_turning) global.answers = 0;
  else global.answers = answers + asking;
  global.asking = 0;
  if (is_turning == 0) show_page();
}
Plymouth.SetDisplayNormalFunction(back_to_normal);

# Plymouth knows no mouse. A small program tells where it is, as four numbers from 0 to 63: across and its
# rest, down and its rest. The last one is always sent. It also types the Tab and the Enter of a click.
pointer = Sprite(Image("pointer.png"));
pointer.SetOpacity(0);
for (i = 0; i < 64; i++) {
  across["mouse-a" + i] = i;
  across_rest["mouse-b" + i] = i;
  down["mouse-c" + i] = i;
  down_rest["mouse-d" + i] = i;
}
mouse_a = 32;
mouse_b = 0;
mouse_c = 32;
fun hear(status) {
  if (status == "mouse-click") global.was_clicked = 1;
  if (across[status] >= 0) global.mouse_a = across[status];
  if (across_rest[status] >= 0) global.mouse_b = across_rest[status];
  if (down[status] >= 0) global.mouse_c = down[status];
  if (down_rest[status] >= 0) {
    global.has_mouse = 1;
    global.mouse_x = Math.Int((mouse_a * 64 + mouse_b) / 4095 * (Window.GetWidth() - 1));
    global.mouse_y = Math.Int((mouse_c * 64 + down_rest[status]) / 4095 * (Window.GetHeight() - 1));
    # The tip of the arrow is a little inside of its picture.
    pointer.SetPosition(mouse_x - 1, mouse_y - 1, 30);
    pointer.SetOpacity(asking);
    show_link();
  }
}
Plymouth.SetUpdateStatusFunction(hear);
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
