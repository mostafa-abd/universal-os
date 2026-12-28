// A visitor that presses whatever it sees, in no order, for the trial in test-desktop.py. It runs in the page
// of the desktop, after the helpers there. The same seed presses the same things as long as the page is the same.
globalThis.robot ??= (() => {
  const LEAVE =
    /^(power|reset|setup|installer|install|store|android|updates|uninstall|report|people|accounts|check|servers|old-windows|disks?|keys:reset|settings:(ask-)?reset|browser|app-lock|lock|locks|apps?:open|session)(:|$)|reload|sign-?in|language|region|restart/;
  const WORDS = [
    '',
    'أهلًا بالعالم ١٢٣',
    '<b data-action="power:off">x</b>',
    '../..',
    'a\'b"c`${1}',
    '-1',
    '99999999999999999999',
    '🙂'.repeat(5),
    'x'.repeat(3000),
    'NaN',
    '31.02.2026',
    '%s\n\t',
  ];
  const BAD =
    /\b(undefined|NaN|\[object \w+\]|TypeError|ReferenceError|Cannot read|is not a function|os error|No such file|Permission denied)\b/;
  const robot = { steps: [], done: 0, problems: new Map(), english: new Map() };
  let seed = 1;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(random() * list.length)];

  const note = (kind, text, stack = '') => {
    const at = String(stack).match(/:(\d+:\d+)/)?.[1] ?? '';
    const key = `${kind}: ${String(text).slice(0, 220)} ${at}`;
    const old = robot.problems.get(key);
    if (old) old.times += 1;
    else robot.problems.set(key, { times: 1, steps: robot.steps.slice(-4).join(' > ') });
  };
  // The browser says so when a size that changed is reported with the next picture instead of this one.
  // Nothing has failed then, and nobody can see it.
  const isLater = ({ message }) => message.startsWith('ResizeObserver loop completed');
  addEventListener(
    'error',
    (event) => event.message && !isLater(event) && note('error', event.message, event.error?.stack),
  );
  addEventListener('unhandledrejection', ({ reason }) =>
    note('unhandled', reason?.message ?? reason, reason?.stack),
  );
  addEventListener(
    'click',
    (event) => event.target.closest?.('a[href]:not([href^="#"])') && event.preventDefault(),
    true,
  );
  window.open = () => null;
  window.print = () => {};

  const seen = (node) => {
    const box = node.getBoundingClientRect();
    return (
      box.width > 3 &&
      box.height > 3 &&
      box.bottom > 0 &&
      box.right > 0 &&
      box.top < innerHeight &&
      box.left < innerWidth &&
      // A window that fades away takes no press.
      getComputedStyle(node).pointerEvents !== 'none' &&
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    );
  };
  const things = (root) =>
    [
      ...root.querySelectorAll(
        '[data-action],button,input:not([type=file]),select,textarea,[contenteditable=true],[role=button]',
      ),
    ].filter(
      (node) =>
        !node.disabled &&
        seen(node) &&
        !LEAVE.test(node.dataset.action ?? '') &&
        !/^(power|language|region|reset)/.test(node.dataset.value ?? node.dataset.pref ?? ''),
    );

  // An English word of ours inside of an Arabic text: "Document جديد".
  let translated = (word) => word;
  import('./src/core/language.js').then((language) => (translated = language.t)).catch(() => {});
  const isMixed = (text) =>
    /[\u0600-\u06ff]/.test(text) &&
    (text.match(/[A-Z][a-z]{2,}(?: [a-z]+)*/g) ?? []).some((words) => translated(words) !== words);

  const isOwn = (text) => WORDS.some((word) => word.length > 2 && text.includes(word.slice(0, 60)));
  function read() {
    const isArabic = document.documentElement.lang === 'ar';
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const { data, parentElement: parent } = walk.currentNode;
      const text = data.trim();
      if (!text || isOwn(text) || parent.closest('script,style,textarea,.xterm')) continue;
      const where = parent.closest('.window')?.dataset.window ?? parent.closest('[id]')?.id;
      if (BAD.test(text)) note('text', `${text.slice(0, 160)} [${where}]`);
      if (isArabic && /[A-Za-z]{3,}/.test(text) && !/[\u0600-\u06ff]/.test(text) && seen(parent))
        robot.english.set(text.slice(0, 100), where);
      if (
        isArabic &&
        !parent.closest('[dir=auto]:not([data-ours])') &&
        isMixed(text) &&
        seen(parent)
      )
        robot.english.set(text.slice(0, 100), where);
    }
  }

  function touch(node) {
    const { action, value, pref } = node.dataset;
    robot.steps.push(
      `${action ?? node.tagName.toLowerCase()}=${(value ?? pref ?? '').slice(0, 40)}`,
    );
    robot.done += 1;
    const tell = (...names) =>
      names.forEach((name) => node.dispatchEvent(new Event(name, { bubbles: true })));
    if (
      node.matches('input:not([type=checkbox],[type=radio],[type=button],[type=color]),textarea')
    ) {
      node.focus();
      const own = {
        range: [node.min, node.max],
        number: ['', '-5', '1e9', '3'],
        date: ['', '2026-12-26', '0001-01-01', '275760-09-13'],
        time: ['', '23:59'],
      };
      node.value = pick(own[node.type] ?? WORDS);
      tell('input', 'change');
      if (random() < 0.4) press(node, 'Enter');
    } else if (node.tagName === 'SELECT') {
      node.selectedIndex = Math.floor(random() * node.options.length);
      tell('input', 'change');
    } else {
      const [clientX, clientY] = middle(node);
      const at = {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX,
        clientY,
        detail: 1,
        pointerId: 1,
        isPrimary: true,
      };
      if (random() < 0.06)
        return node.dispatchEvent(new MouseEvent('contextmenu', { ...at, button: 2 }));
      for (const name of ['pointerdown', 'mousedown', 'pointerup', 'mouseup'])
        node.dispatchEvent(new (name.startsWith('pointer') ? PointerEvent : MouseEvent)(name, at));
      node.dispatchEvent(new MouseEvent('click', at));
      if (random() < 0.08) node.dispatchEvent(new MouseEvent('dblclick', at));
    }
  }
  const press = (node, key) =>
    node.dispatchEvent(
      new KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true }),
    );

  robot.visit = async (app, seconds, begin) => {
    seed = begin;
    const first = robot.done;
    const own = () =>
      all('#windows > .window').find((win) => win.dataset.window.startsWith(app) && seen(win));
    for (const end = performance.now() + seconds * 1000; performance.now() < end;) {
      if (!own()) {
        act('window:open', app);
        robot.steps.push(`open ${app}`);
        await until(own, 1500);
      }
      const layers = all(
        'dialog[open],[role=dialog],[role=alertdialog],[role=menu],.popover',
      ).filter(seen);
      const root =
        layers.length && random() < 0.85 ? layers.at(-1) : random() < 0.95 ? own() : document.body;
      const list = things(root ?? document.body);
      if (!list.length || random() < 0.04) {
        robot.steps.push('Escape');
        press(document.activeElement ?? document.body, 'Escape');
      } else {
        try {
          touch(pick(list));
        } catch (error) {
          note('thrown', error.message, error.stack);
        }
      }
      await wait(random() < 0.3 ? 0 : 30);
      if (robot.done % 5 === 0) read();
    }
    read();
    return robot.done - first;
  };
  robot.report = () => {
    const said = [...robot.problems].map(
      ([what, { times, steps }]) => `${times} x ${what}  after ${steps}`,
    );
    const english = [...robot.english].map(([text, where]) => `${where} | ${text}`);
    robot.problems.clear();
    robot.english.clear();
    return { said, english };
  };
  return robot;
})();
