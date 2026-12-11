// Shared pieces of the window: DOM helpers, the app state, a tiny event bus and the command registry.
// Every module reads and writes the open document through `ctx`, and talks to the others through
// events (on/emit) and commands (command/run), so no module needs to import another one at load time.

export const $ = (id) => document.getElementById(id);
export const api = window.api;

// el('button', { className: 'item', onclick }, 'text', child…)
export function el(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k in e && typeof v !== 'string') e[k] = v;
    else if (k === 'className' || k === 'textContent' || k === 'title' || k === 'innerHTML') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
}
export const icon = (name, cls = 'i') => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', cls);
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', `#i-${name}`);
  s.append(u);
  return s;
};

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
// Lower case, no accents: "Théorème" and "theoreme" match.
export const norm = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
export const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const idle = (fn) => (window.requestIdleCallback ? requestIdleCallback(fn, { timeout: 800 }) : setTimeout(fn, 50));

// ---------- state of the window ----------
export const ctx = {
  state: {},          // saved in userData/state.json (main process)
  workspace: null,    // folder of work
  files: [],          // [{ abs, rel }] PDFs of the folder
  currentFile: null,
  pdfDoc: null,
  viewer: null, linkService: null, eventBus: null, pdfjsLib: null,
  items: [],          // course items of the open PDF (definitions, propositions, exercises…), in course order
  chapters: [],       // top-level outline entries [{ title, page }], sorted by page
  outlineTree: [],    // whole outline [{ key, title, page, children }]
  store: null,        // conversations and post-its of the open PDF
  demos: {},          // written demonstrations of the open PDF { "12/Démonstration 8": { title, plan, text, … } }
};
export const saveSoon = debounce(() => api.setState(ctx.state), 400);
export const saveNow = () => api.setState(ctx.state);

// ---------- events ----------
const listeners = new Map();
export function on(ev, fn) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(fn); return () => listeners.get(ev).delete(fn); }
export function emit(ev, ...args) {
  for (const fn of listeners.get(ev) || []) { try { fn(...args); } catch (e) { console.error(`[${ev}]`, e); } }
}

// ---------- commands: shared by the keyboard, the buttons and the command palette ----------
// command('toggle-chat', { title: 'Claude', keys: 'Ctrl+J', group: 'Panneaux', run })
export const commands = new Map();
export function command(id, def) { commands.set(id, { id, ...def }); }
export function run(id, ...args) {
  const c = commands.get(id);
  if (!c) { console.warn('unknown command', id); return; }
  return c.run(...args);
}

// ---------- course structure ----------
export function chapterAt(page) {
  let ch = null;
  for (const c of ctx.chapters) { if (c.page <= page) ch = c; else break; }
  return ch;
}
export const anchorName = (a) => a.label + (a.title ? ` — ${a.title}` : '');
export const itemAnchor = (it) => ({
  key: it.id, kind: it.kind, label: it.label, title: it.title, snippet: it.snippet, page: it.page, y: it.y,
  chapter: chapterAt(it.page)?.title || null,
});
// The course item at a place: the last item before it, in the same chapter. No item yet in this chapter:
// the chapter itself (general questions go to its cover page).
export function anchorAt({ page, y }) {
  const ch = chapterAt(page);
  let best = null;
  for (const it of ctx.items) {
    if (it.page > page || (it.page === page && it.y > y)) break;
    best = it;
  }
  if (best && (!ch || best.page >= ch.page)) return itemAnchor(best);
  if (ch) return { key: `ch:${ch.page}`, kind: 'chapitre', label: ch.title, title: '', page: ch.page, y: 0, chapter: ch.title };
  return { key: 'general', kind: 'chapitre', label: 'Questions générales', title: '', page: 1, y: 0, chapter: null };
}
export const relName = (abs) => ctx.files.find((f) => f.abs === abs)?.rel || abs.split(/[\\/]/).pop();
export const baseName = (abs) => abs.split(/[\\/]/).pop().replace(/\.pdf$/i, '');

