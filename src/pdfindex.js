// Reads PDFs in the main process: text per page, outline, links, named destinations.
// Results are cached per file (keyed by path + modification time).
import fs from 'node:fs/promises';
import path from 'node:path';
// pdf.js is loaded on the first PDF read, not when the app starts.
let pdfjs = null;
const getDocument = async (opts) => (pdfjs ??= await import('pdfjs-dist/legacy/build/pdf.mjs')).getDocument(opts);

const cache = new Map(); // absPath -> { mtime, doc, pages: Map<number,string> }

const opening = new Map(); // absPath -> Promise of the entry being opened: two callers share one parse
async function open(absPath) {
  const stat = await fs.stat(absPath);
  const hit = cache.get(absPath);
  if (hit && hit.mtime === stat.mtimeMs) { cache.delete(absPath); cache.set(absPath, hit); return hit; } // most recent last
  const key = `${absPath}|${stat.mtimeMs}`;
  if (opening.has(key)) return opening.get(key);
  const p = (async () => {
    const data = new Uint8Array(await fs.readFile(absPath));
    const doc = await (await getDocument({ data, disableFontFace: true, isEvalSupported: false, verbosity: 0 })).promise;
    const old = cache.get(absPath);
    if (old) { cache.delete(absPath); old.doc.destroy(); }
    const entry = { mtime: stat.mtimeMs, doc, pages: new Map(), links: new Map() };
    cache.set(absPath, entry);
    // Keep the few PDFs used last: a parsed PDF holds a lot of memory in this process.
    for (const [k, o] of cache) { if (cache.size <= 6) break; cache.delete(k); o.doc.destroy(); }
    return entry;
  })().finally(() => opening.delete(key));
  opening.set(key, p);
  return p;
}

export async function openDoc(absPath) { return (await open(absPath)).doc; }

export async function pageCount(absPath) {
  return (await open(absPath)).doc.numPages;
}

// Turns a pdf.js destination (name or explicit array) into a 1-based page number.
async function destToPage(doc, dest) {
  try {
    const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || !explicit[0]) return null;
    const ref = explicit[0];
    if (typeof ref === 'number') return ref + 1;
    return (await doc.getPageIndex(ref)) + 1;
  } catch {
    return null;
  }
}

export async function pageText(absPath, n) {
  const e = await open(absPath);
  if (e.pages.has(n)) return e.pages.get(n);
  const page = await e.doc.getPage(n);
  const tc = await page.getTextContent();
  let out = '';
  for (const it of tc.items) {
    if (!('str' in it)) continue;
    out += it.str;
    out += it.hasEOL ? '\n' : (it.str.endsWith(' ') ? '' : ' ');
  }
  out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  e.pages.set(n, out);
  return out;
}

// A PDF without bookmarks but with a printed, clickable table of contents (LaTeX hyperref):
// build the outline from the links of that page. Same shape as pdf.js getOutline(): [{ title, dest, items }].
// Nesting comes from the destination names (chapter.1 > section.1.2 > subsection.1.2.3).
export async function tocOutline(doc) {
  const LEVEL = [/^chapter\./, /^section\./, /^subsection\./, /^subsubsection\./];
  for (let n = 1; n <= Math.min(doc.numPages, 8); n++) {
    const page = await doc.getPage(n);
    const links = (await page.getAnnotations()).filter((a) => a.subtype === 'Link' && a.dest);
    if (links.length < 3) continue;
    const tc = await page.getTextContent();
    // Lines of the page: "11.  Systèmes linéaires et Calcul matriciel . . . . 69"
    const lines = [];
    let cur = '';
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      cur += it.str;
      if (it.hasEOL) { lines.push(cur); cur = ''; } else if (!it.str.endsWith(' ')) cur += ' ';
    }
    if (cur) lines.push(cur);
    const entries = lines.map((l) => l.replace(/\s+/g, ' ').trim().match(/^(.*?\S)\s*(?:\.\s*){2,}\s*(\d+)$|^(.*?\S)\s+(\d+)$/))
      .filter(Boolean).map((m) => ({ title: (m[1] || m[3]).trim(), page: +(m[2] || m[4]), used: false }));
    if (entries.length < 3) continue;
    const res = [], stack = [];
    for (const a of links) {
      const target = typeof a.dest === 'string' ? a.dest : null;
      const p = await destToPage(doc, a.dest);
      // Title: the table line pointing to the same page, in order; else the link's own text.
      const line = entries.find((x) => !x.used && x.page === p);
      let title;
      if (line) { line.used = true; title = line.title; } else title = textInRect(tc.items, a.rect).replace(/(\s*\.){2,}.*$/, '').replace(/\s+\d+$/, '');
      if (!title) continue;
      let depth = target ? LEVEL.findIndex((re) => re.test(target)) : 0;
      if (depth < 0) depth = 0;
      const node = { title, dest: a.dest, items: [] };
      while (stack.length && stack.at(-1).depth >= depth) stack.pop();
      (stack.length ? stack.at(-1).node.items : res).push(node);
      stack.push({ depth, node });
    }
    if (res.length) return res;
  }
  return [];
}

