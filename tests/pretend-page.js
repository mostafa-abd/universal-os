/**
 * A page that takes everything and shows nothing, for tests of what happens behind it. What was
 * drawn is in `drawn`, and `found` names the elements that a test needs.
 */
export const drawn = [];
export const found = {};
/** The listeners of the page: heard.input and so on. */
export const heard = {};

const plain = () => ({
  ...{
    style: { getPropertyValue: () => '', setProperty() {}, removeProperty() {} },
    dataset: {},
    hidden: false,
    childNodes: [],
    attributes: [],
    isConnected: true,
  },
  classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  ...{ append() {}, remove() {}, addEventListener() {}, setAttribute() {}, removeAttribute() {} },
  ...{
    focus() {},
    blur() {},
    select() {},
    animate: () => ({ finished: Promise.resolve() }),
    getAnimations: () => [],
  },
  ...{ matches: () => false, content: { childNodes: [] }, contains: () => false, scrollTo() {} },
  ...{ toggleAttribute() {}, closest: () => null, after() {}, prepend() {}, replaceChildren() {} },
  ...{ querySelector: () => node(), querySelectorAll: () => [], value: '', children: [] },
  decode: async () => {},
  ...{ getAttribute: () => null, hasAttribute: () => false, insertBefore() {}, replaceWith() {} },
  ...{ width: 8, height: 8, elements: {}, setSelectionRange() {}, scrollIntoView() {} },
  getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 100, height: 100 }),
  set innerHTML(html) {
    drawn.push(html);
  },
});
/** `own` can have getters and setters of its own. */
export const node = (own = {}) =>
  Object.defineProperties(plain(), Object.getOwnPropertyDescriptors(own));
class Watcher {
  observe() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
Object.assign(globalThis, {
  ...{ ResizeObserver: Watcher, MutationObserver: Watcher, IntersectionObserver: Watcher },
  ...{ CSS: { supports: () => false, escape: String }, innerWidth: 1200, innerHeight: 800 },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  addEventListener: (event, listener) => (heard[event] ??= []).push(listener),
  getComputedStyle: () => ({ height: '0', transform: 'none', getPropertyValue: () => '' }),
  getSelection: () => ({ rangeCount: 0, anchorNode: null, collapse() {} }),
  requestAnimationFrame: () => 0,
  cancelAnimationFrame() {},
});
globalThis.document = {
  ...{ ...node(), body: node(), documentElement: node(), createElement: () => node() },
  execCommand: () => false,
  // Nothing is being closed or typed in.
  querySelector: (selector) =>
    selector in found ? found[selector] : /:active|:focus/.test(selector) ? null : node(),
  addEventListener: (event, listener) => (heard[event] ??= []).push(listener),
};
