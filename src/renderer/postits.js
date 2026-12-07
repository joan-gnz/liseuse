// Post-it: mark a course item like a sticky note in a notebook. It sticks out of the right edge of the page
// at the item's height. store.marks = { [item key]: { anchor, on, t, color, text, group } }, saved with the
// discussions (shared between PCs). A removed post-it stays as { on: false } with its date, so the other PC's
// copy does not bring it back.
import { $, ctx, el, on, emit, saveSoon, treeNode, command, run, anchorName, anchorAt, escapeHtml } from './core.js';
import { jump, centerPos } from './viewer.js';
import { saveStore } from './store.js';
import { tabShown } from './sidebar.js';

export const POSTIT_COLORS = {
  jaune: '#f5d547', orange: '#f5a547', rose: '#f59ac0', vert: '#9ed97a', bleu: '#8ec5f5', violet: '#c3a3f0',
};
const postitColor = (m) => POSTIT_COLORS[m?.color] || POSTIT_COLORS.jaune;
export const isMarked = (key) => !!ctx.store?.marks?.[key]?.on;
const markable = (a) => a && a.kind !== 'chapitre';
const markAnchor = ({ key, kind, label, title, snippet, page, y, chapter, lost }) => ({ key, kind, label, title, snippet, page, y, chapter, lost });

// Changes one post-it (on, color, text, group) and saves; the latest change wins between PCs.
export function setMark(a, patch) {
  const store = ctx.store;
  if (!store || !markable(a)) return;
  const old = store.marks?.[a.key] || {};
  store.marks = { ...store.marks, [a.key]: { color: 'jaune', text: '', ...old, anchor: markAnchor(old.anchor || a), on: true, ...patch, t: Date.now() } };
  saveStore();
  refreshMarks();
}
export function removeMark(a) { closePostitEditor(false); setMark(a, { on: false }); }
export function postitDot(m) { return el('span', { className: 'postit-dot', style: { background: postitColor(m) } }); }
export function refreshMarks() {
  document.querySelectorAll('#viewer .page[data-page-number]').forEach((div) => drawPostits(div, +div.dataset.pageNumber));
  if (tabShown('postits')) renderPostits();
  emit('marks');
}
function drawPostits(div, n) {
  div.querySelectorAll(':scope > .postit').forEach((e) => e.remove());
  if (!ctx.store?.marks) return;
  for (const m of Object.values(ctx.store.marks)) {
    if (!m.on || m.anchor.lost || m.anchor.page !== n) continue;
    const p = el('button', {
      className: 'postit' + (m.text ? ' has-text' : ''), dataset: { key: m.anchor.key },
      style: { top: `${m.anchor.y * 100}%`, backgroundColor: postitColor(m) },
      title: `${anchorName(m.anchor)}${m.text ? '\n\n' + m.text : ''}\n\nClic : ouvrir le post-it · clic droit : le retirer`,
    });
    p.onclick = (e) => { e.stopPropagation(); openPostitEditor(m.anchor, p); };
    p.oncontextmenu = (e) => { e.preventDefault(); removeMark(m.anchor); };
    div.append(p);
  }
}
on('pagerendered', drawPostits);

