// The Claude panel. Each course item (definition, proposition, exercise…) has its own discussion, and each
// chapter one for general questions. The panel shows the discussion of the item in the middle of the screen;
// Claude may file a question under another item (tool rattacher), and acts in the reader like the student
// (post-its, demonstration cards, display settings).
import { $, api, ctx, el, icon, on, emit, saveSoon, command, run, anchorAt, anchorName, chapterAt, debounce, toast, relName, norm } from './core.js';
import { openFile, jump, centerPos, reportCurrent, refit, toggleDark, zoom, fitWidth, toggleFind, find, goBack, goFwd } from './viewer.js';
import { toggleSide, setTab } from './sidebar.js';
import { loadStore, saveStore, markDeleted } from './store.js';
import { isMarked, postitDot, setMark, closePostitEditor, editingKey } from './postits.js';
import * as md from './markdown.js';

const messages = $('messages');
// Shared edition: no Claude inside the reader. A question is copied and the student's own Claude opens;
// that Claude reaches the reader through the connector (bridge.js) and sees what the student reads.
const EXTERNAL = api.edition === 'partagee';
let active = null;      // key of the conversation shown
let draft = null;       // conversation not saved yet (no question asked)
let asking = null;      // { conv, store, file, ephemeral?, shownIn?, status } while Claude answers
let autoPicked = false; // the open conversation was chosen by the app, not by the reader
let liveEl = null, statusEl = null, renderPending = false;
let attachment = null;  // { text, label }: selected passage (or demonstration) sent with the next question
const idleQueue = [];   // things to do once Claude has answered (reload a replaced PDF…)

const getConv = (key) => ctx.store?.convs[key] || (draft?.anchor.key === key ? draft : null);
const chatOpen = () => !$('chat').hidden;
// The item of the open discussion, for Ctrl+M (when the panel shows a discussion, not the list).
ctx.chatAnchor = () => (chatOpen() && $('convlist').hidden ? getConv(active)?.anchor : null);
ctx.whenIdle = (fn) => { if (asking) idleQueue.push(fn); else fn(); };

// ---------- loading a course ----------
on('file-opening', () => { ctx.store = null; ctx.items = []; active = null; draft = null; renderConv(); });
on('course', async (file) => {
  const store = await loadStore(file);
  if (file !== ctx.currentFile) return;
  ctx.store = store;
  ctx.items = []; active = null; draft = null;
  api.items(file).then((list) => {
    if (file !== ctx.currentFile) return;
    ctx.items = list;
    emit('items');
    // The first pick was made before the items were known: pick again now.
    if (chatOpen() && autoPicked && !asking) openCenterConv();
    updateCenterChip();
  });
  if (chatOpen()) openCenterConv(); else renderConv();
  emit('store');
});

export function toggleChat(show = $('chat').hidden, focus = true) {
  $('chat').hidden = !show; ctx.state.chatOpen = show; saveSoon(); refit();
  $('btn-chat').classList.toggle('on', show);
  if (show) { if (!asking || !getConv(active)) openCenterConv(); if (focus) $('question').focus(); }
}

function openConv(anchor, auto = false) {
  if (!ctx.store) return;
  autoPicked = auto;
  active = anchor.key;
  if (!ctx.store.convs[anchor.key]) draft = { anchor, sessionId: null, messages: [], updated: 0 };
  renderConv();
}
function openCenterConv() { if (ctx.pdfDoc && ctx.store) openConv(anchorAt(centerPos()), true); }

// Discussions written on another PC arrive through OneDrive: reload them, unless Claude is answering.
let reloadPending = false;
async function reloadStore() {
  if (!ctx.store || !ctx.currentFile) return;
  if (asking) { reloadPending = true; return; }
  reloadPending = false;
  const file = ctx.currentFile;
  const fresh = await loadStore(file);
  if (file !== ctx.currentFile || asking || !ctx.store) return;
  if (JSON.stringify(fresh.convs) === JSON.stringify(ctx.store.convs) && JSON.stringify(fresh.marks || {}) === JSON.stringify(ctx.store.marks || {})) return;
  ctx.store = fresh;
  if (draft && fresh.convs[draft.anchor.key]) draft = null;
  if ($('convlist').hidden) renderConv(); else renderList();
  emit('store');
}
api.onConvsChanged(reloadStore);
window.addEventListener('focus', reloadStore);