// A PDF with neither bookmarks nor a table of contents (programmes de colle…): an outline from its headings.
// A heading is a short line written in a single font, at least as large as the body text, in the font that
// writes the most such lines (the body font aside), starting like a heading and not running on into a paragraph. The largest font of the document gives the top level
// (the title); the headings go under it. A heading over two lines (same font, next line) is joined.
// Same shape as pdf.js getOutline(); dest is an explicit destination ([page ref, XYZ, x, y]) at the heading.
export async function headingOutline(doc) {
  const N = Math.min(doc.numPages, 60);
  const lines = [];
  const chars = new Map(); // "font|size" -> characters written
  for (let n = 1; n <= N; n++) {
    const page = await doc.getPage(n);
    const tc = await page.getTextContent();
    let cur = null;
    const end = () => { if (cur) lines.push(cur); cur = null; };
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      if (it.str.trim()) {
        const size = Math.round(Math.hypot(it.transform[2], it.transform[3]) * 10) / 10;
        const font = `${it.fontName}|${size}`;
        chars.set(font, (chars.get(font) || 0) + it.str.trim().length);
        if (cur && Math.abs(cur.y - it.transform[5]) > size * 0.6) end();
        if (!cur) cur = { page, n, y: it.transform[5], x: it.transform[4], size, first: font, fonts: new Map(), text: '' };
        cur.fonts.set(font, (cur.fonts.get(font) || 0) + it.str.trim().length);
        cur.text += it.str;
      } else if (cur && it.str) cur.text += ' ';
      if (it.hasEOL) end();
    }
    end();
  }
  if (!chars.size) return [];
  const [body] = [...chars].sort((a, b) => b[1] - a[1])[0];
  const bodySize = +body.split('|')[1];
  // \u0000 between letters is a ligature without a text mapping: in these French PDFs, "ffi" (coefficients,
  // suffisante). Elsewhere (formulas) it is a symbol that cannot be read: dropped.
  const clean = (s) => s.replace(/(\p{L})\u0000\s*(\p{L})/gu, '$1ffi$2').replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();
  for (const l of lines) l.text = clean(l.text);
  // A line followed right under by a line starting in lower case is the first line of a paragraph running
  // on, not a heading.
  lines.forEach((l, i) => { const nx = lines[i + 1]; l.runsOn = !!nx && nx.n === l.n && nx.first !== l.first && l.y - nx.y < l.size * 2 && /^\p{Ll}\p{L}/u.test(nx.text); });
  // (Same font below: the heading itself goes on over two lines. "ù " is a bullet, not a word.)
  // The font of a line: the one it starts with, if it writes most of the line (a formula or a ligature
  // in another font may sit inside a heading). Else null.
  const single = (l) => {
    const total = [...l.fonts.values()].reduce((a, b) => a + b, 0);
    return (l.fonts.get(l.first) || 0) * 2 >= total ? l.first : null;
  };
  const wordy = (s) => /\p{L}{3}/u.test(s) && !/^[•ù∗*–-]/.test(s);
  // How a heading starts and ends: a capital letter or a numbering ("1.", "II.", "a)"), a real word, and
  // no full stop or comma at the end. Sentences and bits of formulas in a second body font fail this.
  const opens = (s) => (/^\p{Lu}/u.test(s) || /^(\d+|[IVXL]+|[a-z])[.)]\s/.test(s)) && /\p{L}{4}/u.test(s) && !/[.,;]$/.test(s);
  // Candidate headings: single font, not the body font, not smaller than the body, short, with words.
  const count = new Map();
  for (const l of lines) {
    const f = single(l);
    if (f && f !== body && l.size >= bodySize && l.text.length <= 90 && wordy(l.text) && opens(l.text) && !l.runsOn) count.set(f, (count.get(f) || 0) + 1);
  }
  const headFont = [...count].filter(([f]) => +f.split('|')[1] < bodySize * 1.4).sort((a, b) => b[1] - a[1])[0]?.[0];
  const titleSize = Math.max(...lines.filter((l) => single(l) && wordy(l.text)).map((l) => l.size));
  const isTitle = (l) => titleSize >= bodySize * 1.4 && l.size === titleSize && single(l) && wordy(l.text);
  const isHead = (l) => headFont && single(l) === headFont && l.text.length <= 90 && wordy(l.text);
  const res = [];
  const heads = new Map();
  let title = null, prev = null;
  for (const l of lines) {
    const kind = isTitle(l) ? 'title' : isHead(l) ? 'head' : null;
    if (!kind) { prev = null; continue; }
    // The second line of a heading: same kind and font, right under the first one.
    if (prev && prev.kind === kind && prev.n === l.n && single(prev.line) === single(l) && prev.line.y - l.y < l.size * 2) {
      prev.node.title += ' ' + l.text; prev.line = l; continue;
    }
    if (kind === 'head' && (!opens(l.text) || l.runsOn)) { prev = null; continue; } // only a continuation line may start in lower case
    const node = { title: l.text, dest: destAt(l), items: [], heading: true };
    heads.set(node, lines.indexOf(l));
    if (kind === 'title') { res.push(node); title = node; } else (title ? title.items : res).push(node);
    prev = { kind, node, line: l, n: l.n };
  }
  colleProgramme(title ? title.items : res, lines, heads);
  // Fewer than two headings: not an outline.
  const count2 = (l) => l.reduce((s, t) => s + 1 + count2(t.items), 0);
  return count2(res) >= 2 ? res : [];
}
const destAt = (l) => [l.page.ref, { name: 'XYZ' }, null, l.y + l.size, null];

