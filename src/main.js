import { app, BrowserWindow, Menu, ipcMain, dialog, shell, safeStorage, nativeTheme, clipboard } from 'electron';
import path from 'node:path';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
// PDFs are read in a worker thread (pdfrpc.js runs pdfindex.js there), so indexing a big course never blocks this
// process; the agent (Claude Agent SDK) loads on the first question. The window appears sooner.
import { listPdfs } from './pdfindex.js'; // file listing only: pdf.js is not loaded here
import { items as pdfItems, outline as pdfOutline, printedOutline } from './pdfrpc.js';
import { sync as cdpSync, LoginError } from './cahier.js';
import { remapConvs } from './remap.js';
import { readerTools } from './tools.js';
import { startBridge, connectorCommand, desktopStatus, connectDesktop, claudeCodeCommand, connectClaudeCode } from './bridge.js';
import { syncDemos } from './drivesync.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Two editions (README, "Partager la liseuse").
// - Personal: run from the sources (Liseuse.cmd). In-app Claude panel through the local Claude Code; discussions
//   and demonstrations shared between PCs through the OneDrive folder (data/).
// - Shared: the installed app given to classmates. No in-app agent: each student adds the Liseuse to their own
//   Claude (bridge.js, mcp-stdio.cjs); demonstrations downloaded from a public Drive folder; data in userData.
const SHARED = app.isPackaged || process.env.LISEUSE_EDITION === 'partagee';
const DEMOS_DRIVE_FOLDER = '1AUuvrw8Zdc5o0hFlPSVAHXUw7t7yvZT8'; // "Liseuse - démos", filled by the cours-complet agent
ipcMain.on('app:edition', (e) => { e.returnValue = SHARED ? 'partagee' : 'perso'; });
// Test hooks, all off by default (README, "Tests"): another user-data folder (state, cache) and another
// shared data folder for a test instance, no Cahier de Prépa update, and a script driving the window.
if (process.env.LISEUSE_USERDATA) app.setPath('userData', process.env.LISEUSE_USERDATA);
async function runTestScript(w) {
  w.webContents.setBackgroundThrottling(false);
  w.webContents.on('console-message', (e) => console.log('[renderer]', e.message));
  w.webContents.on('render-process-gone', (_e, d) => console.log('[renderer gone]', d.reason, d.exitCode));
  const out = process.env.LISEUSE_CAPTURE || os.tmpdir();
  const tools = {
    win: w, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    js: (code) => w.webContents.executeJavaScript(code),
    capture: async (name) => { // a fresh frame, even when the window is hidden behind others
      w.webContents.invalidate(); await new Promise((r) => setTimeout(r, 150));
      await fs.writeFile(path.join(out, name + '.png'), (await w.webContents.capturePage()).toPNG());
    },
    uptime: () => process.uptime(),
  };
  try { await (await import(pathToFileURL(process.env.LISEUSE_SCRIPT).href)).default(tools); }
  catch (e) { console.error('[script]', e); }
  if (!process.env.LISEUSE_KEEP) app.quit();
}
const statePath = () => path.join(app.getPath('userData'), 'state.json');
let win;

async function loadState() {
  try { return JSON.parse(await fs.readFile(statePath(), 'utf8')); } catch { return {}; }
}
async function saveState(patch) {
  const s = { ...(await loadState()), ...patch };
  await writeJson(statePath(), s);
}

// The agent is created on first use; until then the workspace and the page shown are kept here.
let agentPromise = null;
const agentState = { workspace: null, current: null };
function getAgent() {
  agentPromise ??= import('./agent.js').then(({ Agent }) => {
    const a = new Agent({
      onShowPage: (target) => win?.webContents.send('show-page', target),
      loadConvs: (pdf) => loadConvs(pdf),
      loadDemos: (pdf) => loadDemos(pdf),
    });
    a.setWorkspace(agentState.workspace);
    a.setCurrent(agentState.current);
    return a;
  });
  return agentPromise;
}

