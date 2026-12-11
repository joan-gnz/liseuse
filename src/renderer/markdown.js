// Markdown and KaTeX, loaded on first use (they are not needed to show a PDF), with caches:
// a formula is typeset once, then reused when the answer is drawn again (streaming, reopening a discussion).
import { escapeHtml } from './core.js';

const NM = new URL('../../node_modules/', import.meta.url).href;
let marked = null, katex = null, loading = null;

export const ready = () => !!(marked && katex);
export function load() {
  if (!loading) loading = Promise.all([
    import(NM + 'marked/lib/marked.esm.js').then((m) => {
      marked = m.marked;
      marked.use({ gfm: true, breaks: false, renderer: { html: ({ text }) => escapeHtml(text) } }); // never render raw HTML from the model
    }),
    new Promise((res, rej) => { // the minified build is half the size of the module build
      const css = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: NM + 'katex/dist/katex.min.css' });
      const s = Object.assign(document.createElement('script'), { src: NM + 'katex/dist/katex.min.js' });
      s.onload = () => { katex = window.katex; res(); };
      s.onerror = rej;
      document.head.append(css, s);
    }),
  ]);
  return loading;
}

const texCache = new Map();
function tex(src, display) {
  const k = (display ? 'D' : 'M') + src;
  let html = texCache.get(k);
  if (html === undefined) {
    html = katex.renderToString(src, { displayMode: display, throwOnError: false, strict: 'ignore' });
    if (texCache.size > 3000) texCache.delete(texCache.keys().next().value);
    texCache.set(k, html);
  }
  return html;
}

// Claude's answers: $…$, $$…$$, \(…\), \[…\]; page references become links.
export function renderMarkdown(src) {
  const math = [];
  const keep = (t, display) => { math.push(tex(t, display)); return `@@M${math.length - 1}@@`; };
  src = src
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => keep(t, true))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, t) => keep(t, true))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, t) => keep(t, false))
    .replace(/(^|[^\\$])\$([^$\n]+?)\$/g, (_, pre, t) => pre + keep(t, false));
  let html = marked.parse(src);
  html = html.replace(/@@M(\d+)@@/g, (_, i) => math[+i]);
  return linkPages(html);
}

// Written demonstrations: line breaks are kept, a display formula takes its own line.
export function renderDemoMarkdown(src) {
  const math = [];
  const keep = (t, display) => { math.push(tex(t, display)); return `@@${display ? 'D' : 'M'}${math.length - 1}@@`; };
  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_, t) => keep(t, true)).replace(/\$([^$\n]+?)\$/g, (_, t) => keep(t, false));
  return marked.parse(src, { breaks: true })
    .replace(/<br>\s*(@@D\d+@@)/g, '$1').replace(/(@@D\d+@@)\s*<br>/g, '$1')
    .replace(/@@[MD](\d+)@@/g, (_, i) => math[+i]);
}
// A title or plan line: inline only.
export const renderInline = (src) => renderDemoMarkdown(src).replace(/^<p>|<\/p>\s*$/g, '');

// Every page reference becomes a link: "[p. 12]", "(p. 64-65)", "[p. 74, p. 72]", "suite p. 125", "pp. 3-4",
// "page 12", and "[autre.pdf p. 12]" for another PDF. Only plain text is touched: not formulas, code or links.
const PAGE_REF = /(?:\[([^\[\]\n]+?\.pdf),?\s+)?\b(?:pp?\.|pages?)\s*(\d+)(?:\s*[-–]\s*\d+)?/gi;
function linkPages(html) {
  const box = document.createElement('template');
  box.innerHTML = html;
  const walker = document.createTreeWalker(box.content, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest('.katex, code, pre, a') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  // The last PDF named so far in the answer, in a citation or in a sentence ("les post-it dans Cours Periode 2.pdf"):
  // a hint for the references without a file name. A name in a sentence may carry a few words before it.
  let lastFile = '';
  const MENTION = /(?:[\p{L}\d_'’-]+ ){0,4}[\p{L}\d_'’-]+\.pdf\b/giu;
  const mentions = (s) => { for (const m of s.matchAll(MENTION)) lastFile = m[0]; };
  for (const node of nodes) {
    const text = node.nodeValue;
    PAGE_REF.lastIndex = 0;
    if (!PAGE_REF.test(text)) { mentions(text); continue; }
    PAGE_REF.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(PAGE_REF)) {
      if (!m[1]) mentions(text.slice(last, m.index));
      let start = m.index;
      const file = m[1] || '';
      if (file) { frag.append(text.slice(last, start), '['); start += 1; } // the bracket stays outside the link
      else frag.append(text.slice(last, start));
      const a = document.createElement('a');
      a.className = 'cite'; a.dataset.file = file; a.dataset.page = m[2];
      if (file) lastFile = file; else if (lastFile) a.dataset.hint = lastFile;
      a.textContent = text.slice(start, m.index + m[0].length);
      frag.append(a);
      last = m.index + m[0].length;
    }
    frag.append(text.slice(last));
    node.replaceWith(frag);
  }
  // A link alone in brackets, "[p. 12]", is drawn as a pill: the pill replaces the brackets.
  for (const a of box.content.querySelectorAll('a.cite')) {
    const prev = a.previousSibling, next = a.nextSibling;
    if (prev?.nodeType === 3 && next?.nodeType === 3 && /\[$/.test(prev.nodeValue) && /^\]/.test(next.nodeValue)) {
      prev.nodeValue = prev.nodeValue.slice(0, -1);
      next.nodeValue = next.nodeValue.slice(1);
      a.classList.add('bare');
    }
  }
  return box.innerHTML;
}
