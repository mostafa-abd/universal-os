/** Icons that the user brings along: which picture in a folder is meant for which app. */

/** Other names that such pictures often have, by our app. */
const OTHER = {
  files: ['finder', 'file manager', 'explorer'],
  apps: ['launchpad', 'app launcher'],
  browser: ['brave browser', 'safari'],
  messages: ['imessage'],
  phone: ['facetime', 'iphone mirroring'],
  mail: ['mail', 'apple mail'],
  voice: ['voice memos'],
  stickies: ['stickies'],
  fonts: ['font book'],
  writer: ['pages'],
  tables: ['numbers'],
  slides: ['keynote'],
  pdf: ['preview'],
  editor: ['textedit'],
  archives: ['archive utility'],
  automations: ['shortcuts', 'automator'],
  player: ['quicktime player', 'quicktime', 'tv'],
  store: ['app store'],
  activity: ['activity monitor'],
  past: ['time machine'],
  settings: ['system preferences', 'settings', 'preferences'],
  scanner: ['image capture'],
  drawing: ['freeform'],
};

export const isIconFile = (name) => /\.(png|svg|webp|jpe?g|ico|icns)$/i.test(name);

/** "Google-Chrome_icon (1) 512x512@2x.png" is "googlechrome". */
export const plain = (name) =>
  name
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .toLowerCase()
    .replace(/\(\d+\)|@\dx|\d{2,4}x\d{2,4}|\b(?:icon|macos|big sur|app icon)\b|_icon\b/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '');

/**
 * `apps` are [id, name] and `files` are [{ name, path }]. Answers with Map(id → path). The own name
 * of an app counts before the other ones.
 */
export function matchIcons(apps, files) {
  const byName = new Map();
  for (const { name, path } of files) {
    const key = plain(name);
    if (isIconFile(name) && key && !byName.has(key)) byName.set(key, path);
  }
  const found = new Map();
  for (const [id, name] of apps) {
    const names = [name, ...(Object.hasOwn(OTHER, id) ? OTHER[id] : [])].map(plain);
    const hit = names.find((one) => byName.has(one));
    if (hit) found.set(id, byName.get(hit));
  }
  return found;
}

const PNG = [0x89, 0x50, 0x4e, 0x47];

/** The largest picture in an icon file of a Mac, as bytes, or null. Pages cannot read such files. */
export function pictureInIcns(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 16 || view.getUint32(0) !== 0x69636e73) return null;
  let best = null;
  for (let at = 8; at + 8 <= bytes.length;) {
    const length = view.getUint32(at + 4);
    if (length < 8 || at + length > bytes.length) break;
    const part = bytes.subarray(at + 8, at + length);
    if (PNG.every((sign, place) => part[place] === sign) && part.length > (best?.length ?? 0))
      best = part;
    at += length;
  }
  return best;
}
