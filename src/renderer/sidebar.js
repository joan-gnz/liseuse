// Left panel: Files (recent files and the folder tree), Outline (with the current section marked),
// and the two tabs drawn by their own modules: Ajouts (demos.js) and Post-it (postits.js).
import { $, api, ctx, el, icon, on, emit, saveSoon, saveNow, treeNode, command, debounce } from './core.js';
import { openFile, refit } from './viewer.js';
import { draggableFile } from './pins.js';

const TABS = ['files', 'outline', 'ajouts', 'postits'];
export const tabShown = (name) => !$('side').hidden && ctx.state.sideTab === name;

export function setTab(name) {
  if (!TABS.includes(name)) name = 'files';
  ctx.state.sideTab = name; saveSoon();
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === name)));
  for (const t of TABS) $(`pane-${t}`).hidden = name !== t;
  if (name === 'outline' && outlineDirty) renderOutline();
  if (name === 'files' && filesDirty) renderFiles();
  emit('tab', name);
}
document.querySelectorAll('#tabs button').forEach((b) => (b.onclick = () => {
  if ($('side').hidden) toggleSide(true);
  setTab(b.dataset.tab);
}));

export function toggleSide(show = $('side').hidden) {
  $('side').hidden = !show; ctx.state.sideOpen = show; saveSoon(); refit();
  $('btn-side').classList.toggle('on', show);
  if (show) setTab(ctx.state.sideTab);
}
// Opens the panel on a tab; a second press on the same tab closes it.
function showTab(name) {
  if (!$('side').hidden && ctx.state.sideTab === name) { toggleSide(false); return; }
  if ($('side').hidden) toggleSide(true);
  setTab(name);
}

// ---------- files ----------
export async function openWorkspace(dir) {
  ctx.workspace = dir;
  ctx.state.workspace = dir; saveSoon();
  await api.agent.setWorkspace(dir);
  ctx.files = await api.listPdfs(dir);
  renderFiles();
}
export async function pickFolder() { const d = await api.pickFolder(); if (d) { await openWorkspace(d); if ($('side').hidden) toggleSide(true); setTab('files'); } }
export async function pickFile() { const f = await api.pickFile(); if (f) openFile(f); }

