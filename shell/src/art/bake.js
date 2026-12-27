/**
 * Turns icons into plain points, once each. A drawing has shadows and many shapes, and every part
 * of the screen that changes would draw it again. Points cost almost nothing.
 *
 * Until an icon is ready its drawing is shown, so nothing ever waits for this.
 */

/** Larger than any icon on the screen, and a size that halves well for the small ones. */
const SIZE = 128;
/** Searching the stores brings many icons. The oldest ones make room, and are drawn again if needed. */
const MOST = 400;

const ready = new Map();
const waiting = new Map();
let isWorking = false;

const idle = () =>
  new Promise((done) =>
    globalThis.requestIdleCallback
      ? requestIdleCallback(done, { timeout: 200 })
      : setTimeout(done, 30),
  );

const PATIENCE = 8000;
const wait = (time) => new Promise((done) => setTimeout(done, time));

/** One slow site must not hold up the other icons, so this always comes to an end. */
function load(address) {
  return new Promise((done, fail) => {
    const image = new Image();
    // Without this the points of a picture from a site can be shown, but not read.
    if (address.startsWith('https:')) image.crossOrigin = 'anonymous';
    image.onload = () => done(image);
    image.onerror = () => fail(new Error('This picture cannot be read'));
    setTimeout(() => fail(new Error('This picture takes too long')), PATIENCE);
    image.src = address;
  });
}

function canvasOf(side) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  return [canvas, canvas.getContext('2d', { willReadFrequently: true })];
}

async function finish(canvas) {
  const points = canvas.toDataURL();
  // Known to the browser before it is used, so that no icon is empty for a moment. A page that is
  // not on the screen may never finish `decode`.
  const image = await load(points);
  await Promise.race([image.decode().catch(() => null), wait(200)]);
  return points;
}

async function work() {
  if (isWorking) return;
  isWorking = true;
  while (waiting.size) {
    await idle();
    // The newest ones first, because they are on the screen now.
    const [key, { make, show }] = [...waiting].at(-1);
    // What cannot be turned into points stays as it is, and is not tried again.
    const points = await make().catch(() => null);
    waiting.delete(key);
    ready.set(key, points);
    if (ready.size > MOST) ready.delete(ready.keys().next().value);
    if (points) show(points);
  }
  isWorking = false;
}

function pointsOf(key, make, show) {
  if (ready.has(key)) return ready.get(key);
  if (globalThis.document?.createElement && !waiting.has(key)) {
    waiting.set(key, { make, show });
    work();
  }
  return null;
}

const side = () => SIZE * Math.min(2, Math.ceil(devicePixelRatio));

/** The points of a drawing, or the drawing itself until they are there. */
export const baked = (address) =>
  pointsOf(
    address,
    async () => {
      const [canvas, pen] = canvasOf(side());
      pen.drawImage(await load(address), 0, 0, canvas.width, canvas.height);
      return finish(canvas);
    },
    (points) => {
      for (const shown of document.querySelectorAll('img.icon'))
        if (shown.getAttribute('src') === address) shown.src = points;
    },
  ) ?? address;

/* ---------- Pictures from outside ---------- */

/** How often each site did not let us read a picture. After the second time nobody asks it again. */
const refused = new Map();
const siteOf = (url) => (url.startsWith('https:') ? new URL(url).host : '');

async function loadFrom(site, address) {
  try {
    const picture = await load(address);
    refused.set(site, -Infinity);
    return picture;
  } catch (error) {
    refused.set(site, (refused.get(site) ?? 0) + 1);
    throw error;
  }
}

globalThis.addEventListener?.('online', () => {
  refused.clear();
  for (const [key, points] of ready) if (!points) ready.delete(key);
});

/**
 * Where the picture is in its square, and whether it covers it: { x, y, width, height, full }, in
 * parts of its side. `points` are red, green, blue and alpha of `side` × `side` points.
 */
