/**
 * Makes a harmless page out of a letter in HTML, for a frame that may do nothing at all (see
 * SECURITY.md). Only elements and attributes of these lists are taken over. That matters also
 * without scripts: `<link rel="preconnect">` alone would tell the sender that somebody reads.
 */
import { goodLink } from './mail.js';

const ELEMENTS = new Set(
  `a abbr address article aside b bdi bdo big blockquote br caption center cite code col colgroup
  dd del dfn div dl dt em figcaption figure font footer h1 h2 h3 h4 h5 h6 header hr i img ins kbd
  li main mark ol p pre q s samp section small span strike strong style sub sup table tbody td
  tfoot th thead time tr tt u ul var wbr`.split(/\s+/),
);
/** Gone with everything in them. Of other unknown elements the content stays. */
const DROPPED = new Set(
  `applet audio base button canvas embed frame frameset head iframe input link map math meta
  noembed noframes object option param picture script select source svg template textarea
  title track video`.split(/\s+/),
);
const ATTRIBUTES = new Set(
  `align alt bgcolor border cellpadding cellspacing class color colspan dir face height id lang
  nowrap rowspan size span start style type valign width`.split(/\s+/),
);
const PICTURE = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i;
const REMOTE = /url\(\s*['"]?\s*(?:https?:)?\/\//i;

/** The frame opens nothing by itself. The program behind the shell hears of these addresses. */
const LINK = 'about:srcdoc#uos-';

const rules = (pictures) =>
  `default-src 'none'; style-src 'unsafe-inline'; img-src data:${pictures ? ' https:' : ''}; base-uri 'none'; form-action 'none'`;

const LOOK =
  ':root{color-scheme:light;background:#fff;color:#1d1d1f}body{margin:18px 24px;font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%}a{color:#0a63d6}' +
  // The scroll bar of the shell, see base.css.
  '::-webkit-scrollbar{width:11px;height:11px}::-webkit-scrollbar-button{display:none}::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}::-webkit-scrollbar-thumb{min-width:34px;min-height:34px;border:3px solid transparent;border-radius:99px;background:#0004 padding-box}::-webkit-scrollbar-thumb:hover{background-color:#0007}';

/**
 * @param {string} html the letter
 * @param {object} options `pictures`: those from the internet may be loaded. `inside`: pictures
 * that came with the letter, by their ids, as data addresses
 * @returns {{ page: string, links: string[], remote: boolean, wanted: string[] }} the page, where
 * its links lead, whether it asks for pictures from the internet, and which ids it asks for
 */
export function pageOf(html, { pictures = false, inside = {} } = {}) {
  // This document runs no scripts and loads nothing. It is only read.
  const letter = new DOMParser().parseFromString(html, 'text/html');
  const page = document.implementation.createHTMLDocument('');
  const links = [];
  const wanted = new Set();
  let remote = false;

  const picture = (source) => {
    const text = source.trim();
    if (PICTURE.test(text)) return text;
    if (/^cid:/i.test(text)) {
      const id = text.slice(4);
      wanted.add(id);
      return PICTURE.test(inside[id] ?? '') ? inside[id] : null;
    }
    if (!/^(?:https?:)?\/\//i.test(text)) return null;
    remote = true;
    return pictures ? text.replace(/^(?:https?:)?\/\//i, 'https://') : null;
  };

  const copy = (from, to) => {
    for (const node of from.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        to.append(node.data);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const name = node.localName;
      if (DROPPED.has(name) || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') continue;
      if (!ELEMENTS.has(name)) {
        copy(node, to);
        continue;
      }
      const made = page.createElement(name);
      if (name === 'style') {
        // No text of a style needs this sign, and without it nothing can follow the style.
        made.textContent = node.textContent.replaceAll('<', ' ');
        remote ||= REMOTE.test(made.textContent);
        to.append(made);
        continue;
      }
      for (const { name: key, value } of node.attributes)
        if (ATTRIBUTES.has(key)) made.setAttribute(key, value);
      remote ||= REMOTE.test(node.getAttribute('style') ?? '');
      if (name === 'img') {
        const source = picture(node.getAttribute('src') ?? '');
        if (source) made.setAttribute('src', source);
      }
      const link = name === 'a' && goodLink((node.getAttribute('href') ?? '').trim());
      if (link) {
        made.setAttribute('href', `${LINK}${links.length}`);
        made.setAttribute('title', link);
        links.push(link);
      }
      copy(node, made);
      to.append(made);
    }
  };

  // The styles of many letters are in the head.
  for (const style of letter.head.querySelectorAll('style'))
    copy({ childNodes: [style] }, page.body);
  for (const { name, value } of letter.body.attributes)
    if (ATTRIBUTES.has(name)) page.body.setAttribute(name, value);
  copy(letter.body, page.body);
  return {
    page: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${rules(pictures)}"><meta name="referrer" content="no-referrer"><style>${LOOK}</style></head>${page.body.outerHTML}</html>`,
    links,
    remote,
    wanted: [...wanted],
  };
}
