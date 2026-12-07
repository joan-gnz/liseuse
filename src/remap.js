// After a PDF is replaced by a new version, its discussions are moved to the matching items of the new
// version. A discussion is tied to an item by a key made of its page and height ("133:580"), which
// changes as soon as the teacher adds a page; so each discussion is matched again by what its anchor
// remembers: kind, label ("Exercice 5"), title, first words (snippet) and chapter.
// A discussion whose item cannot be found is kept, marked lost, under the key "lost:<old key>".

const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, ' ').trim();
// "12. Systèmes linéaires", "Chapitre 12 : Systèmes linéaires", "XII - Systèmes…" -> "systemes lineaires"
const chapterName = (s) => norm(s).replace(/^(chapitre )?(\d+|[ivxlc]+) /, '');
const words = (s) => new Set(norm(s).split(' ').filter((w) => w.length > 2));
function overlap(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const w of A) if (B.has(w)) n++;
  return n / Math.max(A.size, B.size);
}

function score(anchor, it) {
  if (it.kind !== anchor.kind) return 0;
  let s = 0;
  if (anchor.title && norm(anchor.title) === norm(it.title)) s += 4;
  else if (anchor.title && it.title) s += 2 * overlap(anchor.title, it.title);
  if (norm(anchor.label) === norm(it.label)) s += 2;
  s += 3 * overlap(anchor.snippet, it.snippet);
  return s;
}

// chapters: top-level outline entries of the new version, [{ title, page }].
function chapterOf(chapters, page) {
  let ch = null;
  for (const c of chapters) if (c.page <= page) ch = c;
  return ch;
}

// store: the PDF's conversations ({ convs, deleted }). items, chapters: of the new version.
// note: text added at the end of every discussion that has messages. Returns the new store.
export function remapConvs(store, items, chapters, note) {
  const now = Date.now();
  const convs = Object.entries(store.convs || {}).filter(([, c]) => c?.anchor);
  const out = {};
  const deleted = { ...store.deleted };
  const put = (key, conv, anchor) => {
    const prev = out[key];
    const c = prev ? { ...prev, messages: [...prev.messages, ...conv.messages] } : { ...conv, anchor };
    c.updated = now;
    out[key] = c;
  };

  // Items: best pairs first, each new item used once.
  const pairs = [];
  for (const [key, c] of convs) {
    const a = c.anchor;
    if (a.kind === 'chapitre' || key === 'general' || key.startsWith('lost:')) continue;
    items.forEach((it, i) => { const s = score(a, it); if (s >= 2) pairs.push({ key, i, s }); });
  }
  pairs.sort((x, y) => y.s - x.s);
  const done = new Set(), used = new Set();
  for (const { key, i } of pairs) {
    if (done.has(key) || used.has(i)) continue;
    done.add(key); used.add(i);
    const it = items[i];
    const c = store.convs[key];
    const ch = chapterOf(chapters, it.page);
    put(it.id, c, { ...c.anchor, key: it.id, label: it.label, title: it.title, snippet: it.snippet,
      page: it.page, y: it.y, chapter: ch?.title ?? c.anchor.chapter, lost: undefined });
  }

  for (const [key, c] of convs) {
    if (done.has(key)) continue;
    const a = c.anchor;
    if (key === 'general') { put(key, c, a); continue; }
    if (a.kind === 'chapitre' && !key.startsWith('lost:')) {
      const name = chapterName(a.label);
      const ch = chapters.find((x) => chapterName(x.title) === name)
        || chapters.find((x) => name && (chapterName(x.title).includes(name) || name.includes(chapterName(x.title))));
      if (ch) { put(`ch:${ch.page}`, c, { ...a, key: `ch:${ch.page}`, page: ch.page, label: ch.title, chapter: ch.title }); continue; }
    }
    const lostKey = key.startsWith('lost:') ? key : `lost:${key}`;
    put(lostKey, c, { ...a, key: lostKey, lost: true });
  }

  // Old keys that are not used any more: dated deletions, so the other PC's copy does not bring them back.
  for (const [key] of convs) if (!out[key]) deleted[key] = now;
  for (const key of Object.keys(out)) if (deleted[key] && deleted[key] >= out[key].updated) delete deleted[key];
  if (note) for (const c of Object.values(out)) if (c.messages.length) c.messages.push({ role: 'note', text: note });
  return { ...store, convs: out, deleted, marks: remapMarks(store.marks, items, chapters, now) };
}

// Post-its follow their item the same way. One that cannot be found is kept, marked lost.
function remapMarks(marks, items, chapters, now) {
  const out = {}, moved = [];
  for (const [key, m] of Object.entries(marks || {})) {
    if (!m.on) { out[key] = m; continue; }
    let best = null, bestScore = 2;
    if (!key.startsWith('lost:')) for (const it of items) { const s = score(m.anchor, it); if (s >= bestScore) { best = it; bestScore = s; } }
    out[key] = { ...m, on: false, t: now };
    if (best) {
      moved.push([best.id, { anchor: { ...m.anchor, key: best.id, label: best.label, title: best.title, snippet: best.snippet,
        page: best.page, y: best.y, chapter: chapterOf(chapters, best.page)?.title ?? m.anchor.chapter, lost: undefined }, on: true, t: now, color: m.color, text: m.text }]);
    } else {
      const lostKey = key.startsWith('lost:') ? key : `lost:${key}`;
      moved.push([lostKey, { ...m, anchor: { ...m.anchor, key: lostKey, lost: true }, on: true, t: now }]);
    }
  }
  for (const [k, m] of moved) out[k] = m;
  return out;
}
