/**
 * The page goes under an app that comes, and can be above it again a moment later. A pointer that
 * only rests on the icon that it pressed seems to come anew then. Nothing may open for it: the page
 * would stay in front, and the app that was asked for would wait behind it in its old size.
 */
let pressed = null;
/** A hand is never quite still. */
const FAR = 4;

export function pressAt({ clientX, clientY }) {
  pressed = { clientX, clientY };
}

/** Whether the pointer still rests where it pressed last. */
export function restsOnPress({ clientX, clientY }) {
  if (pressed && Math.hypot(clientX - pressed.clientX, clientY - pressed.clientY) > FAR)
    pressed = null;
  return pressed !== null;
}