// ---------- rendering ----------
let renderToken = 0;
async function renderConv() {
  const token = ++renderToken;
  $('convlist').hidden = true;
  messages.hidden = false;
  $('composer').hidden = false;
  $('btn-list').classList.remove('on');
  const conv = getConv(active);
  if (conv?.messages.some((m) => m.role === 'bot') && !md.ready()) {
    await md.load();
    if (token !== renderToken) return;
  }
  messages.textContent = '';
  liveEl = null; statusEl = null;
  if (EXTERNAL) connectCard();
  if (!conv) {
    setHead(null);
    messages.append(el('div', { className: 'chat-empty' }, icon('spark', 'i big'),
      el('p', { textContent: !ctx.pdfDoc ? 'Ouvre un PDF pour poser une question sur le cours.' : EXTERNAL ? 'Pose ta question ici : elle est copiée et ton Claude s\'ouvre ; il voit la page que tu lis.' : 'Pose une question sur le cours : elle sera rangée sous l\'élément au centre de l\'écran.' })));
    updateCenterChip();
    return;
  }
  setHead(conv);
  if (!conv.messages.length) drawSuggestions(conv.anchor);
  conv.messages.forEach((m, i) => {
    const e = drawMessage(m);
    if (asking?.conv === conv && i === conv.messages.length - 1 && m.role === 'bot') liveEl = e;
  });
  if (asking?.conv === conv) setStatus(asking.status || 'Claude réfléchit…');
  updateCenterChip();
  scrollChat();
}
function setHead(conv) {
  const t = $('conv-title');
  if (!conv) { t.querySelector('.ct-kind').textContent = 'Claude'; t.querySelector('.ct-name').textContent = ''; t.title = ''; $('btn-clear').hidden = true; return; }
  const a = conv.anchor;
  t.querySelector('.ct-kind').textContent = a.kind === 'chapitre' ? 'Chapitre · questions générales' : a.lost ? 'Introuvable dans la nouvelle version' : `${a.chapter ? a.chapter.replace(/^\s*(\d+)\..*$/, 'Chap. $1') + ' · ' : ''}p. ${a.page}`;
  t.querySelector('.ct-name').textContent = anchorName(a);
  t.title = `Aller à ${a.label} (p. ${a.page})`;
  $('btn-clear').hidden = !conv.messages.length;
}

// Ready-made questions for an empty discussion: one click asks them.
async function drawSuggestions(a) {
  const box = el('div', { className: 'suggest' });
  const intro = EXTERNAL ? `Au centre de l'écran : ${a.kind === 'chapitre' ? `chapitre « ${a.label} »` : `${anchorName(a)} (p. ${a.page})`}.`
    : a.kind === 'chapitre' ? `Nouvelle discussion : questions générales sur « ${a.label} ».` : `Nouvelle discussion sur ${anchorName(a)} (p. ${a.page}).`;
  messages.append(el('div', { className: 'status' }, intro), box);
  const k = (a.kind || '').toLowerCase();
  let qs;
  if (k === 'chapitre') qs = ['Quelles sont les idées clés de ce chapitre ?', 'Quels résultats faut-il savoir démontrer ?'];
  else if (/^(exercice|problème)/.test(k)) qs = ['Donne-moi un indice.', 'Quel résultat du cours faut-il utiliser ?', 'Donne-moi la solution complète.'];
  else if (/^définition/.test(k)) qs = ['Explique cette définition simplement.', 'Donne un exemple et un contre-exemple.'];
  else qs = ['Explique cet énoncé simplement.', 'À quoi sert chaque hypothèse ?', 'Donne un exemple d\'utilisation.'];
  for (const q of qs) box.append(el('button', { className: 'chip', textContent: q, onclick: () => ask(q) }));
  const key = await ctx.demoForAnchor?.(a);
  if (key && box.isConnected) {
    const ex = /Exercice/.test(key);
    box.prepend(el('button', { className: 'chip added', onclick: () => run('open-demo', key) }, icon('check'), ex ? 'Voir la correction faite en classe' : 'Voir la démonstration faite en classe'));
  }
}

