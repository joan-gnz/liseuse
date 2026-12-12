// Start of the window: loads the saved state, then the modules, then reopens where the reader was.
// Modules: viewer (pdf.js), sidebar (files, outline), demos (written demonstrations), postits, chat (Claude),
// palette (Ctrl+K), keys (shortcuts, help, theme), cdp (Cahier de Prépa). They share core.js.
import { $, api, ctx, el, icon, on, emit, run, baseName } from './core.js';

// The state and the modules load in parallel: no module reads the state while it loads.
const [state, { openFile, toggleDark }, { toggleSide, setTab, renderFiles, loadOutline }, , , , , { toggleChat }, { renderPins }, { showNewsOnce }] = await Promise.all([
  api.getState(), import('./viewer.js'), import('./sidebar.js'),
  import('./postits.js'), import('./demos.js'), import('./cdp.js'), import('./keys.js'), import('./chat.js'), import('./pins.js'), import('./news.js'),
]);
const argFile = state.openFile; delete state.openFile; // a file given on the command line is not saved
state.lastPages ??= {};
ctx.state = state;
ctx.workspace = state.workspace || null;

// Per file: the outline first (chapters number the demonstrations and file the discussions), then the course data.
let outlineReady = null;
on('file-opening', (file, doc) => { outlineReady = loadOutline(doc, file); });
on('file-opened', async (file) => {
  await outlineReady;
  if (file === ctx.currentFile) emit('course', file);
});

// The empty screen offers the recent files: one click to go back to work.
function drawEmpty() {
  const box = $('empty-recent');
  box.textContent = '';
  const recent = (state.recent || []).slice(0, 5);
  if (!recent.length) return;
  box.append(el('div', { className: 'dir', textContent: 'Récents' }));
  for (const f of recent) box.append(el('button', { className: 'item', title: f, onclick: () => openFile(f) }, icon('file'), baseName(f)));
}
document.querySelectorAll('[data-run]').forEach((b) => { b.onclick = () => run(b.dataset.run); });

if (state.chatWidth) $('chat').style.width = `min(${state.chatWidth}px, 45vw)`; // a narrower window still leaves room for the page
toggleDark(state.darkPage ?? false);
toggleSide(state.sideOpen ?? true);
setTab(state.sideTab || 'files');
toggleChat(state.chatOpen ?? false, false); // the keyboard stays on the PDF (N, P, arrows)
$('viewerContainer').focus();
if (ctx.workspace) {
  api.agent.setWorkspace(ctx.workspace);
  try { ctx.files = await api.listPdfs(ctx.workspace); } catch { ctx.files = []; }
}
renderFiles();
renderPins();
drawEmpty();
showNewsOnce().then(() => api.cdp.sync()); // then the Cahier de Prépa update, which may ask for a login
if (argFile) openFile(argFile);
else if (state.file) openFile(state.file);
