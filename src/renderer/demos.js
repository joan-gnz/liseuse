// Written demonstrations and exercise corrections (project cours-complet). An agent writes them every evening
// from the secretaries' notes and copies data/demos/<PDF name>.json here through OneDrive:
// { "<chapter>/<label>": { title, plan: [..], text, corrections: [..], source, written, page } }.
// The labels start again at 1 in every chapter, hence the chapter number in the key ("12/Démonstration 8").
//
// In the PDF, a "Démonstration N" margin label that has a demonstration turns from yellow to green, and the
// title of an exercise that has a correction is underlined in green. A click shows it on a card just under the
// statement (on the next page if the statement runs over), in the course's own fonts; the card has two sides,
// the text and the plan. The "Ajouts" tab lists them all; N / Maj+N go to the next / previous one.
import { $, api, ctx, el, icon, on, emit, saveSoon, command, run, escapeHtml, chapterAt, anchorAt, toast, idle } from './core.js';
import { pageTextContent, pushHistory, reportCurrent } from './viewer.js';
import * as md from './markdown.js';
import { tabShown } from './sidebar.js';

let openDemo = null; // { key, label, tagPage, tagY, cardPage, cardY, cardX (fractions of the page), side: 'front' | 'back' }
Object.defineProperty(ctx, 'openDemoKey', { get: () => openDemo?.key || null }); // for Claude (get_context)
const DEMO_LABEL = /^Démonstration\s+\d+$/;
let courseFonts = null; // Promise of { body, bold } font families of the open PDF
const tagCache = new Map(); // page -> Promise of { demos: [...], exercises: [...], lines }

// ---------- reading the pages ----------
function pageDemoTags(n) { return pageInfo(n).then((p) => p.demos); }
function pageExerciseTitles(n) { return pageInfo(n).then((p) => p.exercises); }
function textLines(n) { return pageInfo(n).then((p) => p.lines); }

function pageInfo(n) {
  if (!tagCache.has(n)) tagCache.set(n, pageTextContent(n).then(({ items: tc, pw, ph, vp }) => ({
    demos: vp ? demoTagsOf(tc, vp) : [], exercises: exerciseTitlesOf(tc, pw, ph), lines: linesOf(tc, pw, ph),
  })));
  return tagCache.get(n);
}

// "Démonstration N" margin labels: [{ label, x, y, angle, w, fh }], fractions of the page width/height.
function demoTagsOf(tc, vp) {
  return tc.filter((it) => DEMO_LABEL.test(it.str.trim())).map((it) => {
    const t = ctx.pdfjsLib.Util.transform(vp.transform, it.transform); // baseline origin and direction, in page pixels
    return { label: it.str.trim().replace(/\s+/g, ' '), x: t[4] / vp.width, y: t[5] / vp.height,
      angle: Math.atan2(t[1], t[0]), w: it.width / vp.width, fh: Math.hypot(t[2], t[3]) / vp.width };
  });
}

// Exercise titles ("Exercice 2. Exemple…", "Exercice 13∗. …"): the title's first text piece and the pieces that
// follow it on the same line. Returns [{ label, x, y (baseline), w, fh }], fractions of the page.
function exerciseTitlesOf(tc, pw, ph) {
  // Each chapter ends with its TD, "N. Utilisation des notions du chapitre", whose exercises reuse the same
  // numbers: leave them alone. Below that heading, and on pages whose running header names it, no button.
  const heading = tc.find((it) => /^\d+\.\s*Utilisation des notions du chapitre/.test(it.str.trim()));
  const inTd = !heading && tc.some((it) => it.transform[5] > ph * 0.92 && /Utilisation des notions du chapitre/.test(it.str));
  if (inTd) return [];
  const tdY = heading ? heading.transform[5] : -Infinity; // PDF y grows upwards: TD lines have y < tdY
  const out = [];
  tc.forEach((it, i) => {
    const m = it.str.match(/^Exercice\s+(\d+)\b/);
    const [a, b, , d, x, y] = it.transform;
    if (!m || Math.abs(b) > 0.01 || y < tdY) return;
    let line = it.str, x1 = x + it.width;
    // Same line: within 5 pt, since the star of "Exercice 13∗." is a superscript about 3.6 pt higher.
    for (let j = i + 1; j < tc.length && Math.abs(tc[j].transform[5] - y) < 5 && line.length < 200; j++) {
      if (!tc[j].str) break;
      line += tc[j].str; x1 = Math.max(x1, tc[j].transform[4] + tc[j].width);
    }
    if (!/^Exercice\s+\d+\s*[*∗⋆]?\s*\./.test(line)) return; // a mention in a sentence, not a title
    const fh = Math.abs(d) || Math.abs(a);
    out.push({ label: `Exercice ${m[1]}`, x: x / pw, y: (ph - y) / ph, w: (x1 - x) / pw, fh: fh / ph });
  });
  return out;
}

