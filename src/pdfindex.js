// Reads PDFs in the main process: text per page, outline, links, named destinations.
// Results are cached per file (keyed by path + modification time).
//
// Course items (items()): one per framed box of the PDF (definitions, propositions, exercises, method boxes,
// formula boxes of a formulaire, exercises of a programme de colle…), plus the numbered or named titles found
// in the text outside frames. Proof boxes ("Démonstration", "Preuve") belong to the item they prove;
// "Attention" and "Conseil" boxes are not items. A frame is found in the drawing of the page (pageFrames):
// a box around text, with a title; figures, plots and empty answer boxes are not frames. An item:
//   id       "page:line height" of its title line ("133:580"): discussions and post-it are tied to it, so the
//            formula must not change.
//   kind     Définition, Proposition, Théorème, Exercice, Méthode… or Encadré (a box named by its title only).
//   label    "Définition 3", "Exercice 1.2", or the title of an unnumbered box.
//   title    the name in parentheses, or for a box named by one word ("Méthode", "Savoir-faire") its first sentence.
//   snippet  the first words of the item.
//   page, y  where the item starts: page (from 1) and height as a fraction of the page (0 = top, 1 = bottom).
//            For a framed item, the top of its frame (title tab included); else just above its title line.
// Framed items also have:
//   bottom   height (fraction of the page) where the frame ends, on page endPage (or page when endPage is absent).
//   endPage  the last page of a frame that goes on over the next page(s); absent when it ends on its first page.
//   x0, x1   left and right edges of the frame, as fractions of the page width.
//   proof    the frame of its demonstration, when one follows the item: { page, y, endPage?, bottom }.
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
    // maxImageSize: 1 skips the images: this process never draws a page, and decoding the pictures of a
    // course (icons, portraits) took a fifth of the time spent reading its frames (items()).
    const doc = await (await getDocument({ data, disableFontFace: true, isEvalSupported: false, maxImageSize: 1, verbosity: 0 })).promise;
    const old = cache.get(absPath);
    if (old) { cache.delete(absPath); old.doc.loadingTask.destroy(); }
    const entry = { mtime: stat.mtimeMs, doc, pages: new Map(), links: new Map() };
    cache.set(absPath, entry);
    // Keep the few PDFs used last: a parsed PDF holds a lot of memory in this process.
    // (A pdf.js document is freed through its loading task: PDFDocumentProxy has no destroy().)
    for (const [k, o] of cache) { if (cache.size <= 6) break; cache.delete(k); o.doc.loadingTask.destroy(); }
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
  for (const l of lines) l.text = cleanText(l.text);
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
// \u0000 between letters is a ligature without a text mapping: in these French PDFs, "ff" before a vowel
// (différence, effectif), "ffi" before a consonant (coefficients, suffisante). Elsewhere (formulas) it is a
// symbol that cannot be read: dropped.
const cleanText = (s) => s.replace(/(\p{L})\u0000\s*(?=[aeiouyéèêàâîôû])/gu, '$1ff').replace(/(\p{L})\u0000\s*(\p{L})/gu, '$1ffi$2').replace(/\u0000/g, '').replace(/\s+/g, ' ').trim();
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

// ---------- Frames (encadrés) ----------
// Product of two transformation matrices [a, b, c, d, e, f] (m applied after n, as in a canvas transform).
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];