// A programme de colle: "Programme" with its sections, "Quelques démonstrations à restituer" with its bullets,
// then the exercises. Files the sections under "Programme", one entry per demonstration under its heading
// (bullet text, joined over its lines), and the headings after the demonstrations under "Exercices".
// list: the headings, in order; heads: heading node -> index of its line in lines. Changes list in place.
function colleProgramme(list, lines, heads) {
  const iP = list.findIndex((h) => /^programme$/i.test(h.title.trim()));
  const iD = list.findIndex((h) => /démonstrations?\s+à\s+restituer/i.test(h.title));
  if (iD < 0) return;
  const demo = list[iD];
  // The bullets: from the line after the heading to the next heading; a bullet runs on over the lines below it.
  const from = heads.get(demo) + 1;
  const next = list[iD + 1];
  const to = next ? heads.get(next) : lines.length;
  let cur = null;
  for (let i = from; i < to; i++) {
    const l = lines[i];
    const m = l.text.match(/^[ù•∗▪■–]\s+(.*)$/u);
    if (m) {
      cur = { title: m[1], dest: destAt(l), items: [], heading: true, x: l.x };
      demo.items.push(cur);
    } else if (cur && l.x > cur.x && l.size >= 9) cur.title += ' ' + l.text;
  }
  for (const d of demo.items) {
    // Words cut at the end of a line ("in- férieures") are joined again.
    d.title = d.title.replace(/\s+/g, ' ').replace(/(\p{L})- (\p{Ll})/gu, '$1$2').replace(/\s+([.,;:])/g, '$1').trim();
    if (d.title.length > 110) d.title = d.title.slice(0, 107).replace(/\s+\S*$/, '') + '…';
    delete d.x;
  }
  const exercises = list.slice(iD + 1);
  if (iP >= 0 && iP < iD) list[iP].items.push(...list.slice(iP + 1, iD));
  const before = iP >= 0 && iP < iD ? list.slice(0, iP + 1) : list.slice(0, iD);
  const ex = exercises.length ? [{ title: 'Exercices', dest: exercises[0].dest, items: exercises, heading: true }] : [];
  list.splice(0, list.length, ...before, demo, ...ex);
}

export async function outline(absPath) {
  const e = await open(absPath);
  let items = (await e.doc.getOutline()) || [];
  if (!items.length) items = await tocOutline(e.doc);
  if (!items.length) items = await headingOutline(e.doc);
  const walk = async (list, depth) => {
    const res = [];
    for (const it of list) {
      res.push({
        title: it.title,
        depth,
        page: it.dest ? await destToPage(e.doc, it.dest) : null,
        dest: typeof it.dest === 'string' ? it.dest : null,
        url: it.url || null,
        children: it.items?.length ? await walk(it.items, depth + 1) : [],
      });
    }
    return res;
  };
  return walk(items, 0);
}

