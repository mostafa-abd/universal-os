/** Printers and scanners: what is there, what waits, and adding one. */
import { registerActions, runAction } from '../core/actions.js';
import { $, esc, on } from '../core/dom.js';
import { t } from '../core/language.js';
import { call, system } from '../core/system.js';
import {
  inkLook,
  jobStates,
  offerText,
  paperName,
  printerStates,
  sortedPapers,
} from '../data/printing.js';
import { attempt } from '../shell/device.js';
import { notify } from '../shell/notifications.js';
import { renderWindow, windows } from '../shell/windows.js';
import { choice, openForm, say, send } from './password-dialog.js';
import { initPrintDialog } from './print-dialog.js';
import { button, group, heading, intro, menuRow, row, switchRow, value } from './settings-rows.js';
import { askComputer, loadComputer, part, partProblem, partRow, workOn } from './warden.js';

const view = {
  state: null,
  found: null,
  looking: false,
  id: '',
  options: null,
  ink: null,
  busy: '',
};
let isShown = () => false;
let timer = 0;
const draw = () => windows.has('settings') && renderWindow('settings');

async function load() {
  clearTimeout(timer);
  if (!system) return;
  view.state = await call('print.state').catch(() => view.state);
  draw();
  // Jobs move on by themselves. Nothing is asked while nobody looks.
  if (view.state?.jobs.length && isShown()) timer = setTimeout(load, 3000);
}

const printers = () => view.state?.printers ?? [];
const current = () => printers().find(({ id }) => id === view.id);

/* ---------- All printers ---------- */

