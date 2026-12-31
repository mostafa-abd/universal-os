import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const image = 'image/config/includes.chroot';
const folder = '/usr/share/universal-os/links';

/** Runs the script of the extension in a page, presses a link there, and says what became of it. */
async function press(link, { how = {}, mode = 'standalone', active = true, answer = true } = {}) {
  const heard = {};
  const result = { handed: [], opened: [], stopped: false };
  const node = {
    tagName: 'A',
    target: '',
    rel: '',
    download: null,
    ...link,
  };
  const { protocol, host } = new URL(node.href);
  Object.assign(node, {
    protocol,
    host,
    relList: { contains: (word) => node.rel.split(' ').includes(word) },
    hasAttribute: (name) => name === 'download' && node.download !== null,
  });
  const page = vm.createContext({
    matchMedia: (query) => ({ matches: query.includes(`display-mode: ${mode}`) }),
    location: { host: 'web.whatsapp.com' },
    navigator: { userActivation: { isActive: active } },
    chrome: {
      runtime: {
        sendMessage: async ({ link: address }) => {
          result.handed.push(address);
          if (answer === 'nobody') throw new Error('nobody listens');
          return answer;
        },
      },
    },
    window: { open: (address, _, features) => result.opened.push([address, features]) },
    addEventListener: (name, act) => (heard[name] = act),
  });
  vm.runInContext(read(`${image}${folder}/links.js`), page);
  const event = {
    button: 0,
    defaultPrevented: false,
    composedPath: () => [{ tagName: 'SPAN' }, node, { tagName: 'BODY' }, {}],
    preventDefault: () => (result.stopped = true),
    ...how,
  };
  await heard[event.button ? 'auxclick' : 'click'](event);
  return result;
}

const outside = { href: 'https://a.example/x?b=1', target: '_blank', rel: 'noopener noreferrer' };
const passed = { handed: ['https://a.example/x?b=1'], opened: [], stopped: true };
const left = { handed: [], opened: [], stopped: false };

test('a link that leaves a web app goes to the desktop', async () => {
  assert.deepEqual(await press(outside), passed);
  assert.deepEqual(await press({ href: outside.href }, { how: { button: 1 } }), passed);
  assert.deepEqual(await press({ href: outside.href }, { how: { ctrlKey: true } }), passed);
});

test('what belongs to the web app stays there', async () => {
  const same = { href: 'https://web.whatsapp.com/help', target: '_blank' };
  assert.deepEqual(await press(same), left);
  assert.deepEqual(await press({ href: outside.href }), left, 'it opens in the same window');
  assert.deepEqual(await press({ ...outside, rel: 'opener' }), left, 'a sign-in answers the app');
  assert.deepEqual(await press({ ...outside, download: '' }), left);
  assert.deepEqual(await press({ ...outside, href: 'mailto:a@b.example' }), left);
  assert.deepEqual(await press(outside, { how: { defaultPrevented: true } }), left);
  assert.deepEqual(await press(outside, { how: { button: 2 } }), left, 'the right button');
  assert.deepEqual(await press(outside, { active: false }), left, 'nobody pressed anything');
});

test('windows with tabs are left alone', async () => {
  assert.deepEqual(await press(outside, { mode: 'browser' }), left);
});

test('without an answer of the desktop, Brave opens the link as before', async () => {
  for (const answer of [false, 'nobody']) {
    const { opened, stopped } = await press(outside, { answer });
    assert.deepEqual([opened, stopped], [[['https://a.example/x?b=1', 'noopener']], true]);
  }
});

test('Brave lets this extension and no other one start the bridge', () => {
  // Brave names an extension after the place of its folder.
  const digits = createHash('sha256').update(folder).digest('hex').slice(0, 32);
  const letters = digits.replace(/./g, (digit) => 'abcdefghijklmnop'[parseInt(digit, 16)]);
  const origin = `chrome-extension://${letters}/`;
  const helper = `${image}/etc/opt/chrome/native-messaging-hosts/org.universal_os.links.json`;
  const { name, path, allowed_origins } = JSON.parse(read(helper));
  assert.deepEqual(allowed_origins, [origin]);
  assert.equal(path, '/usr/libexec/universal-os/bridge');
  assert.ok(read('system/src/handover.rs').includes(`"${origin}"`));
  assert.ok(read(`${image}${folder}/worker.js`).includes(`'${name}'`));
  const start = read(`${image}/usr/libexec/universal-os/browser`);
  assert.ok(start.includes(`with=${folder}\n`) && start.includes('"--load-extension=$with"'));
});