// Horizontal text lines of the text column (header, footer and margins left out), top to bottom.
function linesOf(tc, pw, ph) {
  const lines = [];
  for (const it of tc) {
    const [a, b, , d, x, y] = it.transform;
    if (Math.abs(b) > 0.01 || !it.str.trim() || x < pw * 0.08 || x > pw * 0.85) continue;
    const h = Math.abs(d) || Math.abs(a), top = ph - y - h, bottom = ph - y + h * 0.25;
    if (top < ph * 0.075 || top > ph * 0.955) continue; // header and footer bands
    const l = lines.find((q) => Math.abs(q.top - top) < 3);
    if (l) { l.bottom = Math.max(l.bottom, bottom); l.x = Math.min(l.x, x); } else lines.push({ top, bottom, x });
  }
  return { lines: lines.sort((p, q) => p.top - q.top), ph, pw, left: Math.min(...lines.map((l) => l.x)) };
}

// Where the statement next to a label ends: the first blank of more than 15 pt after it, possibly on the
// next page. Returns { page, y } with y a fraction of that page's height, a little below the item's box.
// `back`: how far above the label's baseline the item may start (a slanted margin label sits lower than
// the item's title; an exercise title is the item's first line).
const CARD_GAP = 24; // points between the last line of the item and the card: the box's padding, then a margin
async function statementEnd(n, tag, back = 55) {
  let { lines, ph } = await textLines(n);
  const tagTop = tag.y * ph - back;
  let prev = null;
  for (let page = n; page <= Math.min(n + 1, ctx.pdfDoc.numPages); page++) {
    if (page !== n) ({ lines, ph } = await textLines(page));
    for (const l of lines) {
      if (page === n && l.top < tagTop) continue;
      if (prev && page === prev.page && l.top - prev.bottom > 15) return { page, y: (prev.bottom + CARD_GAP) / ph };
      prev = { ...l, page };
    }
    if (!prev || prev.bottom < ph * 0.9 - 40) break; // the statement does not run over to the next page
    prev = null; // carry on with the next page: its first line follows on
  }
  if (prev) return { page: prev.page, y: (prev.bottom + CARD_GAP) / ph };
  return { page: n, y: tag.y };
}

