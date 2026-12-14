// The PDF viewer (pdf.js): opening files, history, zoom, dark page, find, links between PDFs.
// pdf.js draws only the pages near the screen and keeps a small buffer of drawn pages; canvases are capped
// (maxCanvasPixels) and a sharp "detail" canvas covers the visible part when zoomed in, which keeps memory
// low on a laptop.
import { $, api, ctx, emit, on, saveSoon, saveNow, relName, idle, command, chapterAt, el, anchorAt } from './core.js';

const pdfjsLib = await import('../../node_modules/pdfjs-dist/build/pdf.min.mjs');
globalThis.pdfjsLib = pdfjsLib;
const { EventBus, PDFViewer, PDFLinkService, PDFFindController, LinkTarget } =
  await import('../../node_modules/pdfjs-dist/web/pdf_viewer.mjs');
const NM = new URL('../../node_modules/', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = NM + 'pdfjs-dist/build/pdf.worker.min.mjs';

// After a jump, pdf.js gives the focus to the page's text once it is drawn, and the browser then scrolls to the
// top of that page: a link to a section landed on its page only. The focus must not move the page.
const focus = HTMLElement.prototype.focus;
HTMLElement.prototype.focus = function (opts) { return focus.call(this, this.classList.contains('textLayer') ? { ...opts, preventScroll: true } : opts); };

const container = $('viewerContainer');
const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
const findController = new PDFFindController({ eventBus, linkService });
const viewer = new PDFViewer({
  container, viewer: $('viewer'), eventBus, linkService, findController,
  textLayerMode: 1, annotationMode: pdfjsLib.AnnotationMode.ENABLE,
  maxCanvasPixels: 2 ** 22, // ~4 Mpx per page canvas; the detail canvas keeps the visible part sharp
});
linkService.setViewer(viewer);
Object.assign(ctx, { viewer, linkService, eventBus, pdfjsLib });

let loadingTask = null;
const back = [], fwd = [];

// Remember where we were before any jump, for Back/Forward.
const here = () => (ctx.currentFile ? { file: ctx.currentFile, ...topPos() } : null);
export function pushHistory() { const h = here(); if (h) { back.push(h); fwd.length = 0; if (back.length > 200) back.shift(); } updateHistoryButtons(); }
for (const fn of ['goToDestination', 'goToPage']) {
  const orig = linkService[fn].bind(linkService);
  linkService[fn] = (...a) => { pushHistory(); return orig(...a); };
}
function updateHistoryButtons() { $('btn-back').disabled = !back.length; $('btn-fwd').disabled = !fwd.length; }

// page: the page, or with y (0 top, 1 bottom) that place in it; exact: y is the top of the window, not an item's
// title to show a little below it. Nothing given: the place where the reader left this file.
let placed = false; // false while a file opens: the positions seen then are not the reader's
export async function openFile(file, { page, y, x, anchor, exact, history = true } = {}) {
  if (!file) return;
  if (file === ctx.currentFile && ctx.pdfDoc) { jump({ page, y, x, anchor, exact }, history); return; }
  if (history) pushHistory();
  let data;
  try { data = await api.readFile(file); } catch { alert(`Impossible d'ouvrir ${file}`); return; }
  let doc, task;
  try {
    task = pdfjsLib.getDocument({
      data, cMapUrl: NM + 'pdfjs-dist/cmaps/', cMapPacked: true,
      standardFontDataUrl: NM + 'pdfjs-dist/standard_fonts/', wasmUrl: NM + 'pdfjs-dist/wasm/',
      isEvalSupported: false,
    });
    doc = await task.promise;
  } catch (e) { alert(`Impossible de lire ${file} : ${e.message || e}`); return; }
  placed = false;
  const oldTask = loadingTask;
  loadingTask = task;
  ctx.pdfDoc = doc;
  ctx.currentFile = file;
  imageBoxes.clear(); textCache.clear();
  viewer.setDocument(doc);
  linkService.setDocument(doc);
  oldTask?.destroy(); // frees the previous PDF
  $('empty').hidden = true;
  document.body.classList.add('has-doc');
  setTitle(file);
  $('page-count').textContent = doc.numPages;
  ctx.state.file = file;
  // Recent files, most recent first (the palette and the Files tab show them).
  ctx.state.recent = [file, ...(ctx.state.recent || []).filter((f) => f !== file)].slice(0, 8);
  saveSoon();
  const left = ctx.state.lastPos?.[file];
  const start = page ? { page, y, x, exact } : left ? { ...left, exact: true } : { page: ctx.state.lastPages[file] ?? 1 };
  start.page = Math.min(start.page, doc.numPages);
  emit('file-opening', file, doc);
  eventBus.on('pagesinit', function once() {
    eventBus.off('pagesinit', once);
    viewer.currentScaleValue = ctx.state.scale || 'page-width';
    if (anchor) linkService.setHash(anchor);
    else {
      showPlace(start);
      // Pages of different sizes get their real height a little later: place again, unless the reader has moved.
      const at = container.scrollTop;
      const again = () => { eventBus.off('pagesloaded', again); if (doc === ctx.pdfDoc && Math.abs(container.scrollTop - at) < 2) showPlace(start); };
      eventBus.on('pagesloaded', again);
    }
    placed = true;
    pageChanged(viewer.currentPageNumber);
    reportCurrent();
    emit('file-opened', file, doc);
  });
}

function setTitle(file) {
  const parts = relName(file).split(/[\\/]/), name = parts.pop().replace(/\.pdf$/i, '');
  const t = $('title');
  t.textContent = '';
  t.title = relName(file);
  for (const p of parts.slice(-2)) t.append(el('span', { className: 'crumb', textContent: p }));
  t.append(el('span', { className: 'crumb-file', textContent: name }));
  document.title = `${name} — Liseuse`;
}

// Scrolls to a place of the open PDF. An item's title (y) is shown a little below the top of the window.
export function showPlace({ page, y, x, exact }) {
  const div = viewer.getPageView(page - 1)?.div;
  if (!Number.isFinite(y) || !div) { viewer.currentPageNumber = page; return; }
  container.scrollTop = div.offsetTop + div.clientTop + y * div.clientHeight - (exact || y <= 0 ? 0 : 24);
  if (Number.isFinite(x)) container.scrollLeft = x * container.scrollWidth;
}

export function jump({ page, y, x, anchor, exact }, history = true) {
  if (history && (page || anchor)) pushHistory();
  if (anchor) linkService.setHash(anchor);
  else if (page) showPlace({ page, y, x, exact });
}

export function reportCurrent() {
  if (!ctx.currentFile) return;
  let anchor = null;
  try { if (ctx.pdfDoc) anchor = anchorAt(centerPos()); } catch {}
  // What the student sees, for Claude (in-app agent, or their own Claude through the connector).
  api.agent.setCurrent({ file: ctx.currentFile, page: viewer.currentPageNumber, pages: ctx.pdfDoc?.numPages, anchor, selection: ctx.selectionText || '', demo: ctx.openDemoKey || null });
}

function pageChanged(n) {
  $('page-num').value = n;
  const total = ctx.pdfDoc?.numPages || 1;
  $('progress').style.transform = `scaleX(${total > 1 ? (n - 1) / (total - 1) : 1})`;
  const ch = chapterAt(n);
  $('section').textContent = ch ? ch.title : '';
  $('section').hidden = !ch;
}
on('outline', () => ctx.pdfDoc && pageChanged(viewer.currentPageNumber));

eventBus.on('pagechanging', ({ pageNumber }) => {
  pageChanged(pageNumber);
  if (ctx.currentFile) { ctx.state.lastPages[ctx.currentFile] = pageNumber; saveSoon(); }
  reportCurrent();
  emit('page', pageNumber);
});
eventBus.on('scalechanging', ({ presetValue, scale }) => {
  ctx.state.scale = presetValue || scale; saveSoon();
  $('zoom-label').textContent = `${Math.round(scale * 100)} %`;
  $('zoom-label').classList.toggle('on', presetValue === 'page-width');
});
eventBus.on('updateviewarea', () => {
  if (placed && ctx.currentFile) { (ctx.state.lastPos ??= {})[ctx.currentFile] = topPos(); saveSoon(); }
  emit('viewarea');
});
window.addEventListener('beforeunload', () => saveNow());
eventBus.on('pagerendered', ({ source, pageNumber, isDetailView }) => {
  if (isDetailView || !source?.div) return;
  keepImageColours(source.div, pageNumber);
  emit('pagerendered', source.div, pageNumber);
});

$('page-num').addEventListener('change', (e) => {
  const n = parseInt(e.target.value, 10);
  if (ctx.pdfDoc && n >= 1 && n <= ctx.pdfDoc.numPages) jump({ page: n });
  else e.target.value = viewer.currentPageNumber;
  container.focus();
});
$('page-num').addEventListener('focus', (e) => e.target.select());
$('page-num').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = viewer.currentPageNumber; container.focus(); } });

