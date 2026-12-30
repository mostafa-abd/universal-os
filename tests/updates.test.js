import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prefs } from '../shell/src/core/prefs.js';
import { newsBetween, readNews, wordsOf } from '../shell/src/data/news.js';
import {
  describeEvent,
  describeFound,
  describeUpdates,
  nameOfSystem,
  nameOfVersion,
} from '../shell/src/data/updates.js';

// The country decides how dates and numbers are written.
prefs.region = 'US';

test('the state of the updates is said in words', () => {
  assert.equal(describeUpdates(null).text, 'Searching…');
  assert.match(describeUpdates({ running: true, step: 'download' }).detail, /Downloading/);
  assert.equal(describeUpdates({ checked: 1 }).text, 'Up to date');
  assert.equal(describeUpdates({}).text, 'Not checked yet');
});

test('a helper that does not answer is said, whatever was known before', () => {
  assert.equal(describeUpdates(null, true).text, 'Not available');
  assert.match(describeUpdates({ checked: 1, restart: true }, true).detail, /does not respond/);
});

test('a restart and a problem are never hidden', () => {
  assert.equal(describeUpdates({ checked: 1, restart: true }).text, 'Restart to finish');
  const failed = describeUpdates({ checked: 1, error: 'Debian could not be reached' });
  assert.equal(failed.text, 'Not finished');
  assert.match(failed.detail, /Debian could not be reached\./);
});

test('updates that wait after going back say until when', () => {
  const { text, detail } = describeUpdates({ checked: 1, waits: 1798640000 });
  assert.equal(text, 'Paused');
  assert.match(detail, /wait until Dec 30/);
});

test('the part that was not updated is named, also before a restart', () => {
  const missed = 'Universal OS itself could not be updated';
  const partly = describeUpdates({ checked: 1, missed });
  assert.equal(partly.text, 'Partly up to date');
  assert.match(partly.detail, /^Universal OS itself could not be updated\. Last checked/);
  const restart = describeUpdates({ checked: 1, missed, restart: true });
  assert.equal(restart.text, 'Restart to finish');
  assert.match(restart.detail, /itself could not be updated\.$/);
});

test('the version of the system comes from its package', () => {
  assert.equal(nameOfSystem('0.2.0'), 'Version 0.2.0, an early test version');
  assert.match(nameOfSystem('0.2.0+git202612231010.5c0d2f5'), /^Version 0\.2\.0 \(git.*5c0d2f5\)/);
  assert.equal(nameOfSystem('1.0.0'), 'Version 1.0.0');
  assert.equal(nameOfSystem(undefined), 'Version not known');
});

test('versions are named by their time', () => {
  assert.match(nameOfVersion('2026-12-23_09-10-05'), /update of Dec 23, 2026.*9:10/);
  assert.equal(nameOfVersion('something'), 'something');
});

test('each reason for waiting is said', () => {
  const found = { version: '0.3.0+git1', count: 4, bytes: 42_300_000 };
  const text = 'Universal OS 0.3.0 and 3 other parts of the system, 42 MB to download';
  assert.equal(describeFound(found), text);
  assert.equal(describeFound({ version: null, count: 1, bytes: 0 }), '1 part of the system');
  const ready = describeUpdates({ checked: 1, found, automatic: false });
  assert.equal(ready.text, 'Update ready');
  assert.match(ready.detail, /42 MB to download\. Last checked/);
  const say = (more) => describeUpdates({ checked: 1, ...more });
  assert.match(say({ held: 'battery' }).detail, /connected to power/);
  assert.match(say({ held: 'metered', found }).detail, /charged by use/);
  assert.equal(say({ waits: 1798640000, why: 'night' }).text, 'Tonight');
  assert.match(say({ waits: 1798640000, why: 'pause' }).detail, /^Updates are paused until Dec 30/);
  assert.match(say({ waits: 1798640000, why: 'failed' }).detail, /failed on this computer/);
});

test('an update that failed says so, also when a restart is needed', () => {
  const error =
    'The update could not be finished (x). After a restart, the previous version runs again';
  assert.equal(describeUpdates({ checked: 1, error, restart: true }).text, 'Not finished');
  const undone = {
    time: 5,
    text: 'The last update was interrupted, so the previous version is running',
  };
  assert.deepEqual(describeUpdates({ checked: 1, undone }), {
    text: 'Undone',
    detail: `${undone.text}.`,
  });
});

test('the history is told in sentences', () => {
  const say = (event) => describeEvent({ time: 1798640000, ...event }).text;
  assert.equal(
    say({ what: 'update', count: 9, from: '0.1.0', version: '0.2.0' }),
    'Universal OS 0.2.0 was installed',
  );
  assert.equal(
    say({ what: 'update', count: 1, from: '0.2.0', version: '0.2.0' }),
    '1 part of the system was updated',
  );
  assert.match(
    say({ what: 'back', to: '2026-12-23_09-10-05' }),
    /version before the update of Dec/,
  );
  assert.equal(say({ what: 'something new' }), 'Something changed');
});

const changelog = `# Changelog

Text before.

## [Unreleased]

### Added

- Not out yet.

## [0.3.0] - 2027-02-01

### Added

- **Backup** to a USB disk, see \`Settings\`.
  - Also encrypted.

### Fixed

- A [bug](https://example.org).

## [0.2.0] - 2027-01-01

### Added

- Older.

## [0.1.0] - 2026-12-22

- Before there were groups.
`;

test('what is new is read from the changelog', () => {
  const news = readNews(changelog);
  assert.deepEqual(
    news.map(({ version, date }) => [version, date]),
    [
      ['Unreleased', ''],
      ['0.3.0', '2027-02-01'],
      ['0.2.0', '2027-01-01'],
    ],
  );
  assert.deepEqual(news[1].groups[0].items.length, 2);
  const versions = (from, to) => newsBetween(news, from, to).map(({ version }) => version);
  assert.deepEqual(versions('0.2.0', '0.3.0'), ['0.3.0']);
  assert.deepEqual(versions('0.1.0', '0.3.0'), ['0.3.0', '0.2.0']);
  assert.deepEqual(versions('0.2.0+git1', '0.2.0+git2'), ['Unreleased']);
  assert.deepEqual(versions('0.3.0', '0.3.0'), ['0.3.0']);
  assert.deepEqual(readNews(''), []);
  assert.deepEqual(wordsOf(news[1].groups[0].items[0]), [
    { text: 'Backup', strong: true },
    { text: ' to a USB disk, see Settings.', strong: false },
  ]);
  assert.equal(wordsOf(news[1].groups[1].items[0])[0].text, 'A bug.');
});
