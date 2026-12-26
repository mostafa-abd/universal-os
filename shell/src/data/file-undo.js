/**
 * Undo and redo of what was done to files. A step says what changed, by path, and `reverse` in
 * folders.js takes it back and answers with the step for the other direction:
 *
 * { kind: 'moved', from, to }             another name, another folder, or both
 * { kind: 'made', path }                  a new item. Taking it back puts it into the Trash
 * { kind: 'trashed', path, kept }         `kept` is its name in the Trash, and the disk of that
 * { kind: 'removed', path }               a folder that was empty after a move
 * { kind: 'set', path, what, before, after }   tags, an icon or the like
 *
 * Only this list knows it, so it is gone after the desktop starts again.
 */
const MOST = 40;

const past = [];
const future = [];
/** Two changes at once would mix up their steps. */
let busy = false;

/** Remembers a change. `name` is for the menu, such as “Rename”. */
export function remember(name, steps) {
  if (!steps.length || busy) return;
  past.push({ name, steps });
  if (past.length > MOST) past.shift();
  future.length = 0;
}

export const nextUndo = () => (busy ? null : (past.at(-1)?.name ?? null));
export const nextRedo = () => (busy ? null : (future.at(-1)?.name ?? null));

const pathsOf = ({ from, to, path }) => [from, to, path].filter((one) => one !== undefined);
const isWithin = (path, folder) => path === folder || path.startsWith(`${folder}/`);
/** Whether two steps are about the same item, or one about the folder of the other. */
const areTied = (one, other) =>
  pathsOf(one).some((a) => pathsOf(other).some((b) => isWithin(a, b) || isWithin(b, a)));
const nameIn = (step) => pathsOf(step).at(-1).split('/').at(-1);

/** The first failure, by name when there were several items, and how many more there are. */
function problemOf([first, ...others], isOne) {
  if (!first) return '';
  const { step, message } = first;
  const name = nameIn(step);
  const text = isOne || message.includes(`“${name}”`) ? message : `“${name}”: ${message}`;
  return others.length ? `${text} (and ${others.length} more)` : text;
}

/**
 * Takes the last change back, or does it again. The steps go backwards, one after the other, and
 * `reverse(step)` does each of them. One that fails does not stop the others, except those that build
 * on it: a new folder does not go into the Trash with a file in it that could not go back.
 * Answers { name, steps, problem }, or null when there is nothing to do.
 */
export async function goBack(again, reverse) {
  const [from, to] = again ? [future, past] : [past, future];
  const entry = busy ? null : from.pop();
  if (!entry) return null;
  busy = true;
  const steps = [];
  const failed = [];
  for (const step of [...entry.steps].reverse()) {
    const cause = failed.find((one) => areTied(one.step, step));
    if (cause) {
      failed.push({ step, message: cause.message });
      continue;
    }
    try {
      steps.push(await reverse(step));
    } catch ({ message }) {
      failed.push({ step, message });
    }
  }
  busy = false;
  const problem = problemOf(failed, entry.steps.length === 1);
  if (steps.length) to.push({ name: entry.name, steps });
  return { name: entry.name, steps, problem };
}

export function forgetHistory() {
  past.length = 0;
  future.length = 0;
}