export function goBack() { const h = back.pop(); if (!h) return; const c = here(); if (c) fwd.push(c); updateHistoryButtons(); openFile(h.file, { ...h, exact: true, history: false }); }
export function goFwd() { const h = fwd.pop(); if (!h) return; const c = here(); if (c) back.push(c); updateHistoryButtons(); openFile(h.file, { ...h, exact: true, history: false }); }
updateHistoryButtons();

export const zoom = (f) => { if (ctx.pdfDoc) viewer.currentScale = Math.min(5, Math.max(0.25, viewer.currentScale * f)); };
export const fitWidth = () => { if (ctx.pdfDoc) viewer.currentScaleValue = 'page-width'; };
container.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1); } }, { passive: false });

// After a panel opens or closes, keep "fit width" fitted.
export const refit = () => { if (ctx.pdfDoc && typeof ctx.state.scale === 'string') requestAnimationFrame(() => (viewer.currentScaleValue = ctx.state.scale)); };
let resizeTimer;
window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(refit, 120); });

// Where the middle of the viewer is: page number and height within the page (0 top, 1 bottom).
export function centerPos() {
  const p = posAt(container.scrollTop + container.clientHeight / 2);
  return { page: p.page, y: Math.min(1, Math.max(0, p.y)) };
}
// What is at the very top of the window (y < 0: the gap above the page), and how far right it is scrolled.
function topPos() {
  return { ...posAt(container.scrollTop), x: container.scrollLeft / (container.scrollWidth || 1) };
}
function posAt(mid) {
  const n = ctx.pdfDoc?.numPages || 0;
  let lo = 0, hi = n - 1, found = -1;
  while (lo <= hi) { // pages are stacked: binary search on their bottom edge
    const m = (lo + hi) >> 1, div = viewer.getPageView(m)?.div;
    if (!div) break;
    if (div.offsetTop + div.offsetHeight >= mid) { found = m; hi = m - 1; } else lo = m + 1;
  }
  if (found < 0) return { page: viewer.currentPageNumber || 1, y: 0.5 };
  const div = viewer.getPageView(found).div;
  return { page: found + 1, y: (mid - div.offsetTop - div.clientTop) / div.clientHeight };
}