let filesDirty = true, showRecent = false;
export function renderFiles() {
  filesDirty = false;
  const box = $('pane-files');
  box.textContent = '';
  const recent = (ctx.state.recent || []).filter((f) => f !== ctx.currentFile).slice(0, 6);
  const head = el('div', { className: 'pane-head' },
    el('span', { className: 'pane-title', textContent: ctx.workspace ? ctx.workspace.split(/[\\/]/).pop() : 'Aucun dossier', title: ctx.workspace || '' }),
    recent.length ? el('button', { className: 'icon sm' + (showRecent ? ' on' : ''), title: 'Fichiers récents', 'aria-label': 'Fichiers récents', 'aria-pressed': String(showRecent), onclick: () => { showRecent = !showRecent; renderFiles(); } }, icon('clock')) : null,
    el('button', { className: 'icon sm', title: 'Ouvrir un dossier (Ctrl+Maj+O)', onclick: pickFolder }, icon('folder')),
    el('button', { className: 'icon sm', title: 'Ouvrir un PDF (Ctrl+O)', onclick: pickFile }, icon('file')));
  box.append(head);
  // Recent files, behind the clock button.
  if (recent.length && showRecent) {
    box.append(el('div', { className: 'dir', textContent: 'Récents' }));
    for (const f of recent) {
      const parts = f.split(/[\\/]/);
      box.append(draggableFile(el('button', { className: 'item recent', title: f, dataset: { abs: f }, onclick: () => { showRecent = false; openFile(f); } },
        icon('clock'), el('span', { className: 'grow-text', textContent: parts.at(-1).replace(/\.pdf$/i, '') }),
        el('span', { className: 'ol-page', textContent: parts.at(-2) || '' })), f));
    }
    box.append(el('div', { className: 'dir', textContent: 'Dossier' }));
  }
  if (!ctx.workspace) {
    box.append(el('div', { className: 'empty-note', textContent: 'Ouvre un dossier de travail : tous ses PDF apparaissent ici.' }));
    return;
  }
  if (!ctx.files.length) { box.append(el('div', { className: 'empty-note', textContent: 'Aucun PDF dans ce dossier.' })); return; }

  // Build a folder tree from the relative paths.
  const root = { dirs: new Map(), files: [] };
  for (const f of ctx.files) {
    const parts = f.rel.split(/[\\/]/);
    let node = root;
    for (const p of parts.slice(0, -1)) {
      if (!node.dirs.has(p)) node.dirs.set(p, { dirs: new Map(), files: [] });
      node = node.dirs.get(p);
    }
    node.files.push({ ...f, name: parts.at(-1).replace(/\.pdf$/i, '') });
  }
  const ws = ctx.workspace;
  const collapsed = new Set(ctx.state.collapsedDirs?.[ws] || []);
  const curRel = ctx.files.find((f) => f.abs === ctx.currentFile)?.rel || '';
  const draw = (node, parentEl, depth, prefix) => {
    for (const [name, sub] of node.dirs) {
      const key = prefix + name;
      // The folder of the open PDF is unfolded, even if it was folded.
      const holdsCurrent = curRel.replaceAll('\\', '/').startsWith(key + '/');
      const { row } = treeNode(parentEl, depth, collapsed.has(key) && !holdsCurrent, (isClosed) => {
        isClosed ? collapsed.add(key) : collapsed.delete(key);
        (ctx.state.collapsedDirs ??= {})[ws] = [...collapsed]; saveSoon();
      }, (children) => draw(sub, children, depth + 1, key + '/'));
      row.append(el('button', { className: 'item dir-label', textContent: name, title: key, onclick: () => row.querySelector('.chev').click() }));
    }
    for (const f of node.files) {
      const { row } = treeNode(parentEl, depth, false, null);
      row.append(draggableFile(el('button', { className: 'item', textContent: f.name, title: f.rel, dataset: { abs: f.abs }, onclick: () => openFile(f.abs) }), f.abs));
    }
  };
  draw(root, box, 0, '');
  markCurrentFile();
}
export function markCurrentFile() {
  document.querySelectorAll('#pane-files .item[data-abs]').forEach((b) => b.classList.toggle('cur', b.dataset.abs === ctx.currentFile));
}
on('file-opened', () => { if (tabShown('files')) renderFiles(); else filesDirty = true; });

// ---------- outline ----------
// "Rudiments de logique" with destination "chapter.8" (LaTeX hyperref) becomes "8. Rudiments de logique";
// without such a destination, chapters are numbered in order. Titles already numbered stay as they are.
function chapterTitle(it, index) {
  if (/^\s*(\d+|[IVXLC]+)[.\s)]/.test(it.title)) return it.title;
  const m = typeof it.dest === 'string' && it.dest.match(/^chapter\.(\d+)$/);
  return `${m ? m[1] : index + 1}. ${it.title}`;
}
async function destPage(doc, dest) {
  try {
    const d = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(d)) return null;
    return typeof d[0] === 'number' ? d[0] + 1 : (await doc.getPageIndex(d[0])) + 1;
  } catch { return null; }
}

// Reads the outline of the PDF: bookmarks, else the printed table of contents, else the headings found by
// their font (programmes de colle…). Fills ctx.outlineTree and ctx.chapters, then draws it if shown.
export async function loadOutline(doc, file) {
  let list = await doc.getOutline();
  if (!list?.length && file) list = await api.tocOutline(file);
  if (ctx.currentFile !== file) return;
  const pages = new Map(); // resolve every target page in parallel: one by one is slow on big outlines
  const collect = (l) => l.forEach((it) => { pages.set(it, destPage(doc, it.dest)); if (it.items?.length) collect(it.items); });
  collect(list || []);
  await Promise.all(pages.values());
  const chapters = [];
  const build = async (l, depth, prefix) => {
    const out = [];
    for (const [i, it] of l.entries()) {
      const title = depth === 0 && !it.heading ? chapterTitle(it, i) : it.title; // headings found by their font: no chapter number
      const page = await pages.get(it);
      if (depth === 0 && page) chapters.push({ title, page });
      out.push({ key: prefix + i, title, page, dest: it.dest, url: it.url, children: it.items?.length ? await build(it.items, depth + 1, prefix + i + '/') : [] });
    }
    return out;
  };
  const tree = await build(list || [], 0, '');
  if (ctx.currentFile !== file) return;
  ctx.outlineTree = tree;
  ctx.chapters = chapters.sort((a, b) => a.page - b.page);
  outlineDirty = true;
  if (tabShown('outline')) renderOutline();
  emit('outline');
}

