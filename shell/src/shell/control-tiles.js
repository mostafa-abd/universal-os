/** What can be in Control Center, in the order of the user. */
import { esc, on } from '../core/dom.js';
import { timeName } from '../core/events.js';
import { isDark, prefs, setPref } from '../core/prefs.js';
import { status, system } from '../core/system.js';
import { symbol } from '../art/icons.js';
import { hasKeyLight } from '../data/key-light.js';
import { automationOf, placeIdOf } from '../data/automation-apps.js';
import { appName } from '../data/apps.js';
import { nowPlaying } from '../data/now-playing.js';
import { modes } from '../data/catalog.js';
import { canFly, isFlying } from './airplane.js';
import { focusTile } from './focus.js';
import { chosenLayouts, currentLayout, layoutName } from './input.js';
import { nightState, turnNight } from '../data/picture.js';
import { cannotChangePicture, mostBrightness } from './picture.js';

const pill = (action, value, name, state, icon, active) =>
  `<button class="glass tile wide" ${on(action, value)} aria-pressed="${active}"><i>${symbol(icon, 2.2)}</i><span>${name}<small>${state}</small></span></button>`;
/** The sign turns it on and off, and the name leads to more. */
const split = (does, name, state, icon, active, leads) =>
  `<div class="glass tile wide split"><button ${on(...does)} aria-label="${name}" aria-pressed="${active}"><i>${symbol(icon, 2.2)}</i></button><button ${on(...leads)}><span>${name}<small>${state}</small></span>${symbol('chevron', 2.4)}</button></div>`;
const round = (action, value, name, icon, active) =>
  `<button class="glass tile" ${on(action, value)} aria-label="${name}" title="${name}" ${active == null ? '' : `aria-pressed="${active}"`}>${symbol(icon, 2)}</button>`;
const slider = (key, name, icon, { least = 0, most = 100, disabled = false, page = '' } = {}) =>
  `<div class="glass tile slider"><div class="name"><label for="cc-${key}">${name}</label>${page ? `<button ${on('controls:page', page)} aria-label="Output and apps" title="Output and apps">${symbol('chevron', 2.4)}</button>` : ''}</div><div class="range">${symbol(icon, 2)}<input id="cc-${key}" type="range" min="${least}" max="${most}" ${disabled ? 'disabled' : ''} data-pref="${key}" value="${prefs[key]}" style="--value:${((prefs[key] - least) / (most - least)) * 100}%">${symbol(icon, 2.8)}</div></div>`;

function player() {
  const { album, playing } = nowPlaying();
  return `<div class="glass tile player"><span class="cover" ${album ? `style="--a:${album.colors[0]};--b:${album.colors[1]}"` : ''}></span><b>${album?.name ?? 'Not Playing'}</b><div>
    <button ${on('playing:step', '-1')} aria-label="Previous">${symbol('prev', 1)}</button>
    <button ${on('playing:toggle')} aria-label="${playing ? 'Pause' : 'Play'}">${symbol(playing ? 'pause' : 'play', playing ? 3.4 : 1)}</button>
    <button ${on('playing:step', '1')} aria-label="Next">${symbol('next', 1)}</button></div></div>`;
}

/* ---------- Radios ---------- */

/** The real radios. A tile without its adapter leads to the settings, which say why. */
function wifi() {
  const list = ['controls:page', 'networks'];
  if (!system)
    return split(
      ['pref:toggle', 'wifi'],
      'Wi-Fi',
      prefs.wifi ? 'Home' : 'Off',
      'wifi',
      prefs.wifi,
      list,
    );
  const { network } = status() ?? {};
  const off = !network?.adapter ? 'No adapter' : !network.wifi || network.locked ? 'Off' : null;
  const text = off ?? (network.name ? esc(network.name) : 'Not connected');
  if (!network?.adapter) return pill('settings:open', 'wifi', 'Wi-Fi', text, 'wifi', false);
  const does = network.locked ? list : ['device:wifi', ''];
  return split(does, 'Wi-Fi', text, 'wifi', !off, list);
}

function bluetooth() {
  const more = ['settings:open', 'bluetooth'];
  if (!system)
    return split(
      ['pref:toggle', 'bluetooth'],
      'Bluetooth',
      prefs.bluetooth ? 'On' : 'Off',
      'bluetooth',
      prefs.bluetooth,
      more,
    );
  const { bluetooth: radio } = status() ?? {};
  const text = !radio?.adapter ? 'No adapter' : radio.on ? 'On' : 'Off';
  if (!radio?.adapter) return pill(...more, 'Bluetooth', text, 'bluetooth', false);
  return split(['device:bluetooth', ''], 'Bluetooth', text, 'bluetooth', Boolean(radio.on), more);
}

function night() {
  const { isOn, at } = nightState(prefs, new Date());
  const text = at == null ? (isOn ? 'On' : 'Off') : `${isOn ? 'Until' : 'From'} ${timeName(at)}`;
  return pill('controls:night', '', 'Night Light', text, 'sunrise', isOn);
}

function turn() {
  for (const [key, value] of Object.entries(turnNight(prefs, new Date()))) setPref(key, value);
}

/* ---------- All tiles ---------- */

/**
 * `size` is how many of the four places in a row it takes. The action "controls:leave" is for what
 * needs the screen for itself.
 */