const htmlCache = new WeakMap(); // message -> { text, html }: an answer is typeset once
function botHtml(m) {
  const c = htmlCache.get(m);
  if (c && c.text === m.text) return c.html;
  const html = md.renderMarkdown(m.text);
  htmlCache.set(m, { text: m.text, html });
  return html;
}
function drawMessage(m) {
  let e;
  if (m.role === 'user') {
    e = el('div', { className: 'msg user' });
    if (m.sel) e.append(el('span', { className: 'sel', textContent: m.sel.slice(0, 300) + (m.sel.length > 300 ? '…' : '') }));
    e.append(document.createTextNode(m.text));
    if (m.from) e.append(el('span', { className: 'routed', textContent: `Rangée ici automatiquement (posée depuis ${m.from})` }));
  } else if (m.role === 'error') {
    e = el('div', { className: 'msg error', textContent: m.text });
  } else if (m.role === 'note') {
    e = el('div', { className: 'msg note', textContent: m.text });
  } else {
    e = el('div', { className: 'msg bot' });
    const body = el('div', { className: 'md' });
    try { body.innerHTML = md.ready() ? botHtml(m) : ''; if (!md.ready()) body.textContent = m.text; } catch { body.textContent = m.text; }
    e.append(body, el('button', { className: 'copy', title: 'Copier la réponse', onclick: () => { navigator.clipboard.writeText(m.text); toast('Réponse copiée.', { ms: 1800 }); } }, icon('copy')));
  }
  messages.append(e);
  return e;
}

function renderList() {
  messages.hidden = true;
  $('composer').hidden = true;
  $('convlist').hidden = false;
  $('btn-list').classList.add('on');
  $('btn-clear').hidden = true;
  const t = $('conv-title');
  t.querySelector('.ct-kind').textContent = 'Toutes les discussions';
  t.querySelector('.ct-name').textContent = 'Discussions de ce poly';
  t.title = '';
  const box = $('convlist');
  box.textContent = '';
  const store = ctx.store;
  if (!store) return;
  const here = ctx.pdfDoc ? anchorAt(centerPos()) : null;
  if (here && !store.convs[here.key]) {
    box.append(el('button', { className: 'conv-item new', onclick: () => openConv(here) },
      el('span', { className: 'ci-label', textContent: `+ ${anchorName(here)}` }),
      el('span', { className: 'ci-sub', textContent: "Nouvelle discussion sur l'élément au centre" })));
  }
  const list = Object.values(store.convs).filter((c) => c.messages.length)
    .sort((x, y) => !!x.anchor.lost - !!y.anchor.lost || x.anchor.page - y.anchor.page || x.anchor.y - y.anchor.y);
  if (!list.length) { box.append(el('div', { className: 'empty-note', textContent: 'Aucune question posée sur ce poly.' })); return; }
  let lastChapter;
  for (const c of list) {
    const ch = c.anchor.lost ? 'Introuvables dans la nouvelle version du poly' : chapterAt(c.anchor.page)?.title ?? c.anchor.chapter ?? '';
    if (ch !== lastChapter) { box.append(el('div', { className: 'dir', textContent: ch || 'Hors chapitre' })); lastChapter = ch; }
    const n = c.messages.filter((m) => m.role === 'user').length;
    const last = [...c.messages].reverse().find((m) => m.role === 'user');
    const label = el('span', { className: 'ci-label', textContent: c.anchor.kind === 'chapitre' ? `${c.anchor.label} (général)` : anchorName(c.anchor) });
    if (isMarked(c.anchor.key)) label.prepend(postitDot(store.marks[c.anchor.key]));
    box.append(el('button', {
      className: 'conv-item' + (c.anchor.key === active ? ' cur' : '') + (c.anchor.lost ? ' lost' : ''),
      onclick: () => { openConv(c.anchor); if (!c.anchor.lost) jump(c.anchor); },
    }, el('span', { className: 'ol-page', textContent: c.anchor.lost ? `anc. p. ${c.anchor.page}` : `p. ${c.anchor.page}` }), label,
    el('span', { className: 'ci-sub', textContent: `${n} question${n > 1 ? 's' : ''} · ${last?.text.slice(0, 70) || ''}` })));
  }
}
on('marks', () => { if (!$('convlist').hidden) renderList(); });

