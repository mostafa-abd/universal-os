/**
 * The mail that the browser and the test app show. It answers the same questions as the program
 * behind the shell, so Mail itself does not know the difference. Nothing leaves the page.
 */
import { dayKey } from '../core/events.js';
import { writeCalendar } from './event-files.js';

const DAY = 86_400_000;
const at = (hours, minutes, day = 0) => new Date().setHours(hours, minutes, 0, 0) - day * DAY;

const you = { name: 'You', address: 'you@example.com' };
const from = (name, address) => ({ name, address });

const letter = (uid, sender, time, subject, text, more) => ({
  uid,
  from: sender,
  to: [you],
  cc: [],
  bcc: [],
  time,
  subject,
  text,
  files: [],
  references: [],
  id: `${uid}@example.com`,
  read: false,
  flagged: false,
  ...more,
});

/** An invitation for the day after tomorrow, at three o'clock. */
function sampleInvitation() {
  const organizer = { name: 'Community', address: 'community@example.org' };
  const people = [{ ...you, answer: '' }];
  const event = {
    ...{ uid: 'sample@example.org', title: 'Community meeting', place: 'Video call' },
    ...{ date: dayKey(new Date(at(12, 0, -2))), start: 900, end: 960, repeat: 'never', organizer },
  };
  return writeCalendar([{ ...event, people, noAlerts: true }], { method: 'REQUEST' });
}

const boxes = {
  inbox: [
    letter(
      4,
      from('Community', 'community@example.org'),
      at(9, 45),
      'Invitation: Community meeting',
      'You are invited to this event.\n\nCommunity meeting',
      { calendar: sampleInvitation() },
    ),
    letter(
      3,
      from('Universal OS', 'hello@example.org'),
      at(9, 30),
      'Welcome to the prototype',
      'Thank you for trying the shell.\n\nEverything you see here is a demo. Mail accounts are not connected, and nothing you type leaves this page.',
      {
        read: true,
        html: '<h2>Thank you for trying the shell.</h2><p>Everything you see here is a <b>demo</b>:</p><ul><li>Mail accounts are not connected.</li><li>Nothing you type leaves this page.</li></ul>',
      },
    ),
    letter(
      2,
      from('Test Lab', 'lab@example.org'),
      at(8, 12),
      'Memory plan for old computers',
      'The first bootable image will be measured on a computer with 2 GB of memory.\n\nUntil then, every number in the project is a target and not a result.',
    ),
    letter(
      5,
      from('Community', 'community@example.org'),
      at(19, 10, 1),
      'Re: How to help',
      'Wonderful. The list of what we want to measure is on its way.',
      {
        ...{ references: ['1@example.com', '6@example.com'] },
        unsubscribe: { mail: 'mailto:out@example.org' },
      },
    ),
    letter(
      1,
      from('Community', 'community@example.org'),
      at(16, 5, 1),
      'How to help',
      'Read CONTRIBUTING.md in the repository to get started.\n\nBug reports from old hardware are especially useful.',
    ),
  ],
  drafts: [],
  sent: [
    letter(
      6,
      you,
      at(18, 20, 1),
      'Re: How to help',
      'Thank you. I have two old laptops for the tests.',
      {
        ...{ to: [from('Community', 'community@example.org')], read: true },
        references: ['1@example.com'],
      },
    ),
  ],
  archive: [],
  junk: [],
  trash: [],
};
let last = 6;

const find = ({ box, uid }) => boxes[box].find((one) => one.uid === uid);
const take = ({ box, uid }) => {
  const found = find({ box, uid });
  boxes[box] = boxes[box].filter((one) => one !== found);
  return found;
};

/** The addresses of a field, well enough for samples. */
const people = (text) =>
  text
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [, name, address] = part.match(/^"?(.*?)"?\s*<(.+)>$/) ?? [null, '', part];
      return { name, address };
    });

function add(box, draft) {
  if (draft.draft) take(draft.draft);
  const { subject, text } = draft;
  const [to, cc, bcc] = [draft.to, draft.cc, draft.bcc].map(people);
  boxes[box].unshift(letter(++last, you, Date.now(), subject, text, { to, cc, bcc, read: true }));
  return { box, uid: last };
}