// The open PDF's body and bold fonts: the most used 10 pt font, and the font of the bold item titles.
function pdfFonts() {
  if (!courseFonts) courseFonts = (async () => {
    const count = new Map(); let bold = null;
    const n0 = Math.min(Math.max(1, ctx.viewer.currentPageNumber), ctx.pdfDoc.numPages);
    for (let n = n0; n <= Math.min(n0 + 2, ctx.pdfDoc.numPages); n++) {
      const { items: tc } = await pageTextContent(n);
      for (const it of tc) {
        const [a, b, , d] = it.transform;
        if (Math.abs(b) > 0.01) continue;
        if (Math.abs(Math.abs(d || a) - 10) < 0.6) count.set(it.fontName, (count.get(it.fontName) || 0) + it.str.length);
        if (!bold && /^(Démonstration|Proposition|Définition|Théorème|Exercice)\b/.test(it.str.trim())) bold = it.fontName;
      }
    }
    const body = [...count].sort((p, q) => q[1] - p[1])[0]?.[0];
    const loaded = (f) => f && [...document.fonts].some((x) => x.family.replace(/"/g, '') === f && x.status === 'loaded');
    return { body: loaded(body) ? body : null, bold: loaded(bold) ? bold : null };
  })().catch(() => ({}));
  return courseFonts;
}

// "12/Démonstration 8": the number of the chapter holding page n (outline title "12. …"), then the label.
function demoKey(label, n) {
  const no = chapterAt(n)?.title.match(/^\s*(\d+)/)?.[1];
  return no ? `${no}/${label}` : label;
}
const splitKey = (key) => { const i = key.indexOf('/'); return { no: i > 0 ? key.slice(0, i) : null, label: key.slice(i + 1) }; };

// ---------- the labels on the page ----------
// The label's rectangle on the page (CSS pixels): the printed label is a little larger than its text.
function tagCorners(t, W, H) {
  const fh = t.fh * W, w = t.w * W, px = fh, below = fh * 1.2, above = fh * 0.85; // measured on the printed label, border included
  const ux = Math.cos(t.angle), uy = Math.sin(t.angle), upx = Math.sin(t.angle), upy = -Math.cos(t.angle);
  const ox = t.x * W, oy = t.y * H;
  return [[-px, -below], [w + px, -below], [w + px, fh + above], [-px, fh + above]].map(([s, u]) => [ox + ux * s + upx * u, oy + uy * s + upy * u]);
}
const bbox = (corners) => {
  const xs = corners.map((c) => c[0]), ys = corners.map((c) => c[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};
const clipTo = (corners, x0, y0) => `polygon(${corners.map(([x, y]) => `${x - x0}px ${y - y0}px`).join(', ')})`;

// Lays a copy of the label's pixels over it; CSS turns its yellow into green.
function greenTag(div, corners) {
  const src = div.querySelector('.canvasWrapper canvas');
  if (!src || !src.width) return null;
  const W = div.clientWidth, H = div.clientHeight, k = src.width / W;
  let { x0, y0, x1, y1 } = bbox(corners);
  x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(W, x1); y1 = Math.min(H, y1);
  const c = document.createElement('canvas');
  c.className = 'demo-green';
  c.width = Math.max(1, Math.round((x1 - x0) * k)); c.height = Math.max(1, Math.round((y1 - y0) * k));
  c.getContext('2d').drawImage(src, Math.round(x0 * k), Math.round(y0 * k), c.width, c.height, 0, 0, c.width, c.height);
  Object.assign(c.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px`, clipPath: clipTo(corners, x0, y0) });
  return c;
}

async function drawDemoTags(div, n) {
  if (!ctx.pdfDoc || !Object.keys(ctx.demos).length) return;
  const doc = ctx.pdfDoc, { demos: tags, exercises } = await pageInfo(n);
  if (doc !== ctx.pdfDoc) return;
  div.querySelectorAll(':scope > .demo-tag, :scope > .demo-green, :scope > .demo-card').forEach((e) => e.remove());
  const W = div.clientWidth, H = div.clientHeight;
  for (const t of tags) {
    const key = demoKey(t.label, n), d = ctx.demos[key];
    if (!d) continue;
    const corners = tagCorners(t, W, H);
    const g = greenTag(div, corners);
    if (g) div.append(g);
    const { x0, y0, x1, y1 } = bbox(corners);
    const b = el('button', {
      className: 'demo-tag' + (openDemo?.key === key ? ' open' : ''),
      style: { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px`, clipPath: clipTo(corners, x0, y0) },
      title: `${t.label} : ${d.title || ''}\nClic : la démonstration · clic encore : le plan`,
    });
    b.onclick = (e) => { e.stopPropagation(); clickDemoTag(key, t, n); };
    div.append(b);
  }
  // Exercises have no margin label: their title is the button, underlined in green when a correction exists.
  for (const t of exercises) {
    const key = demoKey(t.label, n), d = ctx.demos[key];
    if (!d) continue;
    const b = el('button', {
      className: 'demo-tag ex-tag' + (openDemo?.key === key ? ' open' : ''),
      style: { left: `${t.x * W - 2}px`, top: `${(t.y - t.fh) * H - 2}px`, width: `${t.w * W + 4}px`, height: `${t.fh * H * 1.3 + 4}px` },
      title: `${t.label} : la correction faite en classe\nClic : la correction · clic encore : le plan`,
    });
    b.onclick = (e) => { e.stopPropagation(); clickDemoTag(key, t, n, 14); };
    div.append(b);
  }
  if (openDemo?.cardPage === n && ctx.demos[openDemo.key]) {
    const card = await demoCard(ctx.demos[openDemo.key], div);
    div.querySelectorAll(':scope > .demo-card').forEach((e) => e.remove());
    div.append(card);
  }
}
on('pagerendered', drawDemoTags);

async function clickDemoTag(key, t, n, back) {
  if (openDemo?.key === key) { flipDemo(); return; }
  const end = await statementEnd(n, t, back);
  const { left, pw } = await textLines(end.page); // the text column: its left edge differs on odd and even pages
  openDemo = { key, label: t.label, tagPage: n, tagY: t.y, cardPage: end.page, cardY: end.y, cardX: Number.isFinite(left) ? left / pw : 0.12, side: 'front' };
  reportCurrent();
  if (!md.ready()) await md.load();
  refreshDemos();
  markListOpen();
}
function closeDemo() { if (!openDemo) return false; openDemo = null; refreshDemos(); markListOpen(); reportCurrent(); return true; }

// Opens a demo card from its key ("12/Démonstration 8", "11/Exercice 13"), as a click on its label would,
// and scrolls so that the card's top edge is a quarter down the viewer.
export async function openDemoByKey(key, side = 'front') {
  const d = ctx.demos[key];
  if (!ctx.pdfDoc || !d) return false;
  const { no, label } = splitKey(key);
  const exercise = !DEMO_LABEL.test(label);
  // The page recorded by the agent first (and its neighbours: the course may have moved a little), then the chapter.
  const order = [];
  if (d.page) order.push(d.page, d.page - 1, d.page + 1, d.page - 2, d.page + 2);
  const i = no ? ctx.chapters.findIndex((c) => c.title.match(/^\s*(\d+)/)?.[1] === no) : -1;
  const from = i >= 0 ? ctx.chapters[i].page : 1;
  const to = i >= 0 && ctx.chapters[i + 1] ? ctx.chapters[i + 1].page : ctx.pdfDoc.numPages;
  for (let n = from; n <= to; n++) order.push(n);
  const seen = new Set();
  for (const n of order) {
    if (n < 1 || n > ctx.pdfDoc.numPages || seen.has(n)) continue;
    seen.add(n);
    const t = (await (exercise ? pageExerciseTitles(n) : pageDemoTags(n))).find((x) => demoKey(x.label, n) === key);
    if (!t) continue;
    openDemo = null;
    await clickDemoTag(key, t, n, exercise ? 14 : undefined);
    if (!openDemo) return false;
    if (side === 'back') { openDemo.side = 'back'; refreshDemos(); }
    pushHistory();
    const box = $('viewerContainer'), div = ctx.viewer.getPageView(openDemo.cardPage - 1)?.div;
    if (div) box.scrollTop = div.offsetTop + openDemo.cardY * div.clientHeight - box.clientHeight / 4;
    return true;
  }
  toast(`${label} : étiquette introuvable dans ce PDF.`);
  return false;
}

export function refreshDemos() {
  document.querySelectorAll('#viewer .page[data-page-number]').forEach((div) => {
    div.querySelectorAll(':scope > .demo-tag, :scope > .demo-green, :scope > .demo-card').forEach((e) => e.remove());
    drawDemoTags(div, +div.dataset.pageNumber);
  });
}
// A click anywhere else on the pages closes the card.
$('viewerContainer').addEventListener('click', (e) => {
  if (openDemo && !e.target.closest('.demo-card, .demo-tag')) closeDemo();
});

// ---------- the card ----------
async function demoCard(d, div) {
  const card = el('div', { className: 'demo-card' + (openDemo.side === 'back' ? ' back' : '') });
  card.style.fontSize = `${div.clientWidth * 10 / 595.28}px`; // the course's 10 pt, at the page's zoom
  card.style.top = `${openDemo.cardY * 100}%`;
  card.style.left = `${openDemo.cardX * 100}%`;
  const f = await pdfFonts();
  if (f.body) card.style.setProperty('--demo-font', `"${f.body}"`);
  if (f.bold) card.style.setProperty('--demo-bold', `"${f.bold}"`);
  const exercise = !DEMO_LABEL.test(openDemo.label);
  const seg = el('div', { className: 'demo-seg', role: 'tablist' },
    el('button', { textContent: exercise ? 'Correction' : 'Démonstration', className: openDemo.side === 'front' ? 'on' : '', dataset: { side: 'front' } }),
    el('button', { textContent: 'Plan', className: openDemo.side === 'back' ? 'on' : '', dataset: { side: 'back' }, title: 'Le plan en quelques points (P)' }));
  seg.onclick = (e) => { const b = e.target.closest('button'); if (b && b.dataset.side !== openDemo.side) flipDemo(); };
  const bar = el('div', { className: 'demo-bar' },
    el('span', { className: 'demo-title', innerHTML: `${escapeHtml(openDemo.label)}${d.title ? ' — ' + md.renderInline(d.title) : ''}` }),
    seg,
    el('button', { className: 'demo-btn', title: 'Poser une question à Claude sur cette ' + (exercise ? 'correction' : 'démonstration'), onclick: (e) => { e.stopPropagation(); askAboutDemo(openDemo.key); } }, icon('spark')),
    el('button', { className: 'demo-btn', title: 'Fermer (Échap)', onclick: (e) => { e.stopPropagation(); closeDemo(); } }, icon('x')));
  const body = el('div', { className: 'demo-body' });
  if (openDemo.side === 'back') body.innerHTML = `<ol class="demo-plan">${(d.plan || []).map((p) => `<li>${md.renderInline(p)}</li>`).join('')}</ol>`;
  else body.innerHTML = md.renderDemoMarkdown(d.text || '');
  const foot = el('div', { className: 'demo-foot' });
  if (d.source) foot.append(el('div', { className: 'demo-src', textContent: d.source }));
  // What the agent corrected or completed in the notes: shown on demand, it says how far to trust the text.
  if (d.corrections?.length) {
    const det = el('details', { className: 'demo-corr' },
      el('summary', { textContent: `Corrections apportées aux notes (${d.corrections.length})` }),
      el('ul', { innerHTML: d.corrections.map((c) => `<li>${md.renderInline(c)}</li>`).join('') }));
    det.addEventListener('toggle', () => { ctx.state.showCorrections = det.open; saveSoon(); });
    det.open = !!ctx.state.showCorrections;
    foot.append(det);
  }
  card.append(bar, body, foot);
  card.addEventListener('click', (e) => e.stopPropagation());
  return card;
}
function flipDemo() {
  if (!openDemo) return false;
  openDemo.side = openDemo.side === 'front' ? 'back' : 'front';
  refreshDemos();
  return true;
}

// A question about the demonstration: the discussion of its item opens, the demonstration is attached.
async function askAboutDemo(key) {
  const d = ctx.demos[key];
  if (!d) return;
  const a = openDemo?.key === key ? anchorAt({ page: openDemo.tagPage, y: Math.max(0, openDemo.tagY - 0.01) }) : null;
  run('chat-show');
  if (a) run('open-conv', a);
  const { label } = splitKey(key);
  run('chat-attach', `[${!DEMO_LABEL.test(label) ? 'Correction' : 'Démonstration'} rédigée « ${key} »${d.title ? ` (${d.title})` : ''}, affichée à l'écran : lis-la avec read_demo.]`,
    `${label}${d.title ? ' — ' + d.title : ''} (rédigée)`);
}

// The demonstration written for a course item, if any: a label or exercise title just under the item.
ctx.demoForAnchor = async (a) => {
  if (!a || a.kind === 'chapitre' || !Object.keys(ctx.demos).length || !ctx.pdfDoc) return null;
  for (let n = a.page; n <= Math.min(a.page + 1, ctx.pdfDoc.numPages); n++) {
    const { demos: tags, exercises } = await pageInfo(n);
    for (const t of [...exercises, ...tags]) {
      const key = demoKey(t.label, n);
      if (ctx.demos[key] && anchorAt({ page: n, y: Math.max(0, t.y - 0.01) }).key === a.key) return key;
    }
  }
  return null;
};

// ---------- the list of additions (Ajouts tab), new ones, next / previous ----------
const isNew = (d) => d.written && d.written > (ctx.state.demosSeen?.[ctx.currentFile] || '');
const kindOrder = (label) => (DEMO_LABEL.test(label) ? 0 : 1);
// In course order: by the page the agent found (else the chapter), then demonstrations before exercises.
function sortedKeys() {
  return Object.keys(ctx.demos).sort((x, y) => {
    const a = ctx.demos[x], b = ctx.demos[y], ka = splitKey(x), kb = splitKey(y);
    return (+ka.no || 0) - (+kb.no || 0) || (a.page || 0) - (b.page || 0)
      || kindOrder(ka.label) - kindOrder(kb.label) || ka.label.localeCompare(kb.label, 'fr', { numeric: true });
  });
}
const chapterTitleOf = (no) => ctx.chapters.find((c) => c.title.match(/^\s*(\d+)/)?.[1] === no)?.title || (no ? `Chapitre ${no}` : 'Sans chapitre');

function updateBadge() {
  const all = Object.values(ctx.demos);
  const fresh = all.filter(isNew).length;
  const b = $('ajouts-count');
  b.textContent = fresh ? String(fresh) : '';
  b.classList.toggle('new', !!fresh);
  b.title = fresh ? `${fresh} nouveau${fresh > 1 ? 'x' : ''} sur ${all.length}` : '';
}

const FILTERS = { tout: 'Tout', demo: 'Démonstrations', ex: 'Exercices' };
export function renderAjouts() {
  const box = $('pane-ajouts');
  box.textContent = '';
  const keys = sortedKeys();
  if (!ctx.pdfDoc) { box.append(el('div', { className: 'empty-note', textContent: 'Aucun PDF ouvert.' })); return; }
  if (!keys.length) {
    box.append(el('div', { className: 'empty-note', textContent: "Pas encore de démonstration ni de correction rédigée pour ce poly. Elles arrivent toutes seules quand l'agent les a écrites." }));
    return;
  }
  const filter = FILTERS[ctx.state.ajoutsFilter] ? ctx.state.ajoutsFilter : 'tout';
  const seg = el('div', { className: 'seg small' });
  for (const [k, label] of Object.entries(FILTERS)) {
    seg.append(el('button', { textContent: label, className: k === filter ? 'on' : '', onclick: () => { ctx.state.ajoutsFilter = k; saveSoon(); renderAjouts(); } }));
  }
  box.append(el('div', { className: 'seg-row' }, seg, el('span', { className: 'grow' }), el('span', { textContent: `${keys.length} au total` })));
  const fresh = keys.filter((k) => isNew(ctx.demos[k]));
  if (fresh.length) {
    box.append(el('div', { className: 'new-banner' },
      el('span', { textContent: `${fresh.length} nouveau${fresh.length > 1 ? 'x' : ''} depuis ta dernière visite` }),
      el('button', { textContent: 'Vu', title: 'Ne plus les marquer comme nouveaux', onclick: () => markSeen() })));
  }
  const cur = ctx.viewer.currentPageNumber, curNo = chapterAt(cur)?.title.match(/^\s*(\d+)/)?.[1];
  let lastNo, curHead = null;
  for (const key of keys) {
    const { no, label } = splitKey(key), d = ctx.demos[key];
    const ex = !DEMO_LABEL.test(label);
    if ((filter === 'demo' && ex) || (filter === 'ex' && !ex)) continue;
    if (no !== lastNo) {
      const h = el('div', { className: 'dir', textContent: chapterTitleOf(no) });
      box.append(h);
      if (no === curNo) curHead = h;
      lastNo = no;
    }
    box.append(el('button', {
      className: 'item ajout' + (openDemo?.key === key ? ' cur' : '') + (d.page === cur ? ' here' : ''),
      dataset: { key }, title: `${label}${d.title ? ' — ' + d.title : ''}\nClic : ouvrir sous l'énoncé`,
      onclick: () => openDemoByKey(key),
    }, el('span', { className: 'ol-page', textContent: d.page || '' }),
    el('span', { className: 'ajout-kind ' + (ex ? 'ex' : 'demo'), textContent: label.replace(/^Démonstration/, 'Démo').replace(/^Exercice/, 'Ex.') }),
    el('span', { className: 'ajout-title', textContent: d.title || '' }),
    isNew(d) ? el('span', { className: 'dot-new', title: 'Nouveau' }) : null));
  }
  // The current chapter's additions are in view.
  if (curHead) requestAnimationFrame(() => { box.scrollTop = curHead.offsetTop - box.offsetTop - 4; });
}
function markListOpen() {
  document.querySelectorAll('#pane-ajouts .ajout').forEach((b) => b.classList.toggle('cur', b.dataset.key === openDemo?.key));
}
function markSeen() {
  const latest = Object.values(ctx.demos).map((d) => d.written || '').sort().at(-1) || new Date().toISOString();
  (ctx.state.demosSeen ??= {})[ctx.currentFile] = latest;
  saveSoon();
  updateBadge();
  if (tabShown('ajouts')) renderAjouts();
}
on('tab', (t) => { if (t === 'ajouts') renderAjouts(); });
on('page', (n) => { document.querySelectorAll('#pane-ajouts .ajout').forEach((b) => b.classList.toggle('here', ctx.demos[b.dataset.key]?.page === n)); });

// Next / previous addition from where the reader is (or from the card open).
async function step(dir) {
  const keys = sortedKeys();
  if (!keys.length) { toast('Aucune démonstration rédigée pour ce poly.'); return; }
  let i;
  if (openDemo && keys.includes(openDemo.key)) i = keys.indexOf(openDemo.key) + dir;
  else {
    const page = ctx.viewer.currentPageNumber;
    i = dir > 0 ? keys.findIndex((k) => (ctx.demos[k].page || 0) >= page) : keys.findLastIndex((k) => (ctx.demos[k].page || 0) < page);
  }
  if (i < 0 || i >= keys.length) { toast(dir > 0 ? 'Plus de démonstration rédigée après.' : 'Plus de démonstration rédigée avant.'); return; }
  await openDemoByKey(keys[i]);
}

// ---------- loading ----------
async function loadDemos(file, { announce = false } = {}) {
  const before = new Set(Object.keys(ctx.demos));
  const d = await api.demos(file);
  if (file !== ctx.currentFile) return;
  ctx.demos = d || {};
  // A course opened for the first time: what is already there is not "new".
  if (!(ctx.state.demosSeen ??= {})[file]) { markSeen(); }
  updateBadge();
  if (Object.keys(ctx.demos).length && !md.ready()) idle(() => md.load());
  refreshDemos();
  if (tabShown('ajouts')) renderAjouts();
  emit('demos');
  if (announce) {
    const added = Object.keys(ctx.demos).filter((k) => !before.has(k));
    if (added.length) toast(`${added.length} nouvel${added.length > 1 ? 's' : ''} ajout${added.length > 1 ? 's' : ''} de l'agent`, { action: { label: 'Voir', run: () => run('side-tab', 'ajouts') } });
  }
}
on('file-opening', () => { ctx.demos = {}; openDemo = null; tagCache.clear(); courseFonts = null; updateBadge(); });
on('course', (file) => loadDemos(file)); // the chapters are known now: demo keys can be read
// New demonstrations from Arakis (OneDrive synced the file): reload them for the open course.
api.onDemosChanged((name) => {
  if (!ctx.currentFile || !name) return;
  const base = ctx.currentFile.split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  if (name === base + '.json') loadDemos(ctx.currentFile, { announce: true });
});

// ---------- commands ----------
command('next-demo', { title: 'Ajout suivant (démonstration ou correction rédigée)', keys: 'N', group: 'Cours', run: () => step(1) });
command('prev-demo', { title: 'Ajout précédent', keys: 'Maj+N', group: 'Cours', run: () => step(-1) });
command('flip-demo', { title: 'Démonstration ouverte : texte / plan', keys: 'P', group: 'Cours', run: flipDemo });
command('close-demo', { title: 'Fermer la démonstration', keys: 'Échap', group: 'Cours', hidden: true, run: closeDemo });
command('open-demo', { hidden: true, run: (key, side) => (key ? openDemoByKey(key, side) : closeDemo()) });
command('demo-seen', { title: 'Marquer les ajouts comme vus', group: 'Cours', run: markSeen });
export const demoIsOpen = () => !!openDemo;
