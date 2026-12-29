/**
 * The keys of a keyboard. `code` is the place of a key, as browsers name it. In shortcuts a key is
 * written as its sign, such as ⇥ or T. The bridge knows the same signs, see system/src/keys.rs.
 */
const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((letter) => [`Key${letter}`, letter]);
const digits = [...'0123456789'].map((digit) => [`Digit${digit}`, digit]);
const functions = Array.from({ length: 17 }, (_, i) => [`F${i + 1}`, `F${i + 1}`]);
const pad = [...'0123456789'].map((digit) => [`Numpad${digit}`, `Num${digit}`]);

/** code → the sign in shortcuts. */
export const signs = Object.fromEntries([
  ...letters,
  ...digits,
  ...functions,
  ...pad,
  ['Comma', ','],
  ['Period', '.'],
  ['Slash', '/'],
  ['Backslash', '\\'],
  ['BracketLeft', '['],
  ['BracketRight', ']'],
  ['Semicolon', ';'],
  ['Quote', "'"],
  ['Minus', '-'],
  ['Equal', '+'],
  ['Backquote', '`'],
  ['ArrowUp', '↑'],
  ['ArrowDown', '↓'],
  ['ArrowLeft', '←'],
  ['ArrowRight', '→'],
  ['Backspace', '⌫'],
  ['Delete', '⌦'],
  ['Enter', '↩'],
  ['Tab', '⇥'],
  ['Space', 'Space'],
  ['Escape', '⎋'],
  ['Home', '↖'],
  ['End', '↘'],
  ['PageUp', '⇞'],
  ['PageDown', '⇟'],
  ['Insert', 'Insert'],
  ['PrintScreen', 'Print'],
  ['ScrollLock', 'ScrollLock'],
  ['Pause', 'Pause'],
  ['ContextMenu', 'Menu'],
  ['NumpadDecimal', 'Num.'],
  ['NumpadDivide', 'Num/'],
  ['NumpadMultiply', 'Num*'],
  ['NumpadSubtract', 'Num-'],
  ['NumpadAdd', 'Num+'],
  ['NumpadEnter', 'NumEnter'],
  ['AudioVolumeUp', 'VolumeUp'],
  ['AudioVolumeDown', 'VolumeDown'],
  ['AudioVolumeMute', 'Mute'],
  ['BrightnessUp', 'BrightnessUp'],
  ['BrightnessDown', 'BrightnessDown'],
  ['MediaPlayPause', 'Play'],
  ['MediaTrackNext', 'NextTrack'],
  ['MediaTrackPrevious', 'LastTrack'],
  // Browsers have no name for these. The bridge knows them by the same words.
  ['KeyLight', 'KeyLight'],
  ['KeyLightUp', 'KeyLightUp'],
  ['KeyLightDown', 'KeyLightDown'],
  ['BluetoothKey', 'BluetoothKey'],
  ['WiFiKey', 'WiFiKey'],
  ['AirplaneKey', 'AirplaneKey'],
  ['LaunchApp2', 'CalculatorKey'],
  ['LaunchApp1', 'FilesKey'],
  ['ComputerKey', 'ComputerKey'],
  ['LaunchMail', 'MailKey'],
  ['BrowserHome', 'HomeKey'],
  ['BrowserSearch', 'SearchKey'],
  ['MusicKey', 'MusicKey'],
]);

/** Signs that a reader may not know are shown as words. */
const words = {
  '⇥': 'Tab',
  '↩': 'Enter',
  '⎋': 'Esc',
  '⌫': 'Backspace',
  '⌦': 'Delete',
  '↖': 'Home',
  '↘': 'End',
  '⇞': 'Page Up',
  '⇟': 'Page Down',
  '⇪': 'Caps Lock',
  Print: 'Print Screen',
  ScrollLock: 'Scroll Lock',
  VolumeUp: 'Volume Up',
  VolumeDown: 'Volume Down',
  BrightnessUp: 'Brightness Up',
  BrightnessDown: 'Brightness Down',
  NextTrack: 'Next Track',
  LastTrack: 'Previous Track',
  KeyLight: 'Keyboard Light',
  KeyLightUp: 'Keyboard Light Up',
  KeyLightDown: 'Keyboard Light Down',
  BluetoothKey: 'Bluetooth',
  WiFiKey: 'Wi-Fi',
  AirplaneKey: 'Airplane',
  CalculatorKey: 'Calculator Key',
  FilesKey: 'Files Key',
  ComputerKey: 'Computer Key',
  MailKey: 'Mail Key',
  HomeKey: 'Home Page Key',
  SearchKey: 'Search Key',
  MusicKey: 'Music Key',
  NumEnter: 'Num Enter',
};
export const wordOf = (sign) => words[sign] ?? sign.replace(/^Num(?=[^E]$)/, 'Num ');