// Offers to switch when the item in the middle of the viewer is not the open conversation.
function updateCenterChip() {
  const btn = $('btn-center');
  if (!ctx.pdfDoc || !ctx.store || !chatOpen() || (!ctx.items.length && !ctx.chapters.length)) { btn.hidden = true; return; }
  const a = anchorAt(centerPos());
  if (a.key === active) { btn.hidden = true; return; }
  btn.hidden = false;
  btn.querySelector('span').textContent = a.label;
  btn.title = `Ouvrir la discussion sur ${anchorName(a)}`;
  btn.onclick = () => openConv(a);
}
const onViewArea = debounce(() => { reportCurrent(); if (!chatOpen()) return; updateCenterChip(); if (!$('convlist').hidden) renderList(); }, 250);
on('viewarea', onViewArea);

function setStatus(text) {
  if (asking) asking.status = text;
  if (!text) { statusEl?.remove(); statusEl = null; return; }
  if (asking && !liveShown()) return;
  if (!statusEl) statusEl = el('div', { className: 'status live' });
  statusEl.textContent = text;
  messages.append(statusEl);
  scrollChat();
}
// Follow the answer only when the reader is at the bottom: scrolling up to reread is not undone.
let stick = true;
messages.addEventListener('scroll', () => { stick = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40; }, { passive: true });
function scrollChat(force = false) { if (force || stick) messages.scrollTop = messages.scrollHeight; }

const TOOL_LABEL = {
  list_pdfs: 'regarde les PDF du dossier', get_outline: 'lit le sommaire', read_pages: 'lit des pages',
  search_text: 'cherche dans le texte', get_page_links: 'regarde les liens', resolve_anchor: 'suit une ancre',
  show_page: 'te montre une page', rattacher: 'range la question sous le bon élément', list_items: 'parcourt les éléments du cours', WebFetch: 'ouvre un lien web',
  list_postits: 'regarde les post-it', postit: 'colle un post-it', list_demos: 'regarde les démonstrations rédigées',
  read_demo: 'lit une démonstration rédigée', open_demo: 'ouvre une démonstration', set_view: 'règle l\'affichage',
};

// Claude acts in the reader like the student: post-its, demo cards, display settings.
async function agentAction(a) {
  if (a.kind === 'postit') {
    const it = ctx.items.find((i) => i.id === a.item_id);
    if (!it) return;
    const anchor = { key: it.id, kind: it.kind, label: it.label, title: it.title, snippet: it.snippet, page: it.page, y: it.y, chapter: chapterAt(it.page)?.title || null };
    if (a.remove) { if (editingKey() === anchor.key) closePostitEditor(false); setMark(anchor, { on: false }); return; }
    const patch = { on: true };
    if (a.color) patch.color = a.color;
    if (a.text !== undefined) patch.text = a.text;
    if (a.group !== undefined) patch.group = a.group;
    setMark(anchor, patch);
  } else if (a.kind === 'demo') {
    await run('open-demo', a.key, a.face === 'plan' ? 'back' : 'front');
  } else if (a.kind === 'view') {
    if (a.page_sombre !== undefined) toggleDark(a.page_sombre);
    if (a.panneau_gauche !== undefined) toggleSide(a.panneau_gauche);
    // Opening the side panel refits the page width, which moves the view: only when it is closed.
    const openSide = () => { if ($('side').hidden) toggleSide(true); };
    if (a.classer_postits) { ctx.state.postitView = a.classer_postits; saveSoon(); openSide(); setTab('postits'); }
    if (a.onglet) { openSide(); setTab({ fichiers: 'files', sommaire: 'outline', postits: 'postits', ajouts: 'ajouts' }[a.onglet]); }
    if (a.zoom !== undefined && ctx.pdfDoc) {
      if (a.zoom === 'largeur') fitWidth();
      else ctx.viewer.currentScale = a.zoom / 100;
    }
    if (a.recherche !== undefined) {
      if (a.recherche) { toggleFind(true); $('find-input').value = a.recherche; find(''); $('question').focus(); }
      else toggleFind(false);
    }
    if (a.historique === 'retour') goBack();
    if (a.historique === 'avant') goFwd();
  }
}

