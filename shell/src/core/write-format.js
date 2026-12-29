/**
 * The formats of a text that is written on a page: letters, headings and lists. Notes and Mail have
 * one each, for the element that they write on.
 */

/** "- " and "1. " at the start of a line begin a list, as in other programs. */
const STARTS = [
  [/^[-*•]$/, 'bullet'],
  [/^1[.)]$/, 'number'],
  [/^(- ?)?\[ ?\]$/, 'check'],
  [/^##$/, 'head'],
  [/^###$/, 'subhead'],
];

const listKind = (list) =>
  !list ? null : list.nodeName === 'OL' ? 'number' : list.matches('.checks') ? 'check' : 'bullet';

export function formatsOf(sheet, { without = [] } = {}) {
  const elementAt = () => {
    const node = getSelection().anchorNode;
    return node && sheet.contains(node) ? (node.nodeType === 1 ? node : node.parentElement) : null;
  };
  const lineAt = () => elementAt()?.closest('li, h2, h3, div');
  const listAt = () => elementAt()?.closest('ul, ol');

  function setList(kind) {
    const now = listKind(listAt());
    const run = (command) => document.execCommand(command);
    if (now === kind) return run(now === 'number' ? 'insertOrderedList' : 'insertUnorderedList');
    if (/^H/.test(lineAt()?.nodeName)) document.execCommand('formatBlock', false, 'div');
    if (kind === 'number') return run('insertOrderedList');
    if (!now || now === 'number') run('insertUnorderedList');
    listAt()?.classList.toggle('checks', kind === 'check');
  }

  function setBlock(tag) {
    const kind = listKind(listAt());
    if (kind) setList(kind);
    document.execCommand('formatBlock', false, tag);
  }

  const styles = {
    bold: () => document.execCommand('bold'),
    italic: () => document.execCommand('italic'),
    underline: () => document.execCommand('underline'),
    strike: () => document.execCommand('strikeThrough'),
    head: () => setBlock('h2'),
    subhead: () => setBlock('h3'),
    body: () => setBlock('div'),
    bullet: () => setList('bullet'),
    number: () => setList('number'),
    check: () => setList('check'),
    indent: () => listAt() && document.execCommand('indent'),
    outdent: () => listAt()?.parentElement.closest('ul, ol') && document.execCommand('outdent'),
  };

  function set(style) {
    document.execCommand('styleWithCSS', false, false);
    styles[style]?.();
  }

  return {
    elementAt,
    listAt,
    set,
    /** What is chosen where the caret is, for the menu. */
    now() {
      const line = lineAt();
      if (!line) return {};
      const on = (command) => document.queryCommandState(command);
      return {
        ...{ bold: on('bold'), italic: on('italic') },
        ...{ underline: on('underline'), strike: on('strikeThrough') },
        [listKind(listAt()) ?? { H2: 'head', H3: 'subhead' }[line.nodeName] ?? 'body']: true,
      };
    },
    /** For a space that is typed. Answers whether a list began instead. */
    startsList(event) {
      const line = lineAt();
      const range = getSelection();
      if (!line || line.nodeName === 'LI' || !range.isCollapsed) return false;
      const before = document.createRange();
      before.setStart(line === sheet ? range.anchorNode : line, 0);
      before.setEnd(range.anchorNode, range.anchorOffset);
      const style = STARTS.find(([start]) => start.test(before.toString()))?.[1];
      if (!style || without.includes(style)) return false;
      event.preventDefault();
      range.removeAllRanges();
      range.addRange(before);
      document.execCommand('delete');
      set(style);
      return true;
    },
  };
}