// The "Post-it" tab: three ways to file the post-its, chosen at the top of the tab (remembered).
// - Cours: a tree like the outline (chapter, section, subsection…), with only the branches that hold post-its;
//   each post-it goes under the deepest title that starts before it.
// - Groupes: the reader's own groups, set in the post-it editor; "Méthodes/Intégrales" is a subgroup.
// - Couleur: one branch per colour, in the order of the colour picker.
// Inside a branch, post-its follow the course order. Branches are open unless folded (remembered per PDF and view).
const POSTIT_VIEWS = { cours: 'Cours', groupes: 'Groupes', couleur: 'Couleur' };
const branch = (key, title, extra = {}) => ({ key, title, children: [], marks: [], ...extra });
function postitTree(list, view) {
  const root = branch('', '');
  const lost = branch('lost', 'Introuvables dans la nouvelle version du poly');
  if (view === 'couleur') {
    for (const c of Object.keys(POSTIT_COLORS)) {
      const marks = list.filter((m) => (m.color || 'jaune') === c);
      if (marks.length) root.children.push({ ...branch('c:' + c, c[0].toUpperCase() + c.slice(1), { color: c }), marks });
    }
    return root;
  }
  if (view === 'groupes') {
    const none = branch('g:', 'Sans groupe');
    for (const m of list) {
      const path = (m.group || '').split('/').map((s) => s.trim()).filter(Boolean);
      if (!path.length) { none.marks.push(m); continue; }
      let node = root, key = 'g:';
      for (const p of path) {
        key += p + '/';
        let c = node.children.find((x) => x.key === key);
        if (!c) { c = branch(key, p); node.children.push(c); }
        node = c;
      }
      node.marks.push(m);
    }
    const sortTree = (n) => { n.children.sort((x, y) => x.title.localeCompare(y.title, 'fr')); n.children.forEach(sortTree); };
    sortTree(root);
    if (none.marks.length) root.children.push(none);
    return root;
  }
  const outside = branch('none', 'Hors chapitre');
  const shown = new Map(); // outline node -> its copy in the post-it tree
  for (const m of list) {
    const a = m.anchor;
    if (a.lost) { lost.marks.push(m); continue; }
    let level = ctx.outlineTree, parent = root, found = false;
    for (;;) {
      const n = level.filter((x) => x.page && x.page <= a.page).sort((x, y) => x.page - y.page).at(-1);
      if (!n) break;
      found = true;
      if (!shown.has(n)) { const c = branch(n.key, n.title); shown.set(n, c); parent.children.push(c); }
      parent = shown.get(n);
      level = n.children;
    }
    (found ? parent : outside).marks.push(m);
  }
  if (outside.marks.length) root.children.unshift(outside);
  if (lost.marks.length) root.children.push(lost);
  return root;
}
export function renderPostits() {
  const box = $('pane-postits');
  box.textContent = '';
  const list = Object.values(ctx.store?.marks || {}).filter((m) => m.on)
    .sort((x, y) => !!x.anchor.lost - !!y.anchor.lost || x.anchor.page - y.anchor.page || x.anchor.y - y.anchor.y);
  if (!list.length) {
    box.append(el('div', { className: 'empty-note' },
      'Aucun post-it sur ce poly. ', el('b', { textContent: 'Ctrl+M' }), ' colle un post-it sur l\'élément au centre de l\'écran (ou celui de la discussion ouverte).'));
    return;
  }
  const view = POSTIT_VIEWS[ctx.state.postitView] ? ctx.state.postitView : 'cours';
  const bar = el('div', { className: 'seg-row' }, el('span', { textContent: 'Classer par' }));
  const seg = el('div', { className: 'seg small' });
  for (const [k, label] of Object.entries(POSTIT_VIEWS)) {
    seg.append(el('button', { textContent: label, className: k === view ? 'on' : '', onclick: () => { ctx.state.postitView = k; saveSoon(); renderPostits(); } }));
  }
  bar.append(seg);
  box.append(bar);
  const foldKey = `${view}|${ctx.currentFile}`;
  const folded = new Set(ctx.state.foldedPostits?.[foldKey] || []);
  const countMarks = (n) => n.marks.length + n.children.reduce((s, c) => s + countMarks(c), 0);
  const drawNode = (node, parentEl, depth) => {
    for (const c of node.children) {
      const { row, children } = treeNode(parentEl, depth, folded.has(c.key), (isClosed) => {
        isClosed ? folded.add(c.key) : folded.delete(c.key);
        (ctx.state.foldedPostits ??= {})[foldKey] = [...folded]; saveSoon();
      });
      const count = countMarks(c);
      const label = el('button', { className: 'item dir-label', title: c.title },
        el('span', { className: 'ol-page', textContent: count, title: `${count} post-it` }), c.color ? postitDot({ color: c.color }) : null, c.title);
      label.onclick = () => row.querySelector('.chev').click();
      row.append(label);
      drawNode(c, children, depth + 1);
    }
    for (const m of node.marks) drawPostitItem(m, parentEl, depth);
  };
  drawNode(postitTree(list, view), box, 0);
}
function drawPostitItem(m, parentEl, depth) {
  const a = m.anchor;
  const { row } = treeNode(parentEl, depth, false, null);
  const b = el('button', {
    className: 'item postit-item',
    title: `${anchorName(a)}${m.group ? `\nGroupe : ${m.group}` : ''}${m.text ? '\n\n' + m.text : ''}\n\nClic : aller au post-it · clic droit : le retirer`,
  }, el('span', { className: 'ol-page', textContent: a.lost ? `anc. ${a.page}` : a.page }), postitDot(m), anchorName(a));
  if (m.text) b.append(el('span', { className: 'postit-text', textContent: m.text }));
  b.onclick = () => {
    if (!a.lost) jump({ page: a.page });
    if (!$('chat').hidden) run('open-conv', a);
    openPostitEditor(a, b);
  };
  b.oncontextmenu = (e) => { e.preventDefault(); removeMark(a); };
  row.append(b);
}
on('tab', (t) => { if (t === 'postits') renderPostits(); });
on('outline', () => { if (tabShown('postits')) renderPostits(); }); // the post-its are filed under the outline
on('store', () => refreshMarks());

