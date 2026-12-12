// What's new: a small window, opened by itself only once, the first time this version starts on a PC.
// For the next version, change VERSION and ITEMS; same VERSION = nobody sees it again.
import { $, ctx, el, icon, command, saveNow } from './core.js';

const VERSION = '1.0.1';
const ITEMS = [
  ['tag', 'Démonstrations et corrections au bon endroit', "Un bouton orange sous l'énoncé ouvre la démonstration ou la correction juste en dessous. L'onglet Ajouts liste celles du chapitre que tu lis."],
  ['file', "Quatre fichiers en accès rapide", "Glisse des PDF de l'onglet Fichiers dans la barre du haut, à côté de la recherche. Un clic, ou Alt+1 à Alt+4, passe de l'un à l'autre."],
  ['clock', "Tu reprends où tu t'étais arrêté", "Chaque PDF se rouvre à l'endroit exact où tu l'as laissé, et les liens du cours mènent à la bonne section, pas seulement à la bonne page."],
];
const dlg = $('news');

function show() {
  $('news-list').replaceChildren(...ITEMS.map(([ic, title, text]) => el('li', {}, icon(ic), el('div', {}, el('h3', { textContent: title }), el('p', { textContent: text })))));
  dlg.showModal();
  return new Promise((done) => dlg.addEventListener('close', done, { once: true }));
}
// Resolves once the window is closed (at once if this version was already presented).
export async function showNewsOnce() {
  if (ctx.state.newsSeen === VERSION) return;
  ctx.state.newsSeen = VERSION;
  saveNow(); // before it is even read: it never comes back, however the app is closed
  await show();
}
$('news-ok').onclick = () => dlg.close();
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
command('news', { title: 'Nouveautés de cette version', group: 'Fenêtre', run: () => { if (!dlg.open) show(); } });