export const tiles = {
  wifi: { name: 'Wi-Fi', size: 2, draw: wifi },
  player: { name: 'Now Playing', size: 2, draw: player },
  bluetooth: { name: 'Bluetooth', size: 2, draw: bluetooth },
  mode: {
    name: 'Usage Mode',
    size: 2,
    draw: () => pill('settings:open', 'mode', 'Mode', modes[prefs.mode].name, 'star', false),
  },
  stage: {
    name: 'Stage Manager',
    draw: () => round('pref:toggle', 'stageManager', 'Stage Manager', 'stage', prefs.stageManager),
  },
  windows: {
    name: 'Mission Control',
    draw: () => round('mission-control', '', 'Mission Control', 'windows'),
  },
  dark: {
    name: 'Dark Appearance',
    draw: () => round('theme:toggle', '', 'Dark appearance', 'contrast', isDark()),
  },
  lock: { name: 'Lock Screen', draw: () => round('lock', '', 'Lock screen', 'lock') },
  focus: { name: 'Focus', size: 2, draw: focusTile },
  brightness: {
    name: 'Display',
    size: 4,
    draw: () =>
      slider('brightness', 'Display', 'sun', { least: system ? 5 : 0, most: mostBrightness() }),
  },
  keyLight: {
    name: 'Keyboard Light',
    size: 4,
    draw: () => slider('keyLight', 'Keyboard Light', 'keypad', { disabled: !hasKeyLight() }),
    isUseful: hasKeyLight,
  },
  volume: {
    name: 'Sound',
    size: 4,
    draw: () => {
      const none = Boolean(system && !status()?.sound);
      return slider('volume', none ? 'Sound: no output' : 'Sound', 'volume', {
        disabled: none,
        page: system ? 'sound' : '',
      });
    },
  },
  night: { name: 'Night Light', size: 2, draw: night, isUseful: () => !cannotChangePicture() },
  awake: {
    name: 'Keep Awake',
    draw: () => round('pref:toggle', 'keepAwake', 'Keep the display on', 'cup', prefs.keepAwake),
  },
  airplane: {
    name: 'Airplane Mode',
    size: 2,
    draw: () =>
      pill('airplane:toggle', '', 'Airplane', isFlying() ? 'On' : 'Off', 'airplane', isFlying()),
    isUseful: canFly,
  },
  capture: {
    name: 'Screenshot',
    draw: () => round('controls:leave', 'capture:tools', 'Screenshot', 'crop'),
  },
  record: {
    name: 'Record the Screen',
    draw: () => round('controls:leave', 'capture:record', 'Record the screen', 'record'),
  },
  words: {
    name: 'Text from the Screen',
    draw: () => round('controls:leave', 'capture:text', 'Copy text or a QR code', 'scan'),
  },
  color: {
    name: 'Color Picker',
    draw: () => round('controls:leave', 'capture:color', 'Copy a color from the screen', 'drop'),
  },
  layout: {
    name: 'Input Source',
    size: 2,
    draw: () => pill('input:next', '', 'Input', esc(layoutName(currentLayout())), 'keypad', false),
    isUseful: () => chosenLayouts().length > 1,
  },
  battery: {
    name: 'Battery',
    size: 2,
    draw: () => {
      const { charge, state } = status()?.battery ?? {};
      const text = charge == null ? 'No battery' : `${charge}%, ${(state ?? '').toLowerCase()}`;
      return pill('settings:open', 'battery', 'Battery', text, 'power', false);
    },
  },
  calculator: {
    name: 'Calculator',
    draw: () => round('controls:leave', 'launch calculator', 'Calculator', 'calculator'),
  },
  copies: {
    name: 'Clipboard',
    draw: () => round('controls:leave', 'insert:copies', 'Copied items', 'copy'),
  },
  sleep: { name: 'Sleep', draw: () => round('controls:leave', 'power:sleep', 'Sleep', 'moon') },
  off: {
    name: 'Shut Down',
    draw: () => round('controls:leave', 'power:ask-off', 'Shut down', 'power'),
  },
};

/** One that is always there, or that of an automation. */
export function tileOf(id) {
  if (Object.hasOwn(tiles, id)) return tiles[id];
  const automation = automationOf(id);
  if (!automation) return null;
  const name = appName(id);
  const run = `automations:run ${automation.id}`;
  return { name, draw: () => round('controls:leave', run, name, automation.look) };
}

const FIRST =
  'wifi player bluetooth mode stage windows dark lock focus airplane night brightness keyLight volume'.split(
    ' ',
  );

/** Without a radio there is nothing to turn off, for example. */
const usual = () => FIRST.filter((id) => tiles[id].isUseful?.() !== false);

/** Those of the user, without what a newer or older version does not know. */
export function chosenTiles() {
  const list = (prefs.controls ?? usual()).filter(tileOf);
  return [...new Set(list)];
}
export const otherTiles = () => {
  const chosen = chosenTiles();
  return [...Object.keys(tiles), ...prefs.automations.map(placeIdOf)].filter(
    (id) => !chosen.includes(id),
  );
};
export const saveTiles = (list) =>
  setPref('controls', list.join() === usual().join() ? null : list);

export const tileActions = {
  'controls:night': turn,
};
