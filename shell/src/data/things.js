/** What "Bring Your Things" shows: programs and folders from Windows, each with its true state. */
import { inRow, t } from '../core/language.js';

const words = {
  waiting: 'Waiting',
  working: 'Working…',
  ready: 'Ready',
  ask: 'Action required',
  no: 'Not possible',
};

export const wordOf = (state) => words[state] ?? words.waiting;

/** Each program of the package with its state. What was never begun waits. */
export function thingsOf({ package: found, state }) {
  return (found?.programs ?? []).map((program) => {
    const item = state?.items?.[program.id] ?? {};
    return {
      ...program,
      state: words[item.state] ? item.state : 'waiting',
      reason: item.why ?? '',
      look: item.look === true,
      // It only waits for its part on another drive, which comes by itself.
      isLater: (item.later ?? []).some(({ waits }) => waits),
    };
  });
}

/** Everything that was kept: what comes out of the package, and what is still on the old drive. */
export function foldersOf({ package: found, state }) {
  const done = new Map((state?.kept?.paths ?? []).map((path) => [path.from.toLowerCase(), path]));
  return (found?.files ?? [])
    .filter(({ to }) => to)
    .map((folder) => {
      const moved = done.get(folder.from.toLowerCase());
      return {
        ...folder,
        state: moved?.moved ? 'ready' : 'waiting',
        bytes: moved?.moved ? moved.bytes : folder.bytes,
        count: moved?.moved ? moved.files : folder.count,
      };
    });
}

/** What is still on the old drive and stops the last step: nobody decided, or it cannot be read. */
export const leftOf = ({ state }) => state?.kept?.left ?? [];

/** Parts of programs on other drives. They come last, and Windows can be removed before that. */
export const laterOf = ({ package: found, state }) =>
  (found?.programs ?? []).flatMap(({ id, name }) =>
    (state?.items?.[id]?.later ?? []).map((part) => ({ ...part, id, name })),
  );

/** How many names were too long for this system, and have a shorter form now. */
export const shortenedOf = ({ state }) =>
  Object.values(state?.items ?? {}).reduce(
    (all, item) => all + (item.shortened ?? 0),
    state?.kept?.shortened ?? 0,
  );

/** How many bytes have to be freed before the rest fits, rounded up to what a person reads. */
export const shortOf = ({ state }) =>
  state?.short && !state.busy ? Math.ceil(state.short / 1e8) * 1e8 : 0;

/** Whether the window for the last yes makes sense: Windows is still there, and nothing is missing. */
export const mayRemoveWindows = ({ hasWindows, state }) =>
  Boolean(hasWindows && state?.kept?.complete && (!state.busy || state.onlyLater));

/** Whether the password from Windows would bring something that is not here yet. */
export const wantsPassword = ({ package: found, state, unlocked }) =>
  Boolean(found?.locked && !unlocked && (!state?.locked || state.locked.left?.length));

/** Programs that are used in the terminal or only through another one have no window to open. */
const tools = ['git', 'github-cli', 'nodejs', 'claude-code', 'docker', 'python', 'ffmpeg'];
export const opens = (id) => !tools.includes(id);

/**
 * Programs that are web apps here and have no icon yet. Each is added once, so that one which the
 * person removes stays away. `known` holds the ones that were added.
 */
export const pagesToAdd = ({ package: found, state }, known) =>
  (found?.programs ?? []).filter(
    ({ id, page }) =>
      page && !known.includes(id) && ['ready', 'ask'].includes(state?.items?.[id]?.state),
  );

/** Browsers whose sign-ins, passwords and data of sites are opened together. */
const browserIds = ['brave', 'chrome', 'edge', 'chromium'];
export const hasSignIns = ({ id, signin }, isLocked) =>
  Boolean(signin || (isLocked && browserIds.includes(id)));

/** One line for the top. It never says more than what is known. */
/** "~/Documents/Taxes" as the person sees it. What programs saved has a folder that nobody opens by hand. */
export function newPlace(to) {
  const path = to.slice(2);
  if (path.startsWith('.local/share/universal-os/from-windows/')) {
    if (path.endsWith('/AppData')) return t('Data of programs');
    if (path.endsWith('/ProgramData')) return t('Shared data of programs');
  }
  const [first, ...rest] = path.split('/');
  return [t(first), ...rest].join(' › ');
}

