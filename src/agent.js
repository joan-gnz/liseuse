// The Claude agent. It runs through the local Claude Code install (the user's subscription)
// via the Claude Agent SDK, with read-only tools over the PDFs of the open folder.
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { query, tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { readerTools } from './tools.js';

// The agent's standing instructions live in consignes.md (editable), re-read at every question.
const CONSIGNES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'consignes.md');
const FALLBACK = "Tu es l'assistant de lecture d'un étudiant en MPSI. Réponds en français, avec rigueur, en t'appuyant sur le cours et en citant les pages sous la forme [p. 12].";

// How questions are filed under course items. Mechanics of the app, so kept in code.
const ROUTING = `Classement des questions :
Chaque élément du cours (définition, proposition, théorème, lemme, exercice…) a sa propre discussion, et chaque chapitre a une discussion pour les questions générales. La question arrive dans la discussion de l'élément au centre de l'écran.
- Avant de répondre, décide sur quel élément porte la question. Une relance (« pourquoi ? », « et dans l'autre cas ? », « je ne comprends pas l'étape 2 ») porte sur l'élément de la discussion en cours.
- Si elle porte clairement sur un autre élément du cours, trouve-le (list_items, search_text) et appelle rattacher avec son id, avant de répondre. Si elle porte sur un sujet général du chapitre ou sur aucun élément précis, appelle rattacher avec chapitre_page (la page de début du chapitre concerné), sauf si la discussion en cours est déjà celle de ce chapitre.
- rattacher te renvoie la discussion précédente de cet élément : tiens-en compte comme d'une conversation que tu as déjà eue.
- Dans le doute, ne rattache pas.
- Ne parle pas de ce rangement dans ta réponse : la liseuse l'affiche déjà.`;

function systemPrompt() {
  let base;
  try { base = fs.readFileSync(CONSIGNES, 'utf8').trim(); } catch { base = FALLBACK; }
  return `${base}\n\n${ROUTING}`;
}

// A conversation as text, for the prompt. Keeps the most recent part when long.
function transcript(messages, max = 30000) {
  const lines = [];
  for (const m of messages) {
    if (m.role === 'user') lines.push(`Étudiant : ${m.sel ? `[passage sélectionné : ${m.sel.slice(0, 1500)}]\n` : ''}${m.text}`);
    else if (m.role === 'bot' && m.text) lines.push(`Toi : ${m.text}`);
    else if (m.role === 'note') lines.push(`[Note de la liseuse : ${m.text}]`);
  }
  let out = lines.join('\n\n');
  if (out.length > max) out = '[… début coupé …]\n' + out.slice(-max);
  return out;
}

