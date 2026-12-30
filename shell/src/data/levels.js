/** What the keys for the sound make of the volume, all in percent. */

const STEP = 6;
/** Sound that comes back when nobody knows how loud it was. */
const USUAL = 40;

/**
 * The volume after a key: 'louder', 'quieter' or 'mute'. `kept` is the one from before the sound was
 * turned off. The key for mute brings it back, and so does the one for louder.
 */
export function volumeAfter(key, now, kept) {
  if (key === 'mute') return now ? 0 : kept || USUAL;
  if (key === 'louder') return Math.min(100, (now || kept) + STEP);
  return Math.max(0, now - STEP);
}