export function summary(things, folders, left, later = []) {
  const all = [...things, ...folders];
  if (!all.length) return 'There is nothing to transfer';
  const count = (state) => all.filter((one) => one.state === state).length;
  const ready = count('ready');
  if (ready === all.length && !left.length) return 'Everything is in place';
  const asks = count('ask');
  const parts = [`${ready} of ${all.length} ready`];
  if (asks) parts.push(asks === 1 ? '1 requires your action' : `${asks} require your action`);
  if (count('no')) parts.push(`${count('no')} not possible`);
  if (left.length)
    parts.push(
      left.length === 1
        ? '1 item still on the Windows drive'
        : `${left.length} items still on the Windows drive`,
    );
  if (later.length)
    parts.push(
      later.length === 1
        ? '1 part on other drives to follow'
        : `${later.length} parts on other drives to follow`,
    );
  return inRow(parts);
}

/**
 * How far the work is, and which program it is about. The folders come last and are written down
 * together, so until then their bytes say how much of them is here.
 */
export function progressOf(things, folders, copied = 0) {
  const isOver = ({ state, reason, isLater }) =>
    isLater || (state === 'waiting' ? Boolean(reason) : state !== 'working');
  const all = things.length + folders.length;
  const done = [...things, ...folders].filter(isOver).length;
  const wait = folders.filter((one) => !isOver(one));
  const bytes = wait.reduce((sum, one) => sum + (one.bytes ?? 0), 0);
  const part = bytes ? Math.min(copied / bytes, 1) * wait.length : 0;
  return {
    done,
    all,
    percent: all ? Math.floor(((done + part) / all) * 100) : 0,
    now: things.find(({ state }) => state === 'working'),
  };
}

/** Whether there is work that a click on Start would do. */
export const hasWork = (things, folders) =>
  [...things, ...folders].some(
    ({ state, isLater }) => !isLater && (state === 'waiting' || state === 'working'),
  );

/** The browsers that sign-ins and bookmarks can be put into. */
export const targets = (browsers) =>
  browsers.filter(({ installed, speaks }) => installed && speaks).map(({ id, name }) => [id, name]);

/** Browsers that take sign-ins only from an extension, which the person adds. */
export const byHand = (browsers) =>
  browsers
    .filter(({ id, installed, speaks }) => installed && !speaks && id !== 'firefox')
    .map(({ id, name }) => [id, name]);

/** Browsers that can save their sign-ins with the extension. */
export const savers = (browsers) =>
  browsers
    .filter(({ id, installed }) => installed && ['brave', 'chrome', 'edge'].includes(id))
    .map(({ id, name }) => [id, name]);

/** What the person does in the browser, step by step. */
export function handSteps({ way, browserName, page, folder }) {
  const steps = [
    `In ${browserName}, open the address ${page}.`,
    'Turn on “Developer mode”.',
    `Select “Load unpacked” and choose the folder “${folder}” in your home folder.`,
  ];
  return way === 'add'
    ? [
        ...steps,
        'A new page opens. Please enter the password there, and wait until it says that everything is in place.',
      ]
    : [
        ...steps,
        'Open the extension “Move to Universal OS” in the toolbar, choose a password and save the file.',
      ];
}

/** The browsers that bookmarks and history can be read from directly. */
export const sources = (browsers) =>
  browsers
    .filter(({ id, installed, speaks }) => installed && (speaks || id === 'firefox'))
    .map(({ id, name }) => [id, name]);

/** Sentences about what came out of a file with sign-ins, or out of another browser. */
export function resultOf(result) {
  const { bookmarks, history, sites, ended, passwords, siteData, isConfirmed } = result;
  const lines = [];
  // Only the page in that browser knows what was added.
  if (isConfirmed)
    lines.push(
      'You confirmed that your sign-ins were added. Please open your sites and check them.',
    );
  if (bookmarks)
    lines.push(
      `Bookmarks added: ${bookmarks.added}${bookmarks.there ? `. Already present: ${bookmarks.there}` : ''}${bookmarks.refused ? `. Not accepted by the browser: ${bookmarks.refused}` : ''}.`,
    );
  if (history)
    lines.push(
      `Pages added to the history: ${history.added}. They are listed with the current time.`,
    );
  if (history?.older) lines.push(`Older pages that were not added: ${history.older}.`);
  if (sites) {
    const good = sites.filter(({ wanted, kept }) => kept === wanted).length;
    lines.push(`Sites with all sign-ins accepted by the browser: ${good} of ${sites.length}.`);
  }
  if (passwords)
    lines.push(
      `Passwords added: ${passwords.added}${passwords.refused ? `. Already present or not accepted by the browser: ${passwords.refused}` : ''}.`,
    );
  if (siteData) lines.push(`The saved data of the sites was not added. ${siteData}.`);
  if (ended) lines.push(`Expired sign-ins that were left out: ${ended}.`);
  return lines.length ? lines : ['There was nothing to add.'];
}