const THEME_BG = { dark: '#1b1a18', light: '#f7f5f1' };
async function createWindow() {
  const theme = (await loadState()).theme;
  if (['light', 'dark', 'system'].includes(theme)) nativeTheme.themeSource = theme;
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 760, minHeight: 420,
    backgroundColor: nativeTheme.shouldUseDarkColors ? THEME_BG.dark : THEME_BG.light,
    autoHideMenuBar: true,
    show: false, // shown once the first frame is ready: no white flash
    title: 'Liseuse',
    webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(here, 'renderer', 'index.html'));
  if (process.env.LISEUSE_SCRIPT) runTestScript(win);

  // Web links open in the system browser; links to PDFs open in the app.
  win.webContents.setWindowOpenHandler(({ url }) => { route(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith(pathToFileURL(path.join(here, 'renderer')).href)) return;
    e.preventDefault();
    route(url);
  });
}

function route(url) {
  if (/^https?:|^mailto:/i.test(url)) return shell.openExternal(url);
  if (/^file:/i.test(url)) {
    const [file, anchor] = url.split('#');
    const abs = fileURLToPath(file);
    if (abs.toLowerCase().endsWith('.pdf')) win.webContents.send('show-page', { file: abs, anchor: anchor ? decodeURIComponent(anchor) : undefined });
  }
}

ipcMain.handle('state:get', async () => {
  const s = await loadState();
  const argPdf = openAtStart || pdfFromArgs(process.argv, process.cwd());
  openAtStart = null;
  if (argPdf) s.openFile = argPdf;
  return s;
});
ipcMain.handle('state:set', (_e, patch) => saveState(patch));

ipcMain.handle('dialog:folder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('dialog:file', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'PDF', extensions: ['pdf'] }] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('fs:list', async (_e, dir) => (await listPdfs(dir)).map((abs) => ({ abs, rel: path.relative(dir, abs) })));
ipcMain.handle('fs:read', async (_e, file) => new Uint8Array(await fs.readFile(file)));
ipcMain.handle('fs:resolve', (_e, from, rel) => path.resolve(path.dirname(from), rel));

ipcMain.handle('fs:reveal', (_e, file) => shell.showItemInFolder(file));
ipcMain.handle('win:theme', (_e, theme) => {
  nativeTheme.themeSource = ['light', 'dark'].includes(theme) ? theme : 'system';
  win?.setBackgroundColor(nativeTheme.shouldUseDarkColors ? THEME_BG.dark : THEME_BG.light);
});
ipcMain.handle('win:fullscreen', () => win?.setFullScreen(!win.isFullScreen()));

ipcMain.handle('agent:workspace', (_e, dir) => { agentState.workspace = dir; agentPromise?.then((a) => a.setWorkspace(dir)); });
ipcMain.handle('agent:current', (_e, cur) => { agentState.current = cur; agentPromise?.then((a) => a.setCurrent(cur)); });
ipcMain.handle('agent:reset', () => agentPromise?.then((a) => a.reset()));
ipcMain.handle('agent:stop', () => agentPromise?.then((a) => a.stop()));
ipcMain.handle('agent:ask', async (e, message, selection, conv) => {
  if (SHARED) throw new Error('Pas de Claude intégré dans cette édition : utilise ton propre Claude.');
  const agent = await getAgent();
  await agent.ask(message, selection, conv, (ev) => {
    if (process.env.LISEUSE_DEBUG) console.log('[agent]', JSON.stringify(ev));
    e.sender.send('agent:event', { ...ev, convKey: conv?.key });
  });
});

// The item index of each PDF is cached on this PC, in userData/pdfs/<hash>-items.json.
const dataFile = (pdf, kind) => {
  const h = crypto.createHash('sha1').update(path.resolve(pdf).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(app.getPath('userData'), 'pdfs', `${h}-${kind}.json`);
};
async function readJson(f) { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return null; } }
const writes = new Map(); // one write at a time per file
function writeJson(f, data) {
  const next = (writes.get(f) || Promise.resolve()).catch(() => {}).then(async () => {
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f + '.tmp', JSON.stringify(data));
    await fs.rename(f + '.tmp', f);
  });
  writes.set(f, next);
  return next;
}

