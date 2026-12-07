// Keeps a local copy of the Cahier de Prépa documents (maths and physics) up to date.
// Same folder tree as the site, same file names as colles-app/collector/fetch_all.py (the first
// download was made with it). An index (.cdp-index.json) remembers, for each document id on the site,
// its local path and its version signature; a document whose signature changed is downloaded again,
// and the old file goes to ".anciennes versions". Documents removed from the site are kept.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const SITE = 'https://cahier-de-prepa.fr/mpsi1-lmb/';
const SECTIONS = [['Maths', 'docs?maths'], ['Physique', 'docs?phys']];
const PAUSE = 300; // ms between requests: be gentle with the site
export const ARCHIVE = '.anciennes versions';
const TMP = '.cdp-tmp';
const INDEX = '.cdp-index.json';

export class LoginError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unescape = (s) => s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (_, e) => {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[e.toLowerCase()];
  if (named) return named;
  return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
});
const stripTags = (s) => unescape(s.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
// Same rule as fetch_all.py's clean(): Windows-forbidden characters become "_" (a backslash is kept).
export const clean = (s) => (s.replace(/[<>:"/|?*\x00-\x1f]/g, '_').replace(/^[ .]+|[ .]+$/g, '').slice(0, 100)) || '_';

class Client {
  constructor() { this.cookies = new Map(); }

  async request(p, { body, headers = {}, raw = false } = {}) {
    await sleep(PAUSE);
    const res = await fetch(SITE + p, {
      method: body ? 'POST' : 'GET',
      body,
      redirect: 'follow',
      headers: {
        'User-Agent': 'liseuse/0.1',
        Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
        ...headers,
      },
      signal: AbortSignal.timeout(raw ? 300_000 : 60_000),
    });
    for (const c of res.headers.getSetCookie?.() || []) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      if (i > 0) this.cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    if (!res.ok) throw new Error(`${p} : HTTP ${res.status}`);
    return raw ? res : res.text();
  }

  async login(login, password) {
    await this.request('');
    const body = new URLSearchParams({ login, motdepasse: password, connexion: '1' }).toString();
    const answer = await this.request('ajax.php', { body, headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    let etat = null;
    try { etat = JSON.parse(answer).etat; } catch {}
    if (etat !== 'ok' || !(await this.request('')).includes('icon-deconnexion')) {
      throw new LoginError('Identifiant ou mot de passe refusé par Cahier de Prépa.');
    }
  }

  // Every document under a section page: { id, trail, title, href, sig }. A document listed in several
  // folders keeps the deepest one (as fetch_all.py does). sig changes when the site shows a new version.
  async walk(label, start) {
    const files = new Map(), seen = new Set();
    const visit = async (page, trail, depth) => {
      if (seen.has(page) || depth > 8) return;
      seen.add(page);
      const html = await this.request(page);
      // Only the main content: not the side menu, not the "recent documents" list.
      const body = html.split('id="parentsdoc"').slice(1).join('id="parentsdoc"').split('Documents récents')[0] || '';
      const folders = [];
      // A document line: <p class="doc">…<span class="docdonnees">(type, date, size)</span>…<a href="download?id=…">title</a>…</p>
      for (const block of body.split(/<p\b/i).slice(1)) {
        const links = [...block.matchAll(/<a[^>]+href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
          .map((m) => [unescape(m[1]), stripTags(m[2])]);
        for (const [href, text] of links) {
          if (/^(docs)?\?rep=\d+/.test(href)) folders.push([href.startsWith('?') ? 'docs' + href : href, text]);
          else if (href.startsWith('download?') && !href.includes('&voir')) {
            const q = new URLSearchParams(href.split('?')[1]);
            const id = q.get('id');
            if (!id) continue;
            const data = stripTags(block.match(/class="docdonnees"[^>]*>([\s\S]*?)<\/span>/i)?.[1] || '');
            const prev = files.get(id);
            if (!prev || trail.length > prev.trail.length) files.set(id, { id, trail, title: text, href, sig: `${href}|${data}` });
          }
        }
      }
      for (const [href, text] of folders) await visit(href, [...trail, text], depth + 1);
    };
    await visit(start, [label], 0);
    return [...files.values()];
  }

  // Downloads to `tmp`; returns the extension from the server's file name ("" if unknown).
  async download(href, tmp) {
    const res = await this.request(href, { raw: true });
    let ext = '';
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i);
    if (m) {
      const name = decodeURIComponent(m[1]);
      if (name.includes('.')) ext = '.' + name.split('.').pop().toLowerCase();
    } else if ((res.headers.get('content-type') || '').includes('pdf')) ext = '.pdf';
    await fs.mkdir(path.dirname(tmp), { recursive: true });
    await fs.writeFile(tmp, Buffer.from(await res.arrayBuffer()));
    return ext;
  }
}

const exists = (p) => fs.access(p).then(() => true, () => false);
const sha1 = async (f) => crypto.createHash('sha1').update(await fs.readFile(f)).digest('hex');
const day = (d) => d.toISOString().slice(0, 10);

// A file already on disk for this document (downloaded before the index existed): "title (id).ext"
// if there were two documents with that title, else "title.ext".
async function findExisting(root, doc, claimed) {
  const dir = path.join(root, ...doc.trail.map(clean));
  let names;
  try { names = await fs.readdir(dir); } catch { return null; }
  const stem = clean(doc.title);
  for (const s of [`${stem} (${doc.id})`, stem]) {
    const hit = names.find((n) => (n === s || n.startsWith(s + '.')) && !claimed.has(path.join(dir, n).toLowerCase()));
    if (hit) return path.join(dir, hit);
  }
  return null;
}

// Runs one update. `on` receives progress: on.status(text), on.replaced({ file, old, archived }),
// on.moved({ from, to }). Returns { added, updated, moved, failed }.
export async function sync(root, { login, password }, on = {}) {
  const status = on.status || (() => {});
  const client = new Client();
  status('connexion…');
  await client.login(login, password);
  const indexFile = path.join(root, INDEX);
  let index = { files: {} };
  try { index = JSON.parse(await fs.readFile(indexFile, 'utf8')); } catch {}
  const saveIndex = () => fs.writeFile(indexFile, JSON.stringify(index, null, 1));
  const result = { added: [], updated: [], moved: [], failed: [] };

  const docs = [];
  for (const [label, page] of SECTIONS) {
    status(`lecture de ${label}…`);
    docs.push(...await client.walk(label, page));
  }
  const claimed = new Set(Object.values(index.files).map((f) => path.join(root, f.rel).toLowerCase()));

  let n = 0;
  for (const doc of docs) {
    n++;
    const known = index.files[doc.id];
    const wantDir = path.join(...doc.trail.map(clean));
    try {
      if (!known) {
        // Already downloaded before the index existed? Adopt it as the current version.
        const existing = await findExisting(root, doc, claimed);
        if (existing) {
          claimed.add(existing.toLowerCase());
          index.files[doc.id] = { rel: path.relative(root, existing), sig: doc.sig, title: doc.title };
          continue;
        }
        status(`nouveau document (${n}/${docs.length})…`);
        const tmp = path.join(root, TMP, doc.id);
        const ext = await client.download(doc.href, tmp);
        let dest = path.join(root, wantDir, clean(doc.title) + ext);
        if (claimed.has(dest.toLowerCase()) || await exists(dest)) dest = path.join(root, wantDir, `${clean(doc.title)} (${doc.id})${ext}`);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.rename(tmp, dest);
        claimed.add(dest.toLowerCase());
        index.files[doc.id] = { rel: path.relative(root, dest), sig: doc.sig, title: doc.title };
        result.added.push(dest);
        await saveIndex();
        continue;
      }

      let cur = path.join(root, known.rel);
      // Moved to another folder on the site: move the local file too.
      if (path.dirname(known.rel).toLowerCase() !== wantDir.toLowerCase() && await exists(cur)) {
        const to = path.join(root, wantDir, path.basename(known.rel));
        if (!await exists(to)) {
          await fs.mkdir(path.dirname(to), { recursive: true });
          await fs.rename(cur, to);
          known.rel = path.relative(root, to);
          await on.moved?.({ from: cur, to });
          result.moved.push(to);
          cur = to;
          await saveIndex();
        }
      }

      if (known.sig === doc.sig && await exists(cur)) continue;
      status(`mise à jour (${n}/${docs.length})…`);
      const tmp = path.join(root, TMP, doc.id);
      const ext = await client.download(doc.href, tmp);
      if (await exists(cur) && await sha1(cur) === await sha1(tmp)) {
        await fs.rm(tmp, { force: true }); // same bytes: only the listing changed
      } else {
        let archived = null;
        if (await exists(cur)) {
          const stat = await fs.stat(cur);
          const p = path.parse(known.rel);
          archived = path.join(root, ARCHIVE, p.dir, `${p.name} (version du ${day(stat.mtime)})${p.ext}`);
          for (let k = 2; await exists(archived); k++) archived = path.join(root, ARCHIVE, p.dir, `${p.name} (version du ${day(stat.mtime)}, ${k})${p.ext}`);
          await fs.mkdir(path.dirname(archived), { recursive: true });
          await fs.rename(cur, archived);
        }
        const dest = ext && path.extname(cur).toLowerCase() !== ext ? cur.slice(0, -path.extname(cur).length || undefined) + ext : cur;
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.rename(tmp, dest);
        known.rel = path.relative(root, dest);
        result.updated.push(dest);
        await on.replaced?.({ file: dest, old: cur, archived });
      }
      known.sig = doc.sig;
      known.title = doc.title;
      await saveIndex();
    } catch (e) {
      result.failed.push(`${doc.trail.join('/')}/${doc.title} : ${e.message || e}`);
    }
  }
  await saveIndex();
  await fs.rm(path.join(root, TMP), { recursive: true, force: true });
  return result;
}
