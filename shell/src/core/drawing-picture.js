/**
 * A picture that is being drawn: its layers, and every step back. Whatever changes dots goes
 * through `edit` or `begin`, which keep the squares from before, and whatever changes the layers
 * themselves goes through `arrange`. The canvases stay with the processor: a stroke reads and
 * writes small parts all the time, and an old computer has nothing else.
 */
import { layersFor, pack, Past, roomFor, sizeOf, tilesIn, areaOf, unpack } from './drawing.js';

export function makeSheet(width, height) {
  const canvas = new OffscreenCanvas(width, height);
  return { canvas, ink: canvas.getContext('2d', { willReadFrequently: true }) };
}

/** Dots that change together with a canvas get another version, so only those are written again. */
const versions = new WeakMap();
let lastCanvas = Date.now();
export function versionOf(canvas) {
  if (!versions.has(canvas)) versions.set(canvas, { id: ++lastCanvas, count: 1 });
  const { id, count } = versions.get(canvas);
  return `${id}-${count}`;
}
const isNew = (canvas) => {
  versionOf(canvas);
  versions.get(canvas).count++;
};

/**
 * Reading one dot makes the browser paint what it only noted so far. Otherwise it holds on to the
 * canvas that was drawn from, and copies all of it as soon as that one changes.
 */
export const settleInk = (ink) => ink.getImageData(0, 0, 1, 1);

const back = { left: 'right', right: 'left', across: 'across', upright: 'upright' };
let lastId = 0;

export class Picture {
  layers = [];
  active = 0;

  /** `paper` is the color below all layers, or null when one can look through the picture. */
  constructor(width, height, paper = '#ffffff', memory = globalThis.navigator?.deviceMemory) {
    this.room = roomFor(memory);
    this.past = new Past(this.room.past);
    Object.assign(this, { width, height, paper });
    this.layers = [this.newLayer('Layer 1')];
    this.active = this.layers[0].id;
  }

  newLayer(name, values = {}) {
    const sheet = makeSheet(this.width, this.height);
    return { id: ++lastId, name, isShown: true, opacity: 1, ...sheet, ...values };
  }
  get layer() {
    return this.layers.find(({ id }) => id === this.active);
  }
  get canAdd() {
    return this.layers.length < layersFor(this.width, this.height, this.room);
  }
  /** The name for one more layer. */
  get nextName() {
    const taken = this.layers.map(({ name }) => Number(/^Layer (\d+)$/.exec(name)?.[1] ?? 0));
    return `Layer ${Math.max(0, ...taken) + 1}`;
  }

  /* ---------- Dots ---------- */

  readTile(ink, at) {
    const { data } = ink.getImageData(...areaOf(at, this.width, this.height));
    return pack(new Uint32Array(data.buffer));
  }

  begin(layer = this.layer) {
    return { kind: 'dots', layer: layer.id, tiles: new Map(), bytes: 0 };
  }
  /** Has to be called before anything in this part changes. */
  touch(step, part) {
    const { ink } = this.layers.find(({ id }) => id === step.layer);
    for (const { at } of tilesIn(part, this.width, this.height)) {
      if (step.tiles.has(at)) continue;
      const tile = this.readTile(ink, at);
      step.tiles.set(at, tile);
      step.bytes += sizeOf(tile) + 64;
    }
  }
  finish(step) {
    if (!step.tiles.size) return;
    isNew(this.layers.find(({ id }) => id === step.layer).canvas);
    this.past.add(step);
  }
  /** Puts everything back that a step has changed so far. */
  takeBack(step) {
    if (step.tiles.size) this.swap(step);
  }
  /** `paint(ink)` changes something in these parts. Outside of their squares nothing arrives. */
  edit(parts, paint) {
    const { layer } = this;
    const { ink } = layer;
    const step = this.begin(layer);
    for (const part of parts) this.touch(step, part);
    for (const at of step.tiles.keys()) {
      ink.save();
      ink.beginPath();
      ink.rect(...areaOf(at, this.width, this.height));
      ink.clip();
      paint(ink);
      ink.restore();
    }
    settleInk(ink);
    this.finish(step);
  }

  /* ---------- Layers ---------- */