// Conversations are shared between PCs: they live next to the app, in the OneDrive folder (data/).
// A PDF is named by its path with the user folder replaced by ~, so the same course at the same
// place on two PCs shares its discussions.
const sharedDir = process.env.LISEUSE_DATA || (SHARED ? path.join(app.getPath('userData'), 'data') : path.join(here, '..', 'data'));
const pdfKey = (pdf) => {
  let p = path.resolve(pdf);
  const home = os.homedir();
  if (p.toLowerCase().startsWith(home.toLowerCase() + path.sep)) p = '~' + p.slice(home.length);
  return p.toLowerCase().replaceAll('\\', '/');
};
const convFile = (pdf) =>
  path.join(sharedDir, `${crypto.createHash('sha1').update(pdfKey(pdf)).digest('hex').slice(0, 16)}-conversations.json`);

// Two versions of a PDF's conversations (two PCs): the newest version of each discussion wins.
// A deleted discussion leaves its deletion time in `deleted`, so it does not come back from the other PC.
function mergeConvs(older, newer) {
  if (!older) return newer;
  if (!newer) return older;
  const deleted = { ...older.deleted };
  for (const [k, t] of Object.entries(newer.deleted || {})) deleted[k] = Math.max(deleted[k] || 0, t);
  const convs = {};
  for (const k of new Set([...Object.keys(older.convs || {}), ...Object.keys(newer.convs || {})])) {
    const a = older.convs?.[k], b = newer.convs?.[k];
    const c = !a ? b : !b ? a : (b.updated || 0) >= (a.updated || 0) ? b : a;
    if ((c.updated || 0) > (deleted[k] || 0)) convs[k] = c;
  }
  // Post-its: the latest change of each one wins (a removed post-it stays as { on: false }).
  const marks = { ...older.marks };
  for (const [k, m] of Object.entries(newer.marks || {})) if (!marks[k] || (m.t || 0) >= (marks[k].t || 0)) marks[k] = m;
  return { ...older, ...newer, convs, deleted, marks };
}

// Reads the conversations, folding in the copies OneDrive makes when both PCs wrote at the same time.
async function loadConvs(pdf) {
  const f = convFile(pdf);
  const base = path.basename(f, '.json');
  let names = [];
  try { names = await fs.readdir(sharedDir); } catch {}
  const copies = names.filter((n) => n !== base + '.json' && n.startsWith(base) && n.endsWith('.json'))
    .map((n) => path.join(sharedDir, n));
  let data = await readJson(f);
  for (const c of copies) data = mergeConvs(data, await readJson(c));
  if (copies.length && data) {
    await writeConvFile(f, data);
    for (const c of copies) await fs.rm(c, { force: true });
  }
  return data;
}
const lastWritten = new Map(); // file name -> text this PC wrote, to tell its own writes from the other PC's
function writeConvFile(f, data) {
  lastWritten.set(path.basename(f), JSON.stringify(data));
  return writeJson(f, data);
}
let convQueue = Promise.resolve(); // one merge-and-write at a time
function saveConvs(pdf, data) {
  convQueue = convQueue.catch(() => {}).then(async () => writeConvFile(convFile(pdf), mergeConvs(await loadConvs(pdf), data)));
  return convQueue;
}