/** The file that can be deleted now. While its sign-ins are nowhere else, nobody is asked to do that. */
export const usedFile = (from, { signins }) => (signins ? from : '');

/** The sites of a file, those with the most in them first, as they are likely to be the important ones. */
export const sitesOf = (sites = []) =>
  [...sites]
    .sort((one, other) => other.wanted - one.wanted || one.site.localeCompare(other.site))
    .map(({ site, wanted, kept, profile = '' }) => ({ site, profile, isWhole: wanted === kept }));

/** How each browser gives its passwords away. The words are those of its own menus. */
const passwordWays = {
  chromium: [
    'Menu › Passwords and autofill › Password Manager › Settings › Download file',
    'Menu › Passwords and autofill › Password Manager › Settings › Import passwords',
  ],
  edge: [
    'Menu › Settings › Passwords › More actions › Export passwords',
    'Menu › Settings › Passwords › More actions › Import passwords',
  ],
  firefox: ['Menu › Passwords › ⋯ › Export passwords', 'Menu › Passwords › ⋯ › Import from a file'],
};

export const passwordWay = (id) => passwordWays[id] ?? passwordWays.chromium;

/** For a browser and for the tests: a made-up computer. */
export const sampleThings = {
  package: {
    made: '2026-01-01T10:00:00Z',
    mark: 'sample',
    locked: true,
    trial: true,
    from: { drive: 'C', serial: '00000000' },
    known: [
      {
        from: 'C:\\Users\\Sam\\AppData\\Local\\Notes\\Local State',
        why: 'Windows locked it for one computer. Please sign in once in this program',
      },
    ],
    programs: [
      { id: 'edge', name: 'Microsoft Edge', data: true, signin: true, bytes: 48_000_000 },
      { id: 'vlc', name: 'VLC', data: true, signin: false, bytes: 90_000 },
      { id: 'telegram', name: 'Telegram Desktop', data: true, signin: false, bytes: 61_000_000 },
      { id: 'notepadpp', name: 'Notepad++', data: true, signin: false, bytes: 14_000_000 },
      { id: 'photoshop', name: 'Photoshop', data: false, signin: false, bytes: 0 },
      { id: 'game', name: 'Sample Game', data: true, signin: false, bytes: 0 },
      {
        id: 'editor',
        name: 'Sample Editor',
        data: false,
        signin: false,
        bytes: 0,
        installer: true,
      },
    ],
    files: [
      {
        from: 'C:\\Users\\Demo\\Downloads',
        to: '~/Downloads',
        bytes: 3_200_000_000,
        count: 214,
        place: 'stays',
      },
    ],
  },
  state: {
    busy: false,
    items: {
      edge: {
        state: 'ask',
        why: 'Please open its sign-ins with the password that you chose in Windows',
        look: false,
      },
      vlc: { state: 'ready', why: '', look: false },
      telegram: {
        state: 'ask',
        why: 'Please open it and check that everything is there',
        look: true,
      },
      editor: {
        state: 'ask',
        why: 'Its files were not found on the Windows drive. Please choose its installer to install it again',
        look: false,
      },
      photoshop: {
        state: 'no',
        why: 'It is only available for Windows. You can use this instead: Photopea or GIMP',
        look: false,
      },
      game: {
        state: 'waiting',
        why: 'A part of this program is still on drive D. It is transferred automatically as soon as there is enough free space',
        look: false,
        later: [
          {
            from: 'D:\\Games\\Sample',
            bytes: 42_000_000_000,
            why: 'It is transferred automatically as soon as there is enough free space',
            waits: true,
          },
        ],
      },
    },
    sites: {},
    kept: {
      paths: [],
      left: [{ from: 'C:\\Holiday.mp4', why: 'No decision has been made about this item yet' }],
      complete: false,
    },
  },
  stays: false,
  problem: null,
};

export const sampleBrowsers = [
  { id: 'brave', name: 'Brave', installed: true, open: false, speaks: true },
  { id: 'edge', name: 'Microsoft Edge', installed: true, open: false, speaks: false },
  { id: 'firefox', name: 'Firefox', installed: true, open: false, speaks: false },
];
