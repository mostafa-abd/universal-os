import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pictureDefaults, toneOf } from '../shell/src/data/picture.js';
import {
  desktopLook,
  filterOf,
  lookFor,
  motions,
  pictureThemes,
  places,
  sharpnesses,
  themeOf,
} from '../shell/src/data/picture-themes.js';

const prefs = { ...pictureDefaults, brightness: 100 };
const look = (more, hasTable = true, bright = 0) =>
  lookFor({ ...prefs, ...more }, { hasTable, bright });

test('without a theme nothing is changed anywhere', () => {
  const { page, video, player, sharp } = look({});
  assert.deepEqual([page, video, sharp], [null, null, 0]);
  assert.deepEqual(player, {
    contrast: 100,
    saturation: 100,
    warm: 0,
    bright: 0,
    sharp: 0,
    motion: 0,
  });
  for (const hasTable of [true, false]) assert.equal(desktopLook(prefs, { hasTable }), '');
});

test('a theme reaches only the place that was chosen', () => {
  const theme = { pictureTheme: 'vivid', pictureSharp: '4k', pictureMotion: 'fluid' };
  const videos = look({ ...theme, pictureWhere: 'videos' });
  assert.equal(videos.page, null);
  assert.equal(videos.video.saturation, 128);
  assert.deepEqual([videos.player.sharp, videos.player.motion], [90, 2]);
  assert.equal(desktopLook({ ...prefs, ...theme }, { hasTable: true }), '');

  const browser = look({ ...theme, pictureWhere: 'browser' });
  assert.equal(browser.video, null, 'the filter of the page is enough');
  assert.equal(browser.page.saturation, 128);
  assert.deepEqual([browser.player.saturation, browser.player.motion], [100, 0]);

  const all = look({ ...theme, pictureWhere: 'all' });
  assert.equal(all.page.saturation, 128);
  assert.equal(all.player.saturation, 128);
});

test('white stays white and light gray stays gray with more contrast', () => {
  for (const [id] of pictureThemes) {
    const [, light = 1] = filterOf(themeOf(id)).match(/brightness\((.+?)\)/) ?? [];
    const { contrast } = themeOf(id);
    const seen = (value) => ((value / 255) * light - 0.5) * (contrast / 100) + 0.5;
    if (contrast < 100) continue;
    assert.ok(Math.abs(seen(255) - 1) < 0.002, id);
    assert.ok(seen(255) - seen(245) >= 10 / 256, `${id}: groups in windows keep their edges`);
  }
});

test('what the graphics do for the whole display is not done twice', () => {
  const all = { ...prefs, pictureTheme: 'game', pictureWhere: 'all' };
  const tone = toneOf(all, { warmth: 0, hasLamp: true });
  assert.deepEqual([tone.contrast, tone.tint], [114, -14]);
  assert.equal(look(all).page.contrast, 100);
  assert.equal(desktopLook(all, { hasTable: true }), 'saturate(1.2)');
  assert.equal(look(all, false).page.contrast, 114);
  assert.equal(
    desktopLook(all, { hasTable: false }),
    'brightness(0.939) contrast(1.14) saturate(1.2)',
  );
  const videos = toneOf({ ...all, pictureWhere: 'videos' }, { warmth: 0, hasLamp: true });
  assert.deepEqual([videos.contrast, videos.tint], [100, 0]);
  const most = toneOf({ ...all, screenContrast: 150 }, { warmth: 0, hasLamp: true });
  assert.equal(most.contrast, 150, 'never more than the bridge takes');
});

test('without a table, the desktop and Player get brighter by themselves', () => {
  assert.equal(desktopLook(prefs, { hasTable: false, bright: 100 }), 'brightness(2)');
  assert.equal(look({ pictureWhere: 'browser' }, false, 60).player.bright, 60);
});

test('an unknown theme is the natural one, and all choices are there', () => {
  assert.equal(filterOf(themeOf('constructor')), '');
  for (const [list, key] of [
    [pictureThemes, 'pictureTheme'],
    [sharpnesses, 'pictureSharp'],
    [motions, 'pictureMotion'],
    [places, 'pictureWhere'],
  ])
    assert.ok(
      list.some(([id]) => id === pictureDefaults[key]),
      key,
    );
});

test('the bridge takes every look, and Brave starts with it', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  for (const [pictureTheme] of pictureThemes) {
    const { page } = look({ pictureTheme, pictureWhere: 'browser' });
    if (page) assert.ok(page.contrast >= 50 && page.contrast <= 150 && page.saturation <= 200);
  }
  const start = read('image/config/includes.chroot/usr/libexec/universal-os/browser');
  assert.match(start, /--load-extension=\$HOME\/\.local\/share\/universal-os\/picture"/);
  assert.match(read('system/src/picture_look.rs'), /\.local\/share\/universal-os\/picture"/);
  // Both sides of Player use the same file.
  assert.match(read('system/src/picture_look.rs'), /"theme\.json"/);
  assert.match(read('player/parts/picture.lua'), /'\/theme\.json'/);
});
