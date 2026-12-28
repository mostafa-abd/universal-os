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
    hint: 'Password or recovery key',
    wrong: 'Wrong password. Try again.',
    upgrade: 'Upgrading. This can take an hour. Leave the computer on.',
  },
  ar: {
    hint: 'كلمة السر أو مفتاح الاسترداد',
    wrong: 'كلمة السر غير صحيحة. حاول مجددًا.',
    upgrade: 'جارٍ الترقية. قد يستغرق ذلك ساعة. اترك الحاسوب قيد التشغيل.',
  },
};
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
      shape.style.cssText = 'position:fixed;left:20px;top:20px;${css}';
      shape.innerHTML = ${JSON.stringify(html)};
      document.body.append(shape);`);
    await picture(name, await run(`return box(document.querySelector('#shape'))`), 0);
  };
  await part('pointer', POINTER, 'line-height:0');
  // Pictures of text, so the start image needs no fonts. Each language has its own.
  for (const [language, texts] of Object.entries(TEXTS))
    for (const [name, text] of Object.entries(texts))
      await part(
        `${name}-${language}`,
        `<div dir="auto">${text}</div>`,
        `white-space:nowrap;text-align:center;font:400 13px/22px var(--font, Inter), Inter, sans-serif;color:${name === 'wrong' ? '#ff6961' : '#ffffff99'}`,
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
    field.SetX(field_x + Math.Int(Math.Sin(shaking * 42) * shaking * 28));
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

# The password of an encrypted disk takes the place of the bar.
field = Sprite(Image("field.png"));
field_x = Math.Int(middle_x - 120);
field.SetPosition(field_x, bar_y - 15, 20);
field.SetOpacity(0);
dot_image = Image("dot.png");
MOST_DOTS = 14;
for (i = 0; i < MOST_DOTS; i++) {
  dot[i] = Sprite(dot_image);
  dot[i].SetOpacity(0);
}

# The line under the field. After an answer, the same question again means that it was wrong.
hint_image = picture_of("hint");
wrong_image = picture_of("wrong");
line = Sprite();
asking = 0;
answers = 0;
fun show_line(image) {
  line.SetImage(image);
  line.SetPosition(Math.Int(middle_x - image.GetWidth() / 2), bar_y + 30, 20);
}

# Plymouth knows no mouse. A small program (system/src/bin/universal-os-pointer) tells where it is, as
# four numbers from 0 to 63: across and its rest, down and its rest. The last one is always sent.
pointer = Sprite(Image("pointer.png"));
pointer.SetOpacity(0);
has_mouse = 0;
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
  if (across[status] >= 0) global.mouse_a = across[status];
  if (across_rest[status] >= 0) global.mouse_b = across_rest[status];
  if (down[status] >= 0) global.mouse_c = down[status];
  if (down_rest[status] >= 0) {
    global.has_mouse = 1;
    # The tip of the arrow is a little inside of its picture.
    pointer.SetPosition(
      Math.Int((mouse_a * 64 + mouse_b) / 4095 * (Window.GetWidth() - 1)) - 1,
      Math.Int((mouse_c * 64 + down_rest[status]) / 4095 * (Window.GetHeight() - 1)) - 1,
      30
    );
    pointer.SetOpacity(asking);
  }
}
Plymouth.SetUpdateStatusFunction(hear);

fun show_bar(visible) {
  track.SetOpacity(visible);
  fill.SetOpacity(visible);
  field.SetOpacity(1 - visible);
  line.SetOpacity(1 - visible);
  pointer.SetOpacity(has_mouse * (1 - visible));
}

fun ask_password(prompt, typed) {
  show_bar(0);
  if (asking == 0) {
    global.asking = 1;
    if (answers > 0) {
      show_line(wrong_image);
      global.shaking = 0.4;
    } else show_line(hint_image);
  } else if (typed > 0) show_line(hint_image);
  count = Math.Min(typed, MOST_DOTS);
  for (i = 0; i < MOST_DOTS; i++) {
    dot[i].SetPosition(Math.Int(middle_x - count * 7 + 3 + i * 14), bar_y - 2, 21);
    if (i < count) dot[i].SetOpacity(1);
    else dot[i].SetOpacity(0);
  }
}
Plymouth.SetDisplayPasswordFunction(ask_password);

fun back_to_normal() {
  show_bar(1);
  global.answers = answers + asking;
  global.asking = 0;
  for (i = 0; i < MOST_DOTS; i++) dot[i].SetOpacity(0);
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