export async function namedDestinations(absPath) {
  const e = await open(absPath);
  const dests = (await e.doc.getDestinations()) || {};
  const res = [];
  for (const [name, d] of Object.entries(dests)) res.push({ name, page: await destToPage(e.doc, d) });
  return res.sort((a, b) => (a.page ?? 0) - (b.page ?? 0));
}

export async function resolveDestination(absPath, name) {
  const e = await open(absPath);
  return destToPage(e.doc, name);
}

// Links on one page: internal anchors (with target page), web URLs, links to other files.
export async function pageLinks(absPath, n) {
  const e = await open(absPath);
  if (e.links.has(n)) return e.links.get(n);
  const page = await e.doc.getPage(n);
  const annots = await page.getAnnotations();
  const tc = await page.getTextContent();
  const res = [];
  for (const a of annots) {
    if (a.subtype !== 'Link') continue;
    const link = { text: textInRect(tc.items, a.rect) };
    if (a.dest) {
      link.kind = 'internal';
      link.dest = typeof a.dest === 'string' ? a.dest : null;
      link.page = await destToPage(e.doc, a.dest);
    } else if (a.url || a.unsafeUrl) {
      const url = a.url || a.unsafeUrl;
      if (/^https?:/i.test(url)) { link.kind = 'web'; link.url = url; }
      else { Object.assign(link, fileLink(absPath, url)); }
    } else if (a.attachment || a.filename) {
      Object.assign(link, fileLink(absPath, a.filename || a.attachment?.filename));
    } else continue;
    if (link.kind) res.push(link);
  }
  e.links.set(n, res);
  return res;
}

