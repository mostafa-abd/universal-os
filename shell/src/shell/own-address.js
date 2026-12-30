/**
 * The address that the maker gave the Wi-Fi adapter. A router can have a list of the devices that it
 * admits, and this address is what has to be in that list. The dialogs that ask for a network show it.
 */
import { status, system } from '../core/system.js';

export function addressNote() {
  const address = system ? status()?.network?.address?.wifi : 'A4:4E:31:0C:12:7F';
  if (!address) return '';
  return `<small class="own-address"><span>If the router admits only devices on its list, this address has to be there. It is the same as in Windows:</span> <bdi dir="ltr" data-ours>${address}</bdi></small>`;
}
