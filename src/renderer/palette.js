// Quick search (Ctrl+K): one field to reach anything in a few keys. It searches the written demonstrations and
// corrections, the course items (définitions, théorèmes, exercices…), the outline, the post-its, the discussions,
// the PDFs of the folder and the commands. A number goes to that page; ">" lists only the commands.
import { $, ctx, el, icon, kbd, norm, commands, run, anchorName, chapterAt, baseName, demoTitle, texText } from './core.js';
import { openFile, jump, pushHistory } from './viewer.js';

const dlg = $('palette'), input = $('pal-input'), list = $('pal-list');
let entries = [], shown = [], sel = 0;

// Scrolls so that a place of the course (page, height in the page) is near the top of the viewer.
function goToPlace(page, y = 0) {
  if (!ctx.pdfDoc) return;
  jump({ page, y });
}

const SECTIONS = [
  ['page', 'Page', 1], ['demo', 'Ajouts de l\'agent', 6], ['item', 'Éléments du cours', 10], ['outline', 'Sommaire', 6],
  ['postit', 'Post-it', 5], ['conv', 'Discussions', 5], ['recent', 'Récents', 5], ['file', 'Fichiers', 6], ['cmd', 'Commandes', 8],
];
const ICONS = { demo: 'tag', item: 'book', outline: 'list', postit: 'note', conv: 'spark', recent: 'clock', file: 'file', cmd: 'command', page: 'right' };

function collect() {
  const out = [];
  const add = (type, title, sub, go, extra = {}) => out.push({ type, title, sub: sub || '', go, hay: norm(`${title} ${sub || ''} ${extra.more || ''}`), ...extra });
  for (const [key, d] of Object.entries(ctx.demos)) {
    const label = key.slice(key.indexOf('/') + 1), no = key.split('/')[0];
    const ch = ctx.chapters.find((c) => c.title.match(/^\s*(\d+)/)?.[1] === no)?.title || `Chapitre ${no}`;
    const title = texText(demoTitle(d.title, label));
    add('demo', `${label}${title ? ' — ' + title : ''}`, ch, () => run('open-demo', key), { right: d.page ? `p. ${d.page}` : '', more: `demonstration correction redigee ajout ${d.title || ''}` });
  }
  for (const it of ctx.items) {
    add('item', anchorName(it), chapterAt(it.page)?.title || '', () => goToPlace(it.page, it.y), { right: `p. ${it.page}`, more: it.snippet });
  }
  const walk = (nodes, trail) => nodes.forEach((n) => {
    add('outline', n.title, trail, () => { if (n.dest) ctx.linkService.goToDestination(n.dest); }, { right: n.page ? `p. ${n.page}` : '' });
    walk(n.children, trail ? `${trail} › ${n.title}` : n.title);
  });
  walk(ctx.outlineTree, '');
  for (const m of Object.values(ctx.store?.marks || {})) {
    if (!m.on) continue;
    add('postit', anchorName(m.anchor), m.text || m.group || '', () => { if (!m.anchor.lost) goToPlace(m.anchor.page, m.anchor.y); }, { right: `p. ${m.anchor.page}` });
  }
  for (const c of Object.values(ctx.store?.convs || {})) {
    if (!c.messages?.length) continue;
    const last = c.messages.findLast((m) => m.role === 'user');
    add('conv', c.anchor.kind === 'chapitre' ? `${c.anchor.label} (général)` : anchorName(c.anchor), last?.text.slice(0, 90) || '',
      () => { run('chat-show'); run('open-conv', c.anchor); if (!c.anchor.lost) jump(c.anchor); }, { right: `p. ${c.anchor.page}` });
  }
  for (const f of ctx.state.recent || []) if (f !== ctx.currentFile) add('recent', baseName(f), f.split(/[\\/]/).slice(-2, -1)[0] || '', () => openFile(f));
  for (const f of ctx.files) add('file', baseName(f.abs), f.rel.split(/[\\/]/).slice(0, -1).join(' › '), () => openFile(f.abs));
  for (const c of commands.values()) if (!c.hidden) add('cmd', c.title, c.group || '', () => run(c.id), { keys: c.keys });
  return out;
}