// ---------- titles of the written demonstrations ----------
// The agent sometimes repeats the label in the title ("Exercice 14 — Propriétés de la trace"): not twice.
export const demoTitle = (title, label) => (title || '').replace(new RegExp(`^\\s*${label.replace(/\s+/g, '\\s+')}\\s*[—–:.-]\\s*`, 'i'), '');
// Formulas of a title in plain text, where KaTeX is not used (tooltips, quick search):
// "Irrationalité de $\sqrt{2}$" -> "Irrationalité de √2".
const TEX = {
  in: '∈', notin: '∉', iff: '⟺', implies: '⟹', Rightarrow: '⇒', to: '→', mapsto: '↦', infty: '∞', le: '≤', leq: '≤', leqslant: '≤', ge: '≥',
  geq: '≥', geqslant: '≥', neq: '≠', times: '×', cdot: '·', cdots: '⋯', ldots: '…', dots: '…', sim: '∼', subset: '⊂', cup: '∪', cap: '∩',
  setminus: '∖', mid: '|', forall: '∀', exists: '∃', wedge: '∧', vee: '∨', circ: '∘', pm: '±', lambda: 'λ', gamma: 'γ', alpha: 'α',
  beta: 'β', delta: 'δ', Delta: 'Δ', varepsilon: 'ε', epsilon: 'ε', sigma: 'σ', varphi: 'φ', phi: 'φ', pi: 'π', mu: 'μ', theta: 'θ',
  omega: 'ω', sum: '∑', prod: '∏', int: '∫', sup: 'sup', inf: 'inf', lim: 'lim', ln: 'ln', exp: 'exp', cos: 'cos', sin: 'sin',
  tan: 'tan', arctan: 'Arctan', Arctan: 'Arctan', det: 'det', ker: 'ker', left: '', right: '', quad: ' ', qquad: ' ',
};
const BB = { R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', K: '𝕂', D: '𝔻', U: '𝕌' };
const CAL = { M: 'ℳ', A: '𝒜', I: 'ℐ', P: '𝒫', F: 'ℱ', C: '𝒞', D: '𝒟', E: 'ℰ', L: 'ℒ', S: '𝒮' };
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', n: 'ⁿ', '*': '*', '-': '⁻', '+': '⁺', T: 'ᵀ', k: 'ᵏ', p: 'ᵖ' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', n: 'ₙ', k: 'ₖ', i: 'ᵢ', j: 'ⱼ', p: 'ₚ', m: 'ₘ', '+': '₊', '-': '₋' };
const script = (map, s) => ([...s].every((ch) => map[ch]) ? [...s].map((ch) => map[ch]).join('') : null);
export function texText(s) {
  return String(s || '').replace(/\$\$?([^$]+)\$\$?/g, (_, t) => {
    let prev;
    do {
      prev = t;
      t = t.replace(/\\\{/g, '\u0001').replace(/\\\}/g, '\u0002').replace(/\\mathbb\{(\w)\}/g, (m, x) => BB[x] || x).replace(/\\mathcal\{(\w)\}/g, (m, x) => CAL[x] || x)
        .replace(/\\(?:mathrm|text|operatorname|mathbf|boldsymbol)\{([^{}]*)\}/g, '$1')
        .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, (m, a, b) => `${a.length > 1 ? `(${a})` : a}/${b.length > 1 ? `(${b})` : b}`)
        .replace(/\\sqrt\{([^{}]*)\}/g, (m, a) => (a.length > 1 ? `√(${a})` : `√${a}`))
        .replace(/\^\{([^{}]*)\}|\^(\w|\*)/g, (m, a, b) => script(SUP, a ?? b) ?? (a ? `^(${a})` : `^${b}`))
        .replace(/_\{([^{}]*)\}|_(\w)/g, (m, a, b) => script(SUB, a ?? b) ?? (a ? `_(${a})` : `_${b}`))
        .replace(/\\overline\{([^{}]*)\}/g, (m, a) => [...a].map((ch) => ch + '\u0305').join(''));
    } while (t !== prev);
    return t.replace(/\\([A-Za-z]+)\s*/g, (m, w) => { const v = w in TEX ? TEX[w] : w; return /^[A-Za-z]+$/.test(v) ? v + ' ' : v; }).replace(/\\([{}|,;!: ])/g, (m, x) => (x === '{' || x === '}' || x === '|' ? x : ' '))
      .replace(/[{}]/g, '').replace(/\u0001/g, '{').replace(/\u0002/g, '}').replace(/\s+/g, ' ').trim();
  });
}

// ---------- small UI pieces ----------
// One row of a collapsible tree. onToggle = null: a leaf (no arrow). fill(childrenEl) is called the first time
// the branch opens, so a big folded tree costs nothing until it is unfolded.
export function treeNode(parentEl, depth, closed, onToggle, fill) {
  const row = el('div', { className: 'row', style: { paddingLeft: `${depth * 14}px` } });
  const chev = el('button', { className: 'chev', tabIndex: -1 });
  const children = el('div', { className: 'children' });
  const node = el('div', { className: 'node' }, row, children);
  let filled = !fill;
  const set = (c) => {
    if (!c && !filled) { filled = true; fill(children); }
    children.hidden = c; chev.classList.toggle('open', !c); chev.setAttribute('aria-expanded', String(!c));
  };
  if (onToggle) {
    set(closed);
    chev.title = 'Replier / déplier';
    chev.onclick = (e) => { e.stopPropagation(); const c = !children.hidden; set(c); onToggle(c); };
  } else {
    chev.disabled = true;
    chev.classList.add('leaf');
  }
  row.append(chev);
  parentEl.append(node);
  return { row, children, open: () => { if (children.hidden) chev.click(); } };
}

// A short message at the bottom of the window. action = { label, run }.
export function toast(text, { action, ms = 5000 } = {}) {
  const box = $('toasts');
  const t = el('div', { className: 'toast', role: 'status' }, el('span', { textContent: text }));
  if (action) t.append(el('button', { textContent: action.label, onclick: () => { action.run(); t.remove(); } }));
  box.append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 200); }, ms);
}

// Keyboard shortcuts written for the screen: "Ctrl+Maj+O" -> <kbd>Ctrl</kbd><kbd>Maj</kbd><kbd>O</kbd>
export function kbd(keys) {
  const f = document.createDocumentFragment();
  if (!keys) return f;
  keys.split(' ')[0].split(/\+(?!$)/).forEach((k) => f.append(el('kbd', { textContent: k }))); // "Ctrl++": Ctrl, +
  return f;
}
