/** The guide to Google Play, closed and opened again while Android is being downloaded. */
import { answers } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawn, found, node } from './pretend-page.js';

const { runAction } = await import('../shell/src/core/actions.js');
const { initGooglePlay } = await import('../shell/src/apps/google-play.js');
initGooglePlay();
const rest = (time = 40) => new Promise((resolve) => setTimeout(resolve, time));

test(
  'a guide that was opened again goes on when the download is over',
  { timeout: 9000 },
  async () => {
    const size = { download: 1e9, disk: 3e9 };
    let google = false;
    let finish;
    Object.assign(answers, {
      'android.status': () => ({ google, installed: google, busy: false, free: size, play: size }),
      'android.setup': () => new Promise((resolve) => (finish = resolve)),
      'android.number': () => '1234567890',
    });
    found['#layer .play-guide'] = null;
    await runAction('play:guide');
    found['#layer .play-guide'] = node();
    runAction('play:download');
    await rest();
    // "Hide", and then the icon of Google Play.
    found['#layer .play-guide'] = null;
    await rest();
    runAction('play:guide');
    await rest();
    found['#layer .play-guide'] = node();
    google = true;
    finish();
    await rest(2200);
    const last = drawn.at(-1);
    found['#layer .play-guide'] = null;
    assert.match(last, /1234567890/);
  },
);
