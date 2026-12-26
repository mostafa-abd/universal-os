/** VPN in the menu bar: there as soon as this computer knows one, and filled while one is on. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { onStatus, status, system } from '../core/system.js';
import { connections, loadConnections, onConnections } from '../apps/connection-pane.js';
import { item, line } from './menu.js';
import { showContextMenu } from './context-menu.js';

/** Long enough after the start that nobody waits for it. */
const LATER = 4000;
const known = () => connections().filter(({ kind }) => kind === 'vpn');

function draw() {
  const sign = $('#menu-vpn');
  const active = status()?.network?.vpn ?? [];
  sign.hidden = !known().length && !active.length;
  sign.classList.toggle('on', active.length > 0);
  sign.title = active.length ? `VPN: ${active.join(', ')}` : 'VPN is off';
  sign.setAttribute('aria-label', sign.title);
}

const menu = () =>
  known()
    .map(({ id, name, on: isOn }) =>
      item(esc(name), 'vpn:turn', id, { checked: isOn, isOwn: true }),
    )
    .join('') +
  line +
  item('VPN Settings…', 'settings:open', 'vpn') +
  item('Check the Connection…', 'settings:open', 'network-check');

export function initVpnMenu() {
  if (!system) return;
  $('#menu-wifi').insertAdjacentHTML(
    'beforebegin',
    `<button id="menu-vpn" ${on('vpn:menu')} aria-haspopup="menu" hidden><svg class="symbol" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path class="shield" d="M12 3l7.500 2.800v5.700c0 4.600-3.100 7.800-7.500 9.500-4.400-1.700-7.500-4.900-7.500-9.500V5.800z"/><path class="tick" d="M8.800 12.200l2.300 2.300 4.200-4.700"/></svg></button>`,
  );
  registerActions({
    'vpn:menu': async (_, element) => {
      await loadConnections();
      if (!known().length) return runAction('settings:open', 'vpn');
      const { left, bottom } = element.getBoundingClientRect();
      showContextMenu(left, bottom + 5, menu());
    },
  });
  onConnections(draw);
  onStatus(draw);
  setTimeout(loadConnections, LATER);
}
