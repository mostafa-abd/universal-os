/** Which app a window of the compositor belongs to. */
import { prefs } from '../core/prefs.js';
import { findApp } from './catalog.js';
import { ANDROID_WINDOW, WINDOWS_WINDOW } from './live-apps.js';
import { officeApps } from './office.js';
import { flathubId } from './store-ids.js';

/** The app behind a name in the dock, by what its windows say about themselves. */
const OWN = {
  browser: ['brave-browser', 'brave'],
  terminal: ['universal-os-terminal', 'foot', 'footclient'],
  player: ['universal-os-player'],
  ...Object.fromEntries(Object.keys(officeApps).map((id) => [id, [`universal-os-${id}`]])),
};

/**
 * Wine names a window after the file of its program. That is "setup.exe", or "setup.tmp" and
 * "_ins5576._mp" for an installer that unpacks itself first and goes on from there.
 */
const OF_WINE = /\.(exe|tmp|scr|pif|_mp)$/;

export function idOfWindow({ app }) {
  const name = app.toLowerCase();
  const own = Object.keys(OWN).find((id) => OWN[id].includes(name));
  if (own) return own;
  const known = prefs.installed.find((id) => {
    const about = findApp(id);
    // Brave names the window of a web app after its site: brave-web.whatsapp.com__-app-web-whatsapp
    const site =
      URL.canParse(about?.page) && about.source === 'web' && new URL(about.page).hostname;
    return (
      flathubId(id)?.toLowerCase() === name ||
      about?.window?.toLowerCase() === name ||
      about?.windows?.some((own) => own.toLowerCase() === name) ||
      (site && name.startsWith(`brave-${site}_`))
    );
  });
  if (known) return known;
  // Android names a window "waydroid." and the package. Apps that belong to Android are not listed.
  if (name.split('.')[0] === 'waydroid') return ANDROID_WINDOW;
  // Installers, and programs that were only started once, are not listed.
  return OF_WINE.test(name) ? WINDOWS_WINDOW : app;
}
