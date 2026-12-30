import { prefs } from '../core/prefs.js';
import { item, line } from './menu.js';

/** What a right click has everywhere in the menu bar. */
export const barItems = () =>
  item('Hide Menu Bar Automatically', 'bar:toggle-hide', '', { checked: prefs.barHide }) +
  item('Hide Dock Automatically', 'dock:toggle-hide', '', { checked: prefs.dockHide }) +
  line +
  item('Menu Bar Settings…', 'settings:open', 'menu-bar');
