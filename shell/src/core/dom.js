/** Small DOM helpers shared by every module. */
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

/** Escapes text before it goes into a template. */
export const esc = (value) =>
  String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const isSmallScreen = () => innerWidth <= 640;

/** Builds the data attributes that core/actions.js listens for. */
export const on = (action, value = '') => `data-action="${action}" data-value="${esc(value)}"`;

/** Whether a password belongs there, also while it is shown. See shell/secret-fields.js. */
export const isSecret = (field) =>
  Boolean(field?.matches?.('[type=password], .secret-box > input'));
