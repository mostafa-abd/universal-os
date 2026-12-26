/** The dialog for printing with a printer that answers late. */
import { answers, calls } from './pretend-home.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawn, found, heard, node } from './pretend-page.js';

const { initPrintDialog, openPrint } = await import('../shell/src/apps/print-dialog.js');
const { initFileDialog } = await import('../shell/src/apps/file-dialog.js');
initPrintDialog();
initFileDialog();
const rest = () => new Promise((resolve) => setTimeout(resolve, 40));

const waiting = {};
const papers = { Slow: ['A4', 'A3'], Fast: ['A4', 'A6'] };
Object.assign(answers, {
  'print.state': () => ({
    printers: [
      { id: 'Slow', name: 'Slow', first: true },
      { id: 'Fast', name: 'Fast' },
    ],
  }),
  'print.options': (id) => new Promise((resolve) => (waiting[id] = resolve)),
  'print.start': () => ({}),
});
const answer = async (id) => {
  waiting[id]({ papers: papers[id], paper: 'A4', canColor: true, color: true, canBoth: true });
  await rest();
};

/** The fields of the dialog as they would be on the page. */
const fields = {};
const controls = node({
  set innerHTML(html) {
    drawn.push(html);
    for (const [, name, value] of html.matchAll(/<input name="(\w+)"[^>]*? value="([^"]*)"/g))
      fields[name] = node({ value, name, form });
    for (const [, name, list] of html.matchAll(/<select name="(\w+)">(.*?)<\/select>/g))
      fields[name] = node({
        value: list.match(/value="([^"]*)" selected/)?.[1] ?? '',
        list,
        name,
        form,
      });
  },
});
const form = node({
  dataset: { form: 'print' },
  elements: fields,
  querySelector: (selector) => (selector === '.print-controls' ? controls : node()),
});
const change = (name, value) => {
  fields[name].value = value;
  heard.change.forEach((listener) => listener({ target: fields[name] }));
};
const send = () =>
  heard.submit.forEach((listener) => listener({ target: form, preventDefault() {} }));
/** The dialog is on the page as soon as it was drawn. */
let from = 0;
let isOpen = false;
Object.defineProperty(found, '[data-form="print"]', {
  get() {
    const html = drawn.slice(from).find((one) => one.includes('print-controls'));
    if (html && !isOpen) {
      isOpen = true;
      controls.innerHTML = html;
    }
    return isOpen ? form : null;
  },
});

test('pages that were typed before a slow printer answered are not forgotten', async () => {
  const opened = openPrint({ app: 'files', kind: 'text', title: 'Plan', html: '<p>Plan</p>' });
  await rest();
  assert.equal(fields.printer.value, 'Slow', 'the printer is there at once');
  fields.pages.value = '2-3';
  fields.copies.value = '4';
  await answer('Slow');
  await opened;
  assert.deepEqual([fields.pages.value, fields.copies.value], ['2-3', '4']);
  send();
  await rest();
  const [, wish] = calls.findLast(([name]) => name === 'print.start');
  assert.deepEqual([wish.printer, wish.pages, wish.copies], ['Slow', '2-3', 4]);
});

test('a printer that answers late does not change what belongs to another one', async () => {
  [from, isOpen] = [drawn.length, false];
  openPrint({ app: 'files', kind: 'text', title: 'Plan', html: '<p>Plan</p>' });
  await rest();
  change('printer', 'Fast');
  await rest();
  await answer('Fast');
  await answer('Slow');
  assert.equal(fields.printer.value, 'Fast');
  assert.ok(fields.paper.list.includes('A6') && !fields.paper.list.includes('A3'));
});