export function measure(points, side) {
  const alpha = (x, y) => points[(y * side + x) * 4 + 3];
  let [left, top, right, bottom, count] = [side, side, -1, -1, 0];
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) {
      if (alpha(x, y) < 40) continue;
      count++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  if (!count) return null;
  const [width, height] = [right - left + 1, bottom - top + 1];
  // A square with round corners is a tile already. A round picture covers 78 percent of its square.
  const isTile = count / (width * height) > 0.92 && Math.abs(width - height) <= side * 0.04;
  const box = { x: left, y: top, width, height };
  return {
    ...Object.fromEntries(Object.entries(box).map(([key, value]) => [key, value / side])),
    full: isTile && Math.max(width, height) >= side * 0.6,
  };
}

const LOOK = 64;

/** Draws the picture so that it covers the tile, or stands in the middle of it. */
function place(pen, picture, side, { x, y, width, height, full }) {
  const [w, h] = [picture.naturalWidth || SIZE, picture.naturalHeight || SIZE];
  const long = Math.max(w, h);
  // In points of the picture. It was measured in the middle of a square.
  const from = [x * long - (long - w) / 2, y * long - (long - h) / 2, width * long, height * long];
  const goal = (full ? 58 : 45) / 64;
  const scale = (goal * side) / Math.max(from[2], from[3]);
  const size = [from[2] * scale, from[3] * scale];
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(picture, ...from, (side - size[0]) / 2, (side - size[1]) / 2, ...size);
}

/** The icons on the screen that are still drawn with this picture, each with the part that shows it. */
const shownWith = (url) =>
  [...document.querySelectorAll('svg.icon')]
    .map((shown) => [shown, shown.querySelector('.app-picture')])
    .filter(([, part]) => part?.getAttribute('href') === url);

/**
 * The whole icon of an app from outside as points: the tile, its picture and the light. Null until
 * it is ready, and for good when its site does not allow it. `read` gets pictures from this
 * computer. `color` makes it one of the icons in the color of the theme. A `small` one leaves
 * room for the tile around it, whatever its shape is.
 */
export function bakedPicture(key, { url, full, below, above, outline, gray, color, small, read }) {
  if (refused.get(siteOf(url)) > 1 && siteOf(url)) return null;
  const make = async () => {
    const address = url.startsWith('file:') ? await read(url) : url;
    const picture = await loadFrom(siteOf(url), address);
    const [w, h] = [picture.naturalWidth || SIZE, picture.naturalHeight || SIZE];
    const [, sample] = canvasOf(LOOK);
    const fit = LOOK / Math.max(w, h);
    sample.drawImage(picture, (LOOK - w * fit) / 2, (LOOK - h * fit) / 2, w * fit, h * fit);
    const box = measure(sample.getImageData(0, 0, LOOK, LOOK).data, LOOK);
    if (!box) {
      // The engine took it without an error, but nothing of it is to be seen.
      for (const [, part] of shownWith(url)) part.dispatchEvent(new Event('error'));
      throw new Error('This picture is empty');
    }
    if (small) box.full = false;

    const [layer, art] = canvasOf(side());
    const unit = layer.width / 64;
    const put = () => place(art, picture, layer.width, full ? { ...box, full } : box);
    if (gray || color) art.filter = 'grayscale(1)';
    put();
    if (color) {
      // Another hue, but white stays white and black stays black. It also fills what was empty.
      art.filter = 'none';
      art.globalCompositeOperation = 'color';
      art.fillStyle = color;
      art.fillRect(0, 0, layer.width, layer.height);
      art.globalCompositeOperation = 'destination-in';
      put();
    }

    const [canvas, pen] = canvasOf(layer.width);
    pen.drawImage(await load(below), 0, 0, canvas.width, canvas.height);
    pen.save();
    pen.scale(unit, unit);
    pen.clip(new Path2D(outline));
    pen.setTransform(1, 0, 0, 1, 0, 0);
    if (!box.full && !full) {
      pen.shadowColor = '#00000040';
      pen.shadowBlur = 2.2 * unit;
      pen.shadowOffsetY = 0.9 * unit;
    }
    pen.drawImage(layer, 0, 0);
    pen.restore();
    pen.drawImage(await load(above), 0, 0, canvas.width, canvas.height);
    return finish(canvas);
  };
  const show = (points) => {
    for (const [shown] of shownWith(url)) {
      const image = new Image();
      Object.assign(image, { className: 'icon', src: points, alt: '', draggable: false });
      shown.replaceWith(image);
    }
  };
  return pointsOf(key, make, show);
}
