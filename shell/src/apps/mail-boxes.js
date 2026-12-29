/** The mailboxes that people make themselves: new ones, other names, and the end of one. */
import { registerActions } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { ask } from '../data/mail-ask.js';
import { notify } from '../shell/notifications.js';
import { closeLayer, openLayer } from '../shell/overlays.js';

const failed =
  (title) =>
  ({ message }) =>
    notify('mail', title, message);

/** Asks for a name. `about` is what the answer is for: { do, account, box }. */
function askTitle(heading, about, value = '') {
  openLayer(
    `<form class="dialog mail-dialog glass thick" data-form="mail-folder" data-about="${esc(JSON.stringify(about))}" role="dialog" aria-label="${heading}"><h2>${heading}</h2><p>A name such as Work / Bills puts it into another mailbox.</p><input name="title" dir="auto" autocomplete="off" spellcheck="false" maxlength="100" value="${esc(value)}" aria-label="Name" required><p class="problem" role="alert"></p><div><button type="button" ${on('layer:close')}>Cancel</button><button class="primary">Save</button></div></form>`,
    { dim: true },
  );
  const field = $('[data-form="mail-folder"] [name="title"]');
  field?.focus();
  field?.select?.();
}

/** `desk` is what Mail lends, see mail.js. */
export function initMailBoxes({ boxesOf, loadBoxes, show, placeNow }) {
  const titleOf = ({ account, box }) =>
    boxesOf(account).find(({ name }) => name === box)?.title ?? '';

  async function save(form) {
    const about = JSON.parse(form.dataset.about);
    const title = form.elements.title.value.trim();
    if (!title || form.inert) return;
    form.inert = true;
    try {
      const name = await ask('folder', { ...about, title });
      closeLayer();
      await loadBoxes(about.account);
      const now = placeNow();
      const wasOpen = now?.account === about.account && now.box === about.box;
      if (about.do === 'rename' && wasOpen) show({ account: about.account, box: name });
    } catch ({ message }) {
      form.inert = false;
      form.querySelector('.problem').textContent = message;
    }
  }

  registerActions({
    'mail:folder-new': (account) => askTitle('New Mailbox', { do: 'make', account }),
    'mail:folder-rename': (value) => {
      const { account, box } = JSON.parse(value);
      askTitle('Rename the Mailbox', { do: 'rename', account, box }, titleOf({ account, box }));
    },
    'mail:folder-remove-ask': (value) => {
      const { account, box } = JSON.parse(value);
      const hasLabels = boxesOf(account).some(({ labels }) => labels);
      openLayer(
        `<div class="dialog glass thick" role="alertdialog" aria-label="Delete the mailbox"><h2>Delete this mailbox?</h2><p><b translate="no" dir="auto">${esc(titleOf({ account, box }))}</b> ${hasLabels ? 'Its messages stay in Archive.' : 'Its messages are moved to the Trash.'}</p><div><button ${on('layer:close')}>Cancel</button><button class="primary" ${on('mail:folder-remove', JSON.stringify({ account, box }))}>Delete</button></div></div>`,
        { dim: true },
      );
    },
    'mail:folder-remove': async (value) => {
      closeLayer();
      const { account, box } = JSON.parse(value);
      await ask('folder', { do: 'remove', account, box }).catch(
        failed('The mailbox was not deleted'),
      );
      await loadBoxes(account);
      const now = placeNow();
      const isGone = !boxesOf(account).some(({ name }) => name === box);
      const inbox = boxesOf(account).find(({ role }) => role === 'inbox');
      if (isGone && inbox && now?.account === account && now.box === box)
        show({ account, box: inbox.name });
    },
  });
  document.addEventListener('submit', ({ target }) => {
    if (target.dataset.form === 'mail-folder') save(target);
  });
}