function fileLink(fromPdf, target) {
  if (!target) return {};
  const [file, anchor] = String(target).replace(/^file:\/\//i, '').split('#');
  const abs = path.resolve(path.dirname(fromPdf), decodeURIComponent(file));
  return { kind: 'file', file: abs, dest: anchor || null };
}

function textInRect(items, rect) {
  const [x1, y1, x2, y2] = rect;
  const words = [];
  for (const it of items) {
    if (!('str' in it) || !it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5];
    if (x >= x1 - 2 && x <= x2 + 2 && y >= y1 - 4 && y <= y2 + 4) words.push(it.str);
  }
  return words.join(' ').trim().slice(0, 120);
}

// Course items (definitions, propositions, theorems, exercises…) in reading order.
// Each: { id, kind, label, title, snippet, page, y } with y = 0 at the top of the page, 1 at the bottom.
// "Exercice 10. Titre", "Problème 11*. Titre" (stars = difficulty), "Définition 3. (Titre)"…
const NUMBERED = /^(Définition-Propriété|Définition-Proposition|Définition|Proposition|Théorème|Lemme|Corollaire|Exercice|Problème|Méthode|Propriété)\s+(\d+(?:\.\d+)*)(\**)\s*\.?\s*(.*)$/;
// Unnumbered: "Théorème de la limite monotone", "Théorème sur l'existence de la borne supérieure…".
const NAMED = /^(Théorème|Lemme|Corollaire|Principe)\s+([^\s:].{3,100})$/;
// Title-only boxes ("Vecteur normal à un plan de l'espace"): a whole line in the bold font of the
// numbered titles. Advice and warnings, proofs, remarks and examples are not items.
const NOT_ITEM = /^(Conseils?|Attention|Démonstrations?|Preuve|Remarques?|Exemples?|Graphiques?|Figure|Solution|Indications?|Correction|Rappels?|Notations?|Partie|Première|Deuxième|Troisième|Quatrième|Cinquième|On|Si|[IVX]+\s*[.:-]|[A-Z]\.)(?=\s|$)/i;
// End-of-chapter summaries ("L'essentiel ... Indispensable !", "Quelques démonstrations à bien comprendre"):
// their headings list the chapter's sections, not items. Skipped until the next numbered item.
const SUMMARY = /^(L.essentiel|Quelques démonstrations)/i;
// The next line goes on with the same sentence: a word cut by a hyphen, or a lowercase start.
const continues = (a, b) => !!b && (a.endsWith('-') || /^\p{Ll}/u.test(b));

export async function items(absPath) {
  const e = await open(absPath);
  if (e.items) return e.items;
  const res = [];
  const titleFonts = new Map(); // font of the numbered titles -> count
  const candidates = [];        // whole bold lines, kept at the end if their font is a title font
  let summary = false;
  for (let n = 1; n <= e.doc.numPages; n++) {
    const page = await e.doc.getPage(n);
    const height = page.view[3] - page.view[1];
    const tc = await page.getTextContent();
    const lines = [];
    let cur = [];
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      cur.push(it);
      if (it.hasEOL) { lines.push(cur); cur = []; }
    }
    if (cur.length) lines.push(cur);
    const texts = lines.map((l) => l.map((i) => i.str).join('').replace(/\s+/g, ' ').trim());
    // Body text starts at the left margin; box titles are indented. An unnumbered title must be
    // indented, so that a sentence wrapping onto "Théorème de …" is not taken for one.
    const xs = lines.filter((l, i) => texts[i]).map((l) => l[0].transform[4]);
    const margin = xs.length ? Math.min(...xs) : 0;
    // Font of a line written in a single font (bold titles), else null.
    const oneFont = lines.map((l, i) => {
      const f = l.find((it) => it.str.trim())?.fontName;
      return texts[i] && l.every((it) => !it.str.trim() || it.fontName === f) ? f : null;
    });
    texts.forEach((s, i) => {
      const first = lines[i].find((it) => it.str.trim());
      const y = 1 - (lines[i][0].transform[5] - page.view[1]) / height;
      const snippet = texts.slice(i + 1, i + 3).join(' ').replace(/^Démonstration \d+\s*/, '').slice(0, 90);
      const item = (kind, label, title) => ({ id: `${n}:${Math.round(y * 1000)}`, kind, label, title, snippet, page: n, y: Math.max(0, y - 0.02) });
      let m = s.match(NUMBERED);
      if (m) {
        summary = false;
        if (first) titleFonts.set(first.fontName, (titleFonts.get(first.fontName) || 0) + 1);
        res.push(item(m[1], `${m[1]} ${m[2]}${m[3]}`, m[4].replace(/^\((.*)\)$/, '$1').trim()));
      } else if ((m = s.match(NAMED)) && !/[.;:,-]$/.test(s) && !/ : /.test(s) && lines[i][0].transform[4] > margin + 8) {
        if (!summary) res.push(item(m[1], s, ''));
      } else if (SUMMARY.test(s)) {
        summary = true;
      } else if (!summary && oneFont[i] && !(i > 0 && oneFont[i - 1] === oneFont[i] && continues(texts[i - 1], s))) {
        // A title takes one line, or two when it wraps ("… sur un seg-" / "ment", "… quand" / "on connaît…").
        let t = s, j = i;
        if (oneFont[i + 1] === oneFont[i] && continues(s, texts[i + 1])) { j = i + 1; t = s.endsWith('-') ? s.slice(0, -1) + texts[j] : `${s} ${texts[j]}`; }
        if (oneFont[j + 1] === oneFont[i] && continues(texts[j], texts[j + 1])) return; // three lines or more: a bold paragraph
        if (NUMBERED.test(texts[j + 1] || '')) return; // heading of the numbered item just below
        if (t.length < 6 || t.length > 120 || !/^\p{Lu}/u.test(t) || /[.;:,?-]$/.test(t) || NOT_ITEM.test(t)) return;
        candidates.push({ font: oneFont[i], it: item('Encadré', t, '') });
      }
    });
  }
  // The title font is the one of most numbered titles (bold); a font used only once is not trusted.
  const fonts = new Set([...titleFonts].filter(([, c]) => c >= 2).map(([f]) => f));
  for (const c of candidates) if (fonts.has(c.font)) res.push(c.it);
  res.sort((a, b) => a.page - b.page || a.y - b.y);
  e.items = res;
  return res;
}

export async function search(absPath, query, maxHits = 30) {
  const e = await open(absPath);
  const q = query.toLowerCase();
  const hits = [];
  for (let n = 1; n <= e.doc.numPages && hits.length < maxHits; n++) {
    const t = await pageText(absPath, n);
    const low = t.toLowerCase();
    let i = low.indexOf(q);
    while (i !== -1 && hits.length < maxHits) {
      const s = Math.max(0, i - 80), en = Math.min(t.length, i + q.length + 80);
      hits.push({ page: n, snippet: t.slice(s, en).replace(/\s+/g, ' ') });
      i = low.indexOf(q, i + q.length);
    }
  }
  return hits;
}

export async function listPdfs(root) {
  const out = [];
  const walk = async (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const d of entries) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) await walk(p, depth + 1);
      else if (d.name.toLowerCase().endsWith('.pdf')) out.push(p);
    }
  };
  await walk(root, 0);
  return out.sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
}

// No bookmarks: the printed table of contents, else the headings found by their font (programmes de colle…).
export async function printedOutline(absPath) {
  const doc = await openDoc(absPath);
  const toc = await tocOutline(doc);
  return toc.length ? toc : headingOutline(doc);
}
