// Where a written demonstration (or exercise correction) opens: just under the end of its statement.
// Pure geometry on one page at a time, with no DOM and no pdf.js import, so the tests can run it on any PDF.
// Units: PDF points, y measured down from the top of the page.
//
// The course draws each statement in a box (a filled frame, often with a title tab). So the statement's end
// is the bottom of the box that holds its title, followed onto the next page when the box is cut by the page
// break. Unboxed statements (a short exercise, a PDF without frames) end at the first blank, box or heading
// after their text.
//
// A "Démonstration N" margin label is not printed beside the end of its statement: it hangs from the
// statement's title, about 50 pt lower, slanted, and often sits beside the next box when the statement is
// short. Its owner is therefore the last box or item that starts at least LABEL_DROP above the label's top.

export const LABEL_DROP = 20;      // pt: the owner starts at least this much above the label's top edge
const JOIN = 0.5;                  // pt: frames that overlap by more than this are one box (tab + body, shadow,
                                   // border); a shadow may touch the next box, so touching is not enough
const STARTERS = /^(Démonstrations?|Preuve|Attention|Remarques?|Exemples?|Conseils?|Notations?|Rappels?|Méthode|Définition|Proposition|Théorème|Lemme|Corollaire|Exercice|Problème|Propriété|Principe)\b/;

// ---------- frames drawn on the page ----------
// Filled shapes [x0, y0, x1, y1] from a pdf.js operator list, in page points, and the y of the wide horizontal
// rules (header and footer lines). `toPage(x, y)` maps PDF user space to the unscaled viewport (y down).
// Clipped gradient fills (shadingFill) count as filled shapes: the course's boxes are gradients.
export function shapesFromOps({ fnArray, argsArray }, OPS, toPage) {
  const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
  const inter = (a, b) => (!b ? a : [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
  const FILLS = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  let st = { ctm: [1, 0, 0, 1, 0, 0], clip: null };
  const stack = [], out = [], rules = [];
  let clipNext = false;
  const box = (mm, m) => {
    const pts = [[mm[0], mm[1]], [mm[2], mm[1]], [mm[0], mm[3]], [mm[2], mm[3]]]
      .map(([x, y]) => toPage(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]));
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  };
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], a = argsArray[i];
    if (fn === OPS.save) stack.push({ ...st });
    else if (fn === OPS.restore) st = stack.pop() || st;
    else if (fn === OPS.transform) st.ctm = mul(st.ctm, a);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push({ ...st }); if (a?.[0]) st.ctm = mul(st.ctm, Array.from(a[0])); }
    else if (fn === OPS.paintFormXObjectEnd) st = stack.pop() || st;
    else if (fn === OPS.clip || fn === OPS.eoClip) clipNext = true;
    else if (fn === OPS.constructPath) {
      const mm = a?.[2];
      if (!mm || !Number.isFinite(mm[0])) continue;
      const b = box(mm, st.ctm);
      if (clipNext) { st.clip = inter(b, st.clip); clipNext = false; }
      if (FILLS.has(a[0])) out.push(inter(b, st.clip));
      else if (a[0] === OPS.stroke || a[0] === OPS.closeStroke) rules.push(b);
    } else if (fn === OPS.shadingFill && st.clip) out.push(st.clip);
  }
  const wide = (b) => b[3] - b[1] < 2 && b[2] - b[0] > 250;
  return { shapes: out.filter((b) => b[2] > b[0] && b[3] > b[1] && !wide(b)), rules: [...out, ...rules].filter(wide).map((b) => (b[1] + b[3]) / 2) };
}