  get state() {
    const { width, height, paper, active, layers } = this;
    return { width, height, paper, active, layers: layers.map((layer) => ({ ...layer })) };
  }
  /** What is only alive for a step back. */
  bytesOf({ width, height, layers }) {
    const used = new Set(this.layers.map(({ canvas }) => canvas));
    return 200 + layers.filter(({ canvas }) => !used.has(canvas)).length * width * height * 4;
  }
  arrange(change) {
    const { state } = this;
    change();
    this.past.add({ kind: 'list', state, bytes: this.bytesOf(state) });
  }

  addLayer() {
    this.arrange(() => this.putAbove(this.newLayer(this.nextName)));
  }
  putAbove(layer) {
    this.layers.splice(this.layers.findIndex(({ id }) => id === this.active) + 1, 0, layer);
    this.active = layer.id;
  }
  copyLayer(name) {
    const { isShown, opacity, canvas } = this.layer;
    this.arrange(() => {
      const copy = this.newLayer(name.slice(0, 40), { isShown, opacity });
      copy.ink.drawImage(canvas, 0, 0);
      this.putAbove(copy);
    });
  }
  removeLayer() {
    if (this.layers.length < 2) return;
    this.arrange(() => {
      const at = this.layers.findIndex(({ id }) => id === this.active);
      this.layers.splice(at, 1);
      this.active = this.layers[Math.max(0, at - 1)].id;
    });
  }
  /** Moves the chosen layer to another place, counted from below. */
  moveLayer(to) {
    const from = this.layers.findIndex(({ id }) => id === this.active);
    if (to === from || to < 0 || to >= this.layers.length) return;
    this.arrange(() => this.layers.splice(to, 0, ...this.layers.splice(from, 1)));
  }
  changeLayer(id, values) {
    this.arrange(() => {
      const at = this.layers.findIndex((layer) => layer.id === id);
      this.layers[at] = { ...this.layers[at], ...values };
    });
  }
  /** Puts the chosen layer onto the one below it. */
  mergeDown() {
    const at = this.layers.findIndex(({ id }) => id === this.active);
    if (at < 1) return;
    this.arrange(() => {
      const [below, above] = this.layers.slice(at - 1, at + 1);
      const both = this.newLayer(below.name);
      for (const { canvas, opacity, isShown } of [below, above]) {
        both.ink.globalAlpha = isShown ? opacity : 0;
        both.ink.drawImage(canvas, 0, 0);
      }
      both.ink.globalAlpha = 1;
      this.layers.splice(at - 1, 2, both);
      this.active = both.id;
    });
  }
  setPaper(paper) {
    this.arrange(() => (this.paper = paper));
  }

  /* ---------- Size ---------- */

  /** Every layer gets a new sheet, and `paint(ink, canvas)` brings the old one onto it. */
  remake(width, height, paint) {
    this.arrange(() => {
      Object.assign(this, { width, height });
      this.layers = this.layers.map((layer) => {
        const sheet = makeSheet(width, height);
        paint(sheet.ink, layer.canvas);
        return { ...layer, ...sheet };
      });
    });
  }
  /** Cuts off or adds room. The old picture begins at `left` and `top` of the new one. */
  setRoom(width, height, left, top) {
    this.remake(width, height, (ink, canvas) => ink.drawImage(canvas, left, top));
  }
  scaleTo(width, height, isSharp = false) {
    this.remake(width, height, (ink, canvas) => {
      ink.imageSmoothingEnabled = !isSharp;
      ink.imageSmoothingQuality = 'high';
      ink.drawImage(canvas, 0, 0, width, height);
      ink.imageSmoothingEnabled = true;
    });
  }
  /** "left", "right", "across" for left and right, "upright" for top and bottom. */
  turn(how) {
    this.turnNow(how);
    this.past.add({ kind: 'turn', how, bytes: 64 });
  }
  /** In the same canvases, because older steps know them. */
  turnNow(how) {
    const { width, height } = this;
    for (const { canvas, ink } of this.layers) {
      turnSheet(canvas, ink, how);
      isNew(canvas);
    }
    if (how === 'left' || how === 'right') Object.assign(this, { width: height, height: width });
  }

  /* ---------- Back and forth ---------- */

