/** Screenshots: where pictures and recordings of the screen go, and what is on them. */
import { esc } from '../core/dom.js';
import { prefs } from '../core/prefs.js';
import { system } from '../core/system.js';
import { placeName, placeOfKind } from '../data/places.js';
import { button, group, heading, intro, row, select, toggle } from './settings-rows.js';

export const capturePane = () =>
  intro('capture', 'Pictures and recordings of the screen, a window or an area.') +
  group(
    select('captureTo', 'Save pictures to', [
      ['folder', esc(placeName(placeOfKind('screenshots')))],
      ['clipboard', 'Clipboard'],
    ]),
    prefs.captureTo === 'clipboard'
      ? ''
      : toggle(
          'captureCopy',
          'Also copy pictures',
          'Paste them in any app right after taking them',
        ),
    row('Folders', button('settings:open', 'places', 'Change…'), 'For pictures and recordings'),
    select(
      'captureTimer',
      'Timer',
      [
        ['0', 'None'],
        ['5', '5 seconds'],
        ['10', '10 seconds'],
      ],
      'For pictures and recordings that start with the tools',
    ),
    toggle(
      'captureSmall',
      'Show a small picture afterwards',
      'Click it to draw on it, or drag it into an app',
    ),
    toggle('captureClick', 'Play a sound'),
    toggle('capturePointer', 'Show the pointer', 'The pointer is always shown in recordings'),
  ) +
  heading('Recordings') +
  group(
    toggle('captureSound', 'Record the sound of the computer'),
    toggle('captureMicrophone', 'Record the microphone'),
  ) +
  heading('Start') +
  group(
    row('Tools', button('capture:tools', '', 'Open the Tools')),
    row('Keys', button('settings:open', 'keyboard', 'Show Shortcuts')),
  ) +
  (system ? '' : '<p class="setting-note">A browser cannot take pictures of the screen.</p>');
