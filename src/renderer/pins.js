// Quick files: up to four PDFs dragged from the Files tab into the top bar, to switch between them in one click
// (or Alt+1…4). They only use the space left beside the quick search, so the search keeps its width.
// Drag a chip to reorder; × (on hover), middle click or right click removes it.
import { $, ctx, el, icon, on, command, saveSoon, toast, baseName, relName } from './core.js';
import { openFile } from './viewer.js';

const MAX = 4, TYPE = 'application/x-liseuse-file';
const box = $('pins');
const pins = () => (ctx.state.pins ??= []);

// Makes a button of the Files tab draggable to the quick files.
export function draggableFile(b, file) {
  b.draggable = true;
  b.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData(TYPE, file);
    e.dataTransfer.effectAllowed = 'copyMove';
    document.body.classList.add('dragging-file');
  });
  b.addEventListener('dragend', () => { document.body.classList.remove('dragging-file'); mark(null); });
  return b;
}

function remove(file) { ctx.state.pins = pins().filter((f) => f !== file); saveSoon(); renderPins(); }
// before: the chip it is dropped on (null: at the end). When the four places are taken, the new file replaces it.
function pin(file, before = null) {
  let list = pins();
  if (file === before) return;
  const from = list.indexOf(file), at = before ? list.indexOf(before) : -1;
  if (from >= 0) {
    list = list.filter((f) => f !== file);
    list.splice(at < 0 ? list.length : at, 0, file);
  } else if (list.length < MAX) list = at < 0 ? [...list, file] : list.toSpliced(at, 0, file);
  else if (at >= 0) list = list.with(at, file);
  else { toast(`${MAX} fichiers au plus : dépose-le sur celui à remplacer.`); return; }
  ctx.state.pins = list; saveSoon(); renderPins();
}

export function renderPins() {
  box.textContent = '';
  const list = pins();
  list.forEach((f, i) => {
    const chip = el('button', {
      className: 'pin' + (f === ctx.currentFile ? ' cur' : ''), dataset: { file: f }, title: `${relName(f)} (Alt+${i + 1})\nClic droit : retirer`,
      onclick: () => openFile(f),
      oncontextmenu: (e) => { e.preventDefault(); remove(f); },
      onauxclick: (e) => { if (e.button === 1) remove(f); },
    }, el('span', { className: 'pin-name', textContent: baseName(f) }),
    el('span', { className: 'pin-x', title: 'Retirer', onclick: (e) => { e.stopPropagation(); remove(f); } }, icon('x')));
    box.append(draggableFile(chip, f));
  });
  if (list.length < MAX) box.append(el('span', { className: 'pin-hint' + (list.length ? ' more' : ''), textContent: list.length ? '+' : 'Glisse des fichiers ici' }));
}

const mark = (chip) => box.querySelectorAll('.pin').forEach((p) => p.classList.toggle('over', p === chip));
const has = (e) => e.dataTransfer.types.includes(TYPE);
box.addEventListener('dragover', (e) => { if (has(e)) { e.preventDefault(); mark(e.target.closest('.pin')); } });
box.addEventListener('dragleave', (e) => { if (!box.contains(e.relatedTarget)) mark(null); });
box.addEventListener('drop', (e) => {
  if (!has(e)) return;
  e.preventDefault();
  document.body.classList.remove('dragging-file');
  pin(e.dataTransfer.getData(TYPE), e.target.closest('.pin')?.dataset.file || null);
});
on('file-opened', renderPins);

command('open-pin', { hidden: true, run: (i) => { const f = pins()[i]; if (f) openFile(f); } });
command('pin-file', { title: 'Accès rapide : ajouter ou retirer ce fichier', group: 'Fichiers', run: () => {
  if (ctx.currentFile) pins().includes(ctx.currentFile) ? remove(ctx.currentFile) : pin(ctx.currentFile);
} });
command('switch-pin', { title: 'Fichier en accès rapide 1 à 4', keys: 'Alt+1…4', group: 'Fichiers', run: () => {
  const l = pins(); if (l.length) openFile(l[(l.indexOf(ctx.currentFile) + 1) % l.length]);
} });