// Every word typed must appear; words at the start of the title or of a word count more.
function score(e, words) {
  let s = 0;
  for (const w of words) {
    const i = e.hay.indexOf(w);
    if (i < 0) return -1;
    s += i === 0 ? 4 : /[\s›—(«'-]/.test(e.hay[i - 1]) ? 2.5 : 1;
    if (norm(e.title).includes(w)) s += 1.5;
    if (new RegExp(`(^|[^a-z0-9])${w.replace(/[^a-z0-9]/g, '\\$&')}(?![a-z0-9])`).test(norm(e.title))) s += 2; // the whole word: "3" is not "34"
  }
  return s - e.title.length / 400;
}

function refresh() {
  const raw = input.value;
  const cmdOnly = raw.startsWith('>');
  const q = norm(cmdOnly ? raw.slice(1) : raw).trim();
  const words = q.split(/\s+/).filter(Boolean);
  const groups = new Map(SECTIONS.map(([t]) => [t, []]));
  // A number (or "p 42", "page 42"): that page.
  const pm = !cmdOnly && q.match(/^(?:p(?:age)?\.?\s*)?(\d{1,4})$/);
  if (pm && ctx.pdfDoc) {
    const n = Math.min(+pm[1], ctx.pdfDoc.numPages);
    groups.get('page').push({ type: 'page', title: `Aller à la page ${n}`, sub: chapterAt(n)?.title || '', go: () => { pushHistory(); ctx.viewer.currentPageNumber = n; } });
  }
  if (!words.length && !cmdOnly) {
    // Nothing typed yet: recent files, the additions of the chapter being read, the main commands.
    const no = chapterAt(ctx.viewer?.currentPageNumber || 1)?.title.match(/^\s*(\d+)/)?.[1];
    for (const e of entries) {
      if (e.type === 'recent') groups.get('recent').push(e);
      else if (e.type === 'demo' && no && e.sub === chapterAt(ctx.viewer.currentPageNumber)?.title) groups.get('demo').push(e);
      else if (e.type === 'cmd' && e.keys) groups.get('cmd').push(e);
    }
  } else {
    const scored = [];
    for (const e of entries) {
      if (cmdOnly && e.type !== 'cmd') continue;
      const s = words.length ? score(e, words) : 0;
      if (s >= 0) scored.push([s, e]);
    }
    // Course items and written demonstrations: those of the chapter being read come first.
    const ch = ctx.pdfDoc && chapterAt(ctx.viewer.currentPageNumber)?.title;
    const near = (e) => (ch && (e.type === 'item' || e.type === 'demo') && e.sub === ch ? 1 : 0);
    scored.sort((a, b) => near(b[1]) - near(a[1]) || b[0] - a[0]);
    for (const [, e] of scored) groups.get(e.type)?.push(e);
  }
  list.textContent = '';
  shown = [];
  for (const [type, title, max] of SECTIONS) {
    const g = groups.get(type).slice(0, cmdOnly ? 50 : max);
    if (!g.length) continue;
    list.append(el('div', { className: 'pal-sec', textContent: title }));
    for (const e of g) {
      const i = shown.length;
      shown.push(e);
      list.append(el('div', {
        className: 'pal-row', role: 'option', dataset: { i },
        onmousemove: () => select(i, false), onclick: () => choose(i),
      }, icon(ICONS[type] || 'right'), el('span', { className: 'pal-title', textContent: e.title }),
      e.sub ? el('span', { className: 'pal-sub', textContent: e.sub }) : null,
      el('span', { className: 'pal-right' }, e.keys ? kbd(e.keys) : e.right || '')));
    }
  }
  if (!shown.length) list.append(el('div', { className: 'pal-empty', textContent: 'Rien trouvé.' }));
  select(0);
}
function select(i, scroll = true) {
  sel = Math.max(0, Math.min(i, shown.length - 1));
  list.querySelectorAll('.pal-row').forEach((r) => r.classList.toggle('sel', +r.dataset.i === sel));
  if (scroll) list.querySelector('.pal-row.sel')?.scrollIntoView({ block: 'nearest' });
}
function choose(i) {
  const e = shown[i];
  if (!e) return;
  dlg.close();
  e.go();
}

export function openPalette(prefix = '') {
  entries = collect();
  input.value = prefix;
  if (!dlg.open) dlg.showModal();
  input.focus();
  refresh();
}
input.addEventListener('input', refresh);
input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); select(sel + 1); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); select(sel - 1); }
  else if (e.key === 'PageDown') { e.preventDefault(); select(sel + 8); }
  else if (e.key === 'PageUp') { e.preventDefault(); select(sel - 8); }
  else if (e.key === 'Enter') { e.preventDefault(); choose(sel); }
});
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); }); // click outside the box
$('btn-palette').onclick = () => openPalette();
$('btn-more').onclick = () => openPalette('>');