// ---------- text of a page: one pdf.js request per page, shared by every module ----------
const textCache = new Map(); // page number -> Promise of { items, pw, ph, vp }
export function pageTextContent(n) {
  if (!textCache.has(n)) {
    const doc = ctx.pdfDoc;
    textCache.set(n, (async () => {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      const [, , pw, ph] = page.view;
      return { items, pw, ph, vp: page.getViewport({ scale: 1 }) };
    })().catch(() => ({ items: [], pw: 595, ph: 842, vp: null })));
  }
  return textCache.get(n);
}

// ---------- dark page: pictures keep their real colours ----------
// The dark page is a CSS filter on the page canvas. Over each picture of the page we lay a copy of
// the unfiltered canvas pixels, so portraits and photos are shown as they are.
const imageBoxes = new Map(); // page number -> Promise of [{ x, y, w, h }], fractions of the page size
const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
function pageImageBoxes(n) {
  if (!imageBoxes.has(n)) imageBoxes.set(n, (async () => {
    const page = await ctx.pdfDoc.getPage(n);
    const { fnArray, argsArray } = await page.getOperatorList();
    const vp = page.getViewport({ scale: 1 });
    const { OPS } = pdfjsLib;
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [], boxes = [];
    for (let i = 0; i < fnArray.length; i++) {
      const fn = fnArray[i], args = argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() || ctm;
      else if (fn === OPS.transform) ctm = mul(ctm, args);
      else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (args?.[0]) ctm = mul(ctm, Array.from(args[0])); }
      else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
      else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
        // An image fills the unit square of the current transform.
        const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) =>
          vp.convertToViewportPoint(ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]));
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        const x0 = Math.max(0, Math.min(...xs)), x1 = Math.min(vp.width, Math.max(...xs));
        const y0 = Math.max(0, Math.min(...ys)), y1 = Math.min(vp.height, Math.max(...ys));
        if (x1 - x0 < 12 || y1 - y0 < 12) continue; // dots and rules drawn as images
        boxes.push({ x: x0 / vp.width, y: y0 / vp.height, w: (x1 - x0) / vp.width, h: (y1 - y0) / vp.height });
      }
    }
    return boxes;
  })().catch(() => []));
  return imageBoxes.get(n);
}
function keepImageColours(div, n) {
  div.querySelectorAll(':scope > .img-keep').forEach((e) => e.remove());
  if (!ctx.state.darkPage || !ctx.pdfDoc) return;
  const doc = ctx.pdfDoc;
  // Off the critical path: the page shows first, the pictures get their colours back a moment later.
  idle(async () => {
    const boxes = await pageImageBoxes(n);
    const src = div.querySelector('.canvasWrapper canvas');
    if (doc !== ctx.pdfDoc || !src || !src.width || !boxes.length) return;
    div.querySelectorAll(':scope > .img-keep').forEach((e) => e.remove());
    for (const b of boxes) {
      const c = document.createElement('canvas');
      c.className = 'img-keep';
      const sx = Math.floor(b.x * src.width), sy = Math.floor(b.y * src.height);
      c.width = Math.max(1, Math.ceil(b.w * src.width)); c.height = Math.max(1, Math.ceil(b.h * src.height));
      c.getContext('2d').drawImage(src, sx, sy, c.width, c.height, 0, 0, c.width, c.height);
      Object.assign(c.style, { left: sx / src.width * 100 + '%', top: sy / src.height * 100 + '%',
        width: c.width / src.width * 100 + '%', height: c.height / src.height * 100 + '%' });
      div.append(c);
    }
  });
}
export function toggleDark(on = !ctx.state.darkPage) {
  ctx.state.darkPage = on; $('viewer').classList.toggle('dark', on); $('btn-dark').classList.toggle('on', on); saveSoon();
  document.querySelectorAll('#viewer .page[data-page-number]').forEach((div) => keepImageColours(div, +div.dataset.pageNumber));
}

