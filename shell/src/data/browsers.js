/** Which apps are browsers. The bridge knows them by the same names, see window_pictures.rs. */
const NAMES =
  /brave|chrom|edge|vivaldi|opera|thorium|firefox|librewolf|waterfox|floorp|zen[-_.]browser|mullvad|epiphany|falkon|konqueror/i;

/** An app from the web has a page of its own, and no window for others. */
export const isBrowser = (id) =>
  id === 'browser' || (!String(id).startsWith('web-') && NAMES.test(id));

/**
 * Whether the menu bar and the dock make room for this app while it fills the screen. Browsers get
 * that from the start. `added` and `left` are what was changed in Settings.
 */
export const takesAll = (id, added, left) =>
  !left.includes(id) && (isBrowser(id) || added.includes(id));