// The other PC's changes arrive through OneDrive: tell the window to reload.
async function watchShared() {
  await fs.mkdir(sharedDir, { recursive: true });
  const timers = new Map();
  fsSync.watch(sharedDir, (_ev, name) => {
    if (!name || !/-conversations.*\.json$/.test(name)) return;
    clearTimeout(timers.get(name));
    timers.set(name, setTimeout(async () => {
      let text;
      try { text = await fs.readFile(path.join(sharedDir, name), 'utf8'); } catch { return; }
      if (text !== lastWritten.get(name)) win?.webContents.send('conv:changed');
    }, 500));
  });
  // Written demonstrations arrive from Arakis through OneDrive (project cours-complet): tell the window,
  // so an open course shows them without being reopened.
  const demosDir = path.join(sharedDir, 'demos');
  await fs.mkdir(demosDir, { recursive: true });
  fsSync.watch(demosDir, (_ev, name) => {
    if (!name || !name.endsWith('.json')) return;
    clearTimeout(timers.get('demos/' + name));
    timers.set('demos/' + name, setTimeout(() => win?.webContents.send('demos:changed', name), 1500));
  });
}

// Conversations saved on this PC before they were shared: move them to the shared folder.
async function moveLocalConvs() {
  const dir = path.join(app.getPath('userData'), 'pdfs');
  let names = [];
  try { names = await fs.readdir(dir); } catch { return; }
  for (const n of names.filter((x) => x.endsWith('-conversations.json'))) {
    const f = path.join(dir, n);
    const data = await readJson(f);
    if (data?.file) await saveConvs(data.file, data);
    await fs.rename(f, f + '.moved');
  }
}

ipcMain.handle('conv:load', async (_e, pdf) => (await loadConvs(pdf)) || { file: pdf, convs: {} });
ipcMain.handle('conv:save', (_e, pdf, data) => saveConvs(pdf, data));

// Written demonstrations (project cours-complet): data/demos/<PDF name>.json, keyed by the margin label
// of the course, e.g. { "Démonstration 8": { title, plan: [..], text, source } }. Missing file: none.
async function loadDemos(pdf) {
  if (!pdf) return {};
  const f = path.join(sharedDir, 'demos', path.basename(pdf, path.extname(pdf)) + '.json');
  try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return {}; }
}
ipcMain.handle('demos:load', (_e, pdf) => loadDemos(pdf));

ipcMain.handle('pdf:items', (_e, pdf) => cachedItems(pdf));
// No bookmarks: the printed table of contents, else the headings found by their font (programmes de colle…).
ipcMain.handle('pdf:toc', async (_e, pdf) => {
  try {
    return await printedOutline(pdf);
  } catch { return []; }
});
// Version 4: the items come from the frames of the PDF too (see pdfindex.js), with bottom, endPage, x0, x1, proof.
const ITEMS_VERSION = 4;
async function cachedItems(pdf) {
  const mtime = (await fs.stat(pdf)).mtimeMs;
  const f = dataFile(pdf, 'items');
  const cached = await readJson(f);
  if (cached?.mtime === mtime && cached.version === ITEMS_VERSION) return cached.items;
  const list = await pdfItems(pdf);
  await writeJson(f, { version: ITEMS_VERSION, mtime, items: list });
  return list;
}

// A PDF given on the command line (double-click in Explorer, "Open with").
function pdfFromArgs(argv, cwd) {
  const a = argv.slice(1).find((x) => /\.pdf$/i.test(x));
  return a ? path.resolve(cwd || process.cwd(), a) : null;
}

// macOS does not use the command line: it sends this event, possibly before the window exists.
let openAtStart = null;
app.on('open-file', (e, file) => {
  e.preventDefault();
  if (win && !win.webContents.isLoading()) win.webContents.send('show-page', { file });
  else openAtStart = file;
});

// macOS: the default menu would take Cmd+M, Cmd+0 and Cmd+plus/minus, which are shortcuts of the reader.
// The Edit menu is needed for copy and paste.
function macMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' },
    { role: 'editMenu' },
    { label: 'Fenêtre', submenu: [{ role: 'togglefullscreen' }, { role: 'close' }] },
  ]));
}