let outlineDirty = true;
const outlineButtons = new Map(); // node key -> button
function renderOutline() {
  outlineDirty = false;
  const box = $('pane-outline');
  box.textContent = '';
  outlineButtons.clear();
  if (!ctx.pdfDoc) { box.append(el('div', { className: 'empty-note', textContent: 'Aucun PDF ouvert.' })); return; }
  if (!ctx.outlineTree.length) { box.append(el('div', { className: 'empty-note', textContent: "Ce PDF n'a pas de sommaire." })); return; }
  const file = ctx.currentFile;
  // Which titles are unfolded, as left last time. A PDF opened for the first time starts fully folded.
  const expanded = new Set(ctx.state.expandedOutline?.[file] || []);
  const add = (list, parentEl, depth) => {
    for (const n of list) {
      const hasKids = n.children.length > 0;
      const { row } = treeNode(parentEl, depth, !expanded.has(n.key), hasKids ? (isClosed) => {
        isClosed ? expanded.delete(n.key) : expanded.add(n.key);
        (ctx.state.expandedOutline ??= {})[file] = [...expanded];
        saveNow(); // saved at once, so closing right after keeps it
        markSection();
      } : null, hasKids ? (children) => add(n.children, children, depth + 1) : null);
      const b = el('button', { className: 'item' + (depth === 0 ? ' top' : ''), title: n.title },
        n.page ? el('span', { className: 'ol-page', textContent: n.page }) : null, n.title);
      b.onclick = () => { if (n.dest) ctx.linkService.goToDestination(n.dest); else if (n.url) window.open(n.url); };
      outlineButtons.set(n.key, b);
      row.append(b);
    }
  };
  add(ctx.outlineTree, box, 0);
  markSection();
}

// The section being read: the deepest outline entry that starts before the current page. When its branch
// is folded, the visible title above it is marked instead.
const markSection = debounce(() => {
  if (!outlineButtons.size || !ctx.pdfDoc) return;
  const page = ctx.viewer.currentPageNumber;
  const path = [];
  let level = ctx.outlineTree;
  for (;;) {
    let n = null;
    for (const x of level) if (x.page && x.page <= page) n = x; // entries are in course order
    if (!n) break;
    path.push(n.key);
    level = n.children;
  }
  document.querySelectorAll('#pane-outline .item.here').forEach((b) => b.classList.remove('here'));
  for (const key of path.reverse()) {
    const b = outlineButtons.get(key);
    if (b?.isConnected && b.offsetParent) { b.classList.add('here'); return; }
  }
}, 120);
on('page', () => { if (tabShown('outline')) markSection(); });
on('tab', (t) => { if (t === 'outline') markSection(); });
on('file-opening', () => { ctx.outlineTree = []; ctx.chapters = []; outlineDirty = true; if (tabShown('outline')) renderOutline(); });

// ---------- commands ----------
command('toggle-side', { title: 'Panneau de gauche', keys: 'Ctrl+B', group: 'Panneaux', run: () => toggleSide() });
command('tab-files', { title: 'Fichiers', keys: 'Ctrl+1', group: 'Panneaux', run: () => showTab('files') });
command('tab-outline', { title: 'Sommaire', keys: 'Ctrl+2', group: 'Panneaux', run: () => showTab('outline') });
command('tab-ajouts', { title: 'Ajouts (démonstrations et corrections rédigées)', keys: 'Ctrl+3', group: 'Panneaux', run: () => showTab('ajouts') });
command('tab-postits', { title: 'Post-it', keys: 'Ctrl+4', group: 'Panneaux', run: () => showTab('postits') });
command('side-tab', { title: 'Onglet du panneau de gauche', hidden: true, run: (name) => { if ($('side').hidden) toggleSide(true); setTab(name); } });
command('open-folder', { title: 'Ouvrir un dossier…', keys: 'Ctrl+Maj+O', group: 'Fichiers', run: pickFolder });
command('open-file', { title: 'Ouvrir un PDF…', keys: 'Ctrl+O', group: 'Fichiers', run: pickFile });
$('btn-side').onclick = () => toggleSide();
