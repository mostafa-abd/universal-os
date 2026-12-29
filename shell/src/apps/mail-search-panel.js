/** The fields for a search with several parts. They write what somebody could also type. */
import { registerActions } from '../core/actions.js';
import { $, on } from '../core/dom.js';
import { searchOf, searchText } from '../data/mail-search.js';
import { esc } from '../core/dom.js';
import { closeLayer, openLayer } from '../shell/overlays.js';

const field = (label, name, value = '', more = '') =>
  `<label>${label}<input name="${name}" value="${esc(value)}" autocomplete="off" spellcheck="false" maxlength="150" ${more}></label>`;
const box = (label, name, isOn) =>
  `<label class="tick"><input type="checkbox" name="${name}" ${isOn ? 'checked' : ''}>${label}</label>`;

export function initMailSearch({ state, findNow }) {
  registerActions({
    'mail:search-panel': () => {
      const now = searchOf(state.search) ?? { text: [state.search] };
      const first = (key) => now[key]?.join(' ') ?? '';
      openLayer(
        `<form class="dialog mail-dialog glass thick" data-form="mail-search" role="dialog" aria-label="Search options"><h2>Search Options</h2>${field('From', 'from', first('from'))}${field('To', 'to', first('to'))}${field('Subject', 'subject', first('subject'))}${field('Contains', 'text', first('text'))}${field('After', 'since', now.since, 'type="date"')}${field('Before', 'before', now.before, 'type="date"')}${box('With attached files', 'files', now.files)}${box('Only unread messages', 'unread', now.unread)}${box('Only flagged messages', 'flagged', now.flagged)}<div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Search</button></div></form>`,
        { dim: true },
      );
      $('[data-form="mail-search"] [name="from"]')?.focus();
    },
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form !== 'mail-search') return;
    const fields = [...target.elements].filter(({ name }) => name);
    const values = fields.map((one) => [
      one.name,
      one.type === 'checkbox' ? one.checked : one.value,
    ]);
    closeLayer();
    findNow(searchText(Object.fromEntries(values)));
  });
}