// One window only: opening another PDF from Explorer sends it to the running Liseuse.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv, cwd) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const pdf = pdfFromArgs(argv, cwd);
    if (pdf) win.webContents.send('show-page', { file: pdf });
  });
  app.whenReady().then(async () => {
    if (process.platform === 'darwin') macMenu();
    // Chromebook: its Linux has no keyring, so the system cannot encrypt the Cahier de Prépa login. It is then
    // only readable by this user (file mode 600), and the login window says so.
    if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text') {
      safeStorage.setUsePlainTextEncryption(true);
      plainLogin = true;
    }
    await moveLocalConvs().catch(() => {});
    watchShared().catch(() => {});
    createWindow();
    startBridge({ dir: app.getPath('userData'), tools: readerTools(readerHost) })
      .then((stop) => app.on('will-quit', stop)).catch((e) => console.error('[bridge]', e));
    if (SHARED) {
      const sync = () => syncDemos(DEMOS_DRIVE_FOLDER, path.join(sharedDir, 'demos')).catch(() => {});
      setTimeout(sync, 3000);
      setInterval(sync, 30 * 60 * 1000);
      if (process.env.LISEUSE_DEMOS_NOW) sync();
    }
    // macOS refuses to update an unsigned app, and the .deb needs the administrator: Windows only.
    if (app.isPackaged && process.platform === 'win32') {
      import('electron-updater').then((m) => (m.default || m).autoUpdater.checkForUpdatesAndNotify()).catch(() => {});
    }
  });
}
app.on('window-all-closed', () => app.quit());

// ---------- Cahier de Prépa: documents kept up to date in the background ----------
// The documents live in Bureau\Cahier de Prépa on each PC. The login is stored on this PC only,
// encrypted by the system (safeStorage), never in the OneDrive folder.
const cdpRoot = () => path.join(app.getPath('desktop'), 'Cahier de Prépa');
const credFile = () => path.join(app.getPath('userData'), 'cdp-login.bin');
async function readCredentials() {
  try { return JSON.parse(safeStorage.decryptString(await fs.readFile(credFile()))); } catch { return null; }
}
const cdpStatus = (s) => win?.webContents.send('cdp:status', s);
let plainLogin = false; // no keyring on this computer (Chromebook)
let cdpRunning = false;
let cdpAsked = false; // the login window opens by itself once per launch

// A new version replaced `old`: move its discussions to the items of the new version.
async function remapAfterReplace({ file, archived }) {
  if (!/\.pdf$/i.test(file)) return;
  const store = await loadConvs(file);
  if (!store || !Object.keys(store.convs || {}).length && !Object.values(store.marks || {}).some((m) => m.on)) return;
  const sha = crypto.createHash('sha1').update(await fs.readFile(file)).digest('hex');
  if (store.remappedFor === sha) return; // already done by the other PC
  const items = await cachedItems(file);
  const chapters = (await pdfOutline(file)).filter((o) => o.page).map((o) => ({ title: o.title, page: o.page }))
    .sort((a, b) => a.page - b.page);
  const date = new Date().toLocaleDateString('fr-FR');
  const where = archived ? ` L'ancienne version est gardée dans « ${path.relative(cdpRoot(), archived)} ».` : '';
  const note = `Nouvelle version du poly le ${date}. Les numéros de page cités plus haut renvoient à l'ancienne version.${where}`;
  const fresh = remapConvs(store, items, chapters, note);
  fresh.remappedFor = sha;
  await saveConvs(file, fresh);
}

// The site moved a document to another folder: its discussions follow it.
async function moveConvs({ from, to }) {
  const old = await loadConvs(from);
  if (old && Object.keys(old.convs || {}).length) await saveConvs(to, { ...old, file: to });
}