// ---------- streaming answers ----------
api.agent.onEvent((ev) => {
  if (!asking) return;
  const conv = asking.conv;
  const bot = conv.messages.at(-1);
  const shown = liveShown();
  if (ev.type === 'route') {
    routeQuestion(ev.anchor);
  } else if (ev.type === 'action') {
    agentAction(ev.action).catch((e) => console.error('[action]', e));
  } else if (ev.type === 'text') {
    setStatus(null);
    bot.text += ev.text;
    if (shown) scheduleFlush();
  } else if (ev.type === 'tool') {
    if (bot.text && !bot.text.endsWith('\n\n')) bot.text += '\n\n';
    flush();
    setStatus(`Claude ${TOOL_LABEL[ev.name] || ev.name}…`);
  } else if (ev.type === 'error') {
    conv.messages.push({ role: 'error', text: ev.text });
    if (shown) { flush(); drawMessage(conv.messages.at(-1)); } else if (asking.ephemeral && liveShown()) drawMessage(conv.messages.at(-1));
  } else if (ev.type === 'done') {
    finish();
  }
});
// The answer is typeset at most every 80 ms while it streams, not on every word.
let lastFlush = 0;
function scheduleFlush() {
  if (renderPending) return;
  renderPending = true;
  const wait = Math.max(0, 80 - (performance.now() - lastFlush));
  setTimeout(() => requestAnimationFrame(flush), wait);
}

// Claude found that the question is about another item: move the question and its answer there.
function routeQuestion(anchor) {
  if (asking.ephemeral) return; // not kept: nothing to file
  const from = asking.conv;
  const s = asking.store;
  if (from.anchor.key === anchor.key) return;
  const moved = from.messages.splice(from.messages.length - 2, 2); // the question and the answer being written
  moved[0].from = from.anchor.label;
  from.updated = Date.now();
  if (!from.messages.length) markDeleted(s, from.anchor.key);
  const to = s.convs[anchor.key] || { anchor, sessionId: null, messages: [], updated: 0 };
  to.messages.push(...moved);
  to.updated = Date.now();
  s.convs[anchor.key] = to;
  asking.conv = to;
  if (s === ctx.store && active === from.anchor.key) { active = anchor.key; draft = null; autoPicked = false; renderConv(); }
  saveStore(s, asking.file);
}

// Is the answer being written on screen right now?
function liveShown() {
  if (!asking || messages.hidden) return false;
  return asking.ephemeral ? active === asking.shownIn : getConv(active) === asking.conv;
}

async function flush() {
  renderPending = false;
  lastFlush = performance.now();
  if (!liveEl || !liveShown()) return;
  const m = asking.conv.messages.findLast((x) => x.role === 'bot'), target = liveEl;
  if (!m) return;
  if (!md.ready()) await md.load();
  const body = target.querySelector('.md') || target;
  try { body.innerHTML = botHtml(m); } catch { body.textContent = m.text; }
  scrollChat();
}

function finish() {
  if (!asking) return;
  flush();
  if (!asking.ephemeral) {
    const { conv, store: s, file } = asking;
    if (conv.messages.at(-1)?.role === 'bot' && !conv.messages.at(-1).text) conv.messages.pop();
    conv.updated = Date.now();
    saveStore(s, file);
  }
  const conv = asking.conv, ephemeral = asking.ephemeral;
  asking = null;
  setStatus(null);
  busy(false);
  if (!ephemeral && getConv(active) === conv) renderConv();
  while (idleQueue.length) idleQueue.shift()();
  if (reloadPending) reloadStore();
}

function busy(on) {
  const b = $('btn-send');
  b.dataset.busy = on ? '1' : '';
  b.title = on ? 'Arrêter la réponse' : 'Envoyer (Entrée)';
  b.querySelector('use').setAttribute('href', on ? '#i-stop' : '#i-send');
}