// Boxes of the text column: wide frames, merged with what touches them (title tab, border, shadow).
// { x0, y0, x1, y1, left, right, openTop, openBottom }: left and right are its sides without the shadow; a box cut by a page break is drawn without its border on the cut
// side, so its inner fill reaches the frame's edge there (true); a whole edge with a border gives false, and
// null means the frame has no inner fill to tell.
export function boxesOf(shapes, pw, ph) {
  const inColumn = (b) => b[0] > pw * 0.08 && b[2] < pw * 0.95 && b[3] - b[1] < ph * 0.9;
  const seeds = shapes.filter((b) => inColumn(b) && b[2] - b[0] > pw * 0.3 && b[3] - b[1] > 6);
  const extras = shapes.filter((b) => inColumn(b) && b[2] - b[0] > 25 && b[3] - b[1] > 6);
  const touch = (a, b) => b[1] < a[3] - JOIN && b[3] > a[1] + JOIN && Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 20;
  const boxes = seeds.map((b) => ({ r: [...b], parts: [b] }));
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        if (!touch(boxes[i].r, boxes[j].r)) continue;
        const a = boxes[i].r, { r: b, parts } = boxes.splice(j--, 1)[0];
        boxes[i].r = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
        boxes[i].parts.push(...parts);
        changed = true;
      }
    }
  }
  // A title tab straddles the top edge of its own box, and may touch the box above: it goes with the box it overlaps.
  for (const e of extras) {
    const over = (q) => (Math.min(q.r[2], e[2]) - Math.max(q.r[0], e[0]) > 20 ? Math.min(q.r[3], e[3]) - Math.max(q.r[1], e[1]) : 0);
    const b = boxes.filter((q) => over(q) > 1).sort((p, q) => over(q) - over(p))[0];
    if (b) { b.r[1] = Math.min(b.r[1], e[1]); b.r[3] = Math.max(b.r[3], e[3]); }
  }
  // Frame and inner fill: the inner one is inset by the border's width on both sides (a soft shadow's layers
  // are inset by less than a point: they do not count).
  const inset = (o, i, k) => i[k] - o[k] > 1.2 && i[k] - o[k] < 6;
  const edge = (parts, k) => {
    let seen = false;
    for (const o of parts) for (const i of parts) {
      if (!(inset(o, i, 0) && inset(i, o, 2) && i[1] >= o[1] - 0.5 && i[3] <= o[3] + 0.5)) continue;
      if (Math.abs(i[k] - o[k]) < 0.6) return true;
      seen = true;
    }
    return seen ? false : null;
  };
  // Its sides without the shadow or the title tab: those of the frame that holds an inner fill (the
  // leftmost one: the layers of a shadow are offset to the right).
  const side = (parts, r) => {
    const frames = parts.filter((o) => parts.some((i) => inset(o, i, 0) && inset(i, o, 2))).sort((a, b) => a[0] - b[0] || (b[2] - b[0]) - (a[2] - a[0]));
    return frames.length ? [frames[0][0], frames[0][2]] : [r[0], r[2]];
  };
  return boxes.map(({ r, parts }) => {
    const [left, right] = side(parts, r);
    return { x0: r[0], y0: r[1], x1: r[2], y1: r[3], left, right, openTop: edge(parts, 1), openBottom: edge(parts, 3) };
  })
    .sort((p, q) => p.y0 - q.y0);
}

// ---------- text ----------
// Horizontal text lines of the text column, top to bottom: { top, bottom, x, right, text }.
export function linesOf(textItems, pw, ph) {
  const lines = [];
  for (const it of textItems) {
    const [a, b, , d, x, y] = it.transform;
    if (Math.abs(b) > 0.01 || !it.str?.trim() || x < pw * 0.08 || x > pw * 0.85) continue;
    const h = Math.abs(d) || Math.abs(a), top = ph - y - h * 0.8, bottom = ph - y + h * 0.25;
    const l = lines.find((q) => Math.abs(q.base - (ph - y)) < 3);
    const right = x + (it.width || 0);
    if (l) { l.top = Math.min(l.top, top); l.bottom = Math.max(l.bottom, bottom); l.right = Math.max(l.right, right); if (x < l.x) { l.x = x; l.text = it.str + l.text; } else l.text += it.str; }
    else lines.push({ base: ph - y, top, bottom, x, right, text: it.str });
  }
  return lines.sort((p, q) => p.base - q.base);
}

// The running header and footer: the rules under the header and above the footer if there are any (wide
// horizontal lines near the top and bottom edges), else fixed bands. Returns the text area { top, bottom }.
export function textArea(rules, ph) {
  const head = rules.filter((y) => y < ph * 0.12).sort((a, b) => b - a)[0];
  const foot = rules.filter((y) => y > ph * 0.88).sort((a, b) => a - b)[0];
  return { top: head ?? ph * 0.075, bottom: foot ?? ph * 0.955 };
}

