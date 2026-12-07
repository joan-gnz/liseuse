// Shared edition: the written demonstrations come from a public Google Drive folder ("anyone with the link"),
// where the cours-complet agent copies data/demos/<course>.json every evening. No Google account needed:
// the folder is read through its public embedded view, the files through their public download link.
import fs from 'node:fs/promises';
import path from 'node:path';

const ENTRY = /href="https:\/\/drive\.google\.com\/(drive\/folders|file\/d)\/([^"/?]+)[^"]*".*?flip-entry-title">([^<]*)/gs;
const unescape = (s) => s.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}

// Downloads every .json of the folder into `dir`; writes a file only when it changed (the folder watcher
// then tells the window). Returns the names written.
export async function syncDemos(folderId, dir) {
  const html = await (await get(`https://drive.google.com/embeddedfolderview?id=${folderId}`)).text();
  const files = [...html.matchAll(ENTRY)]
    .map((m) => ({ dir: m[1] === 'drive/folders', id: m[2], name: unescape(m[3]).trim() }))
    .filter((f) => !f.dir && f.name.toLowerCase().endsWith('.json'));
  await fs.mkdir(dir, { recursive: true });
  const written = [];
  for (const f of files) {
    const text = await (await get(`https://drive.usercontent.google.com/download?id=${f.id}&export=download&confirm=t`)).text();
    try { JSON.parse(text); } catch { continue; } // not the file (quota page…): keep the old copy
    const dest = path.join(dir, path.basename(f.name));
    let old = null;
    try { old = await fs.readFile(dest, 'utf8'); } catch {}
    if (old === text) continue;
    await fs.writeFile(dest + '.tmp', text);
    await fs.rename(dest + '.tmp', dest);
    written.push(f.name);
  }
  return written;
}