const jobRow = ({ id, name, printer, state, pages }) =>
  row(
    esc(name || 'Document'),
    button('printers:cancel', id, 'Cancel'),
    esc(
      [
        printers().find((one) => one.id === printer)?.name ?? printer,
        jobStates[state],
        pages ? `${pages} page${pages === 1 ? '' : 's'} so far` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  );

const printerRow = ({ id, name, first, state, problem: trouble }) =>
  row(
    esc(name),
    button('printers:open', id, 'Details…'),
    trouble ||
      (state === 'ready' && first ? 'Used when no other printer is chosen' : printerStates[state]),
  );

function foundRow(offer, i) {
  const { name, known } = offer;
  const add = known
    ? '<span class="value">Added</span>'
    : button('printers:add', i, view.busy === String(i) ? 'Adding…' : 'Add', Boolean(view.busy));
  return row(esc(name), add, esc(offerText(offer)));
}

function addPart() {
  const { found, looking } = view;
  const list = found?.length
    ? found.map(foundRow)
    : found
      ? [value('No printer found', 'Is it on, and in the same network?')]
      : [];
  return (
    heading('Add a printer') +
    group(
      ...list,
      row(
        looking ? 'Searching for printers…' : 'Printers near you',
        looking
          ? '<progress class="working" aria-label="Searching"></progress>'
          : button('printers:look', '', found ? 'Search Again' : 'Look'),
        'In your network and connected by cable',
      ),
      row(
        'Printer with an address',
        button('printers:by-address', '', 'Enter…'),
        'In a company network, or if it is not found automatically',
      ),
    )
  );
}

export function printersPane() {
  const head = intro('printers', 'Printing from every app, and scanning paper documents.');
  if (!system) return head + group(value('Printers', 'Only available on Universal OS'));
  const { state } = view;
  if (!state) return head + group(row('Searching…', ''));
  const older =
    heading('Older devices') +
    group(
      partRow(
        'old-printers',
        'Older printers',
        'Drivers for printers from before about 2010, and for some small laser printers',
        { onlyGet: true },
      ),
      partRow(
        'old-scanners',
        'Older scanners',
        'Drivers for scanners connected by cable that cannot scan without one',
        { onlyGet: true },
      ),
    );
  if (!state.ready)
    return `${head}${partProblem()}${group(partRow('printing', 'Printing', 'Works with nearly every printer since 2010, without a driver. It is downloaded once, because many people never print.'))}<p class="setting-note">Saving as a PDF works without it: choose Print… in an app, or press ⌘P.</p>${older}`;
  return (
    head +
    partProblem() +
    (part('printing').on === false
      ? group(partRow('printing', 'Printing', 'It is turned off, so nothing is printed'))
      : '') +
    group(...(printers().length ? printers().map(printerRow) : [value('No printer yet', '')])) +
    (printers().length > 1
      ? group(
          menuRow(
            'data-printer-first',
            'Default printer',
            printers().map(({ id, name }) => [id, esc(name)]),
            printers().find(({ first }) => first)?.id,
          ),
        )
      : '') +
    (state.jobs.length ? heading('Waiting') + group(...state.jobs.map(jobRow)) : '') +
    addPart() +
    older +
    `<div class="setting-end">${button('printers:remove-all', '', workOn('printing') || 'Remove Printing…', Boolean(workOn('printing')))}</div>`
  );
}

/* ---------- One printer ---------- */

export function printerPane() {
  const printer = current();
  if (!printer) return intro('printers', 'This printer is no longer available.');
  const { options } = view;
  const { id, name, state, first, address, problem: trouble } = printer;
  return (
    intro('printer', '').replace(
      '<h2>Printer</h2><p></p>',
      `<h2>${esc(name)}</h2><p>${esc(trouble || printerStates[state])}</p>`,
    ) +
    group(
      state === 'stopped'
        ? row(
            'Paused',
            button('printers:resume', id, 'Go On'),
            'It stopped after a problem. Waiting pages are printed when it continues.',
          )
        : '',
      first
        ? value('Default printer', 'Yes')
        : row('Default printer', button('printers:first', id, 'Use Always')),
      row('Test page', button('printers:test', id, 'Print')),
    ) +
    inkPart() +
    heading('Default settings for printing') +
    (options
      ? group(
          menuRow(
            'data-printer-paper',
            'Paper',
            sortedPapers(options.papers).map((paper) => [esc(paper), esc(paperName(paper))]),
            options.paper,
          ),
          options.canBoth
            ? switchRow('Print on both sides', options.both, on('printers:both'))
            : '',
          options.canColor ? switchRow('Print in color', options.color, on('printers:color')) : '',
        )
      : group(row('Contacting the printer…', ''))) +
    group(value('Address', esc(address))) +
    `<div class="setting-end">${button('printers:remove', id, 'Remove Printer')}</div>`
  );
}

/** Only printers that tell it have this part. */
function inkPart() {
  if (!view.ink?.length) return '';
  const rows = view.ink.map((one) => {
    const { paint, low, text } = inkLook(one);
    return row(
      `<b class="storage-dot ink-dot" style="background:${paint}"></b><span dir="auto">${esc(one.name || t('Cartridge'))}</span>`,
      `<span class="setting-buttons"><span class="ink-level"><i style="width:${one.percent ?? 50}%;background:${paint}"></i></span><span class="value${low ? ' ink-low' : ''}">${text}</span></span>`,
    );
  });
  return heading('Ink and toner') + group(...rows);
}

async function open(id) {
  Object.assign(view, { id, options: null, ink: null });
  runAction('settings:open', 'printer');
  const [options, ink] = [call('print.options', id), call('print.ink', id)];
  // A printer that is off lets this one wait, so the other does not wait for it.
  ink
    .then((levels) => {
      if (view.id !== id) return;
      view.ink = levels;
      draw();
    })
    .catch(() => {});
  const now = await options.catch(() => null);
  if (view.id !== id) return;
  view.options = now;
  draw();
}

async function chooseOption(wish) {
  const { id, options } = view;
  view.options = { ...options, ...wish };
  draw();
  if (await attempt('Not changed', 'print.choose', id, wish)) return;
  const now = await call('print.options', id).catch(() => options);
  if (view.id === id) view.options = now;
  draw();
}

/* ---------- Adding ---------- */

async function look() {
  view.looking = true;
  draw();
  view.found = await call('print.look').catch(({ message }) => {
    // This is not the same as no printer.
    notify('settings', 'The search for printers failed', message);
    return null;
  });
  view.looking = false;
  draw();
}

async function add(index) {
  const offer = view.found[Number(index)];
  if (!offer.driverless) return chooseDriver(offer);
  view.busy = String(index);
  draw();
  // The printer that it became can have another address.
  offer.known = await askComputer('The printer was not added', 'printer-add', {
    name: offer.name,
    address: offer.address,
  });
  view.busy = '';
  load();
}

async function chooseDriver({ name, address, model }) {
  if (!part('old-printers').there)
    return say(
      esc(name),
      'This printer requires a driver of its own. First install “Older printers” further down, and search again.',
    );
  // The first words of a model are its maker and series, which is how drivers are listed.
  const words = (model || name).split(' ').slice(0, 3).join(' ');
  let drivers;
  try {
    drivers = await call('computer.ask', 'printer-drivers', { text: words });
  } catch ({ message }) {
    // This is not the same as no driver.
    return say(esc(name), `The list of drivers could not be read: ${esc(message)}`);
  }
  if (!drivers.length)
    return say(
      esc(name),
      'There is no driver for this printer here. The website of its manufacturer may have one.',
    );
  openForm('printer-driver', {
    title: esc(name),
    text: 'Choose the name that is nearest to your printer.',
    fields: choice(
      'printer-model',
      'Driver',
      drivers.map(({ id, name: label }) => [id, label]),
    ),
    go: 'Add',
    data: `data-printer-name="${esc(name)}" data-printer-address="${esc(address)}"`,
  });
}

const ways = [
  ['ipp', 'Every new printer (IPP)'],
  ['socket', 'Older, port 9100'],
  ['lpd', 'Older, LPD'],
];

function askAddress() {
  openForm('printer-address', {
    title: 'Printer with an address',
    text: 'The address is shown on the display of the printer, or your company can provide it.',
    fields: `<input id="printer-host" placeholder="192.168.1.40 or a name" aria-label="Address" autocomplete="off" spellcheck="false" required maxlength="200"><input id="printer-name" placeholder="Name, such as Office" aria-label="Name" autocomplete="off" required maxlength="60">${choice('printer-way', 'Kind', ways)}`,
    go: 'Add',
  });
}

/** People write what they have: a name, a number, or the whole address. */
const fullAddress = (host, way) =>
  /^(ipps?|socket|lpd|https?):\/\//i.test(host)
    ? host.replace(/^http/i, 'ipp')
    : `${way}://${host}${way === 'ipp' ? '/ipp/print' : way === 'lpd' ? '/queue' : ''}`;

async function submitAddress(form) {
  const way = $('#printer-way').value;
  const name = $('#printer-name').value;
  const address = fullAddress($('#printer-host').value.trim(), way);
  if (way !== 'ipp') return chooseDriver({ name, address, model: name });
  if (
    await send(form, 'Contacting the printer…', () =>
      call('computer.ask', 'printer-add', { name, address }),
    )
  )
    load();
}

async function submitDriver(form) {
  const driver = $('#printer-model')?.value;
  if (!driver) return runAction('layer:close');
  const { printerName: name, printerAddress: address } = form.dataset;
  if (
    await send(form, 'Adding…', () =>
      call('computer.ask', 'printer-add', { name, address, driver }),
    )
  )
    load();
}

/* ---------- Start ---------- */

export function openPrintersPane() {
  loadComputer();
  load();
}

export function initPrintersPane(isPaneOpen) {
  isShown = isPaneOpen;
  initPrintDialog();
  const after = (work) => work.then(load);
  registerActions({
    'printers:open': open,
    'printers:look': look,
    'printers:add': add,
    'printers:by-address': askAddress,
    'printers:cancel': (id) => after(attempt('Still waiting', 'print.cancel', Number(id))),
    'printers:first': (id) => after(attempt('Not changed', 'print.default', id)),
    'printers:test': (id) => after(attempt('No test page', 'print.test', id)),
    'printers:both': () => chooseOption({ both: !view.options.both }),
    'printers:color': () => chooseOption({ color: !view.options.color }),
    'printers:resume': (id) =>
      after(askComputer('The printer is still paused', 'printer-resume', { name: id })),
    'printers:remove': async (id) => {
      await askComputer('The printer was not removed', 'printer-remove', { name: id });
      await load();
      runAction('settings:open', 'printers');
    },
    'printers:remove-all': () =>
      after(askComputer('Printing was not removed', 'remove', { what: 'printing' })),
  });
  document.addEventListener('change', ({ target }) => {
    if (target.matches('[data-printer-first]')) runAction('printers:first', target.value);
    if (target.matches('[data-printer-paper]')) chooseOption({ paper: target.value });
  });
  document.addEventListener('submit', ({ target }) => {
    const { form } = target.dataset;
    if (form === 'printer-address') submitAddress(target);
    if (form === 'printer-driver') submitDriver(target);
  });
}