// The painted paths of a page that can draw a frame: fills, and closed strokes, of a few segments (a rectangle,
// a rounded rectangle). The curves of a graph (open, or many segments) are left out. Each one: its bounding box
// as fractions of the page, top = 0: { x0, x1, top, bot }. pdf.js gives each path's box in the coordinates of
// the moment it is painted; the transformation matrix is followed through save/restore, cm and form XObjects.
async function pageShapes(page) {
  const { OPS, AnnotationMode } = pdfjs;
  const FILL = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const [vx0, vy0, vx1, vy1] = page.view;
  const W = vx1 - vx0, H = vy1 - vy0;
  const ol = await page.getOperatorList({ annotationMode: AnnotationMode.DISABLE });
  let m = [1, 0, 0, 1, 0, 0], lw = 1;
  const stack = [], out = [];
  for (let i = 0; i < ol.fnArray.length; i++) {
    const fn = ol.fnArray[i], a = ol.argsArray[i];
    if (fn === OPS.save) stack.push([m, lw]);
    else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) { if (stack.length) [m, lw] = stack.pop(); }
    else if (fn === OPS.transform) m = mul(m, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push([m, lw]); if (a[0]) m = mul(m, a[0]); }
    else if (fn === OPS.setLineWidth) lw = a[0];
    else if (fn === OPS.constructPath) {
      const [op, [data], box] = a;
      const fill = FILL.has(op);
      if (!box || !data || (!fill && op !== OPS.stroke && op !== OPS.closeStroke)) continue;
      // Segments of the path: pdf.js codes 0 moveTo, 1 lineTo, 2 curveTo, 3 quadraticCurveTo, 4 closePath,
      // each followed by its coordinates.
      let segs = 0, closed = op === OPS.closeStroke;
      for (let k = 0; k < data.length && segs <= 16; segs++) {
        const c = data[k++];
        if (c === 4) closed = true;
        k += c === 0 || c === 1 ? 2 : c === 2 ? 6 : c === 3 ? 4 : 0;
      }
      if (segs > 16 || !(fill || closed)) continue;
      const e = fill ? 0 : lw / 2;
      const xs = [], ys = [];
      for (const [x, y] of [[box[0] - e, box[1] - e], [box[2] + e, box[3] + e], [box[0] - e, box[3] + e], [box[2] + e, box[1] - e]]) {
        xs.push(m[0] * x + m[2] * y + m[4]);
        ys.push(m[1] * x + m[3] * y + m[5]);
      }
      out.push({ x0: (Math.min(...xs) - vx0) / W, x1: (Math.max(...xs) - vx0) / W, top: 1 - (Math.max(...ys) - vy0) / H, bot: 1 - (Math.min(...ys) - vy0) / H });
    }
  }
  return out;
}

// The frames of a page, from its shapes: { x0, x1, top, bot, tab, band }, top to bottom.
// A frame is drawn as several paths on top of each other (shadow, border, background): paths with the same
// sides are one frame. A small frame across the top edge of a bigger one is its title tab (tcolorbox
// "Définition 3.", "Programme"); a background starting lower than the border leaves a title band at the top
// ("Exercice 2. …"). A frame inside another one is part of it. Too small to hold an item: not a frame.
function pageFrames(shapes) {
  const w = (s) => s.x1 - s.x0, h = (s) => s.bot - s.top;
  const overlapY = (a, b) => Math.min(a.bot, b.bot) - Math.max(a.top, b.top);
  const overlapX = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const groups = [];
  for (const s of shapes) {
    if (w(s) < 0.04 || h(s) < 0.008 || (w(s) > 0.9 && h(s) > 0.85)) continue; // specks, rules, page background
    if (s.x0 < -0.02 || s.x1 > 1.02 || s.top < -0.02 || s.bot > 1.02) continue; // beyond the page: a clip or a background
    const g = groups.find((g) => Math.abs(g.x0 - s.x0) < 0.02 && Math.abs(g.x1 - s.x1) < 0.02 && overlapY(g, s) > 0.6 * Math.min(h(g), h(s)));
    if (!g) { groups.push({ x0: s.x0, x1: s.x1, top: s.top, bot: s.bot, tops: [s.top], tab: null, band: null }); continue; }
    g.x0 = Math.min(g.x0, s.x0); g.x1 = Math.max(g.x1, s.x1); g.top = Math.min(g.top, s.top); g.bot = Math.max(g.bot, s.bot);
    g.tops.push(s.top);
  }
  for (const t of groups) {
    if (h(t) > 0.05) continue;
    let best = null;
    for (const b of groups) {
      if (b === t || b.tabOf || w(b) < 0.15 || h(b) <= h(t)) continue;
      if (t.top < b.top - 0.003 && t.bot > b.top + 0.003 && t.bot < b.top + 0.05 && overlapX(t, b) >= 0.5 * w(t) && w(t) <= 1.5 * w(b)
        && (!best || Math.abs(b.top - t.top) < Math.abs(best.top - t.top))) best = b;
    }
    if (best && !best.tab) { best.tab = t; t.tabOf = best; }
  }
  const frames = groups.filter((g) => !g.tabOf && w(g) >= 0.15 && h(g) >= 0.012);
  for (const f of frames) {
    const inner = Math.max(...f.tops.filter((y) => y <= f.top + 0.06));
    if (!f.tab && inner - f.top > 0.012) f.band = inner;
    if (f.tab) f.top = Math.min(f.top, f.tab.top);
  }
  const inside = (a, b) => a !== b && a.x0 >= b.x0 - 0.005 && a.x1 <= b.x1 + 0.005 && a.top >= b.top - 0.005 && a.bot <= b.bot + 0.005;
  return frames.filter((f) => !frames.some((o) => inside(f, o))).sort((a, b) => a.top - b.top);
}

