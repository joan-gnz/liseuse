// Run inside the installed app by the GitHub workflow (LISEUSE_SCRIPT): opens a PDF and checks that the window,
// the PDF, the reading of the text and the Claude connector work. Any failure stops the build.
import { app, BrowserWindow, safeStorage } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';

const check = (ok, what) => { console.log(ok ? 'OK ' : 'ECHEC', what); if (!ok) throw new Error(what); };

async function run({ win, js, capture, sleep }) {
  const wait = async (code, what) => {
    for (let i = 0; i < 60; i++) { if (await js(code).catch(() => false)) return check(true, what); await sleep(500); }
    await capture('echec'); check(false, what);
  };
  const pdf = path.join(app.getPath('temp'), 'essai.pdf');
  const maker = new BrowserWindow({ show: false });
  await maker.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<h1>Chapitre 1</h1><p><b>Définition 1.</b> Un groupe est un ensemble.</p>'));
  await fs.writeFile(pdf, await maker.webContents.printToPDF({}));
  maker.destroy();

  await wait("!!window.api && !!document.querySelector('#news[open]')", 'window loaded');
  await js("document.getElementById('news-ok').click()");
  // As the system does when a PDF is opened with the app.
  if (process.platform === 'darwin') app.emit('open-file', { preventDefault() {} }, pdf);
  else app.emit('second-instance', {}, [process.execPath, pdf], '/');
  await wait("document.querySelector('.textLayer')?.textContent.includes('groupe')", 'PDF shown');
  const items = await js(`api.items(${JSON.stringify(pdf)})`);
  check(Array.isArray(items), `course items read (${items.length})`);
  console.log('login encryption:', safeStorage.isEncryptionAvailable(), process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : '');
  await sleep(1000);
  await capture('liseuse');

  // The connector, started as Claude starts it.
  const script = path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'mcp-stdio.cjs');
  const p = spawn(process.execPath, [script, '--userdata', app.getPath('userData')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
  let out = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => console.log('[mcp]', String(d)));
  p.stdin.write('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_context","arguments":{}}}\n');
  for (let i = 0; i < 40 && !out.includes('\n'); i++) await sleep(250);
  p.kill();
  check(out.includes('essai') && !out.includes('"isError":true'), 'Claude connector');
}
export default async function smoke(tools) {
  try { await run(tools); console.log('SMOKE PASSED'); } catch (e) { console.error('SMOKE FAILED', e); }
}
