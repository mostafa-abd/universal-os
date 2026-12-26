/**
 * Brings a part of the page up to date with new markup and keeps every element that is
 * still there. So a switch slides to its new side, and nothing flickers or loses focus.
 */
export function patch(parent, html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  patchChildren(parent, template.content);
}

function patchChildren(old, next) {
  const before = [...old.childNodes].filter((node) => !node.dataset?.extra);
  const after = [...next.childNodes];
  if (after.some((node) => node.dataset?.key)) return patchByKey(old, before, after);
  after.forEach((node, i) => {
    const current = before[i];
    if (!current) old.append(node);
    else if (current.nodeName !== node.nodeName) current.replaceWith(node);
    else if (node.nodeType === Node.ELEMENT_NODE) patchElement(current, node);
    else if (current.data !== node.data) current.data = node.data;
  });
  before.slice(after.length).forEach((node) => node.remove());
}

/** Children with a `data-key` are found again by it, wherever they moved. */
function patchByKey(old, before, after) {
  const known = new Map(before.map((node) => [node.dataset?.key, node]));
  const used = new Set();
  const result = after.map((node) => {
    const current = node.dataset?.key && known.get(node.dataset.key);
    if (!current) return node;
    used.add(current);
    patchElement(current, node);
    return current;
  });
  before.filter((node) => !used.has(node)).forEach((node) => node.remove());
  // What an app put there itself is no part of the order and stays where it is.
  const skipExtra = (node) => (node?.dataset?.extra ? skipExtra(node.nextSibling) : node);
  let place = skipExtra(old.firstChild);
  for (const node of result) {
    if (place === node) place = skipExtra(node.nextSibling);
    else old.insertBefore(node, place);
  }
}

const FIELDS = 'input, textarea, select, [contenteditable]';

/**
 * The field of Settings in which somebody writes. Settings reads those when they are left, and draws
 * itself again meanwhile: the battery loses a percent, or the keyboard changes from English to Arabic.
 */
let written = null;
/** These tell a change with every digit, so somebody still writes there after it. */
const CLOCKS = '[type="time"], [type="date"]';
const listen = (event, listener) => globalThis.document?.addEventListener(event, listener, true);
listen('input', ({ target }) => {
  written = target.matches?.('.setting-field') || target.matches?.(CLOCKS) ? target : null;
});
listen('change', ({ target }) => {
  if (!target.matches?.(CLOCKS)) written = null;
});
listen('focusout', () => (written = null));
/** A time without its minutes has no value yet, and only `badInput` says that something is there. */
const isWritten = (field) =>
  field === document.activeElement && (field === written || Boolean(field.validity?.badInput));

function patchElement(old, next) {
  // Equal markup needs no work, unless it holds something a person may have typed.
  if (old.isEqualNode(next) && !next.matches(FIELDS) && !next.querySelector(FIELDS)) return;
  for (const { name } of [...old.attributes])
    if (!next.hasAttribute(name)) old.removeAttribute(name);
  for (const { name, value } of [...next.attributes])
    if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  patchChildren(old, next);
  // What a person typed or picked is not in the markup, so it is set by hand.
  if (isWritten(old)) return;
  if (old.matches('input')) {
    old.value = next.value;
    old.checked = next.checked;
  } else if (old.matches('select')) old.value = next.value;
}