// ---------- asking ----------
async function ask(q) {
  q = q.trim();
  if (!q || !ctx.store || asking) return;
  if (!getConv(active)) openCenterConv();
  const conv = getConv(active);
  if (!conv) return;
  if (EXTERNAL) return askExternal(q, conv.anchor);
  autoPicked = false;
  const sel = attachment?.text || '';
  $('question').value = ''; autosize();
  setAttachment(null);
  const ephemeral = $('ephemeral').checked;
  $('ephemeral').checked = false;
  stick = true;
  if (ephemeral) {
    // Answered here, in the open discussion, but never saved: it is gone once the view changes.
    const temp = { anchor: conv.anchor, messages: [{ role: 'user', text: q, sel: sel || undefined }, { role: 'bot', text: '' }] };
    asking = { conv: temp, store: null, file: ctx.currentFile, ephemeral: true, shownIn: active, status: 'Claude réfléchit…' };
    messages.querySelector(':scope > .suggest')?.remove();
    const u = drawMessage(temp.messages[0]);
    u.classList.add('ephemeral');
    u.prepend(el('span', { className: 'eph-tag', textContent: 'Sans historique' }));
    liveEl = drawMessage(temp.messages[1]);
    liveEl.classList.add('ephemeral');
    setStatus('Claude réfléchit…');
    busy(true);
    reportCurrent();
    try {
      await api.agent.ask(q, sel, { key: conv.anchor.key, anchor: conv.anchor, ephemeral: true });
    } catch (err) {
      if (liveShown()) drawMessage({ role: 'error', text: String(err.message || err) });
    }
    finish();
    return;
  }
  if (!ctx.store.convs[active]) { ctx.store.convs[active] = conv; draft = null; }
  conv.messages.push({ role: 'user', text: q, sel: sel || undefined }, { role: 'bot', text: '' });
  conv.updated = Date.now();
  asking = { conv, store: ctx.store, file: ctx.currentFile, status: 'Claude réfléchit…' };
  await saveStore(); // the agent reads the saved conversations
  renderConv();
  busy(true);
  reportCurrent();
  try {
    await api.agent.ask(q, sel, { key: conv.anchor.key, anchor: conv.anchor });
  } catch (err) {
    if (asking) asking.conv.messages.push({ role: 'error', text: String(err.message || err) });
  }
  finish();
}

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  if ($('btn-send').dataset.busy) { api.agent.stop(); return; }
  ask($('question').value);
});
const autosize = () => { const q = $('question'); q.style.height = 'auto'; q.style.height = `${Math.min(q.scrollHeight, 220)}px`; };
$('question').addEventListener('input', autosize);
$('question').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('composer').requestSubmit(); }
  if (e.key === 'Escape') { e.preventDefault(); $('viewerContainer').focus(); }
});
$('btn-list').onclick = () => ($('convlist').hidden ? renderList() : renderConv());
$('conv-title').onclick = () => { const c = getConv(active); if (c && !c.anchor.lost && $('convlist').hidden) jump(c.anchor); };
$('btn-clear').onclick = () => {
  const c = getConv(active);
  if (!c || asking?.conv === c) return;
  if (!confirm(`Effacer la discussion sur ${anchorName(c.anchor)} ?`)) return;
  markDeleted(ctx.store, active);
  saveStore();
  openConv(c.anchor);
};
$('btn-chat-close').onclick = () => toggleChat(false);
$('btn-chat').onclick = () => toggleChat();

