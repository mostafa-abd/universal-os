/** What the locked screen can say, for the program that draws it (words.rs of universal-os-lock). */

/** Its own sentences and those of the keeper. "{}" is a number. */
export const lockTexts = [
  'Enter Password',
  'Press Enter',
  'Guest',
  'Caps Lock is on',
  'The password can only contain English letters',
  '1 new message',
  'The password is not correct',
  'Wait {} seconds before you try again',
  'The computer is resting at this time',
  'The time for today has ended',
  'The password of a parent adds {} more minutes',
  'The password cannot be checked at the moment',
  'Try again',
  'Sign in on the main screen',
  'The system no longer responds',
  // A PIN that was forgotten.
  'The PIN can be used after the password was typed once',
  'The PIN is no longer accepted',
  'Type your password',
  'Forgot PIN?',
  'Back',
  'Later',
  'New PIN',
  'New PIN again',
  'With your password, you can choose a new PIN',
  'Choose a new PIN with 4 to 12 digits',
  'A PIN has 4 to 12 digits',
  'This PIN is too easy to guess',
  'Choose another one',
  'The two PINs do not match',
];

/**
 * The texts in the language of the user: { English: own }. Without those that stay the same.
 * `turn` translates a text, and `layouts` are the names of the keyboards.
 */
export function lockWords(turn, layouts = []) {
  // The form of a word that belongs to a large number fits best to a number that is not known.
  const own = (text) => turn(text.replace('{}', '100')).replace('100', '{}');
  const words = [...lockTexts, ...layouts].map((text) => [text, own(text)]);
  // Languages have many forms for "3 messages", so the number stands behind them.
  const [many, ownMany] = ['New messages: {}', own('New messages: {}')];
  if (ownMany !== many) words.push(['{} new messages', ownMany]);
  return Object.fromEntries(words.filter(([text, word]) => word !== text));
}