// "Démonstration N" margin labels: { label, top, corners, x0, y0, x1, y1 } in page points. `top` is the top of
// the label's text. The printed label is a slanted tag a little larger than its text: corners follow it
// (border included), x0…y1 bound it.
export const DEMO_LABEL = /^Démonstration\s+\d+$/;
export function demoLabelsOf(textItems, ph) {
  return textItems.filter((it) => DEMO_LABEL.test(it.str.trim())).map((it) => {
    const [a, b, c, d, e, f] = it.transform;
    const n = Math.hypot(a, b) || 1, ux = a / n, uy = b / n, fh = Math.hypot(c, d), w = it.width;
    const at = (s, u) => [e + ux * s - uy * u, ph - (f + uy * s + ux * u)];
    const corners = [at(-fh, -1.2 * fh), at(w + fh, -1.2 * fh), at(w + fh, 1.85 * fh), at(-fh, 1.85 * fh)];
    const xs = corners.map((p) => p[0]), ys = corners.map((p) => p[1]);
    const top = Math.min(...[at(0, -0.3 * fh), at(w, -0.3 * fh), at(w, fh), at(0, fh)].map((p) => p[1]));
    return { label: it.str.trim().replace(/\s+/g, ' '), top, corners, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  });
}

// Exercise titles ("Exercice 2. Exemple…", "Exercice 13∗. …"): the title's first text piece and the pieces
// that follow it on the same line. Returns [{ label, x0, x1, top, base }] in page points.
export function exerciseTitlesOf(textItems, pw, ph) {
  const tc = textItems;
  // Each chapter ends with its TD, "N. Utilisation des notions du chapitre", whose exercises reuse the same
  // numbers: leave them alone. Below that heading, and on pages whose running header names it, nothing.
  const heading = tc.find((it) => /^\d+\.\s*Utilisation des notions du chapitre/.test(it.str.trim()));
  const inTd = !heading && tc.some((it) => it.transform[5] > ph * 0.92 && /Utilisation des notions du chapitre/.test(it.str));
  if (inTd) return [];
  const tdY = heading ? heading.transform[5] : -Infinity; // PDF y grows upwards: TD lines have y < tdY
  const out = [];
  tc.forEach((it, i) => {
    const m = it.str.match(/^Exercice\s+(\d+)\b/);
    const [a, b, , d, x, y] = it.transform;
    if (!m || Math.abs(b) > 0.01 || y < tdY) return;
    let line = it.str, x1 = x + it.width;
    // Same line: within 5 pt, since the star of "Exercice 13∗." is a superscript about 3.6 pt higher.
    for (let j = i + 1; j < tc.length && Math.abs(tc[j].transform[5] - y) < 5 && line.length < 200; j++) {
      if (!tc[j].str) break;
      line += tc[j].str; x1 = Math.max(x1, tc[j].transform[4] + tc[j].width);
    }
    if (!/^Exercice\s+\d+\s*[*∗⋆]?\s*\./.test(line)) return; // a mention in a sentence, not a title
    const fh = Math.abs(d) || Math.abs(a);
    out.push({ label: `Exercice ${m[1]}`, x0: x, x1, top: ph - y - fh * 0.8, base: ph - y });
  });
  return out;
}

// ---------- the statement's end ----------
// A page: { n, pw, ph, area: { top, bottom }, boxes, lines, items: [top y of the course items on the page] }.
// `page(n)` returns it (or a promise), `last` is the number of pages.

// Where the owner of a margin label starts: the last box or item that starts LABEL_DROP above the label.
// Nothing above it on the page: the statement began on the previous page, and goes on at the top of this one.
export function labelOwnerTop(pg, label) {
  const limit = label.top - LABEL_DROP;
  const starts = [...pg.boxes.map((b) => b.y0), ...pg.items].filter((y) => y <= limit);
  return starts.length ? Math.max(...starts) : pg.area.top;
}

const bottomGap = (pg, y) => pg.area.bottom - y;
// Is this box the rest of a box cut by the page break? It is the page's first box, at the top of the text
// area, and does not start with a title (course item, or a heading such as "Démonstration", "Attention").
function continues(pg, box, from) {
  if (!box || box.y0 > pg.area.top + 30) return false;
  if (from.openBottom !== null || box.openTop !== null) return from.openBottom !== false && box.openTop !== false;
  if (pg.lines.some((l) => l.top < box.y0 - 2 && l.top > pg.area.top + 2)) return false; // text above it
  if (pg.items.some((y) => y >= box.y0 - 6 && y <= box.y0 + 30)) return false;
  const first = pg.lines.find((l) => l.top >= box.y0 - 2);
  return !(first && first.top < box.y0 + 30 && STARTERS.test(first.text.trim()));
}

// The course's own proof right under a statement (a box titled "Démonstration"): the written demonstration
// goes under it, so that the statement and the course's proof both stay in view. Returns the new end, or null.
export async function proofAfter(page, last, end) {
  let pg = await page(end.page), n = end.page;
  let box = pg.boxes.find((b) => b.y0 >= end.y - 2 && b.y0 <= end.y + 14);
  if (!box && pg.area.bottom - end.y < 40 && n < last) { n += 1; pg = await page(n); box = pg.boxes[0]?.y0 < pg.area.top + 30 ? pg.boxes[0] : null; }
  if (!box) return null;
  const first = pg.lines.find((l) => l.top >= box.y0 - 6 && l.top <= box.y0 + 20);
  if (!first || !/^Démonstration\b/.test(first.text.trim()) || /^Démonstration\s+\d/.test(first.text.trim())) return null;
  const e = await statementEnd(page, last, n, box.y0 + 1);
  return { ...e, x0: end.x0, x1: end.x1 };
}

// The end of the statement whose title is at (n, y): { page, y } of its bottom edge, and { x0, x1 }, the
// width of its box (or of the text column when it has none).
export async function statementEnd(page, last, n, y) {
  let pg = await page(n);
  let box = pg.boxes.find((b) => b.y0 - 3 <= y && y < b.y1 - 2);
  if (box) {
    for (let guard = 0; guard < 6; guard++) {
      if (box.openBottom === false || bottomGap(pg, box.y1) > 28 || n >= last) break;
      const next = await page(n + 1);
      if (!continues(next, next.boxes[0], box)) break;
      n += 1; pg = next; box = next.boxes[0];
    }
    return { page: n, y: box.y1, x0: box.left, x1: box.right, boxed: true };
  }
  const col = (q) => {
    const ls = q.lines.filter((l) => l.top > q.area.top && l.top < q.area.bottom);
    return ls.length ? { x0: Math.min(...ls.map((l) => l.x)), x1: Math.max(...ls.map((l) => l.right)) } : { x0: q.pw * 0.12, x1: q.pw * 0.82 };
  };
  // Unboxed: its lines, until a blank, a box, or the next title.
  let prev = null;
  for (let guard = 0; guard < 3; guard++) {
    const gaps = [];
    for (const l of pg.lines) {
      if (l.top < y - 2 || l.top < pg.area.top || l.top > pg.area.bottom) continue;
      if (prev) {
        const gap = l.top - prev.bottom;
        const lead = gaps.length ? gaps.slice().sort((a, b) => a - b)[gaps.length >> 1] : 4;
        const boxBetween = pg.boxes.some((b) => b.y0 >= prev.bottom - 2 && b.y0 <= l.bottom);
        const title = pg.items.some((t) => Math.abs(t - l.top) < 6) || STARTERS.test(l.text.trim());
        if (boxBetween || title || gap > Math.max(15, lead * 3)) return { page: n, y: prev.bottom + 2, ...col(pg) };
        gaps.push(gap);
      }
      prev = l;
    }
    // The text ran to the bottom of the page: it may go on at the top of the next one.
    if (!prev || bottomGap(pg, prev.bottom) > 40 || n >= last) break;
    const next = await page(n + 1);
    const nl = next.lines.find((l) => l.top >= next.area.top);
    if (!nl || next.boxes.some((b) => b.y0 <= nl.top + 2) || next.items.some((t) => Math.abs(t - nl.top) < 6) || STARTERS.test(nl.text.trim())) break;
    n += 1; pg = next; y = nl.top; prev = null;
  }
  return { page: n, y: prev ? prev.bottom + 2 : y, ...col(pg) };
}