// Page references in the answers open the page.
messages.addEventListener('click', (e) => {
  const a = e.target.closest('a.cite');
  if (!a) return;
  e.preventDefault();
  const page = +a.dataset.page;
  const byName1 = (name) => {
    const n = name.replace(/\\/g, '/').toLowerCase();
    const hit = ctx.files.find((f) => f.rel.replace(/\\/g, '/').toLowerCase() === n)
      || ctx.files.find((f) => f.rel.replace(/\\/g, '/').toLowerCase().endsWith('/' + n.split('/').pop()) || f.rel.toLowerCase() === n.split('/').pop());
    return hit?.abs;
  };
  // A name taken from a sentence may start with a few words of it: drop them one by one until a file matches.
  const byName = (name) => {
    const words = name.trim().split(/\s+/);
    for (let i = 0; i < words.length; i++) { const f = byName1(words.slice(i).join(' ')); if (f) return f; }
    return null;
  };
  // A reference without a file name is in the discussion's PDF ("[p. 2]" in S8)… unless that PDF has no such
  // page: then it is in the last PDF named before it in the answer ("[Cours.pdf p. 97] … Proposition 4 [p. 106]").
  let file = (a.dataset.file && byName(a.dataset.file)) || ctx.currentFile;
  if (!a.dataset.file && a.dataset.hint && file === ctx.currentFile && ctx.pdfDoc && page > ctx.pdfDoc.numPages) file = byName(a.dataset.hint) || file;
  // The item named just before the reference ("la Proposition 4 [p. 106]"): its exact place in the page.
  const before = textBefore(a);
  const place = () => { const it = itemNamed(before, page); return { page, y: it?.y }; };
  if (file === ctx.currentFile) { openFile(file, place()); return; }
  openFile(file, { page });
  // Another PDF: its items come a little after it opens.
  const off = on('items', () => {
    off();
    const p = place();
    if (file === ctx.currentFile && ctx.viewer.currentPageNumber === page && p.y !== undefined) jump(p, false);
  });
});
function textBefore(a) {
  const r = document.createRange(), block = a.closest('p, li, td, h1, h2, h3, h4, blockquote') || a.parentElement;
  r.setStart(block, 0); r.setEndBefore(a);
  return plain(r.toString()).slice(-220);
}
const plain = (s) => norm(s).replace(/\s+/g, ' ');
// The item of this page whose label or title is the last one named in the text.
function itemNamed(text, page) {
  let best = null, end = -1;
  for (const it of ctx.items) {
    if (it.page !== page) continue;
    for (const name of [it.label, it.title]) {
      const n = plain(name || '').trim();
      if (n.length < 5) continue;
      const i = text.lastIndexOf(n), e = i + n.length;
      if (i >= 0 && e > end && !(/\d$/.test(n) && /\d/.test(text[e] || ''))) { best = it; end = e; }
    }
  }
  return best;
}

// Shared edition: the question goes to the student's own Claude, with where they are in the course.
async function askExternal(q, anchor) {
  const sel = attachment?.text || '';
  $('question').value = ''; autosize();
  setAttachment(null);
  const where = anchor.kind === 'chapitre' ? `le chapitre « ${anchor.label} »` : `${anchorName(anchor)}, p. ${anchor.page}`;
  const prompt = `${q}\n\n[Je lis « ${relName(ctx.currentFile)} » dans la Liseuse, sur ${where}. Utilise les outils de la Liseuse (get_context d'abord).]`
    + (sel ? `\n[Passage : ${sel.slice(0, 4000)}]` : '');
  const how = await api.claude.ask(prompt);
  messages.querySelector(':scope > .suggest')?.remove();
  drawMessage({ role: 'user', text: q, sel: sel || undefined });
  drawMessage({ role: 'note', text: how === 'desktop'
    ? 'Question copiée : colle-la dans Claude (Ctrl+V), puis Entrée.'
    : "Question copiée. Claude Desktop n'est pas installé : sa page de téléchargement vient de s'ouvrir." });
  scrollChat(true);
}

// How to add the reader to the student's own Claude (shared edition): one click per Claude.
async function connectCard() {
  const box = el('div', { className: 'connect' });
  messages.prepend(box);
  const st = await api.claude.status();
  const say = (t) => { box.querySelector('.connect-msg')?.remove(); box.append(el('p', { className: 'connect-msg', textContent: t })); };
  const connect = async (target) => {
    const err = await api.claude.connect(target);
    if (err) return say(err);
    say(target === 'code' ? 'Ajoutée à Claude Code. Démarre une nouvelle session claude pour l\'utiliser.'
      : 'Connectée. Quitte complètement Claude Desktop (icône près de l\'horloge, Quitter) puis rouvre-le.');
  };
  if (st.connected) {
    box.classList.add('ok');
    box.append(el('p', {}, icon('check'), ' Ton Claude est connecté à la liseuse : il voit ce que tu lis et peut agir dedans.'));
    return;
  }
  box.append(
    el('p', { className: 'connect-title', textContent: 'Connecte ton Claude à la liseuse' }),
    el('p', { textContent: 'Avec ton propre compte Claude (gratuit ou payant). Ton Claude pourra lire le cours, les démonstrations, et agir dans la liseuse.' }),
    el('div', { className: 'connect-actions' },
      el('button', { className: 'chip added', textContent: st.installed ? 'Connecter Claude Desktop' : 'Connecter Claude Desktop (installé ?)', onclick: () => connect('desktop') }),
      el('button', { className: 'chip', textContent: 'Ajouter à Claude Code', onclick: () => connect('code') }),
      el('button', { className: 'chip', textContent: 'Installer Claude Desktop', onclick: () => window.open('https://claude.ai/download') })),
  );
}

