/**
 * Where the icons on the desktop are, with no DOM. A place is [x, y], the top left corner of an
 * icon in pixels of the screen. `area` is { left, top, right, bottom }, the part of the screen that
 * is free for icons, and `cell` is { width, height }, the room that one icon takes. New icons
 * come from the top right, one below the other, as on a Mac.
 */

/** The room for one icon of this size, with a name of two lines. */
export const cellFor = (size) => ({ width: Math.max(92, size + 38), height: size + 50 });

const countOf = (area, cell) => ({
  columns: Math.max(1, Math.floor((area.right - area.left) / cell.width)),
  rows: Math.max(1, Math.floor((area.bottom - area.top) / cell.height)),
});

const placeOfCell = (column, row, area, cell) => [
  area.right - (column + 1) * cell.width,
  area.top + row * cell.height,
];

/** All cells, in the order in which new icons fill them. */
export function cells(area, cell) {
  const { columns, rows } = countOf(area, cell);
  return Array.from({ length: columns * rows }, (_, i) =>
    placeOfCell(Math.floor(i / rows), i % rows, area, cell),
  );
}

/** Two icons are in each other's way when one covers a third of the other. */
const collide = ([ax, ay], [bx, by], cell) =>
  Math.abs(ax - bx) < cell.width * 0.67 && Math.abs(ay - by) < cell.height * 0.67;
const isFree = (place, taken, cell) => !taken.some((other) => collide(place, other, cell));
const distance = ([ax, ay], [bx, by]) => (ax - bx) ** 2 + (ay - by) ** 2;

/** The nearest free cell, or the nearest one at all when every cell is taken. */
export function snap(place, taken, area, cell) {
  const near = cells(area, cell).sort((a, b) => distance(a, place) - distance(b, place));
  return near.find((one) => isFree(one, taken, cell)) ?? near[0];
}

/** An icon that would be outside comes back into view. */
export const keepInside = ([x, y], area, cell) => [
  Math.round(Math.max(area.left, Math.min(x, area.right - cell.width))),
  Math.round(Math.max(area.top, Math.min(y, area.bottom - cell.height))),
];

/**
 * Gives every icon in `keys` its place: the one it had, or the next free cell. One of `back`, such as
 * a disk that was away, only gets its old place when nothing else lies there by now. Returns an
 * object with the place of each.
 */
export function layOut(keys, places, area, cell, back = []) {
  const result = {};
  const taken = [];
  const put = (key, place) => {
    result[key] = place;
    taken.push(place);
  };
  const known = (key) => keepInside(places[key], area, cell);
  for (const key of keys) if (places[key] && !back.includes(key)) put(key, known(key));
  for (const key of keys)
    if (places[key] && back.includes(key) && isFree(known(key), taken, cell)) put(key, known(key));
  const all = cells(area, cell);
  let next = 0;
  for (const key of keys) {
    if (result[key]) continue;
    while (next < all.length && !isFree(all[next], taken, cell)) next++;
    // When the screen is full, the others lie on the last cell, each a bit further.
    const over = Object.keys(result).length % 6;
    const [x, y] = all[next] ?? all.at(-1);
    put(key, next < all.length ? [x, y] : keepInside([x - over * 8, y - over * 8], area, cell));
  }
  return result;
}

/** Puts icons where others were dropped: the first at `place`, and the next ones around it. */
export function dropAround(keys, places, place, area, cell, isSnapped) {
  const result = { ...places };
  for (const key of keys) {
    const taken = Object.keys(result)
      .filter((other) => other !== key)
      .map((other) => result[other]);
    const own = keepInside(place, area, cell);
    result[key] = isSnapped || !isFree(own, taken, cell) ? [...snap(own, taken, area, cell)] : own;
  }
  return result;
}

/** Moves icons together by the same way. With `isSnapped` each goes to the nearest free cell. */
export function shift(keys, places, [dx, dy], area, cell, isSnapped) {
  const result = { ...places };
  const moved = new Set(keys);
  const taken = Object.keys(places)
    .filter((key) => !moved.has(key))
    .map((key) => places[key]);
  for (const key of keys.filter((one) => places[one])) {
    const [x, y] = places[key];
    const wanted = keepInside([x + dx, y + dy], area, cell);
    result[key] = isSnapped ? snap(wanted, taken, area, cell) : wanted;
    if (isSnapped) taken.push(result[key]);
  }
  return result;
}

/** Every icon goes to the nearest cell, those that are nearly there first. */
export function cleanUp(places, area, cell) {
  const all = cells(area, cell);
  const off = (key) => Math.min(...all.map((one) => distance(one, places[key])));
  const taken = [];
  const result = {};
  for (const key of Object.keys(places).sort((a, b) => off(a) - off(b))) {
    result[key] = snap(places[key], taken, area, cell);
    taken.push(result[key]);
  }
  return result;
}

/**
 * Places for a screen of another size. Icons on the left keep their distance to the left edge and
 * the others to the right one, so a tidy column stays one. Sizes are [width, height].
 */
export function carryOver(places, from, to) {
  const entries = Object.entries(places).map(([key, [x, y]]) => [
    key,
    [x < from[0] / 2 ? x : x + to[0] - from[0], y],
  ]);
  return Object.fromEntries(entries);
}

const byName = (a, b) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/** How files are sorted, on the desktop and in Files. `kindOf` says in words what a file is. */
export const sorts = {
  name: () => byName,
  kind: (kindOf) => (a, b) => kindOf(a).localeCompare(kindOf(b)) || byName(a, b),
  date: () => (a, b) => (b.modified ?? b.created) - (a.modified ?? a.created) || byName(a, b),
  size: () => (a, b) => (b.bytes ?? -1) - (a.bytes ?? -1) || byName(a, b),
};