// pdf.js ignores relative links (to another PDF of the folder, "autre.pdf#ancre"): wire them here.
eventBus.on('annotationlayerrendered', async ({ pageNumber, source }) => {
  if (!ctx.pdfDoc || !ctx.currentFile) return;
  const fromFile = ctx.currentFile;
  const annots = await (await ctx.pdfDoc.getPage(pageNumber)).getAnnotations();
  for (const a of annots) {
    const target = a.subtype === 'Link' && !a.url && !a.dest && (a.unsafeUrl || a.filename);
    if (!target || (/^[a-z][a-z0-9+.-]+:/i.test(target) && !/^file:/i.test(target))) continue; // web links: pdf.js handles them
    const link = source.div?.querySelector(`[data-annotation-id="${a.id}"]`);
    if (!link || link.dataset.wired) continue;
    link.dataset.wired = '1';
    link.style.cursor = 'pointer';
    link.style.pointerEvents = 'auto';
    link.addEventListener('click', async (e) => {
      e.preventDefault();
      const [rel, anchor] = String(target).replace(/^file:\/*/i, '').split('#');
      const abs = await api.resolvePath(fromFile, decodeURIComponent(rel));
      if (/\.pdf$/i.test(abs)) openFile(abs, { anchor: anchor ? decodeURIComponent(anchor) : undefined });
    });
  }
});

// ---------- find ----------
export function toggleFind(show = $('findbar').hidden) {
  $('findbar').hidden = !show;
  $('btn-find').classList.toggle('on', show);
  if (show) { $('find-input').focus(); $('find-input').select(); }
  else find('', false, '');
}
export function find(type, previous = false, query = $('find-input').value) {
  eventBus.dispatch('find', { source: null, type, query, caseSensitive: false, entireWord: false, highlightAll: true, findPrevious: previous, matchDiacritics: false });
}
$('find-input').addEventListener('input', () => find(''));
$('find-next').onclick = () => find('again', false);
$('find-prev').onclick = () => find('again', true);
$('find-close').onclick = () => toggleFind(false);
$('find-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') find('again', e.shiftKey);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); find('again', e.key === 'ArrowUp'); }
  if (e.key === 'Escape') { e.stopPropagation(); toggleFind(false); container.focus(); }
});
eventBus.on('updatefindmatchescount', ({ matchesCount: m }) => {
  $('find-count').textContent = !$('find-input').value ? '' : m.total ? `${m.current} / ${m.total}` : 'aucun';
});

// The open PDF was replaced by a new version (Cahier de Prépa): open the new one at the same page.
export function reopenCurrent() {
  if (!ctx.currentFile) return;
  const file = ctx.currentFile, at = topPos();
  ctx.currentFile = null; ctx.pdfDoc = null;
  openFile(file, { ...at, exact: true, history: false });
}

// ---------- commands ----------
command('back', { title: 'Retour', keys: 'Alt+←', group: 'Navigation', run: goBack });
command('forward', { title: 'Avant', keys: 'Alt+→', group: 'Navigation', run: goFwd });
command('next-page', { title: 'Page suivante', keys: '→', group: 'Navigation', run: () => viewer.nextPage() });
command('prev-page', { title: 'Page précédente', keys: '←', group: 'Navigation', run: () => viewer.previousPage() });
command('goto-page', { title: 'Aller à la page…', keys: 'Ctrl+G', group: 'Navigation', run: () => { $('page-num').focus(); } });
command('first-page', { title: 'Première page', keys: 'Début', group: 'Navigation', run: () => jump({ page: 1 }) });
command('last-page', { title: 'Dernière page', keys: 'Fin', group: 'Navigation', run: () => ctx.pdfDoc && jump({ page: ctx.pdfDoc.numPages }) });
command('zoom-in', { title: 'Zoom +', keys: 'Ctrl++', group: 'Affichage', run: () => zoom(1.1) });
command('zoom-out', { title: 'Zoom −', keys: 'Ctrl+−', group: 'Affichage', run: () => zoom(1 / 1.1) });
command('zoom-fit', { title: 'Pleine largeur', keys: 'Ctrl+0', group: 'Affichage', run: fitWidth });
command('dark-page', { title: 'Page sombre', keys: 'Ctrl+D', group: 'Affichage', run: () => toggleDark() });
command('find', { title: 'Chercher dans le PDF', keys: 'Ctrl+F', group: 'Navigation', run: () => toggleFind(true) });
command('reveal', { title: "Afficher le PDF dans l'explorateur de fichiers", group: 'Fichiers', run: () => ctx.currentFile && api.reveal(ctx.currentFile) });

$('btn-back').onclick = goBack;
$('btn-fwd').onclick = goFwd;
$('btn-zoom-in').onclick = () => zoom(1.1);
$('btn-zoom-out').onclick = () => zoom(1 / 1.1);
$('zoom-label').onclick = fitWidth;
$('btn-dark').onclick = () => toggleDark();
$('btn-find').onclick = () => toggleFind();
api.onShowPage(({ file, page, y, anchor }) => openFile(file, { page, y, anchor }));