async function startCdpSync() {
  if (cdpRunning || process.env.LISEUSE_NO_CDP) return;
  const cred = await readCredentials();
  if (!cred) { cdpStatus({ state: 'login', ask: !cdpAsked, plain: plainLogin }); cdpAsked = true; return; }
  cdpRunning = true;
  cdpStatus({ state: 'running', text: 'Cahier de Prépa : connexion…' });
  const replaced = [];
  try {
    const r = await cdpSync(cdpRoot(), cred, {
      status: (t) => cdpStatus({ state: 'running', text: `Cahier de Prépa : ${t}` }),
      replaced: async (ev) => { replaced.push(ev.file); await remapAfterReplace(ev).catch(() => {}); },
      moved: (ev) => moveConvs(ev).catch(() => {}),
    });
    const parts = [];
    if (r.added.length) parts.push(`${r.added.length} nouveau${r.added.length > 1 ? 'x' : ''}`);
    if (r.updated.length) parts.push(`${r.updated.length} mis à jour`);
    if (r.moved.length) parts.push(`${r.moved.length} déplacé${r.moved.length > 1 ? 's' : ''}`);
    if (r.failed.length) parts.push(`${r.failed.length} en échec`);
    cdpStatus({
      state: 'done', root: cdpRoot(), changed: !!(r.added.length || r.updated.length || r.moved.length), replaced,
      text: parts.length ? `Cahier de Prépa : ${parts.join(', ')}` : 'Cahier de Prépa : à jour',
      detail: [...r.added.map((f) => '+ ' + path.relative(cdpRoot(), f)), ...r.updated.map((f) => '↻ ' + path.relative(cdpRoot(), f)),
        ...r.moved.map((f) => '→ ' + path.relative(cdpRoot(), f)), ...r.failed.map((f) => '✗ ' + f)].join('\n'),
    });
  } catch (e) {
    if (e instanceof LoginError) cdpStatus({ state: 'login', text: e.message, plain: plainLogin });
    else cdpStatus({ state: 'error', text: 'Cahier de Prépa : pas de mise à jour (hors ligne ?)', detail: String(e.message || e) });
  } finally {
    cdpRunning = false;
  }
}

ipcMain.handle('cdp:login', async (_e, login, password) => {
  if (!safeStorage.isEncryptionAvailable()) return "Le chiffrement du système n'est pas disponible.";
  await fs.mkdir(app.getPath('userData'), { recursive: true });
  await fs.writeFile(credFile(), safeStorage.encryptString(JSON.stringify({ login, password })), { mode: 0o600 });
  startCdpSync();
  return null;
});
ipcMain.handle('cdp:sync', () => startCdpSync());

// ---------- the Claude connector (bridge.js): the student's own Claude uses the reader's tools ----------
const readerHost = {
  get workspace() { return agentState.workspace; },
  get current() { return agentState.current; },
  loadConvs: (pdf) => loadConvs(pdf),
  loadDemos: (pdf) => loadDemos(pdf),
  showPage: (target) => win?.webContents.send('show-page', target),
  act: (action) => {
    if (!win) throw new Error('La liseuse est fermée.');
    win.webContents.send('reader:action', action);
  },
};
const connector = () => connectorCommand({
  exe: process.execPath,
  script: app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'mcp-stdio.cjs') : path.join(here, 'mcp-stdio.cjs'),
  userData: app.getPath('userData'),
  appDir: app.isPackaged ? null : path.join(here, '..'),
});
ipcMain.handle('claude:status', () => ({ ...desktopStatus(), codeCommand: claudeCodeCommand(connector()) }));
ipcMain.handle('claude:connect', async (_e, target) => {
  try {
    if (target === 'code') await connectClaudeCode(connector());
    else await connectDesktop(connector());
    return null;
  } catch (e) { return String(e.message || e); }
});
// A question for the student's own Claude: copied, then Claude Desktop is brought up (or its download page).
ipcMain.handle('claude:ask', async (_e, prompt) => {
  clipboard.writeText(prompt);
  // Linux does not say whether an app answers claude://. Without Claude Desktop, paste in claude.ai.
  if (process.platform === 'linux' && !desktopStatus().installed) { await shell.openExternal('https://claude.ai/new'); return 'desktop'; }
  try { await shell.openExternal('claude://'); return 'desktop'; }
  catch { await shell.openExternal('https://claude.ai/download'); return 'download'; }
});
