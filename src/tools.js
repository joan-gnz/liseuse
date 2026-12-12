// The reader's tools, shared by the in-app agent (personal edition, Claude Agent SDK) and by the Claude
// connector (MCP, bridge.js + mcp-stdio.cjs) that other students add to their own Claude.
// A tool is { name, description, shape (zod raw shape), run(args) }. `host` gives the reader's state:
//   workspace, current ({ file, page, pages, anchor?, selection? }), loadConvs(file), loadDemos(file),
//   showPage(target), act(action), and for the in-app agent only: route(anchor), noRoute, transcript(msgs).
import path from 'node:path';
import fs from 'node:fs';
import { z } from 'zod';
import * as pdf from './pdfrpc.js'; // pdfindex.js, in a worker thread

const MAX_CHARS = 60000; // per read_pages call, keeps the context lean

export const text = (s) => ({ content: [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s, null, 1) }] });
export const fail = (s) => ({ content: [{ type: 'text', text: s }], isError: true });

export function readerTools(host, { agent = false } = {}) {
  const base = () => host.workspace || (host.current && path.dirname(host.current.file));
  // Paths from the model are relative to the workspace (or absolute inside it).
  const resolve = (file) => {
    const abs = file ? path.resolve(base(), file) : host.current?.file;
    if (!abs) throw new Error('Aucun PDF ouvert dans la liseuse.');
    if (!abs.toLowerCase().endsWith('.pdf')) throw new Error('Seuls les PDF sont lisibles.');
    if (!fs.existsSync(abs)) throw new Error(`Fichier introuvable : ${file}`);
    return abs;
  };
  const rel = (abs) => (base() ? path.relative(base(), abs) : abs);
  const openFile = () => {
    const f = host.current?.file;
    if (!f) throw new Error('Aucun PDF ouvert dans la liseuse.');
    return f;
  };
  const fileArg = z.string().optional().describe('Chemin du PDF relatif au dossier de travail. Vide = le PDF affiché.');
  const chaptersOf = async (file) => (await pdf.outline(file)).map((c, i) => {
    if (/^\s*(\d+|[IVXLC]+)[.\s)]/.test(c.title)) return c;
    const m = c.dest && c.dest.match(/^chapter\.(\d+)$/); // same numbering as the reader's outline
    return { ...c, title: `${m ? m[1] : i + 1}. ${c.title}` };
  }).filter((c) => c.page).sort((a, b) => a.page - b.page);

  const tools = [
    {
      name: 'get_context', mcpOnly: true,
      description: "Ce que l'étudiant regarde dans la liseuse : PDF affiché, page, élément du cours au centre de l'écran, texte sélectionné. À appeler en premier quand la question parle de « ça », « cette démo », « cette page »…",
      shape: {},
      run: async () => {
        const c = host.current;
        if (!c?.file) return text("Aucun PDF ouvert dans la liseuse.");
        const a = c.anchor;
        const lines = [`PDF affiché : « ${rel(c.file)} », page ${c.page}${c.pages ? ` sur ${c.pages}` : ''}.`];
        if (a) lines.push(a.kind === 'chapitre' ? `Au centre de l'écran : début du chapitre « ${a.label} » (p. ${a.page}).`
          : `Élément au centre de l'écran : ${a.label}${a.title ? ` (${a.title})` : ''}, id ${a.key}, p. ${a.page}${a.chapter ? `, chapitre « ${a.chapter} »` : ''}.`);
        if (c.demo) lines.push(`Démonstration rédigée ouverte à l'écran : « ${c.demo} » (lis-la avec read_demo).`);
        if (c.selection) lines.push(`Texte sélectionné :\n${c.selection.slice(0, 4000)}`);
        lines.push('Cite les pages sous la forme [p. N].');
        return text(lines.join('\n'));
      },
    },
    {
      name: 'list_pdfs', description: 'Liste les PDF du dossier de travail, avec leur nombre de pages.', shape: {},
      run: async () => {
        if (!host.workspace) return text(host.current ? [rel(host.current.file)] : []);
        const res = [];
        for (const f of (await pdf.listPdfs(host.workspace)).slice(0, 300)) {
          let pages = null; try { pages = await pdf.pageCount(f); } catch {}
          res.push({ file: rel(f), pages });
        }
        return text(res);
      },
    },
    {
      name: 'get_outline', description: 'Sommaire (signets) d\'un PDF avec le numéro de page de chaque entrée. Sans signets, donne les ancres nommées.',
      shape: { file: fileArg },
      run: async ({ file }) => {
        const abs = resolve(file);
        const flat = [];
        const walk = (l) => l.forEach((it) => { flat.push(`${'  '.repeat(it.depth)}- ${it.title}${it.page ? ` (p. ${it.page})` : ''}`); walk(it.children); });
        walk(await pdf.outline(abs));
        if (flat.length) return text(`${await pdf.pageCount(abs)} pages\n${flat.join('\n')}`);
        const named = await pdf.namedDestinations(abs);
        return text(`${await pdf.pageCount(abs)} pages. Pas de signets.` + (named.length ? `\nAncres nommées :\n${named.slice(0, 400).map((d) => `- ${d.name} (p. ${d.page})`).join('\n')}` : ''));
      },
    },
    {
      name: 'list_items', description: 'Éléments du cours (définitions, propositions, théorèmes, lemmes, exercices…) avec leur page, dans l\'ordre du cours. Pratique pour trouver « la proposition 18 » ou ce qui entoure une page.',
      shape: {
        file: fileArg, from_page: z.number().int().min(1).optional(), to_page: z.number().int().min(1).optional(),
        kind: z.string().optional().describe('Filtre : Définition, Proposition, Théorème, Exercice…'),
      },
      run: async ({ file, from_page, to_page, kind }) => {
        let list = await pdf.items(resolve(file));
        if (from_page) list = list.filter((i) => i.page >= from_page);
        if (to_page) list = list.filter((i) => i.page <= to_page);
        if (kind) list = list.filter((i) => i.kind.toLowerCase().startsWith(kind.toLowerCase().slice(0, 5)));
        if (!list.length) return text('Aucun élément trouvé.');
        return text(list.slice(0, 300).map((i) => `- [id ${i.id}] p. ${i.page} : ${i.label}${i.title ? ` (${i.title})` : ''}`).join('\n') + (list.length > 300 ? `\n[… ${list.length - 300} de plus : précise from_page/to_page]` : ''));
      },
    },
    {
      name: 'rattacher', agentOnly: true,
      description: 'Range la question en cours dans la discussion d\'un autre élément du PDF affiché (item_id, donné par list_items) ou dans la discussion générale d\'un chapitre (chapitre_page = page de début du chapitre). Renvoie la discussion précédente de cette cible.',
      shape: { item_id: z.string().optional(), chapitre_page: z.number().int().min(1).optional() },
      run: async ({ item_id, chapitre_page }) => {
        if (host.noRoute) return text('Question non enregistrée : pas de rangement. Réponds directement.');
        const file = openFile();
        const chapters = await chaptersOf(file);
        const chapterAt = (p) => chapters.filter((c) => c.page <= p).at(-1);
        let anchor;
        if (item_id) {
          const it = (await pdf.items(file)).find((i) => i.id === item_id);
          if (!it) return fail(`Élément inconnu : ${item_id}. Utilise un id donné par list_items.`);
          anchor = { key: it.id, kind: it.kind, label: it.label, title: it.title, snippet: it.snippet, page: it.page, y: it.y, chapter: chapterAt(it.page)?.title || null };
        } else if (chapitre_page) {
          const ch = chapterAt(chapitre_page);
          if (!ch) return fail('Aucun chapitre ne commence avant cette page.');
          anchor = { key: `ch:${ch.page}`, kind: 'chapitre', label: ch.title, title: '', page: ch.page, y: 0, chapter: ch.title };
        } else return fail('Donne item_id ou chapitre_page.');
        host.route(anchor);
        const saved = (await host.loadConvs(file))?.convs?.[anchor.key];
        const past = saved ? host.transcript(saved.messages) : '';
        return text(`Question rangée dans la discussion « ${anchor.label} » (p. ${anchor.page}).\n` + (past ? `Discussion précédente sur cet élément :\n${past}` : 'Pas encore de discussion sur cet élément.'));
      },
    },
    {
      name: 'read_pages', description: 'Lit le texte des pages from..to (incluses, numérotées à partir de 1). Lis peu de pages à la fois.',
      shape: { file: fileArg, from: z.number().int().min(1), to: z.number().int().min(1).optional() },
      run: async ({ file, from, to }) => {
        const abs = resolve(file);
        const n = await pdf.pageCount(abs);
        const last = Math.min(to ?? from, n, from + 14);
        let out = '';
        for (let p = from; p <= last; p++) {
          const t = await pdf.pageText(abs, p);
          const chunk = `\n===== page ${p} / ${n} =====\n${t || '(page sans texte : image ou scan)'}\n`;
          if (out.length + chunk.length > MAX_CHARS) { out += `\n[arrêté avant la page ${p} : trop long, relis en plusieurs fois]`; break; }
          out += chunk;
        }
        if ((to ?? from) > last && !out.includes('[arrêté')) out += `\n[limité à la page ${last}]`;
        return text(out.trim());
      },
    },
    {
      name: 'search_text', description: 'Cherche un mot ou une expression (insensible à la casse). Sans file : cherche dans le PDF affiché ; avec all_files=true : dans tous les PDF du dossier.',
      shape: { query: z.string().min(2), file: fileArg, all_files: z.boolean().optional() },
      run: async ({ query: q, file, all_files }) => {
        const files = all_files && host.workspace ? await pdf.listPdfs(host.workspace) : [resolve(file)];
        const res = [];
        for (const f of files) {
          const hits = await pdf.search(f, q, all_files ? 8 : 30);
          if (hits.length) res.push({ file: rel(f), hits });
        }
        return text(res.length ? res : 'Aucun résultat.');
      },
    },
    {
      name: 'get_page_links', description: 'Liens d\'une page : ancres internes (avec la page cible), liens vers d\'autres fichiers, liens web.',
      shape: { file: fileArg, page: z.number().int().min(1) },
      run: async ({ file, page }) => {
        const links = await pdf.pageLinks(resolve(file), page);
        return text(links.length ? links.map((l) => (l.kind === 'file' ? { ...l, file: rel(l.file) } : l)) : 'Aucun lien sur cette page.');
      },
    },
    {
      name: 'resolve_anchor', description: 'Donne la page d\'une ancre nommée (destination) du PDF.',
      shape: { file: fileArg, name: z.string() },
      run: async ({ file, name }) => {
        const p = await pdf.resolveDestination(resolve(file), name);
        return text(p ? `p. ${p}` : 'Ancre inconnue.');
      },
    },
    {
      name: 'show_page', description: 'Affiche une page (ou une ancre) à l\'étudiant dans la liseuse.',
      shape: { file: fileArg, page: z.number().int().min(1).optional(), anchor: z.string().optional(), item_id: z.string().optional().describe('Élément à montrer (id de list_items) : affiche l\'endroit exact, pas seulement sa page.') },
      run: async ({ file, page, anchor, item_id }) => {
        const f = resolve(file), it = item_id && (await pdf.items(f)).find((i) => i.id === item_id);
        if (item_id && !it) return fail(`Élément inconnu : ${item_id}. Utilise un id donné par list_items.`);
        host.showPage(it ? { file: f, page: it.page, y: it.y } : { file: f, page, anchor });
        return text('Affiché.');
      },
    },

    // ----- the reader's own actions: what the student can do in the reader, Claude can do too -----
    {
      name: 'list_postits', description: 'Post-it du PDF affiché : élément, couleur, texte.', shape: {},
      run: async () => {
        const marks = Object.values((await host.loadConvs(openFile()))?.marks || {}).filter((m) => m.on)
          .sort((x, y) => x.anchor.page - y.anchor.page || x.anchor.y - y.anchor.y);
        if (!marks.length) return text('Aucun post-it.');
        return text(marks.map((m) => `- [id ${m.anchor.key}] p. ${m.anchor.page} : ${m.anchor.label}${m.anchor.title ? ` (${m.anchor.title})` : ''}, ${m.color || 'jaune'}${m.group ? `, groupe « ${m.group} »` : ''}${m.text ? ` : « ${m.text} »` : ''}`).join('\n'));
      },
    },
    {
      name: 'postit', description: 'Pose, modifie ou retire le post-it d\'un élément du PDF affiché (item_id donné par list_items). Le post-it dépasse de la marge à la hauteur de l\'élément ; c\'est le marque-page de la liseuse. Texte : une note courte pour l\'étudiant. Poser sur un élément qui en a déjà un le modifie.',
      shape: {
        item_id: z.string(),
        action: z.enum(['poser', 'retirer']).default('poser'),
        couleur: z.enum(['jaune', 'orange', 'rose', 'vert', 'bleu', 'violet']).optional(),
        texte: z.string().max(2000).optional().describe('Remplace le texte du post-it. Vide = efface le texte.'),
        groupe: z.string().max(200).optional().describe('Groupe du post-it, choisi par l\'étudiant ; « Méthodes/Intégrales » = sous-groupe « Intégrales » de « Méthodes ». Vide = sans groupe. Reprends les groupes existants (list_postits).'),
      },
      run: async ({ item_id, action = 'poser', couleur, texte, groupe }) => {
        const it = (await pdf.items(openFile())).find((i) => i.id === item_id);
        if (!it) return fail(`Élément inconnu : ${item_id}. Utilise un id donné par list_items.`);
        const group = groupe === undefined ? undefined : groupe.split('/').map((s) => s.trim()).filter(Boolean).join('/');
        host.act({ kind: 'postit', item_id, remove: action === 'retirer', color: couleur, text: texte, group });
        return text(action === 'retirer' ? `Post-it retiré de ${it.label}.` : `Post-it posé sur ${it.label} (p. ${it.page}).`);
      },
    },
    {
      name: 'list_demos', description: 'Démonstrations et corrections d\'exercices déjà rédigées (faites en classe) pour le PDF affiché (clé « chapitre/étiquette », ex. « 12/Démonstration 8 », « 11/Exercice 13 »). L\'étudiant les ouvre en cliquant sur l\'étiquette ou le titre.',
      shape: {},
      run: async () => {
        const d = (await host.loadDemos(openFile())) || {};
        const keys = Object.keys(d);
        return text(keys.length ? keys.map((k) => `- ${k}${d[k].title ? ` : ${d[k].title}` : ''}`).join('\n') : 'Aucune démonstration rédigée pour ce PDF.');
      },
    },
    {
      name: 'read_demo', description: 'Texte et plan d\'une démonstration ou correction rédigée (clé donnée par list_demos).',
      shape: { key: z.string() },
      run: async ({ key }) => {
        const d = ((await host.loadDemos(host.current?.file)) || {})[key];
        if (!d) return fail(`Pas de démonstration « ${key} ». Utilise une clé de list_demos.`);
        return text(`${d.title || key}\n\nPlan :\n${(d.plan || []).map((p, i) => `${i + 1}. ${p}`).join('\n')}\n\n${d.text || ''}`);
      },
    },
    {
      name: 'open_demo', description: 'Ouvre à l\'écran la carte d\'une démonstration ou correction rédigée, sous son énoncé (face « texte » ou « plan »). Sans key : ferme la carte ouverte.',
      shape: { key: z.string().optional(), face: z.enum(['texte', 'plan']).default('texte') },
      run: async ({ key, face = 'texte' }) => {
        if (key && !((await host.loadDemos(host.current?.file)) || {})[key]) return fail(`Pas de démonstration « ${key} ». Utilise une clé de list_demos.`);
        host.act({ kind: 'demo', key: key || null, face });
        return text(key ? 'Carte ouverte.' : 'Carte fermée.');
      },
    },
    {
      name: 'set_view', description: 'Règle l\'affichage de la liseuse, comme les boutons de l\'étudiant. Ne change que ce qui est donné.',
      shape: {
        page_sombre: z.boolean().optional(),
        zoom: z.union([z.number().min(25).max(500), z.literal('largeur')]).optional().describe('En %, ou « largeur » (pleine largeur).'),
        panneau_gauche: z.boolean().optional(),
        onglet: z.enum(['fichiers', 'sommaire', 'ajouts', 'postits']).optional().describe('Onglet du panneau de gauche (l\'ouvre) ; « ajouts » : liste des démonstrations et corrections rédigées.'),
        classer_postits: z.enum(['cours', 'groupes', 'couleur']).optional().describe('Classement de l\'onglet Post-it : arborescence du cours, groupes de l\'étudiant, ou couleur.'),
        recherche: z.string().optional().describe('Surligne toutes les occurrences dans le PDF affiché (barre Ctrl+F). Vide = ferme la recherche.'),
        historique: z.enum(['retour', 'avant']).optional().describe('Comme Alt+← / Alt+→.'),
      },
      run: async (args) => {
        if (!Object.values(args).some((v) => v !== undefined)) return fail('Rien à changer.');
        host.act({ kind: 'view', ...args });
        return text('Fait.');
      },
    },
  ];
  const guard = (fn) => async (args) => { try { return await fn(args || {}); } catch (e) { return fail(String(e.message || e)); } };
  return tools.filter((t) => (agent ? !t.mcpOnly : !t.agentOnly)).map((t) => ({ ...t, run: guard(t.run) }));
}