  swap(step) {
    if (step.kind === 'turn') {
      this.turnNow(back[step.how]);
      return { ...step, how: back[step.how] };
    }
    if (step.kind === 'list') {
      const { state } = this;
      const { layers, ...rest } = step.state;
      Object.assign(this, rest, { layers: layers.map((layer) => ({ ...layer })) });
      return { kind: 'list', state, bytes: this.bytesOf(state) };
    }
    const { ink, canvas } = this.layers.find(({ id }) => id === step.layer);
    isNew(canvas);
    const tiles = new Map();
    let bytes = 0;
    for (const [at, tile] of step.tiles) {
      const now = this.readTile(ink, at);
      tiles.set(at, now);
      bytes += sizeOf(now) + 64;
      const [left, top, wide, high] = areaOf(at, this.width, this.height);
      const dots = new Uint8ClampedArray(unpack(tile, wide * high).buffer.slice(0));
      ink.putImageData(new ImageData(dots, wide, high), left, top);
    }
    return { ...step, tiles, bytes };
  }
  go(isBack) {
    const step = this.past.go(isBack, (one) => this.swap(one));
    // Whoever takes back a stroke wants to go on in that layer.
    if (step?.kind === 'dots') this.active = step.layer;
    return Boolean(step);
  }

  /* ---------- Showing ---------- */

  /**
   * Paints everything that can be seen, wherever `ink` is. `live` is what is being drawn and is not
   * in its layer yet: { layer, paint(ink) }. It needs a second sheet as large as the one of `ink`,
   * and `area`, the part of both that counts.
   */
  paint(ink, live, scratch, area) {
    if (this.paper) {
      ink.fillStyle = this.paper;
      ink.fillRect(0, 0, this.width, this.height);
    }
    for (const { id, canvas, opacity, isShown } of this.layers) {
      if (!isShown) continue;
      ink.globalAlpha = opacity;
      if (live?.layer !== id) ink.drawImage(canvas, 0, 0);
      else {
        const other = scratch.ink;
        other.save();
        other.beginPath();
        other.rect(...area);
        other.clip();
        other.clearRect(...area);
        other.setTransform(ink.getTransform());
        other.imageSmoothingEnabled = ink.imageSmoothingEnabled;
        // Nothing of a stroke is outside of the picture.
        other.beginPath();
        other.rect(0, 0, this.width, this.height);
        other.clip();
        other.drawImage(canvas, 0, 0);
        live.paint(other);
        other.restore();
        ink.save();
        ink.resetTransform();
        ink.drawImage(scratch.canvas, ...area, ...area);
        ink.restore();
      }
    }
    ink.globalAlpha = 1;
  }

  /** All layers as one picture. */
  flat(paper = this.paper) {
    const sheet = makeSheet(this.width, this.height);
    if (paper && !this.paper) {
      sheet.ink.fillStyle = paper;
      sheet.ink.fillRect(0, 0, this.width, this.height);
    }
    this.paint(sheet.ink);
    return sheet;
  }
  colorAt([x, y]) {
    const one = makeSheet(1, 1);
    one.ink.translate(-Math.floor(x), -Math.floor(y));
    this.paint(one.ink);
    return one.ink.getImageData(0, 0, 1, 1).data;
  }
}

/** Turns what is on one canvas, in place. */
export function turnSheet(canvas, ink, how) {
  const { width, height } = canvas;
  const old = makeSheet(width, height);
  old.ink.drawImage(canvas, 0, 0);
  const isTurned = how === 'left' || how === 'right';
  // Another size also makes it empty.
  Object.assign(canvas, isTurned ? { width: height, height: width } : { width, height });
  ink.save();
  if (how === 'right') ink.transform(0, 1, -1, 0, height, 0);
  else if (how === 'left') ink.transform(0, -1, 1, 0, 0, width);
  else if (how === 'across') ink.transform(-1, 0, 0, 1, width, 0);
  else ink.transform(1, 0, 0, -1, 0, height);
  ink.drawImage(old.canvas, 0, 0);
  ink.restore();
}

/** Whether every dot of a picture is solid, so white paper can lie below it. */
export function isSolid({ canvas, ink }) {
  for (let top = 0; top < canvas.height; top += 256) {
    const high = Math.min(256, canvas.height - top);
    const { data } = ink.getImageData(0, top, canvas.width, high);
    for (let at = 3; at < data.length; at += 4) if (data[at] !== 255) return false;
  }
  return true;
}