/** Letters of a request: one, several, or all of a mailbox. */
const those = ({ box, uid, uids, all }) =>
  all ? boxes[box].map((one) => one.uid) : (uids ?? [uid]);
const own = new Set();
const titles = { later: 'Later' };

const fits = (one, { from: senders = [], to = [], subject = [], text = [], ...search }) => {
  const has = (field, words) =>
    words.every((word) => field.toLowerCase().includes(word.toLowerCase()));
  const day = (key) => new Date(search[key]).getTime();
  return (
    has(`${one.from.name} ${one.from.address}`, senders) &&
    has(one.to.map(({ name, address }) => `${name} ${address}`).join(' '), to) &&
    has(one.subject, subject) &&
    has(`${one.from.name} ${one.subject} ${one.text}`, text) &&
    (!search.since || one.time >= day('since')) &&
    (!search.before || one.time < day('before')) &&
    (!search.files || one.files.length > 0) &&
    (!search.unread || !one.read) &&
    (!search.flagged || one.flagged)
  );
};
const shortOf = (one) => ({ ...one, preview: one.text, files: one.files.length > 0 });

const answers = {
  accounts: () => [{ id: you.address, ...you }],
  boxes: () =>
    Object.entries(boxes).map(([name, letters]) => ({
      name,
      title: titles[name] ?? name,
      role: own.has(name) ? null : name,
      unread: name === 'inbox' ? letters.filter(({ read }) => !read).length : 0,
    })),
  list({ box, find: text = '', search, flagged, unread }) {
    const wish = search ?? { text: text ? [text] : [] };
    const items = boxes[box].filter(
      (one) => fits(one, wish) && (!flagged || one.flagged) && (!unread || !one.read),
    );
    return { items: items.map(shortOf), count: boxes[box].length, more: false, validity: 1 };
  },
  read: (about) => ({ html: '', ...find(about) }),
  mark(about) {
    for (const uid of those(about)) find({ ...about, uid })[about.mark] = about.on;
  },
  move(about) {
    const into = about.into ?? about.to;
    for (const uid of those(about))
      (boxes[into] ??= []).unshift({ ...take({ ...about, uid }), uid: ++last });
  },
  back({ ids, from: there = 'later', into }) {
    const found = (boxes[there] ?? []).filter(({ id }) => ids.includes(id));
    for (const { uid } of found) {
      const one = { ...take({ box: there, uid }), uid: ++last };
      boxes[into ?? 'inbox'].unshift(into ? one : { ...one, read: false });
      boxes[into ?? 'inbox'].sort((a, b) => b.time - a.time);
    }
    return found.length;
  },
  erase: (about) => those(about).forEach((uid) => void take({ ...about, uid })),
  empty: ({ box }) => void (boxes[box] = []),
  folder({ do: what, title, box }) {
    if (what === 'make') {
      if (boxes[title]) throw new Error('A mailbox with this name already exists');
      boxes[title] = [];
      own.add(title);
      return title;
    }
    const letters = boxes[box];
    delete boxes[box];
    own.delete(box);
    if (what === 'remove') return void boxes.trash.unshift(...letters);
    boxes[title] = letters;
    own.add(title);
    return title;
  },
  thread({ root }) {
    const of = (one) => one.id === root || one.references.includes(root);
    return Object.entries(boxes)
      .filter(([box]) => ['inbox', 'sent', 'archive'].includes(box))
      .flatMap(([box, letters]) =>
        letters.filter(of).map((one) => ({ ...shortOf(one), box, validity: 1 })),
      )
      .sort((a, b) => a.time - b.time);
  },
  source(about) {
    const { from: who, subject, text, id } = find(about);
    return `From: ${who.name} <${who.address}>\nMessage-ID: <${id}>\nSubject: ${subject}\n\n${text}`;
  },
  draft: (draft) => add('drafts', draft),
  send: (draft) => (add('sent', draft), { saved: true }),
};

export async function askSamples(name, about = {}) {
  if (!answers[name])
    throw new Error('This works on Universal OS itself, and not in the prototype.');
  return structuredClone(answers[name](about));
}