// Course items (definitions, propositions, theorems, exercises, boxes…) in reading order: see the comment at the
// top of this file. Two sources:
// - the text: "Exercice 10. Titre", "Problème 11*. Titre" (stars = difficulty), "Définition 3. (Titre)",
//   "Théorème de …", and whole lines in the bold font of the numbered titles ("Vecteur normal à un plan…");
// - the frames: every frame is an item, named by its title (tab, band or first line). The text item on the
//   title of a frame takes the frame's place and size, and keeps its id.
const NUMBERED = /^(Définition-Propriété|Définition-Proposition|Définition|Proposition|Théorème|Lemme|Corollaire|Exercice|Problème|Méthode|Propriété|Calcul)\s+(\d+(?:\.\d+)*)(\**)\s*\.?\s*(.*)$/;
// A "Calcul 3.2" of a cahier de calcul is an exercise.
const KIND = { Calcul: 'Exercice' };
// Unnumbered: "Théorème de la limite monotone", "Théorème sur l'existence de la borne supérieure…".
const NAMED = /^(Théorème|Lemme|Corollaire|Principe)\s+([^\s:].{3,100})$/;
// Title-only boxes ("Vecteur normal à un plan de l'espace"): a whole line in the bold font of the
// numbered titles. Advice and warnings, proofs, remarks and examples are not items.
const NOT_ITEM = /^(Conseils?|Attention|Démonstrations?|Preuve|Remarques?|Exemples?|Graphiques?|Figure|Solution|Indications?|Correction|Rappels?|Notations?|Partie|Première|Deuxième|Troisième|Quatrième|Cinquième|On|Si|[IVX]+\s*[.:-]|[A-Z]\.)(?=\s|$)/i;
// End-of-chapter summaries ("L'essentiel ... Indispensable !", "Quelques démonstrations à bien comprendre"):
// their headings list the chapter's sections, not items. Skipped until the next numbered item (their frames
// are items).
const SUMMARY = /^(L.essentiel|Quelques démonstrations)/i;
// The next line goes on with the same sentence: a word cut by a hyphen, or a lowercase start.
const continues = (a, b) => !!b && (a.endsWith('-') || /^\p{Ll}/u.test(b));
// Frames that are not items: a proof ("Démonstration", alone) belongs to the item it proves; advice and warnings
// are left out. ("Démonstration par récurrence" names a method, an item.)
const PROOF = /^(Démonstrations?|Preuves?)\s*[.:]?$/i;
const SKIP = /^(Attention|Conseils?)(?=[\s.:!,]|$)/i;
// A frame named by a single word ("Méthode", "Savoir-faire", "Exercice"): its first sentence is its title.
const BARE = /^[\p{L}’'-]+$/u;
// A heading run in at the start of a line, one or two words and maybe a parenthesis, then the text.
const RUN_IN = /^(\p{Lu}[\p{L}’'-]+(?: [\p{L}’'-]+)?(?: \([^)]{1,40}\))?) ?[.:](?: +(\S.*))?$/u;
// The name of a kind of item, alone ("Méthode", "Propriété (2)").
const KIND_WORD = /^(Définition|Proposition|Théorème|Lemme|Corollaire|Exercice|Problème|Méthode|Propriété)s?(?!\p{L})/iu;
// A title made of numbers only ("1 A.1": exercise number and reference): it says nothing, the first sentence does.
const NUMBERS_ONLY = /^[\d\s.A-Z]*\d[\d\s.A-Z]*$/;
// An exercise asks something: a numbered line of its frame, or one of its first lines, starts with an
// instruction ("1. Montrer que …"). (Elsewhere, an instruction may be a cell of a table of skills.)
const ASKS = /^((\d+|[a-z]|[ivx]+)[.)]\s*)?(\([a-z]\)\s*)?(Montrer|Démontrer|Déterminer|Calculer|Résoudre|Étudier|Prouver|Justifier|En déduire|Trouver|Établir|Vérifier|Simplifier|Exprimer)\b/u;
const joinLines = (ls) => ls.reduce((s, l) => (!s ? l : s.endsWith('-') && /^\p{Ll}/u.test(l) ? s.slice(0, -1) + l : `${s} ${l}`), '');
const short = (s, n) => (s.length > n ? s.slice(0, n - 3).replace(/\s+\S*$/, '') + '…' : s);
// The first sentence of a frame's text, without a heading run in ("Méthode. Trois méthodes …", "Énoncé.").
// Lines of formulas before the first words are skipped, and so is a numbering ("1.", "(a)").
function firstSentence(lines) {
  const from = lines.findIndex((l) => /\p{L}{3}/u.test(l.replace(/^\p{Lu}[\p{L}’'-]*\s?\.\s*$/u, '')) && /\p{Ll}/u.test(l));
  if (/^(\p{Lu}{3,}\s*){2,}$/u.test(lines[0] || '')) return ''; // a table header ("CONTENUS CAPACITÉS"): cells, not a sentence
  if (from < 0) return '';
  let s = cleanText(joinLines(lines.slice(from, from + 3)))
    .replace(/^(\p{Lu}[\p{L}’'-]*(?: [\p{L}’'-]+){0,2})\s?\.\s+(?=\S)/u, '')
    .replace(/^((\d+|[a-z]|[ivx]+)[.)]|\([a-z]\))\s+/, '');
  const end = s.search(/(?<!(^|\s)(\d+|[a-z]))[.!?](?=\s|$)/u);
  if (end > 0) s = s.slice(0, end);
  s = s.replace(/[.:;,]\s*$/, '').trim();
  return /\p{L}{3}/u.test(s) ? short(s, 110) : '';
}

export async function items(absPath) {
  const e = await open(absPath);
  if (e.items) return e.items;
  const res = [];
  const titleFonts = new Map(); // font of the numbered titles -> count
  const candidates = [];        // whole bold lines, kept at the end if their font is a title font
  const lineOf = new Map();     // text item -> "page:line index"
  const pages = [];             // per page: its frames, with their lines
  let summary = false;
  for (let n = 1; n <= e.doc.numPages; n++) {
    const page = await e.doc.getPage(n);
    const height = page.view[3] - page.view[1];
    const tc = await page.getTextContent();
    const lines = [];
    let cur = [], rot = null;
    for (const it of tc.items) {
      if (!('str' in it)) continue;
      // A rotated label in the margin ("Démonstration 23") is a line of its own: pdf.js may put it at the
      // start of the title next to it ("Démonstration 23 Définition 42. (…)").
      const r = Math.abs(it.transform[1]) > 0.01 * Math.abs(it.transform[0]);
      if (it.str.trim()) { if (rot !== null && r !== rot && cur.length) { lines.push(cur); cur = []; } rot = r; }
      cur.push(it);
      if (it.hasEOL) { lines.push(cur); cur = []; rot = null; }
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
    const lineY = (i) => 1 - (lines[i][0].transform[5] - page.view[1]) / height;
    texts.forEach((s, i) => {
      const first = lines[i].find((it) => it.str.trim());
      const y = lineY(i);
      const snippet = texts.slice(i + 1, i + 3).join(' ').replace(/^Démonstration \d+\s*/, '').slice(0, 90);
      const item = (kind, label, title) => {
        const it = { id: `${n}:${Math.round(y * 1000)}`, kind, label, title, snippet, page: n, y: Math.max(0, y - 0.02) };
        lineOf.set(it, `${n}:${i}`);
        return it;
      };
      let m = s.match(NUMBERED);
      if (m) {
        summary = false;
        if (first) titleFonts.set(first.fontName, (titleFonts.get(first.fontName) || 0) + 1);
        res.push(item(KIND[m[1]] || m[1], `${m[1]} ${m[2]}${m[3]}`, m[4].replace(/^\((.*)\)$/, '$1').replace(/^[—–-]\s*/, '').trim()));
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

    // Frames of the page and the lines in each (rotated text, such as margin labels, aside).
    let frames = [];
    try { frames = pageFrames(await pageShapes(page)); } catch { /* a page whose drawing cannot be read: text only */ }
    if (!frames.length) { pages.push({ n, frames }); continue; }
    const geo = lines.map((l, i) => {
      const f = l.find((it) => it.str.trim());
      if (!texts[i] || !f || Math.abs(f.transform[1]) > 0.01 * Math.abs(f.transform[0])) return null;
      const last = l.findLast((it) => it.str.trim());
      const width = page.view[2] - page.view[0];
      return { y: 1 - (f.transform[5] - page.view[1]) / height, x: (f.transform[4] - page.view[0]) / width, end: (last.transform[4] + last.width - page.view[0]) / width,
        size: Math.hypot(f.transform[2], f.transform[3]), chars: texts[i].length, frame: null };
    });
    // A frame holds its text: a line coming in across its left side, or going far beyond its right side, means
    // a figure or a coloured background behind the text, not a box. (A formula too long for its line may
    // overflow a little on the right; a title tab may be wider than its frame.)
    frames = frames.filter((f) => !geo.some((g) => g && g.y > (f.tab ? f.tab.bot : f.top) + 0.003 && g.y < f.bot - 0.003
      && ((g.x < f.x0 - 0.01 && g.end > f.x0 + 0.02) || (g.x < f.x1 - 0.02 && g.end > f.x1 + 0.1))));
    if (!frames.length) { pages.push({ n, frames }); continue; }
    // Size of the body text: the one that writes the most characters. Footnotes are smaller.
    const sizes = new Map();
    for (const g of geo) if (g) sizes.set(Math.round(g.size), (sizes.get(Math.round(g.size)) || 0) + g.chars);
    const bodySize = [...sizes].sort((a, b) => b[1] - a[1])[0]?.[0] || 0;
    for (const f of frames) {
      f.lines = [];
      f.bodySize = bodySize;
      geo.forEach((g, i) => { if (g && !g.frame && g.y > f.top && g.y < f.bot + 0.004 && g.x > f.x0 - 0.01 && g.x < f.x1) { g.frame = f; f.lines.push(i); } });
      f.lines.sort((a, b) => geo[a].y - geo[b].y || geo[a].x - geo[b].x);
      // Title: the lines in the tab, or in the band; else the first line (two when it wraps).
      const z = f.tab ? { top: f.tab.top, bot: f.tab.bot, x0: f.tab.x0 - 0.02, x1: f.tab.x1 } : f.band ? { top: f.top, bot: f.band, x0: f.x0, x1: f.x1 } : null;
      // (In the order of the text: the pieces of a formula in a title sit on several baselines.)
      let title = z ? f.lines.filter((i) => geo[i].y <= z.bot + 0.002 && geo[i].x >= z.x0 && geo[i].x < z.x1).sort((a, b) => a - b) : [];
      if (!title.length && f.lines.length) {
        const [a, b] = f.lines;
        title = b !== undefined && oneFont[a] && oneFont[b] === oneFont[a] && continues(texts[a], texts[b]) ? [a, b] : [a];
      }
      const body = f.lines.filter((i) => !title.includes(i));
      Object.assign(f, {
        n, title: cleanText(joinLines(title.map((i) => texts[i]))), body: body.map((i) => texts[i]),
        idY: title.length ? lineY(title[0]) : f.top, titleSize: title.length ? geo[title[0]].size : 0, keys: [...title, ...body.slice(0, 2)].map((i) => `${n}:${i}`),
      });
    }
    // Is the frame at the very top (bottom) of the page's text? Running heads and feet (top and bottom 7 %)
    // and footnotes aside.
    const free = geo.filter((g) => g && !g.frame);
    frames[0].opensPage = !free.some((g) => g.y < frames[0].top && g.y > 0.07);
    frames.at(-1).closesPage = !free.some((g) => g.y > frames.at(-1).bot && g.y < 0.93 && g.size >= 0.9 * bodySize);
    pages.push({ n, frames });
  }
  // The title font is the one of most numbered titles (bold); a font used only once is not trusted.
  const fonts = new Set([...titleFonts].filter(([, c]) => c >= 2).map(([f]) => f));
  for (const c of candidates) if (fonts.has(c.font)) res.push(c.it);

  // Items of the frames, in reading order.
  const byLine = new Map(res.map((it) => [lineOf.get(it), it]));
  const ids = new Set(res.map((it) => it.id));
  const r4 = (v) => Math.round(v * 10000) / 10000;
  const end = (o, n, bottom) => { if (n > o.page) o.endPage = n; o.bottom = r4(bottom); };
  const before = (n, y) => { // the item read last before this place
    let best = null;
    for (const it of res) if ((it.page < n || (it.page === n && it.y < y)) && (!best || it.page > best.page || (it.page === best.page && it.y > best.y))) best = it;
    return best;
  };
  let prev = null; // last frame of the previous page
  for (const { n, frames } of pages) {
    for (const f of frames) {
      // The rest of a frame cut by the page break: no title (no tab, no band, no item title on its first line),
      // at the top of the page, after a frame that ends the previous page, of the same width.
      if (f === frames[0] && f.opensPage && !f.tab && !f.band && !byLine.has(f.keys[0]) && prev?.closesPage && prev.n === n - 1 && Math.abs((f.x1 - f.x0) - (prev.x1 - prev.x0)) < 0.03) {
        f.target = prev.target;
        if (f.target) end(f.target, n, f.bot);
        continue;
      }
      f.target = null;
      // An empty frame (answer box of a worksheet), a label or a legend in a figure (no word, small print).
      if (!/\p{L}{3}/u.test(f.title) || f.titleSize < 0.75 * f.bodySize) continue;
      if (PROOF.test(f.title)) {
        const it = before(n, f.top);
        if (it && (it.endPage || it.page) >= n - 1) {
          it.proof ??= { page: n, y: r4(f.top) };
          f.target = it.proof;
          end(f.target, n, f.bot);
          continue;
        } // a proof of nothing: an item
      }
      if (SKIP.test(f.title)) continue;
      let it = f.keys.map((k) => byLine.get(k)).find(Boolean);
      if (it) {
        // The text item of the frame's title: same id, kind and label; the place and size of the frame.
        if (NUMBERS_ONLY.test(it.title) || (!it.title && BARE.test(it.label))) it.title = firstSentence(f.body);
      } else {
        let kind = 'Encadré', label = f.title, title = '', m;
        if ((m = label.match(NUMBERED))) { kind = KIND[m[1]] || m[1]; label = `${m[1]} ${m[2]}${m[3]}`; title = m[4].replace(/^\((.*)\)$/, '$1').replace(/^[—–-]\s*/, '').trim(); }
        else if ((m = label.match(NAMED))) kind = m[1];
        // A heading run in at the start of the first line: "Propriété (2). On considère …", "Application directe : Quelle …".
        if (kind === 'Encadré' && (m = label.match(RUN_IN))) {
          label = m[1];
          title = m[2] ? firstSentence([m[2], ...f.body]) : '';
          const k = label.match(KIND_WORD)?.[1];
          if (k) kind = k[0].toUpperCase() + k.slice(1).toLowerCase();
        }
        label = short(label.replace(/\s*:$/, ''), 120);
        if (BARE.test(label)) {
          title ||= firstSentence(f.body);
          const k = label.match(KIND_WORD)?.[1];
          if (k) kind = k[0].toUpperCase() + k.slice(1).toLowerCase();
        } else if (NUMBERS_ONLY.test(title)) title = firstSentence(f.body);
        if (kind === 'Encadré' && f.body.some((l, i) => ASKS.test(l) && (i < 3 || /^(\d+|[a-z]|[ivx]+)[.)]|^\([a-z]\)/.test(l)))) kind = 'Exercice';
        let id = `${n}:${Math.round(f.idY * 1000)}`;
        while (ids.has(id)) id += '+';
        ids.add(id);
        it = { id, kind, label, title, snippet: f.body.slice(0, 2).join(' ').replace(/^Démonstration \d+\s*/, '').slice(0, 90), page: n, y: 0 };
        res.push(it);
      }
      Object.assign(it, { y: r4(f.top), x0: r4(f.x0), x1: r4(f.x1) });
      delete it.endPage;
      end(it, n, f.bot);
      f.target = it;
    }
    prev = frames.at(-1) || null;
  }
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
