// Keyboard shortcuts, the shortcut help (? or F1) and the window commands (theme, full screen).
// Keys are read from e.code where the French keyboard differs (Ctrl+1…4, Ctrl+0), so they work on AZERTY.
import { $, api, ctx, el, kbd, commands, command, run, saveSoon } from './core.js';
import { openPalette } from './palette.js';
import { toggleFind, find } from './viewer.js';

const typing = () => {
  const a = document.activeElement;
  return a && (['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName) || a.isContentEditable);
};
const modalOpen = () => $('palette').open || $('help').open || $('cdp-login').open || $('news').open;

document.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase(), c = e.code;
  const ctrl = e.ctrlKey || e.metaKey;
  const go = (id, ...a) => { e.preventDefault(); run(id, ...a); };
  if (ctrl && (k === 'k' || (k === 'p' && !e.shiftKey))) return go('palette');
  if (ctrl && e.shiftKey && k === 'p') { e.preventDefault(); return openPalette('>'); }
  if (modalOpen()) return; // the dialog handles its own keys (Escape closes it)
  if (ctrl && e.shiftKey && k === 'o') return go('open-folder');
  if (ctrl && k === 'o') return go('open-file');
  if (ctrl && k === 'f') return go('find');
  if (k === 'f3' && !$('findbar').hidden && $('find-input').value) { e.preventDefault(); return find('again', e.shiftKey); }
  if (ctrl && k === 'b') return go('toggle-side');
  if (ctrl && /^Digit[1-4]$/.test(c)) return go(['tab-files', 'tab-outline', 'tab-ajouts', 'tab-postits'][+c.slice(5) - 1]);
  if (ctrl && k === 'd') return go('dark-page');
  if (ctrl && k === 'j') return go('toggle-chat');
  if (ctrl && k === 'l') return go('ask-center');
  if (ctrl && k === 'm') return go('postit');
  if (ctrl && k === 'g') return go('goto-page');
  if (ctrl && (k === '+' || k === '=' || c === 'NumpadAdd')) return go('zoom-in');
  if (ctrl && (k === '-' || c === 'NumpadSubtract')) return go('zoom-out');
  if (ctrl && (k === '0' || c === 'Digit0' || c === 'Numpad0')) return go('zoom-fit');
  if (e.altKey && !ctrl && /^Digit[1-4]$/.test(c)) return go('open-pin', +c.slice(5) - 1);
  if (e.altKey && k === 'arrowleft') return go('back');
  if (e.altKey && k === 'arrowright') return go('forward');
  if (k === 'escape') {
    // One Escape closes one thing: the post-it editor, the demonstration card, the find bar.
    if (run('close-postit')) return e.preventDefault();
    if (!typing() && run('close-demo')) return e.preventDefault();
    if (!$('findbar').hidden) { e.preventDefault(); return toggleFind(false); }
    return;
  }
  if (typing() || ctrl || e.altKey || !ctx.pdfDoc) {
    if (!typing() && (k === '?' || k === 'f1')) go('help');
    return;
  }
  if (k === 'arrowright') return go('next-page');
  if (k === 'arrowleft') return go('prev-page');
  if (k === 'home') return go('first-page');
  if (k === 'end') return go('last-page');
  if (k === 'n') return go(e.shiftKey ? 'prev-demo' : 'next-demo');
  if (k === 'p') return go('flip-demo');
  if (k === '?' || k === 'f1') return go('help');
});

// ---------- help: every command that has a shortcut, by group ----------
function showHelp() {
  const box = $('help-list');
  box.textContent = '';
  const groups = new Map();
  for (const c of commands.values()) {
    if (!c.keys) continue;
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group).push(c);
  }
  groups.get('Fenêtre')?.push({ title: 'Plein écran', keys: 'F11' });
  groups.get('Claude')?.push({ title: 'Envoyer la question', keys: 'Entrée' }, { title: 'Nouvelle ligne dans la question', keys: 'Maj+Entrée' });
  // Two columns of about the same height: each group goes to the shorter one.
  const cols = [el('div'), el('div')], rows = [0, 0];
  for (const [g, list] of groups) {
    const i = rows[0] <= rows[1] ? 0 : 1;
    rows[i] += list.length + 1.5;
    cols[i].append(el('section', {}, el('h3', { textContent: g }),
      ...list.map((c) => el('div', { className: 'help-row' }, el('span', { textContent: c.title }), el('span', { className: 'help-keys' }, kbd(c.keys))))));
  }
  box.append(...cols);
  $('help').showModal();
  box.focus();
}
$('help-close').onclick = () => $('help').close();
$('help').addEventListener('click', (e) => { if (e.target === $('help')) $('help').close(); });

// ---------- theme of the window: system, light or dark (the page has its own dark mode, Ctrl+D) ----------
export function setTheme(t) {
  ctx.state.theme = t; saveSoon();
  api.setTheme(t);
}
const THEMES = { system: 'Thème : celui du système', light: 'Thème : clair', dark: 'Thème : sombre' };
for (const [t, title] of Object.entries(THEMES)) command(`theme-${t}`, { title, group: 'Fenêtre', run: () => setTheme(t) });

command('palette', { title: 'Recherche rapide', keys: 'Ctrl+K', group: 'Fenêtre', run: () => openPalette() });
command('commands', { title: 'Toutes les commandes', keys: 'Ctrl+Maj+P', group: 'Fenêtre', run: () => openPalette('>') });
command('help', { title: 'Raccourcis clavier', keys: '?', group: 'Fenêtre', run: showHelp });
command('fullscreen', { title: 'Plein écran', group: 'Fenêtre', run: () => api.toggleFullScreen() });
$('btn-help').onclick = showHelp;