function findClaude() {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

export class Agent {
  // loadConvs(pdf) returns the saved conversations of a PDF ({ convs: { [key]: { messages } } }).
  // loadDemos(pdf) returns the written demonstrations of a PDF ({ "<chapter>/<label>": { title, plan, text } }).
  constructor({ onShowPage, loadConvs, loadDemos }) {
    this.onShowPage = onShowPage;
    this.loadConvs = loadConvs;
    this.loadDemos = loadDemos;
    this.emit = null; // event sink of the question being answered
    this.workspace = null;
    this.current = null; // { file, page }
    this.running = null;
  }

  // An action in the reader (post-it, view, demo card), carried out by the window.
  act(action) {
    if (!this.emit) throw new Error('Pas de question en cours.');
    this.emit({ type: 'action', action });
  }

  setWorkspace(dir) { this.workspace = dir; }
  setCurrent(cur) { this.current = cur; }
  reset() {}

  // Paths from the model are relative to the workspace (or absolute inside it).
  resolve(file) {
    const base = this.workspace || (this.current && path.dirname(this.current.file));
    const abs = file ? path.resolve(base, file) : this.current?.file;
    if (!abs) throw new Error('Aucun PDF ouvert.');
    if (!abs.toLowerCase().endsWith('.pdf')) throw new Error('Seuls les PDF sont lisibles.');
    if (!fs.existsSync(abs)) throw new Error(`Fichier introuvable : ${file}`);
    return abs;
  }

  rel(abs) {
    const base = this.workspace || (this.current && path.dirname(this.current.file));
    return base ? path.relative(base, abs) : abs;
  }

  // Host of the shared reader tools (tools.js).
  showPage(target) { this.onShowPage(target); }
  route(anchor) { this.emit?.({ type: 'route', anchor }); }
  transcript(messages) { return transcript(messages); }

  server() {
    return createSdkMcpServer({
      name: 'pdf',
      version: '1.0.0',
      alwaysLoad: true,
      tools: readerTools(this, { agent: true }).map((t) => tool(t.name, t.description, t.shape, t.run)),
    });
  }

  // Sends one user message; streams events to `emit`.
  // conv = { key, anchor }: each course item (or chapter) has its own conversation. Every question
  // starts a fresh Claude session that receives that conversation as text, so a question can be
  // moved to another item mid-answer (tool rattacher) and still see that item's history.
  async ask(message, selection, conv, emit) {
    if (this.running) throw new Error('Une réponse est déjà en cours.');
    const cur = this.current;
    let context = cur
      ? `[Contexte : PDF affiché « ${this.rel(cur.file)} », page ${cur.page}${cur.pages ? ` sur ${cur.pages}` : ''}.]`
        // The answer is shown in this PDF's discussion: a bare [p. N] is read as a page of this PDF.
        + `\n[Citations : ta réponse s'affiche dans une discussion de « ${path.basename(cur.file)} ». [p. N] renvoie à ce PDF. Pour tout autre PDF, écris toujours son nom dans chaque citation : [nom du fichier.pdf p. N], même si tu viens de l'afficher.]`
      : '[Contexte : aucun PDF ouvert.]';
    const a = conv?.anchor;
    if (a) {
      context += a.kind === 'chapitre'
        ? `
[Discussion en cours : questions générales sur le chapitre « ${a.label} » (commence p. ${a.page}).]`
        : `
[Discussion en cours : ${a.label}${a.title ? ` (${a.title})` : ''}, id ${a.key}, p. ${a.page}${a.chapter ? `, chapitre « ${a.chapter} »` : ''}. C'est l'élément au centre de l'écran.]`;
      if (cur?.file && this.loadConvs) {
        const saved = (await this.loadConvs(cur.file))?.convs?.[a.key];
        let msgs = saved?.messages || [];
        // The renderer saved the new question (and an empty answer) before asking: leave them out.
        while (msgs.length && (msgs.at(-1).role !== 'bot' || !msgs.at(-1).text)) msgs = msgs.slice(0, -1);
        const past = transcript(msgs);
        if (past) context += `
[Discussion précédente sur cet élément :
${past}
]`;
      }
    }
    if (conv?.ephemeral) context += "\n[Question ponctuelle que l'étudiant ne veut pas garder : réponds dans le contexte de la discussion en cours, sans appeler rattacher.]";
    this.noRoute = !!conv?.ephemeral;
    if (selection) context += `
[Texte sélectionné par l'étudiant :
${selection.slice(0, 4000)}
]`;
    const prompt = `${context}

Question de l'étudiant : ${message}`;
    this.emit = emit;
    try { await this.run(prompt, emit); } finally { this.emit = null; }
  }

  async run(prompt, emit) {
    const abort = new AbortController();
    this.running = abort;
    const claude = findClaude();
    async function* input() {
      yield { type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null };
    }
    try {
      const q = query({
        prompt: input(),
        options: {
          systemPrompt: systemPrompt(),
          // The strongest model, thinking before it answers; Sonnet if Opus is unavailable or over the limit.
          model: 'opus',
          fallbackModel: 'sonnet',
          effort: 'high',
          mcpServers: { pdf: this.server() },
          tools: ['WebFetch'],
          allowedTools: ['mcp__pdf__*', 'WebFetch'],
          permissionMode: 'dontAsk',
          settingSources: [],
          strictMcpConfig: true, // only the pdf tools, not the account's claude.ai connectors
          // The user's own CLAUDE.md files and memory are for their terminal sessions, not this reader.
          env: { ...process.env, CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
          includePartialMessages: true,
          cwd: this.workspace && fs.existsSync(this.workspace) ? this.workspace : os.homedir(),
          abortController: abort,
          ...(claude ? { pathToClaudeCodeExecutable: claude } : {}),
        },
      });
      for await (const m of q) {
        if (m.type === 'stream_event') {
          const ev = m.event;
          if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && !m.parent_tool_use_id) emit({ type: 'text', text: ev.delta.text });
          if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') emit({ type: 'tool', name: ev.content_block.name.replace('mcp__pdf__', '') });
        } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
          emit({ type: 'turn' });
        } else if (m.type === 'result') {
          if (m.subtype !== 'success') emit({ type: 'error', text: `Arrêt : ${m.subtype}` });
          emit({ type: 'done' });
        }
      }
    } catch (e) {
      if (abort.signal.aborted) emit({ type: 'done', aborted: true });
      else emit({ type: 'error', text: String(e.message || e) });
    } finally {
      this.running = null;
    }
  }

  stop() { this.running?.abort(); }
}
