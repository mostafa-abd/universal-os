/** Panes about accounts, networks, safety, printers, storage and energy, and what each needs to start. */
import {
  connectionPane,
  initConnectionPane,
  knownPane,
  openConnectionPane,
} from './connection-pane.js';
import {
  permissionPane,
  permissionsPane,
  initPermissionsPane,
  openPermissionsPane,
} from './permissions-pane.js';
import { accountsPane, initAccountsPane, openAccountsPane } from './accounts-pane.js';
import { disksPane, initDisksPane, openDisksPane } from './disks-pane.js';
import { energyPane, initEnergyPane, openEnergyPane } from './energy-pane.js';
import { firewallPane, initFirewallPane, openFirewallPane } from './firewall-pane.js';
import { fitPane, initFitPane, loadFit } from './fit-part.js';
import { initModePane, modePane, openModePane } from './mode-pane.js';
import { checkPane, initNetworkCheck, openCheckPane } from './network-check.js';
import { initNetworkPane, networkPane, openNetworkPane } from './network-pane.js';
import { initPrintersPane, openPrintersPane, printerPane, printersPane } from './printers-pane.js';
import { initPasswordsPane, openPasswordsPane, passwordsPane } from './passwords-pane.js';
import {
  appFilesPane,
  appPhotosPane,
  appReachPane,
  initAppFilesPane,
  openAppFilesPane,
} from './app-files-pane.js';
import { initPrivacyPane, openPrivacyPane, privacyPane } from './privacy-pane.js';
import { initFillPane } from './fill-pane.js';
import { initRestPane, openRestPane, restPane } from './rest-pane.js';
import { initSharingPane, openSharingPane, sharingPane } from './sharing-pane.js';
import { initSoundCheck, openSoundCheck, soundCheckPane } from './sound-check.js';
import { initStartupPane, openStartupPane, startupPane } from './startup-pane.js';
import { initStoragePane, openStoragePane, storagePane } from './storage-pane.js';
import { thingsPane } from './things.js';
import { initVpnPane, openVpnPane, vpnPane } from './vpn-pane.js';
import { initWarden } from './warden.js';
import { initWifiDialogs } from './wifi-dialogs.js';

/** These explain themselves in a browser too. */
export const morePanes = {
  accounts: accountsPane,
  connection: connectionPane,
  'known-networks': knownPane,
  vpn: vpnPane,
  firewall: firewallPane,
  'network-check': checkPane,
  'sound-check': soundCheckPane,
  fit: fitPane,
  printers: printersPane,
  printer: printerPane,
  rest: restPane,
  storage: storagePane,
  startup: startupPane,
  things: thingsPane,
  disks: disksPane,
  sharing: sharingPane,
  privacy: privacyPane,
  passwords: passwordsPane,
  'app-files': appFilesPane,
  'app-photos': appPhotosPane,
  'app-reach': appReachPane,
  permissions: permissionsPane,
  mode: modePane,
  permission: permissionPane,
};

/** These take over the name of a pane with samples. */
export const realPanes = { network: networkPane, battery: energyPane };

const open = {
  accounts: openAccountsPane,
  network: openNetworkPane,
  connection: openConnectionPane,
  'known-networks': openConnectionPane,
  vpn: openVpnPane,
  firewall: openFirewallPane,
  'network-check': openCheckPane,
  'sound-check': openSoundCheck,
  fit: loadFit,
  printers: openPrintersPane,
  battery: openEnergyPane,
  rest: openRestPane,
  storage: openStoragePane,
  startup: openStartupPane,
  disks: openDisksPane,
  sharing: openSharingPane,
  privacy: openPrivacyPane,
  passwords: openPasswordsPane,
  'app-files': openAppFilesPane,
  'app-photos': openAppFilesPane,
  'app-reach': openAppFilesPane,
  mode: openModePane,
  permission: openPermissionsPane,
};

/** Gets what a pane needs when it opens. */
export const openMorePane = (id) => open[id]?.(id);

/** `paneOf` says which pane is open, or null. */
export function initMorePanes(paneOf) {
  initWarden();
  initAccountsPane();
  initWifiDialogs();
  initConnectionPane();
  initNetworkPane();
  initVpnPane();
  initFirewallPane();
  initNetworkCheck();
  initSoundCheck(() => paneOf() === 'sound-check');
  initFitPane();
  initEnergyPane();
  initFillPane();
  initRestPane(() => paneOf() === 'rest');
  initStoragePane();
  initStartupPane();
  initDisksPane(() => paneOf() === 'disks');
  initSharingPane();
  initPrivacyPane();
  initPasswordsPane();
  initAppFilesPane();
  initModePane();
  initPermissionsPane();
  initPrintersPane(() => ['printers', 'printer'].includes(paneOf()));
}
