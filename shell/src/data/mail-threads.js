/** Conversations: letters that answer each other stand together, and the newest one is on top. */

/** What the letters of one conversation have in common. Null for a letter without a name. */
export const threadOf = ({ thread, references, id }) => thread || references?.[0] || id || null;

/**
 * The rows of a list with their conversations: [{ ...row, all }]. `all` are the letters of this list
 * that belong together, newest first, and the row is the newest one.
 */
export function inThreads(items) {
  const groups = new Map();
  for (const one of items) {
    const name = threadOf(one);
    // Two accounts can have the same letter.
    const key = name ? `${one.real?.account ?? ''} ${name}` : one;
    const group = groups.get(key);
    if (group) group.push(one);
    else groups.set(key, [one]);
  }
  return [...groups.values()].map((all) => ({
    ...all[0],
    all,
    read: all.every(({ read }) => read),
    flagged: all.some(({ flagged }) => flagged),
    files: all.some(({ files }) => files),
  }));
}

/** Whether it is worth to ask for more letters of the conversation. */
export const mayHaveThread = (letter, items) => {
  const name = threadOf(letter);
  if (!name) return false;
  return Boolean(
    letter.references?.length ||
    letter.answered ||
    letter.thread ||
    items.some((one) => one.id !== letter.id && threadOf(one) === name),
  );
};
