// The Claude connector of the Liseuse: an MCP server over stdio, with no dependency.
// Claude Desktop or Claude Code (the student's own, signed in with their own account) starts it as
//   <Liseuse.exe> mcp-stdio.cjs --userdata <dir> [--app <dir>]    with ELECTRON_RUN_AS_NODE=1
// It forwards the reader's tools to the running Liseuse (bridge.js), and starts the Liseuse when it is closed.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const userData = arg('--userdata');
const appDir = arg('--app'); // development: the Liseuse runs as `electron <appDir>`
const VERSION = '1.0.0';

const INSTRUCTIONS = `Outils de la Liseuse : le lecteur de cours de l'étudiant (cours de maths de MPSI du professeur, avec les démonstrations et corrections faites en classe).
- Quand l'étudiant parle de ce qu'il lit (« ce théorème », « cette démo », « la page »), appelle d'abord get_context.
- Appuie-toi sur le cours (read_pages, list_items, search_text, read_demo) et cite les pages sous la forme [p. 12].
- Tu peux agir dans la liseuse comme l'étudiant : afficher une page (show_page), ouvrir une démonstration (open_demo), poser un post-it (postit), régler l'affichage (set_view).
- Réponds en français, avec rigueur, au niveau d'un étudiant de MPSI.`;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

function post(info, route, body) {
  return new Promise((ok, ko) => {
    const data = JSON.stringify(body || {});
    const req = http.request({
      host: '127.0.0.1', port: info.port, path: route, method: 'POST', timeout: 120000,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${info.token}`, 'content-length': Buffer.byteLength(data) },
    }, (res) => {
      let out = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { out += c; });
      res.on('end', () => { try { if (res.statusCode !== 200) throw new Error(`HTTP ${res.statusCode}`); ok(JSON.parse(out)); } catch (e) { ko(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('délai dépassé')));
    req.on('error', ko);
    req.end(data);
  });
}

async function reach() {
  const info = readJson(path.join(userData, 'mcp.json'));
  if (!info) throw new Error('fermée');
  await post(info, '/ping');
  return info;
}

let launching = null;
async function liseuse() {
  try { return await reach(); } catch {}
  launching ??= (async () => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn(process.execPath, appDir ? [appDir] : [], { detached: true, stdio: 'ignore', env, windowsHide: false }).unref();
    for (let i = 0; i < 60; i++) {
      await new Promise((r) => setTimeout(r, 500));
      try { return await reach(); } catch {}
    }
    throw new Error("La liseuse ne répond pas : ouvre-la, puis redemande.");
  })().finally(() => { launching = null; });
  return launching;
}

async function tools() {
  try { return (await post(await reach(), '/list')).tools; } catch {}
  return readJson(path.join(userData, 'mcp-tools.json')) || [];
}

async function handle(msg) {
  const { id, method, params } = msg;
  switch (method) {
    case 'initialize':
      return { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'liseuse', version: VERSION }, instructions: INSTRUCTIONS };
    case 'ping': return {};
    case 'tools/list': return { tools: await tools() };
    case 'tools/call':
      try {
        return await post(await liseuse(), '/call', { name: params?.name, arguments: params?.arguments || {} });
      } catch (e) {
        return { content: [{ type: 'text', text: `Liseuse injoignable : ${e.message}` }], isError: true };
      }
    default:
      if (id === undefined) return undefined; // notification
      throw Object.assign(new Error(`Méthode inconnue : ${method}`), { code: -32601 });
  }
}

const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } }); continue; }
    if (!msg.method) continue; // a response: this server sends no requests
    handle(msg).then(
      (result) => { if (msg.id !== undefined && result !== undefined) send({ jsonrpc: '2.0', id: msg.id, result }); },
      (e) => { if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: e.code || -32603, message: e.message } }); },
    );
  }
});
process.stdin.on('end', () => process.exit(0));
if (!userData) { process.stderr.write('mcp-stdio: --userdata manquant\n'); process.exit(1); }
