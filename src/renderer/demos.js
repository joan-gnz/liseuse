// Written demonstrations and exercise corrections (project cours-complet). An agent writes them every evening
// from the secretaries' notes and copies data/demos/<PDF name>.json here through OneDrive:
// { "<chapter>/<label>": { title, plan: [..], text, corrections: [..], source, written, page } }.
// The labels start again at 1 in every chapter, hence the chapter number in the key ("12/Démonstration 8").
//
// In the PDF, the statement that has one gets a small tab hanging from the bottom edge of its box
// ("Démonstration ▾", "Correction ▾"), and its yellow "Démonstration N" margin label lifts under the mouse.
// A click on either unfolds the card right there, under the statement, in the course's own fonts, with the
// plan as a second side. Where the statement ends is worked out from the boxes drawn on the page
// (demoplace.js), so it does not depend on where the margin label happens to sit. The "Ajouts" tab lists
// them all; N / Maj+N go to the next / previous one.
import { $, api, ctx, el, icon, on, emit, saveSoon, command, run, chapterAt, anchorAt, toast, idle, demoTitle as cleanTitle, texText } from './core.js';
import { pageTextContent, pushHistory, reportCurrent } from './viewer.js';
import * as md from './markdown.js';
import { tabShown } from './sidebar.js';
import * as P from './demoplace.js';

// The open card: { key, label, side: 'front' | 'back', tagPage, owner: { page, y }, end: { page, y, x0, x1 } },
// positions in PDF points.
let openDemo = null;
Object.defineProperty(ctx, 'openDemoKey', { get: () => openDemo?.key || null }); // for Claude (get_context)
const DEMO_LABEL = P.DEMO_LABEL;
const isExercise = (label) => !DEMO_LABEL.test(label);
const CARD_GAP = 5;     // pt between the statement's box and the card
let courseFonts = null; // Promise of { body, bold } font families of the open PDF
const infoCache = new Map();  // page -> Promise of { labels, exercises, pw, ph }: from the text, cheap
const geoCache = new Map();   // page -> Promise of the page's boxes and lines (demoplace.js): on demand
const placeCache = new Map(); // "page|label" -> Promise of { owner, end }

// ---------- reading the pages ----------
function pageInfo(n) {
  if (!infoCache.has(n)) infoCache.set(n, pageTextContent(n).then(({ items: tc, pw, ph }) => ({
    labels: P.demoLabelsOf(tc, ph), exercises: P.exerciseTitlesOf(tc, pw, ph), pw, ph,
  })));
  return infoCache.get(n);
}

// Top edges (points) of the course items of page n. The index gives the top of the item's frame (items with
// `bottom`); an index from before that gave the title's line, a little lower.
const framedIndex = () => ctx.items.some((it) => Number.isFinite(it.bottom));
const itemTop = (it, ph, framed) => (framed ? it.y * ph : (it.y + 0.02) * ph - 9);
function itemTops(n, ph) { const f = framedIndex(); return ctx.items.filter((it) => it.page === n).map((it) => itemTop(it, ph, f)); }

// The page's frames come from its drawing operators: asked once per page, and only for pages with a
// written demonstration.
function pageGeo(n) {
  if (!geoCache.has(n)) {
    const doc = ctx.pdfDoc;
    geoCache.set(n, (async () => {
      const [{ items: tc, pw, ph, vp }, page] = await Promise.all([pageTextContent(n), doc.getPage(n)]);
      const lines = P.linesOf(tc, pw, ph);
      let shapes = [], rules = [];
      try { ({ shapes, rules } = P.shapesFromOps(await page.getOperatorList(), ctx.pdfjsLib.OPS, (x, y) => vp.convertToViewportPoint(x, y))); } catch {}
      return { n, pw, ph, lines, area: P.textArea(rules, ph), boxes: P.boxesOf(shapes, pw, ph), items: itemTops(n, ph) };
    })());
  }
  return geoCache.get(n);
}