// The post-it editor: color, text, group, remove, open the discussion. It floats next to the post-it clicked.
let editing = null; // anchor of the post-it being edited
let textTimer = null;
export function openPostitEditor(a, near) {
  const ed = $('postit-editor'), m = ctx.store?.marks?.[a.key];
  if (!m?.on) return;
  if (editing && editing.key !== a.key) closePostitEditor();
  editing = a;
  $('pe-title').textContent = anchorName(a);
  $('pe-text').value = m.text || '';
  $('pe-group').value = m.group || '';
  // Suggest the groups already used on this course, with their parents ("Méthodes" for "Méthodes/Intégrales").
  const groups = new Set();
  for (const x of Object.values(ctx.store.marks || {})) {
    if (!x.on || !x.group) continue;
    const parts = x.group.split('/').map((s) => s.trim()).filter(Boolean);
    parts.forEach((_, i) => groups.add(parts.slice(0, i + 1).join('/')));
  }
  $('pe-groups').innerHTML = [...groups].sort((x, y) => x.localeCompare(y, 'fr')).map((g) => `<option value="${escapeHtml(g)}">`).join('');
  for (const b of $('pe-colors').children) b.classList.toggle('on', b.dataset.color === (m.color || 'jaune'));
  ed.style.setProperty('--pe-color', postitColor(m));
  ed.hidden = false;
  // The page may have been drawn again since the click: use the post-it now on the page.
  if (!near?.isConnected) near = document.querySelector(`#viewer .postit[data-key="${CSS.escape(a.key)}"]`) || $('btn-postit');
  const r = near.getBoundingClientRect(), w = ed.offsetWidth, h = ed.offsetHeight;
  const left = r.right + 8 + w < innerWidth ? r.right + 8 : Math.max(8, r.left - w - 8);
  ed.style.left = `${left}px`;
  ed.style.top = `${Math.min(Math.max(48, r.top), innerHeight - h - 8)}px`;
  $('pe-text').focus();
}
export function closePostitEditor(save = true) {
  if (textTimer) { clearTimeout(textTimer); textTimer = null; if (save) saveEditorText(); }
  if (save) saveEditorGroup();
  editing = null;
  $('postit-editor').hidden = true;
}
export const editingKey = () => editing?.key;
function saveEditorText() {
  if (!editing) return;
  const text = $('pe-text').value;
  if (text !== (ctx.store.marks?.[editing.key]?.text || '')) setMark(editing, { text });
}
$('pe-colors').append(...Object.entries(POSTIT_COLORS).map(([k, c]) => el('button', { dataset: { color: k }, title: k, style: { background: c } })));
$('pe-colors').onclick = (e) => {
  const b = e.target.closest('button');
  if (!b || !editing) return;
  setMark(editing, { color: b.dataset.color });
  for (const x of $('pe-colors').children) x.classList.toggle('on', x === b);
  $('postit-editor').style.setProperty('--pe-color', POSTIT_COLORS[b.dataset.color]);
};
// The text is saved a moment after the last key, not on every key.
$('pe-text').oninput = () => { clearTimeout(textTimer); textTimer = setTimeout(() => { textTimer = null; saveEditorText(); }, 500); };
$('pe-text').onkeydown = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePostitEditor(); } };
// The group: "Méthodes/Intégrales" files the post-it in the subgroup "Intégrales" of "Méthodes". Saved on leaving the field.
const cleanGroup = (g) => g.split('/').map((s) => s.trim()).filter(Boolean).join('/');
function saveEditorGroup() {
  if (!editing) return;
  const group = cleanGroup($('pe-group').value);
  if (group !== (ctx.store.marks?.[editing.key]?.group || '')) setMark(editing, { group });
}
$('pe-group').onchange = saveEditorGroup;
$('pe-group').onkeydown = (e) => {
  if (e.key === 'Enter') { e.preventDefault(); saveEditorGroup(); }
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePostitEditor(); }
};
$('pe-remove').onclick = () => editing && removeMark(editing);
$('pe-conv').onclick = () => { const a = editing; closePostitEditor(); if (!a) return; run('chat-show'); run('open-conv', a); };
$('pe-close').onclick = () => closePostitEditor();
document.addEventListener('mousedown', (e) => {
  if (editing && !e.target.closest('#postit-editor, .postit, .postit-item, #btn-postit')) closePostitEditor();
});

// The "Post-it" button of the top bar and Ctrl+M: the item of the open discussion when the Claude panel
// is open, else the item in the middle of the screen. No post-it yet: one is stuck on. Then it opens.
function postitShortcut() {
  if (!ctx.pdfDoc || !ctx.store) return;
  const conv = ctx.chatAnchor?.();
  const a = conv && markable(conv) ? conv : anchorAt(centerPos());
  if (!markable(a)) return;
  if (!isMarked(a.key)) setMark(a, { on: true });
  const find = () => document.querySelector(`#viewer .postit[data-key="${CSS.escape(a.key)}"]`);
  if (find()) return openPostitEditor(a, find());
  jump({ page: a.page });
  requestAnimationFrame(() => openPostitEditor(a, find() || $('btn-postit')));
}
$('btn-postit').onclick = postitShortcut;
command('postit', { title: 'Post-it sur l\'élément au centre (ou de la discussion ouverte)', keys: 'Ctrl+M', group: 'Cours', run: postitShortcut });
command('postit-view', { hidden: true, run: (v) => { ctx.state.postitView = v; saveSoon(); run('side-tab', 'postits'); } });
command('close-postit', { hidden: true, run: () => { if (!editing) return false; closePostitEditor(); return true; } });