// ---------- attachments: a passage selected in the PDF, or a demonstration ----------
function setAttachment(a) {
  attachment = a;
  ctx.selectionText = a?.text || '';
  reportCurrent();
  const chip = $('sel-chip');
  chip.hidden = !a;
  if (a) chip.querySelector('span').textContent = a.label;
}
$('sel-chip').onclick = () => setAttachment(null);
const selPop = $('sel-pop');
$('viewerContainer').addEventListener('mouseup', (e) => {
  setTimeout(() => { // after the browser has updated the selection
    const sel = window.getSelection();
    const s = sel.toString().trim();
    if (!s || !e.target.closest('.textLayer')) { selPop.hidden = true; return; }
    setAttachment({ text: s, label: `« ${s.replace(/\s+/g, ' ').slice(0, 90)} »` });
    // A button next to the selection: one click asks Claude about it.
    const r = sel.getRangeAt(0).getBoundingClientRect(), box = $('viewer-wrap').getBoundingClientRect();
    selPop.hidden = false;
    selPop.style.left = `${Math.min(Math.max(8, r.left + r.width / 2 - box.left - selPop.offsetWidth / 2), box.width - selPop.offsetWidth - 8)}px`;
    selPop.style.top = `${Math.max(8, r.top - box.top - selPop.offsetHeight - 8)}px`;
  });
});
document.addEventListener('selectionchange', () => { if (!window.getSelection().toString().trim()) selPop.hidden = true; });
$('viewerContainer').addEventListener('scroll', () => { selPop.hidden = true; }, { passive: true });
selPop.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection
selPop.onclick = () => { selPop.hidden = true; toggleChat(true); $('question').focus(); };

// ---------- resizing the panel ----------
$('chat-resize').addEventListener('pointerdown', (e) => {
  const handle = e.currentTarget, chat = $('chat');
  handle.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
  const move = (ev) => { chat.style.width = `${Math.round(Math.min(Math.max(320, innerWidth - ev.clientX), innerWidth * 0.6))}px`; };
  const up = () => {
    handle.removeEventListener('pointermove', move);
    document.body.classList.remove('resizing');
    ctx.state.chatWidth = chat.offsetWidth; saveSoon(); refit();
    chat.style.width = `min(${chat.offsetWidth}px, 45vw)`; // a narrower window still leaves room for the page
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up, { once: true });
});
if (ctx.state.chatWidth) $('chat').style.width = `${ctx.state.chatWidth}px`;

// ---------- commands ----------
command('toggle-chat', { title: 'Claude', keys: 'Ctrl+J', group: 'Panneaux', run: () => toggleChat() });
command('claude-connect', { title: 'Connecter mon Claude à la liseuse', group: 'Claude', run: () => { if (!chatOpen()) toggleChat(true); renderConv(); } });
// The connector (bridge.js) acts in the reader for the student's own Claude, like the in-app agent.
api.onReaderAction((a) => agentAction(a).catch((e) => console.error('[action]', e)));
if (EXTERNAL) {
  $('btn-list').hidden = true;
  $('eph-label').hidden = true;
  $('question').placeholder = 'Ta question pour Claude… (copiée, puis ton Claude s\'ouvre)';
}
command('chat-show', { hidden: true, run: () => { if (!chatOpen()) toggleChat(true); } });
command('open-conv', { hidden: true, run: (a) => openConv(a) });
command('chat-attach', { hidden: true, run: (text, label) => { setAttachment({ text, label }); $('question').focus(); } });
command('conv-list', { title: 'Toutes les discussions de ce poly', group: 'Claude', run: () => { if (!chatOpen()) toggleChat(true); renderList(); } });
command('ask-center', { title: 'Question sur l\'élément au centre', keys: 'Ctrl+L', group: 'Claude', run: () => { if (!chatOpen()) toggleChat(true); else if (!asking) openCenterConv(); $('question').focus(); } });
command('ephemeral', { title: 'Question sans historique', group: 'Claude', run: () => { if (!chatOpen()) toggleChat(true); $('ephemeral').checked = true; $('question').focus(); } });