// Where the statement of a label (or exercise title) on page n starts and ends.
function placement(t, n) {
  const id = `${n}|${t.label}`;
  if (!placeCache.has(id)) placeCache.set(id, (async () => {
    const g = await pageGeo(n);
    const y = t.corners ? P.labelOwnerTop(g, t) : t.top;
    const last = ctx.pdfDoc.numPages;
    let end = await P.statementEnd(pageGeo, last, n, y);
    // The index (pdfindex.js) knows the frames too: where the item's frame ends when the page's drawing gave
    // no box, and the course's own proof that follows it. Without these fields, the same from the page.
    const framed = framedIndex();
    const it = framed && ctx.items.find((i) => i.page === n && Math.abs(itemTop(i, g.ph, true) - y) < 12);
    if (it && !end.boxed && Number.isFinite(it.bottom)) {
      const p = it.endPage || it.page;
      end = { ...end, page: p, y: it.bottom * (await pageGeo(p)).ph };
      if (Number.isFinite(it.x0) && Number.isFinite(it.x1)) Object.assign(end, { x0: it.x0 * g.pw, x1: it.x1 * g.pw });
    }
    if (it?.proof && Number.isFinite(it.proof.bottom)) {
      const p = it.proof.endPage || it.proof.page;
      end = { ...end, page: p, y: it.proof.bottom * (await pageGeo(p)).ph, proof: true };
    } else if (!framed) {
      const proof = await P.proofAfter(pageGeo, last, end);
      if (proof) end = { ...proof, proof: true };
    }
    return { owner: { page: n, y }, end };
  })());
  return placeCache.get(id);
}

// The course item that owns a placement (for the discussions).
const ownerAnchor = (p, ph) => anchorAt({ page: p.owner.page, y: Math.min(1, p.owner.y / ph + 0.02) });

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
    const fonts = { body: loaded(body) ? body : null, bold: loaded(bold) ? bold : null };
    // The tabs and the cards on the pages use them (CSS variables of the viewer).
    for (const [k, f] of Object.entries(fonts)) if (f) $('viewer').style.setProperty(`--demo-${k}`, `"${f}"`);
    return fonts;
  })().catch(() => ({}));
  return courseFonts;
}

// "12/Démonstration 8": the number of the chapter holding page n (outline title "12. …"), then the label.
function demoKey(label, n) {
  const no = chapterAt(n)?.title.match(/^\s*(\d+)/)?.[1];
  return no ? `${no}/${label}` : label;
}
const splitKey = (key) => { const i = key.indexOf('/'); return { no: i > 0 ? key.slice(0, i) : null, label: key.slice(i + 1) }; };
const shortLabel = (label) => label.replace(/^Démonstration/, 'Démo').replace(/^Exercice/, 'Ex.');

// ---------- on the page ----------
const clipTo = (pts, x0, y0) => `polygon(${pts.map(([x, y]) => `${(x - x0).toFixed(1)}px ${(y - y0).toFixed(1)}px`).join(', ')})`;

