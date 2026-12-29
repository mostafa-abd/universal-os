/**
 * The address that the maker gave the Wi-Fi adapter. A router can have a list of the devices that it
 * admits, and this address is what has to be in that list.
 */
import { registerActions } from '../core/actions.js';
import { on } from '../core/dom.js';
import { status, system } from '../core/system.js';
import { notify } from './notifications.js';

export const ownAddress = () =>
  system ? (status()?.network?.address?.wifi ?? '') : 'A4:4E:31:0C:12:7F';

export const addressText = () => `<bdi dir="ltr" data-ours>${ownAddress()}</bdi>`;
export const copyAddress = on('address:copy');

/** For the dialog of a network that did not accept this computer. */
export const addressNote = () =>
  ownAddress()
    ? `<small class="own-address"><span>If the router admits only devices on its list, add this address there:</span> ${addressText()}<button type="button" class="text-button" ${copyAddress}>Copy</button></small>`
    : '';

export function initOwnAddress() {
  registerActions({
    'address:copy': () =>
      navigator.clipboard.writeText(ownAddress()).then(
        () => notify('settings', 'Copied', 'The address of this computer was copied.'),
        () => notify('settings', 'Copy', 'The address was not copied'),
      ),
  });
}