/* ---------- The drawn keyboard ---------- */

const named = {
  Escape: 'Esc',
  Backspace: 'Backspace',
  Tab: 'Tab',
  CapsLock: 'Caps',
  Enter: 'Enter',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Ctrl',
  MetaLeft: 'Win',
  MetaRight: 'Win',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  Space: '',
  ContextMenu: 'Menu',
  PrintScreen: 'Prt',
  ScrollLock: 'Scr',
  Pause: 'Brk',
  Insert: 'Ins',
  Home: 'Hm',
  PageUp: 'PgU',
  Delete: 'Del',
  End: 'End',
  PageDown: 'PgD',
  Equal: '=',
  IntlBackslash: '<',
};

/** What is printed on a key. */
export const printOf = (code) => named[code] ?? signs[code] ?? code;

/** The name of a key in a sentence. Two keys with the same print are told apart. */
export function nameOfKey(code) {
  const side = code.match(/^(?:Shift|Control|Meta|Alt)(Left|Right)$/)?.[1];
  const name = {
    Space: 'Space',
    Escape: 'Esc',
    CapsLock: 'Caps Lock',
    MetaLeft: 'Left Windows key',
    MetaRight: 'Right Windows key',
    Home: 'Home',
    Pause: 'Pause',
    PrintScreen: 'Print Screen',
    ScrollLock: 'Scroll Lock',
    Insert: 'Insert',
    Delete: 'Delete',
    PageUp: 'Page Up',
    PageDown: 'Page Down',
    IntlBackslash: 'the key beside Shift',
    LaunchApp1: words.FilesKey,
    LaunchApp2: words.CalculatorKey,
    LaunchMail: words.MailKey,
    BrowserHome: words.HomeKey,
    BrowserSearch: words.SearchKey,
  }[code];
  if (name) return name;
  return side ? `${side} ${printOf(code)}` : printOf(code);
}

/** Rows of a keyboard with their widths, where 1 is a letter. '' is a gap. */
const row = (text) =>
  text.split(' ').map((part) => {
    const [code, width = '1'] = part.split(':');
    return { code: code === '_' ? '' : code, width: Number(width) };
  });

export const keyboardRows = [
  row(
    'Escape _:1 F1 F2 F3 F4 _:0.5 F5 F6 F7 F8 _:0.5 F9 F10 F11 F12 _:0.25 PrintScreen ScrollLock Pause',
  ),
  row(
    'Backquote Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace:2 _:0.25 Insert Home PageUp',
  ),
  row(
    'Tab:1.5 KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Backslash:1.5 _:0.25 Delete End PageDown',
  ),
  row(
    'CapsLock:1.75 KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Enter:2.25 _:3.25',
  ),
  row(
    'ShiftLeft:2.25 KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight:2.75 _:1.25 ArrowUp _:1',
  ),
  row(
    'ControlLeft:1.25 MetaLeft:1.25 AltLeft:1.25 Space:6.25 AltRight:1.25 MetaRight:1.25 ContextMenu:1.25 ControlRight:1.25 _:0.25 ArrowLeft ArrowDown ArrowRight',
  ),
];
const drawn = keyboardRows.flatMap((keys) => keys.map(({ code }) => code).filter(Boolean));

/** Keys that are not drawn, but can be pressed to choose them. */
const others = [
  'IntlBackslash',
  ...functions.slice(12).map(([code]) => code),
  ...pad.map(([code]) => code),
  'NumpadDecimal',
  'NumpadDivide',
  'NumpadMultiply',
  'NumpadSubtract',
  'NumpadAdd',
  'NumpadEnter',
  'NumLock',
  'LaunchApp2',
  'LaunchApp1',
  'LaunchMail',
  'BrowserHome',
  'BrowserSearch',
];
export const canChange = (code) => drawn.includes(code) || others.includes(code);
