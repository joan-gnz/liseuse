// The Claude connector, reader side. A student adds the Liseuse to their own Claude (Claude Desktop or
// Claude Code, signed in with their own account): Claude starts mcp-stdio.cjs, which calls the reader's tools
// here, over HTTP on 127.0.0.1. The port and a random token are written in userData/mcp.json at each launch;
// the tool list in userData/mcp-tools.json, so Claude knows the tools even while the Liseuse is closed.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { z } from 'zod';

export async function startBridge({ dir, tools }) {
  const token = crypto.randomBytes(24).toString('hex');
  const byName = new Map(tools.map((t) => [t.name, t]));
  const list = tools.map((t) => {
    const { $schema, ...inputSchema } = z.toJSONSchema(z.object(t.shape), { io: 'input' });
    return { name: t.name, description: t.description, inputSchema };
  });
  const server = http.createServer((req, res) => {
    const reply = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${token}`) return reply(403, { error: 'refusé' });
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', async () => {
      let msg = {};
      try { msg = body ? JSON.parse(body) : {}; } catch { return reply(400, { error: 'JSON invalide' }); }
      if (req.url === '/ping') return reply(200, { ok: true });
      if (req.url === '/list') return reply(200, { tools: list });
      if (req.url === '/call') {
        const t = byName.get(msg.name);
        if (!t) return reply(200, { content: [{ type: 'text', text: `Outil inconnu : ${msg.name}` }], isError: true });
        return reply(200, await t.run(msg.arguments || {}));
      }
      reply(404, { error: 'inconnu' });
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'mcp-tools.json'), JSON.stringify(list));
  const info = path.join(dir, 'mcp.json');
  await fs.writeFile(info, JSON.stringify({ port: server.address().port, token, pid: process.pid }));
  return () => { try { fsSync.rmSync(info, { force: true }); } catch {} server.close(); };
}

// ---------- adding the connector to the student's Claude ----------
// How Claude starts the connector: the Liseuse's own executable, run as plain Node (no window).
export function connectorCommand({ exe, script, userData, appDir }) {
  return {
    command: exe,
    args: [script, '--userdata', userData, ...(appDir ? ['--app', appDir] : [])],
    env: { ELECTRON_RUN_AS_NODE: '1' },
  };
}

// Claude Desktop keeps its configuration in %APPDATA%\Claude, or inside its package when installed from the
// Microsoft Store. Every one found is updated; none found: the usual one is created.
// macOS: ~/Library/Application Support/Claude; Linux: ~/.config/Claude.
function desktopConfigs() {
  if (process.platform !== 'win32') {
    const base = process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support')
      : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
    return [path.join(base, 'Claude', 'claude_desktop_config.json')];
  }
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const found = [path.join(roaming, 'Claude')];
  try {
    for (const p of fsSync.readdirSync(path.join(local, 'Packages'))) {
      if (/^Claude_/i.test(p)) found.push(path.join(local, 'Packages', p, 'LocalCache', 'Roaming', 'Claude'));
    }
  } catch {}
  const existing = found.filter((d) => fsSync.existsSync(d));
  return (existing.length ? existing : [found[0]]).map((d) => path.join(d, 'claude_desktop_config.json'));
}

export function desktopStatus() {
  const files = desktopConfigs();
  const installed = files.some((f) => fsSync.existsSync(path.dirname(f)));
  const connected = files.some((f) => { try { return !!JSON.parse(fsSync.readFileSync(f, 'utf8')).mcpServers?.liseuse; } catch { return false; } });
  return { installed, connected };
}

export async function connectDesktop(entry) {
  for (const f of desktopConfigs()) {
    let cfg = {};
    try { cfg = JSON.parse(await fs.readFile(f, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error(`Configuration de Claude illisible : ${f}`); }
    cfg.mcpServers = { ...cfg.mcpServers, liseuse: entry };
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, JSON.stringify(cfg, null, 2));
  }
}

// Claude Code: the command the student would type; run directly when `claude` is installed.
const quote = (s) => (/[\s"]/.test(s) ? `"${s.replaceAll('"', '\\"')}"` : s);
export function claudeCodeCommand(entry) {
  return ['claude', 'mcp', 'add', '--scope', 'user', 'liseuse', '--env', 'ELECTRON_RUN_AS_NODE=1', '--', entry.command, ...entry.args].map(quote).join(' ');
}
// An app opened from the macOS or ChromeOS launcher does not get the PATH of the terminal: add the usual places.
const cliEnv = () => (process.platform === 'win32' ? process.env : {
  ...process.env,
  PATH: [process.env.PATH, path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(':'),
});
export function connectClaudeCode(entry) {
  const opts = { shell: process.platform === 'win32', windowsHide: true, env: cliEnv() };
  const args = ['mcp', 'add', '--scope', 'user', 'liseuse', '--env', 'ELECTRON_RUN_AS_NODE=1', '--', entry.command, ...entry.args];
  return new Promise((ok, ko) => {
    execFile('claude', ['mcp', 'remove', '--scope', 'user', 'liseuse'], opts, () => {
      execFile('claude', args.map((a) => (process.platform === 'win32' ? quote(a) : a)), opts,
        (err, _out, stderr) => (err ? ko(new Error(stderr?.trim() || "Claude Code n'est pas installé.")) : ok()));
    });
  });
}