// A copy of the printed label's pixels, laid over it: it lifts when the mouse is on the label.
function liftedTag(div, pts) {
  const src = div.querySelector('.canvasWrapper canvas');
  if (!src || !src.width) return null;
  const W = div.clientWidth, H = div.clientHeight, k = src.width / W;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.max(0, Math.min(...xs)), y0 = Math.max(0, Math.min(...ys)), x1 = Math.min(W, Math.max(...xs)), y1 = Math.min(H, Math.max(...ys));
  const c = document.createElement('canvas');
  c.className = 'demo-lift';
  c.width = Math.max(1, Math.round((x1 - x0) * k)); c.height = Math.max(1, Math.round((y1 - y0) * k));
  c.getContext('2d').drawImage(src, Math.round(x0 * k), Math.round(y0 * k), c.width, c.height, 0, 0, c.width, c.height);
  Object.assign(c.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px`, clipPath: clipTo(pts, x0, y0) });
  return c;
}

const OVERLAYS = ':scope > .demo-hit, :scope > .demo-lift, :scope > .demo-pull, :scope > .demo-card';
async function drawDemoTags(div, n) {
  if (!ctx.pdfDoc || !Object.keys(ctx.demos).length) return;
  const doc = ctx.pdfDoc, token = (div._demoToken = {});
  const stale = () => doc !== ctx.pdfDoc || div._demoToken !== token || !div.isConnected;
  const info = await pageInfo(n);
  if (stale()) return;
  pdfFonts();
  div.querySelectorAll(OVERLAYS).forEach((e) => e.remove());
  const W = div.clientWidth, H = div.clientHeight, sx = W / info.pw, sy = H / info.ph;
  div.style.setProperty('--pt', `${sx}px`); // one PDF point at the page's zoom: the tabs and cards are sized in it
  // The margin labels: the printed tag is the button, and lifts under the mouse.
  for (const t of info.labels) {
    const key = demoKey(t.label, n), d = ctx.demos[key];
    if (!d) continue;
    const pts = t.corners.map(([x, y]) => [x * sx, y * sy]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    const b = el('button', {
      className: 'demo-hit' + (openDemo?.key === key ? ' open' : ''),
      style: { left: `${x0}px`, top: `${y0}px`, width: `${Math.max(...xs) - x0}px`, height: `${Math.max(...ys) - y0}px`, clipPath: clipTo(pts, x0, y0) },
      title: `${t.label} : ${texText(cleanTitle(d.title, t.label))}\nClic : la démonstration faite en classe · clic encore : le plan`,
      'aria-label': `${t.label}, démonstration rédigée`,
    });
    b.onclick = (e) => { e.stopPropagation(); clickTag(key, t, n); };
    div.append(b);
    const lift = liftedTag(div, pts);
    if (lift) { if (openDemo?.key === key) lift.classList.add('open'); div.append(lift); }
  }
  // Exercise titles: the title is the button.
  for (const t of info.exercises) {
    const key = demoKey(t.label, n), d = ctx.demos[key];
    if (!d) continue;
    const b = el('button', {
      className: 'demo-hit ex' + (openDemo?.key === key ? ' open' : ''),
      style: { left: `${t.x0 * sx - 2}px`, top: `${t.top * sy - 2}px`, width: `${(t.x1 - t.x0) * sx + 4}px`, height: `${(t.base - t.top) * sy * 1.35 + 4}px` },
      title: `${t.label} : la correction faite en classe\nClic : la correction · clic encore : le plan`,
      'aria-label': `${t.label}, correction rédigée`,
    });
    b.onclick = (e) => { e.stopPropagation(); clickTag(key, t, n); };
    div.append(b);
  }
  // The tabs hanging under the statements that end on this page (they may start on the page before).
  const sources = [[n, info]];
  if (n > 1) sources.unshift([n - 1, await pageInfo(n - 1)]);
  for (const [m, inf] of sources) {
    for (const t of [...inf.labels, ...inf.exercises]) {
      const key = demoKey(t.label, m), d = ctx.demos[key];
      if (!d || openDemo?.key === key) continue;
      placement(t, m).then((p) => {
        if (stale() || p.end.page !== n || openDemo?.key === key) return;
        const ex = isExercise(t.label);
        const tab = el('button', {
          className: 'demo-pull' + (isNew(d) ? ' fresh' : ''),
          style: { left: `${(p.end.x1 / info.pw) * 100}%`, top: `${(p.end.y / info.ph) * 100}%` },
          title: `${t.label} — ${texText(cleanTitle(d.title, t.label))}\nClic : ${ex ? 'la correction' : 'la démonstration'} faite en classe`,
        }, el('span', { textContent: ex ? 'Correction' : 'Démonstration' }), icon('down'));
        tab.onclick = (e) => { e.stopPropagation(); clickTag(key, t, m); };
        div.append(tab);
      }).catch((e) => console.error('[demos]', e));
    }
  }
  if (openDemo?.end.page === n && ctx.demos[openDemo.key]) {
    const o = openDemo, card = await demoCard(ctx.demos[o.key], div, info, o);
    if (stale() || openDemo !== o) return;
    div.querySelectorAll(':scope > .demo-card').forEach((e) => e.remove());
    div.append(card);
  }
}
on('pagerendered', drawDemoTags);

async function clickTag(key, t, n) {
  if (openDemo?.key === key) { flipDemo(); return; }
  const p = await placement(t, n);
  openDemo = { key, label: t.label, tagPage: n, owner: p.owner, end: p.end, side: 'front' };
  reportCurrent();
  if (!md.ready()) await md.load();
  refreshDemos();
  markListOpen();
}
function closeDemo() { if (!openDemo) return false; openDemo = null; refreshDemos(); markListOpen(); reportCurrent(); return true; }

// Opens a demo card from its key ("12/Démonstration 8", "11/Exercice 13"), as a click on its label would,
// and scrolls so that the statement's title and the card's beginning are both in view.
export async function openDemoByKey(key, side = 'front') {
  const d = ctx.demos[key];
  if (!ctx.pdfDoc || !d) return false;
  const { no, label } = splitKey(key);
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
    const info = await pageInfo(n);
    const t = (isExercise(label) ? info.exercises : info.labels).find((x) => demoKey(x.label, n) === key);
    if (!t) continue;
    openDemo = null;
    await clickTag(key, t, n);
    if (!openDemo) return false;
    if (side === 'back') { openDemo.side = 'back'; refreshDemos(); }
    pushHistory();
    await scrollToCard();
    return true;
  }
  toast(`${label} : introuvable dans ce PDF.`);
  return false;
}
// The statement's title a little below the top of the viewer, unless the card would then start too low.
async function scrollToCard() {
  const box = $('viewerContainer'), o = openDemo;
  const at = async (page, y) => { const div = ctx.viewer.getPageView(page - 1)?.div; return div ? div.offsetTop + y / (await pageInfo(page)).ph * div.clientHeight : null; };
  const top = await at(o.owner.page, o.owner.y), card = await at(o.end.page, o.end.y);
  if (top === null || card === null || openDemo !== o) return;
  let s = top - box.clientHeight * 0.1;
  if (card - s > box.clientHeight * 0.55) s = card - box.clientHeight * 0.4;
  box.scrollTop = s;
}

export function refreshDemos() {
  document.querySelectorAll('#viewer .page[data-page-number]').forEach((div) => {
    div.querySelectorAll(OVERLAYS).forEach((e) => e.remove());
    if (div.querySelector('.canvasWrapper canvas')) drawDemoTags(div, +div.dataset.pageNumber);
  });
}
// A click anywhere else on the pages closes the card.
$('viewerContainer').addEventListener('click', (e) => {
  if (openDemo && !e.target.closest('.demo-card, .demo-hit, .demo-pull')) closeDemo();
});

// ---------- the card ----------
async function demoCard(d, div, info, o) {
  const ex = isExercise(o.label);
  const card = el('div', { className: 'demo-card' + (o.side === 'back' ? ' back' : '') + (ex ? ' ex' : '') });
  card.style.top = `${((o.end.y + CARD_GAP) / info.ph) * 100}%`;
  card.style.left = `${(o.end.x0 / info.pw) * 100}%`;
  card.style.width = `${((o.end.x1 - o.end.x0) / info.pw) * 100}%`;
  await pdfFonts();
  const seg = el('div', { className: 'demo-seg', role: 'tablist' },
    el('button', { textContent: ex ? 'Correction' : 'Démonstration', className: o.side === 'front' ? 'on' : '', role: 'tab', dataset: { side: 'front' } }),
    el('button', { textContent: 'Plan', className: o.side === 'back' ? 'on' : '', role: 'tab', dataset: { side: 'back' }, title: 'Le plan en quelques points (P)' }));
  seg.onclick = (e) => { const b = e.target.closest('button'); if (b && b.dataset.side !== o.side) flipDemo(); };
  const title = cleanTitle(d.title, o.label);
  const head = el('div', { className: 'demo-head' },
    el('div', { className: 'demo-name' },
      el('span', { className: 'demo-kind', textContent: o.label }),
      title ? el('span', { className: 'demo-title', innerHTML: md.renderInline(title) }) : null),
    seg,
      el('button', { className: 'demo-btn', title: (api.edition === 'partagee' ? 'Préparer une question pour ton Claude' : 'Poser une question à Claude') + ' sur cette ' + (ex ? 'correction' : 'démonstration'), 'aria-label': 'Demander à Claude', onclick: (e) => { e.stopPropagation(); askAboutDemo(o.key); } }, icon('spark')),
    el('button', { className: 'demo-btn', title: 'Fermer (Échap)', 'aria-label': 'Fermer', onclick: (e) => { e.stopPropagation(); closeDemo(); } }, icon('x')));
  const body = el('div', { className: 'demo-body' });
  if (o.side === 'back') body.innerHTML = `<ol class="demo-plan">${(d.plan || []).map((p) => `<li>${md.renderInline(p)}</li>`).join('')}</ol>`;
  else body.innerHTML = md.renderDemoMarkdown(d.text || '');
  const foot = el('div', { className: 'demo-foot' });
  // What the agent corrected or completed in the notes: shown on demand, it says how far to trust the text.
  if (d.corrections?.length) {
    const det = el('details', { className: 'demo-corr' },
      el('summary', { textContent: `Corrections apportées aux notes (${d.corrections.length})` }),
      el('ul', { innerHTML: d.corrections.map((c) => `<li>${md.renderInline(c)}</li>`).join('') }));
    det.addEventListener('toggle', () => { ctx.state.showCorrections = det.open; saveSoon(); });
    det.open = !!ctx.state.showCorrections;
    foot.append(det);
  }
  if (d.source) foot.append(el('div', { className: 'demo-src', textContent: d.source }));
  card.append(head, body);
  if (foot.childNodes.length) card.append(foot);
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
  let a = null;
  if (openDemo?.key === key) a = ownerAnchor(openDemo, (await pageInfo(openDemo.owner.page)).ph);
  run('chat-show');
  if (a) run('open-conv', a);
  const { label } = splitKey(key), title = cleanTitle(d.title, label);
  run('chat-attach', `[${isExercise(label) ? 'Correction' : 'Démonstration'} rédigée « ${key} »${title ? ` (${title})` : ''}, affichée à l'écran : lis-la avec read_demo.]`,
    `${label}${title ? ' — ' + texText(title) : ''} (rédigée)`);
}

// The demonstration written for a course item, if any: a label or exercise title whose statement is that item.
ctx.demoForAnchor = async (a) => {
  if (!a || a.kind === 'chapitre' || !Object.keys(ctx.demos).length || !ctx.pdfDoc) return null;
  for (let n = a.page; n <= Math.min(a.page + 1, ctx.pdfDoc.numPages); n++) {
    const info = await pageInfo(n);
    for (const t of [...info.exercises, ...info.labels]) {
      const key = demoKey(t.label, n);
      if (ctx.demos[key] && ownerAnchor(await placement(t, n), info.ph).key === a.key) return key;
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
  const keep = box.scrollTop;
  box.textContent = '';
  const keys = sortedKeys();
  if (!ctx.pdfDoc) { box.append(el('div', { className: 'empty-note', textContent: 'Aucun PDF ouvert.' })); return; }
  if (!keys.length) {
    box.append(el('div', { className: 'empty-note', textContent: "Pas encore de démonstration ni de correction rédigée pour ce poly. Elles arrivent toutes seules quand l'agent les a écrites." }));
    return;
  }
  // Titles carry formulas ("Irrationalité de $\sqrt{2}$"): typeset them once KaTeX is there.
  const rich = md.ready();
  if (!rich) md.load().then(() => { if (tabShown('ajouts')) renderAjouts(); });
  const filter = FILTERS[ctx.state.ajoutsFilter] ? ctx.state.ajoutsFilter : 'tout';
  const seg = el('div', { className: 'seg small' });
  const nDemo = keys.filter((k) => !isExercise(splitKey(k).label)).length;
  const counts = { tout: keys.length, demo: nDemo, ex: keys.length - nDemo };
  for (const [k, label] of Object.entries(FILTERS)) {
    seg.append(el('button', { textContent: label, title: String(counts[k]), className: k === filter ? 'on' : '', onclick: () => { ctx.state.ajoutsFilter = k; saveSoon(); box.scrollTop = 0; renderAjouts(); } }));
  }
  box.append(el('div', { className: 'seg-row ajouts-head' }, seg));
  const fresh = keys.filter((k) => isNew(ctx.demos[k]));
  if (fresh.length) {
    box.append(el('div', { className: 'new-banner' },
      el('span', { className: 'dot-new' }),
      el('span', { className: 'grow', textContent: `${fresh.length} nouveau${fresh.length > 1 ? 'x' : ''} depuis ta dernière visite` }),
      el('button', { textContent: 'Vu', title: 'Ne plus les marquer comme nouveaux', onclick: () => markSeen() })));
  }
  const cur = ctx.viewer.currentPageNumber, curNo = chapterAt(cur)?.title.match(/^\s*(\d+)/)?.[1];
  let lastNo, curHead = null, group = null;
  for (const key of keys) {
    const { no, label } = splitKey(key), d = ctx.demos[key];
    const ex = isExercise(label);
    if ((filter === 'demo' && ex) || (filter === 'ex' && !ex)) continue;
    if (no !== lastNo) {
      const h = el('div', { className: 'dir ajouts-chap', textContent: chapterTitleOf(no) });
      group = el('div', { className: 'ajouts-group' }, h);
      box.append(group);
      if (no === curNo) curHead = group;
      lastNo = no;
    }
    const title = cleanTitle(d.title, label);
    const t = el('span', { className: 'ajout-title' });
    if (rich && /\$/.test(title)) t.innerHTML = md.renderInline(title); else t.textContent = texText(title);
    group.append(el('button', {
      className: 'item ajout' + (ex ? ' is-ex' : '') + (openDemo?.key === key ? ' cur' : '') + (d.page === cur ? ' here' : ''),
      dataset: { key }, title: `${label}${title ? ' — ' + texText(title) : ''}\nClic : ouvrir sous l'énoncé`,
      onclick: () => openDemoByKey(key),
    }, el('span', { className: 'ajout-kind', 'aria-hidden': 'true' }),
    el('span', { className: 'ajout-label', textContent: shortLabel(label) }),
    t,
    isNew(d) ? el('span', { className: 'dot-new', title: 'Nouveau' }) : null,
    el('span', { className: 'ol-page', textContent: d.page || '' })));
  }
  // The current chapter's additions are in view (the first time; after that the list stays where it was).
  if (keep) box.scrollTop = keep;
  else if (curHead) requestAnimationFrame(() => { box.scrollTop = curHead.offsetTop - box.offsetTop - 4; });
}
function markListOpen() {
  let cur = null;
  document.querySelectorAll('#pane-ajouts .ajout').forEach((b) => { const on = b.dataset.key === openDemo?.key; b.classList.toggle('cur', on); if (on) cur = b; });
  // The open one stays in view in the list (below the sticky headers).
  if (cur && tabShown('ajouts')) {
    const box = $('pane-ajouts'), r = cur.getBoundingClientRect(), b = box.getBoundingClientRect();
    if (r.top < b.top + 70 || r.bottom > b.bottom - 8) box.scrollTop += r.top - b.top - b.height / 3;
  }
}
function markSeen() {
  const latest = Object.values(ctx.demos).map((d) => d.written || '').sort().at(-1) || new Date().toISOString();
  (ctx.state.demosSeen ??= {})[ctx.currentFile] = latest;
  saveSoon();
  updateBadge();
  if (tabShown('ajouts')) renderAjouts();
  refreshDemos();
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
const clearCaches = () => { infoCache.clear(); geoCache.clear(); placeCache.clear(); };
on('file-opening', () => {
  ctx.demos = {}; openDemo = null; clearCaches(); courseFonts = null; updateBadge();
  $('viewer').style.removeProperty('--demo-body'); $('viewer').style.removeProperty('--demo-bold');
});
on('course', (file) => loadDemos(file)); // the chapters are known now: demo keys can be read
// The course items help to find where unboxed statements stop: placements made before they came are redone.
on('items', () => { geoCache.clear(); placeCache.clear(); if (Object.keys(ctx.demos).length) refreshDemos(); });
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
// For the tests: where the open card is.
export const openDemoState = () => openDemo && JSON.parse(JSON.stringify(openDemo));
