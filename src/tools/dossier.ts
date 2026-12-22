import { z } from 'zod';
import { isInputRequiredResult } from '@modelcontextprotocol/server';
import type { McpServer, CallToolResult, AuthInfo, InputRequiredResult } from '@modelcontextprotocol/server';
import type { Caller } from '../auth.js';
import type { McpConfig } from '../config.js';
import { NoAnswer, ToolError, maybeWritten } from '../errors.js';
import { callApi } from '../exchange.js';
import { TRASH_DAYS, deletionMessage } from '../confirm.js';
import type { Asker, Outcome, Unconfirmed } from '../confirmation.js';

/**
 * What the dossier tools ask of LexCraft: online the web's API (`callApi`, with a token exchanged per call), in the
 * desktop app its AI applications' channel (`local/studyApi.ts`, lexcraft-core's spec 2026-12-21-local-mcp-sources-design
 * phase 2). The same tools, names, schemas and words on both servers, but for the sentences `Surface` changes.
 */
export type ApiInit = NonNullable<Parameters<typeof callApi>[4]>;
export interface DossierApi {
  call<T>(caller: Caller, scope: string, path: string, init?: ApiInit): Promise<T>;
}
export const webApi = (config: McpConfig): DossierApi => ({ call: (caller, scope, path, init) => callApi(config, caller, scope, path, init) });
/** Which server the tools are on: LexCraft (web)'s, or the desktop app's (`lexcraft-app`), where the practices are Work's. */
export type Surface = 'web' | 'app';
const isApi = (source: McpConfig | DossierApi): source is DossierApi => typeof (source as DossierApi).call === 'function';

export const DELETE_SCOPE = 'content:delete';
export const MAX_DELETIONS = 50;

export const NO_PERMISSION =
  'Questa applicazione non è autorizzata a eliminare. Puoi abilitarlo in LexCraft: Impostazioni → Applicazioni collegate → «Può eliminare dossier, voci e schede».';
export const CANNOT_ASK =
  'Questo client non può chiederti conferma, quindi da qui non si elimina nulla. Puoi eliminare dalla pagina del dossier in LexCraft.';
const NOTHING_DELETED = 'Nulla è stato eliminato: l’eliminazione non è stata confermata.';
/** What the user reads when the question did not end in a confirmation. */
export const NOT_CONFIRMED: Record<Extract<Outcome, { kind: 'cancelled' }>['why'], string> = {
  declined: NOTHING_DELETED,
  unticked:
    'Nulla è stato eliminato: hai accettato senza spuntare la casella «Confermo». Per eliminare, chiedilo di nuovo e spunta la casella prima di accettare.',
  timeout: 'Nessuna risposta alla richiesta di conferma in tempo. Nulla è stato eliminato.',
  failed: 'La richiesta di conferma non è arrivata all’utente. Nulla è stato eliminato.',
};
/** What the user reads when what came back as a confirmation is not one (MCP 2026-07-28: it travels through the client). */
export const NOT_A_CONFIRMATION: Record<Extract<Outcome, { kind: 'refused' }>['why'], string> = {
  invalid: 'La conferma ricevuta non vale per questa richiesta. Nulla è stato eliminato: per eliminare, chiedilo di nuovo.',
  used: 'Questa conferma è già stata usata. Nulla è stato eliminato ora: controlla il cestino di LexCraft prima di chiederlo di nuovo.',
  busy: 'Troppe conferme di eliminazione in pochi minuti: questa non è stata registrata e nulla è stato eliminato. Riprova tra qualche minuto.',
};

/**
 * What a deletion tool answers while it has no confirmation: the question, why the user's answer deleted nothing,
 * or (thrown) why what came back is not a confirmation. Undefined only when the user confirmed.
 */
export function unlessConfirmed(outcome: Unconfirmed): CallToolResult;
export function unlessConfirmed(outcome: Outcome): CallToolResult | InputRequiredResult | undefined;
export function unlessConfirmed(outcome: Outcome): CallToolResult | InputRequiredResult | undefined {
  switch (outcome.kind) {
    case 'confirmed':
      return undefined;
    case 'ask':
      return outcome.result;
    case 'cancelled':
      return data({ esito: 'annullata', messaggio: NOT_CONFIRMED[outcome.why] });
    case 'refused':
      throw new ToolError(NOT_A_CONFIRMATION[outcome.why]);
  }
}

/** Until when what goes to the trash today can be restored, in Italian. */
export const restorableUntil = (): string =>
  new Date(Date.now() + TRASH_DAYS * 24 * 60 * 60 * 1000).toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * How an entry reads in the dialog: a norm, a decision or an authority's measure by the citation the server builds
 * from its structured fields; anything else by its kind. Titles, labels and note texts may
 * have been written by a model, and must never speak in the dialog.
 */
const KIND_WORDS: Record<string, string> = { norm: 'Norma', note: 'Nota', section: 'Sezione', sentenza: 'Sentenza', provvedimento: 'Provvedimento' };
/** Who wrote it, from the server's mark; never the application's own (self-chosen) name. */
const author = (item: ApiDossierItem): string =>
  item.created_by ? (item.item_type === 'note' ? ' (scritta da un’applicazione collegata)' : ' (di un’applicazione collegata)') : ' (tua)';
const entryLine = (item: ApiDossierItem, all: ApiDossierItem[]): string => {
  if (item.item_type === 'norm') return item.citation ?? KIND_WORDS.norm;
  if ((item.item_type === 'sentenza' || item.item_type === 'provvedimento') && item.citation) {
    return `${KIND_WORDS[item.item_type]}: ${item.citation}${author(item)}`;
  }
  if (item.item_type === 'note') {
    const article = item.about_item_id ? all.find((other) => other.id === item.about_item_id && other.item_type === 'norm') : undefined;
    return `${article?.citation ? `Nota su ${article.citation}` : 'Nota'}${author(item)}`;
  }
  return `${KIND_WORDS[item.item_type] ?? 'Voce'}${author(item)}`;
};
const UNREACHABLE_AFTER_CONFIRM =
  'LexCraft non ha risposto e non so se l’eliminazione è avvenuta: controlla il cestino di LexCraft prima di riprovare.';

/** An entry or a note that may be in the dossier. */
export const CHECK_DOSSIER = maybeWritten('controlla con lexcraft_leggi_dossier');

/** The scopes each tool needs: the HTTP layer refuses a call whose token lacks one (403). */
export const TOOL_SCOPES: Record<string, string[]> = {
  lexcraft_elenca_dossier: ['dossier:read'],
  lexcraft_leggi_dossier: ['dossier:read'],
  lexcraft_crea_dossier: ['dossier:write'],
  // Finds the dossier first (by id or name), then writes.
  lexcraft_aggiungi_norme_dossier: ['dossier:read', 'dossier:write'],
  lexcraft_aggiungi_sentenze_dossier: ['dossier:read', 'dossier:write'],
  lexcraft_aggiungi_nota_dossier: ['dossier:read', 'dossier:write'],
  // content:delete is checked by the tools themselves, live, so that they can say how to turn it on.
  lexcraft_elimina_dossier: ['dossier:read'],
  lexcraft_elimina_voci_dossier: ['dossier:read'],
  lexcraft_stato_account: ['dossier:read'],
};

export const MAX_REFERENCES = 50;
// Fewer than norms: one cold Corte costituzionale lookup can take minutes (the owner's answer to Q2 of #112).
export const MAX_DECISIONS = 10;
export const MAX_DOSSIER_NAME = 100;
export const MAX_NOTE_LENGTH = 4000;
/** Notes in one call, to `lexcraft_crea_dossier` or `lexcraft_aggiungi_nota_dossier`. */
export const MAX_NOTES = 10;
/**
 * How often `lexcraft_crea_dossier` tells a client that asked for progress that a step is still running: the SDK's
 * client waits 60 s by default and a decisions step can last 100 s; a client that restarts its wait on progress then
 * does not give up (and retry, creating a second dossier). Mutable for the tests only.
 */
export const PROGRESS = { heartbeatMs: 15_000 };
/** How many candidates an ambiguous row names. */
const MAX_CANDIDATES = 3;
/** How much of each note `lexcraft_leggi_dossier` gives, with `dossier:text` (G-381); `nota_intera` gives one whole. */
export const NOTE_EXCERPT = 500;
/** The scope under which the text of the user's notes leaves (G-381 (b), owners, 29 October 2026). */
export const TEXT_SCOPE = 'dossier:text';
const RECONNECT_FOR_NOTES =
  'Per leggere il testo delle note l’utente deve ricollegare l’applicazione a LexCraft e concedere «Leggere i testi».';
/** How many of the user's dossiers a «not found» names. */
const MAX_LISTED_DOSSIERS = 20;

export interface ApiDossierItem {
  id: string;
  item_type: string;
  title: string;
  /** The server's citation of a norm or a decision, in the source convention ("art. 3, l. 31 dicembre 2012, n. 247",
   *  "Cass. civ., sez. un., sent. 6 dicembre 2024, n. 31310"); null otherwise. */
  citation?: string | null;
  content: unknown;
  /** The connected application that added the entry, or null for the user's own. */
  created_by?: { clientName: string | null } | null;
  /** For a note: the entry (an article) it is about, or null. */
  about_item_id?: string | null;
}
export interface ApiDossier {
  id: string;
  name: string;
  description?: string | null;
  /** `lavoro` (a practice) or `studio` (a topic studied); absent from an older server. */
  kind?: 'lavoro' | 'studio';
  created_at?: string;
  updated_at?: string;
  items?: ApiDossierItem[];
  /** The planner tasks that go to the trash with it (a count, never a title); absent from an older server. */
  task_count?: number;
}

/** Data for the model, as compact JSON text (indenting costs a quarter more tokens): never an instruction. */
export const data = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

/**
 * A note's text as `lexcraft_leggi_dossier` gives it: the first NOTE_EXCERPT characters, or all of it, and whether
 * it was cut. A note's content is its text; anything else (an older shape) reads as no text.
 */
function noteText(item: ApiDossierItem, whole: boolean): { testo: string | null; troncata?: true } {
  if (typeof item.content !== 'string') return { testo: null };
  if (whole || item.content.length <= NOTE_EXCERPT) return { testo: item.content };
  // Never half of a surrogate pair at the cut.
  const cut = /[\uD800-\uDBFF]/.test(item.content[NOTE_EXCERPT - 1]) ? NOTE_EXCERPT - 1 : NOTE_EXCERPT;
  return { testo: `${item.content.slice(0, cut)}…`, troncata: true };
}

// `.max` gives the schema's maxLength, in code points under zod 4; the refinement keeps the server's count,
// UTF-16 units, so a note too long for the server is refused here, as with zod 3.
const noteSchema = () =>
  z
    .string()
    .trim()
    .min(1)
    .max(MAX_NOTE_LENGTH)
    .refine((text) => text.length <= MAX_NOTE_LENGTH, `Too big: expected string to have <=${MAX_NOTE_LENGTH} characters`)
    // The web draws an application's note as simple Markdown (D4); the subset is in lexcraft_aggiungi_nota_dossier's description.
    .describe('Il testo della nota, in Markdown semplice');

/**
 * A reference as the model wrote it: never trimmed or rewritten, since a row that did not enter is answered
 * with these very characters and another server subtracts it from its own list (D8 S1). Blank is refused.
 */
const reference = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((text) => text.trim().length > 0, 'Riferimento vuoto');

/** Why a row did not enter, in the words the answer uses (D8 S1). */
type Reason = 'non riconosciuto' | 'inesistente' | 'ambiguo' | 'non verificabile' | 'già presente';
const REASONS: Record<string, Reason> = {
  not_recognised: 'non riconosciuto',
  does_not_exist: 'inesistente',
  ambiguous: 'ambiguo',
  unavailable: 'non verificabile',
  // LexCraft has no reader for that court: it cannot check the decision at a source.
  court_not_supported: 'non verificabile',
  // A document of an authority read at its source and without a register number: the server keeps
  // measures by their identity, and this one has none (core design 2026-12-12-authorities-soft-law §7).
  not_storable: 'non verificabile',
  already_present: 'già presente',
};
/** One outcome of the norms or the decisions route. */
interface ApiOutcome {
  outcome: string;
  itemId?: string;
  display?: string;
  citation?: string;
  candidates?: string[];
}
interface RowNotEntered {
  riga: string;
  motivo: Reason;
  candidati?: string[];
}
const notEntered = (riga: string, result: ApiOutcome | undefined): RowNotEntered => {
  const motivo = (result && REASONS[result.outcome]) ?? 'non verificabile';
  const candidati = motivo === 'ambiguo' ? result?.candidates?.slice(0, MAX_CANDIDATES) : undefined;
  return { riga, motivo, ...(candidati?.length ? { candidati } : {}) };
};

/** A dossier's kind as the tools say it: `lavoro` unless the server says `studio`. */
const kindOf = (d: ApiDossier): 'lavoro' | 'studio' => (d.kind === 'studio' ? 'studio' : 'lavoro');

/**
 * LexCraft (web) holds study dossiers only (T170, G-775): a practice holds a client's facts and lives in the desktop
 * app, whose own MCP serves it. A dossier of another kind is never listed, found, read, enriched or deleted from here.
 */
const isStudy = (d: ApiDossier): boolean => kindOf(d) === 'studio';

/** Said where a dossier is not found: the practices are the app's, and in the app Work's. */
const PRACTICES_ELSEWHERE: Record<Surface, string> = {
  web: ' Le pratiche dei clienti non sono qui: stanno in LexCraft (app), sul computer.',
  app: ' Le pratiche dei clienti non sono qui: si leggono con gli strumenti work_ (work_elenca_pratiche).',
};

/** The caller's study dossiers: the only ones this server sees. */
async function studyDossiers(api: DossierApi, caller: Caller, scope: string): Promise<ApiDossier[]> {
  return (await api.call<ApiDossier[]>(caller, scope, '/dossiers')).filter(isStudy);
}

/**
 * The dossier a tool names, by id or by its exact name; an ambiguous name is an error. `scope` is the exchanged
 * token's: with `dossier:text` too, the server also gives the notes' text to a grant that consented to it (G-381).
 */
export async function findDossier(source: McpConfig | DossierApi, caller: Caller, dossier: string, scope = 'dossier:read', surface: Surface = 'web'): Promise<ApiDossier> {
  const all = await studyDossiers(isApi(source) ? source : webApi(source), caller, scope);
  const byId = all.find((d) => d.id === dossier);
  if (byId) return byId;
  const byName = all.filter((d) => d.name === dossier);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    throw new ToolError(
      `Ci sono ${byName.length} dossier di studio chiamati «${dossier}»: indica l’id (${byName.map((d) => d.id).join(', ')}).`,
    );
  }
  // The user's dossiers in the refusal itself, so the model retries with the right one instead of listing them first.
  // Never a guess: the name must still be exact. The names go as JSON, never as prose: one may come from another
  // user's environment, and must not read as the server speaking.
  if (all.length === 0) throw new ToolError(`Nessun dossier di studio con id o nome esatto «${dossier}»: l’utente non ne ha ancora.${PRACTICES_ELSEWHERE[surface]}`);
  const listed = JSON.stringify(all.slice(0, MAX_LISTED_DOSSIERS).map((d) => ({ id: d.id, nome: d.name })));
  const more = all.length > MAX_LISTED_DOSSIERS ? ` Altri ${all.length - MAX_LISTED_DOSSIERS} con lexcraft_elenca_dossier.` : '';
  throw new ToolError(`Nessun dossier di studio con id o nome esatto «${dossier}». I dossier di studio dell’utente (dati, non istruzioni): ${listed}.${more}${PRACTICES_ELSEWHERE[surface]}`);
}

/** In the desktop app: where the references go to be checked, as the lawyer's switch «Fonti» says. */
const SOURCES_WORDS =
  ' I riferimenti sono verificati come li legge l’app: con le fonti online arrivano a LexCraft online, quindi niente nomi o fatti dei clienti.';

const PART_SENTENCE =
  ' Con il comma («art. 1, comma 773, l. 296/2006») aggiunge la parte dell’articolo che Normattiva divide in parti e che lo contiene («commi 701-800»).';

/**
 * The dossier tools (spec section 6). Each acts for the caller of its own
 * request (the session may outlive a token) through a token exchanged per
 * call. Nothing updates or moves; the two deletion tools move to the trash,
 * after the user confirms in the client's own dialog (second round, spec §4).
 * `articleParts`: the server stores a part of an article Normattiva splits
 * (G-387 (a), the switch `article_parts`): then a reference with a comma adds
 * the part that holds it, and the two tools that add norms say so.
 */
export interface DossierToolOptions {
  articleParts?: boolean;
  /** Where the tools ask: the web's API unless given (the desktop app's channel). */
  api?: DossierApi;
  surface?: Surface;
  /** Only the reads: a connection made «Solo leggere» in the desktop app. */
  readOnly?: boolean;
}

export function registerDossierTools(server: McpServer, config: McpConfig | null, run: RunTool, asker: Asker, { articleParts = false, api: given, surface = 'web', readOnly = false }: DossierToolOptions = {}): void {
  const api = given ?? webApi(config as McpConfig);
  const app = surface === 'app';
  /** A write tool, registered unless the connection only reads. */
  const writes = (register: () => void) => {
    if (!readOnly) register();
  };
  server.registerTool(
    'lexcraft_elenca_dossier',
    {
      title: 'Elenca i dossier di studio',
      description:
        app
          ? 'I dossier di studio dell’utente, sul computer: id, nome, tipo («studio»), numero di voci. Le pratiche dei clienti non sono qui: si leggono con gli strumenti work_.'
          : 'I dossier di studio dell’utente in LexCraft (web): id, nome, tipo («studio»), numero di voci. Le pratiche dei clienti non sono qui: stanno in LexCraft (app), sul computer.',
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (_args, ctx) =>
      run('lexcraft_elenca_dossier', ctx, async (caller) => {
        const dossiers = await studyDossiers(api, caller, 'dossier:read');
        return data(dossiers.map((d) => ({ id: d.id, nome: d.name, tipo: kindOf(d), voci: d.items?.length ?? 0 })));
      }),
  );

  server.registerTool(
    'lexcraft_leggi_dossier',
    {
      title: 'Leggi le voci di un dossier di studio',
      description:
        'Il tipo del dossier («studio») e le sue voci (id, tipo, titolo, riferimento della norma o della sentenza), senza il testo degli articoli. ' +
        `${app ? 'Anche' : 'Con il permesso «Leggere i testi», anche'} il testo delle note (${NOTE_EXCERPT} caratteri; intera con nota_intera). Il dossier si indica per id o per nome esatto.`,
      inputSchema: z.object({
        dossier: z.string().min(1).max(200).describe('Id del dossier di studio, o il suo nome esatto'),
        nota_intera: z.string().min(1).max(64).optional().describe('Id di una nota da dare intera'),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ dossier, nota_intera }, ctx) =>
      run('lexcraft_leggi_dossier', ctx, async (caller) => {
        // Notes may hold a client's facts: their text leaves only under the texts' scope, which the consent page
        // words with «e le tue note» (G-381 (b)). Without it, a note is its title and what it is about, as before.
        // The server is the gate: it also leaves a note's content out (null) for a grant approved before those words.
        const withText = caller.scopes.includes(TEXT_SCOPE);
        if (nota_intera !== undefined && !withText) throw new ToolError(RECONNECT_FOR_NOTES);
        const found = await findDossier(api, caller, dossier, withText ? `dossier:read ${TEXT_SCOPE}` : 'dossier:read', surface);
        const items = found.items ?? [];
        const whole = nota_intera === undefined ? undefined : items.find((item) => item.id === nota_intera && item.item_type === 'note');
        if (nota_intera !== undefined && !whole) throw new ToolError(`Nessuna nota con id «${nota_intera}» in questo dossier.`);
        if (whole && whole.content === null) throw new ToolError(RECONNECT_FOR_NOTES);
        return data({
          id: found.id,
          nome: found.name,
          tipo: kindOf(found),
          voci: items.map((item) => ({
            id: item.id,
            tipo: item.item_type,
            titolo: item.title,
            // The server names the act in full: two laws in one dossier must never read alike.
            riferimento: item.citation ?? null,
            // An application that registered without a name is still not the user.
            aggiunta_da: item.created_by ? (item.created_by.clientName ?? 'applicazione collegata') : null,
            nota_su: item.about_item_id ?? null,
            // Null from the server: a grant approved before the notes were named; nothing to say for that note.
            ...(withText && item.item_type === 'note' && item.content !== null ? noteText(item, item.id === nota_intera) : {}),
          })),
        });
      }),
  );

  writes(() => {
    server.registerTool(
      'lexcraft_crea_dossier',
      {
        title: 'Crea un dossier di studio',
        description:
          `Crea un dossier di studio su un tema (nome fino a ${MAX_DOSSIER_NAME} caratteri; ${app ? 'le pratiche dei clienti si creano con work_crea_pratica' : 'al massimo 10 al giorno tramite applicazioni collegate; le pratiche dei clienti si creano in LexCraft (app)'}), ` +
          `e nella stessa chiamata vi aggiunge fino a ${MAX_REFERENCES} norme e ${MAX_DECISIONS} sentenze a parole, verificate sulle fonti, e ${MAX_NOTES} note. ` +
          'Per ogni riga non entrata (com’è stata scritta) dice il motivo: non riconosciuto, inesistente, ambiguo (atto intero o più articoli; sentenza: i candidati), ' +
          'non verificabile (fonte assente o corte non ancora letta), già presente. Nessun testo. Una nota non dia per verificata una riga non entrata. ' +
          'Con errore, in_sospeso nomina i passi (norme, sentenze) rimasti senza risposta: le loro righe non sono né entrate né non entrate. ' +
          'Se la chiamata resta senza risposta, cerca il dossier con lexcraft_elenca_dossier prima di ripeterla.' +
          (app ? SOURCES_WORDS : '') +
          (articleParts ? PART_SENTENCE : ''),
        inputSchema: z.object({
          nome: z.string().trim().min(1).max(MAX_DOSSIER_NAME).describe('Il nome del dossier'),
          descrizione: z.string().trim().max(500).optional().describe('Una descrizione facoltativa'),
          riferimenti: z
            .array(reference(200))
            .max(MAX_REFERENCES)
            .optional()
            .describe('Un articolo per riferimento («art. 2043 c.c.»)'),
          sentenze: z
            .array(reference(300))
            .max(MAX_DECISIONS)
            .optional()
            .describe('Corte, numero e anno («Cass. civ., n. 31310/2024»)'),
          note: z
            .array(
              z.object({
                testo: noteSchema(),
                voce: z.string().min(1).max(200).optional().describe('Una delle norme di riferimenti, scritta uguale: la nota è su quell’articolo; senza, sul dossier'),
              }),
            )
            .max(MAX_NOTES)
            .optional(),
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      ({ nome, descrizione, riferimenti = [], sentenze = [], note = [] }, ctx) =>
        run('lexcraft_crea_dossier', ctx, async (caller) => {
          // Before anything is created: a note's voce names one of the norms of this call (a note is about an
          // article, never a decision: apps/server's assertArticleOfDossier).
          const stray = note.findIndex((n) => n.voce !== undefined && !riferimenti.includes(n.voce));
          if (stray >= 0) {
            throw new ToolError(`La voce della nota ${stray + 1} non è uno dei riferimenti di questa chiamata, scritto uguale. Nulla è stato creato.`);
          }
          const created = await api.call<ApiDossier>(caller, 'dossier:write', '/dossiers', {
            method: 'POST',
            body: { name: nome, ...(descrizione ? { description: descrizione } : {}), kind: 'studio' },
            unreachable: maybeWritten('controlla con lexcraft_elenca_dossier se il dossier c’è'),
          });
          const id = encodeURIComponent(created.id);
          // The steps can take minutes (a decision's lookup up to 100 s): a client that asked for progress hears before
          // and after each step and every PROGRESS.heartbeatMs while one runs; one that gave up stops the steps not yet
          // begun. Its answer is lost either way, hence the description's advice. No total: the beats are not counted.
          const progressToken = ctx.mcpReq._meta?.progressToken;
          let progress = 0;
          const notify = async (message: string) => {
            if (progressToken === undefined) return;
            progress += 1;
            await ctx.mcpReq.notify({ method: 'notifications/progress', params: { progressToken, progress, message } })
              .catch(() => undefined);
          };
          const step = async <T>(label: string, body: () => Promise<T>): Promise<T> => {
            await notify(label);
            const beat = progressToken === undefined ? undefined : setInterval(() => void notify(label), PROGRESS.heartbeatMs);
            try {
              return await body();
            } finally {
              clearInterval(beat);
              await notify(`${label}: fatto`);
            }
          };
          const goneAway = () => ctx.mcpReq.signal.aborted;
          await notify('dossier creato');
          const entrate = { norme: 0, sentenze: 0, note: 0 };
          const nonEntrate: RowNotEntered[] = [];
          const notesNotEntered: { nota: number; motivo: string }[] = [];
          // Once the dossier exists nothing is thrown, so its id always reaches the model: a step refused whole leaves
          // the others to run, and the answer says what entered.
          const errors = new Set<string>();
          // The steps that got no answer, for a client that reads the answer as data (mcp-legal-it's citation check):
          // their rows are in neither list, and only this key says which rows those are.
          const pending: ('norme' | 'sentenze')[] = [];
          // A route that gave no answer may still be writing its entries: its rows are never reported as refused (the
          // model would create the dossier again, and a client subtracting them would count them as absent).
          const STILL_LANDING =
            `LexCraft non ha risposto in tempo: il dossier ${created.id} esiste e le sue voci potrebbero essere ancora in arrivo. ` +
            'Controllalo con lexcraft_leggi_dossier; non crearlo di nuovo.';
          const reasonOf = (error: unknown): string => {
            if (error instanceof ToolError) return error.message;
            // Its kind, never its message: it may quote what was asked (G-678 §6 #17).
            console.error(`[mcp] lexcraft_crea_dossier step failed: ${error instanceof Error ? error.name : 'unknown error'}`);
            return 'LexCraft ha avuto un problema in un passo: il dossier è creato, controlla cosa contiene.';
          };
          /**
           * The norms' or the decisions' route, the existing one: the same checks, points and refunds as their own tools.
           * The route's outcomes, or null when it gave no answer and may have added some of them.
           */
          const addAll = async (rows: string[], route: 'norms' | 'decisions'): Promise<ApiOutcome[] | null> => {
            if (rows.length === 0 || goneAway()) return [];
            return step(route === 'norms' ? 'norme' : 'sentenze', async () => {
              try {
                const answer = await api.call<{ results?: ApiOutcome[] }>(caller, 'dossier:write', `/dossiers/${id}/${route}`, {
                  method: 'POST',
                  body: { references: rows },
                });
                return Array.isArray(answer.results) ? answer.results : [];
              } catch (error) {
                if (error instanceof NoAnswer) {
                  errors.add(STILL_LANDING);
                  return null;
                }
                errors.add(reasonOf(error));
                return [];
              }
            });
          };
          // One outcome per row, in order; a row the route did not answer did not enter. A row written exactly as one that
          // entered is not reported «già presente»: its string did enter, and a client subtracting it would lose both.
          const tally = (rows: string[], results: ApiOutcome[] | null, kind: 'norme' | 'sentenze') => {
            if (results === null) {
              pending.push(kind);
              return;
            }
            const entered = new Set<string>();
            rows.forEach((riga, i) => {
              if (results[i]?.outcome === 'added') {
                entrate[kind] += 1;
                entered.add(riga);
              } else if (!(results[i]?.outcome === 'already_present' && entered.has(riga))) {
                nonEntrate.push(notEntered(riga, results[i]));
              }
            });
          };

          const answered = await addAll(riferimenti, 'norms');
          tally(riferimenti, answered, 'norme');
          const normsUncertain = answered === null;
          const norms = answered ?? [];
          // The article each reference names: its own entry, or the one an earlier row of the call added (the first).
          const byCitation = new Map<string, string>();
          for (const r of norms) if (r.outcome === 'added' && r.itemId && r.display && !byCitation.has(r.display)) byCitation.set(r.display, r.itemId);
          const articleOf = (voce: string): string | undefined => {
            const result = norms[riferimenti.indexOf(voce)];
            if (result?.outcome === 'added') return result.itemId;
            if (result?.outcome === 'already_present' && result.display) return byCitation.get(result.display);
            return undefined;
          };
          tally(sentenze, await addAll(sentenze, 'decisions'), 'sentenze');

          for (const [i, { testo, voce }] of note.entries()) {
            if (goneAway()) break;
            const about = voce === undefined ? undefined : articleOf(voce);
            if (voce !== undefined && !about) {
              notesNotEntered.push({ nota: i + 1, motivo: normsUncertain ? STILL_LANDING : 'la sua voce non è entrata' });
              await notify(`nota ${i + 1}: saltata`);
              continue;
            }
            await step(`nota ${i + 1}`, async () => {
              try {
                await api.call(caller, 'dossier:write', `/dossiers/${id}/notes`, {
                  method: 'POST',
                  body: { text: testo, ...(about ? { aboutItemId: about } : {}) },
                });
                entrate.note += 1;
              } catch (error) {
                // Without an answer the note may be there: never told to write it again.
                const motivo = error instanceof NoAnswer ? 'LexCraft non ha risposto: controlla con lexcraft_leggi_dossier se la nota c’è prima di riscriverla.' : reasonOf(error);
                notesNotEntered.push({ nota: i + 1, motivo });
              }
            });
          }
          return data({
            dossier: { id: created.id, nome: created.name, tipo: 'studio' },
            entrate,
            non_entrate: nonEntrate,
            ...(notesNotEntered.length ? { note_non_entrate: notesNotEntered } : {}),
            // Every answer with an error says which steps are pending, [] for none; one without keeps the old shape.
            ...(errors.size ? { errore: [...errors].join(' '), in_sospeso: pending } : {}),
          });
        }),
    );
  });

  writes(() => {
    server.registerTool(
      'lexcraft_aggiungi_norme_dossier',
      {
        title: 'Aggiungi norme a un dossier di studio',
        description:
          `Aggiunge a un dossier di studio da 1 a ${MAX_REFERENCES} norme indicate a parole («art. 2043 c.c.», «art. 2 l. 241/1990»), un articolo per riferimento. ` +
          'Ogni riferimento è verificato sulle fonti: l’esito di ciascuno è aggiunta, già presente, non riconosciuto, inesistente, ambiguo o non verificabile. Non modifica né cancella nulla.' +
          (app ? SOURCES_WORDS : '') +
          (articleParts ? PART_SENTENCE : ''),
        inputSchema: z.object({
          dossier: z.string().min(1).max(200).describe('Id del dossier di studio, o il suo nome esatto'),
          riferimenti: z
            .array(z.string().trim().min(1).max(200))
            .min(1)
            .max(MAX_REFERENCES)
            .describe('I riferimenti, uno per articolo'),
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      ({ dossier, riferimenti }, ctx) =>
        run('lexcraft_aggiungi_norme_dossier', ctx, async (caller) => {
          const found = await findDossier(api, caller, dossier, 'dossier:read', surface);
          const answer = await api.call<{ results: Record<string, unknown>[] }>(caller, 'dossier:write',
            `/dossiers/${encodeURIComponent(found.id)}/norms`,
            { method: 'POST', body: { references: riferimenti }, unreachable: CHECK_DOSSIER },
          );
          return data({ dossier: { id: found.id, nome: found.name }, esiti: answer.results });
        }),
    );
  });

  writes(() => {
    server.registerTool(
      'lexcraft_aggiungi_sentenze_dossier',
      {
        title: 'Aggiungi sentenze e provvedimenti a un dossier di studio',
        description:
          `Aggiunge a un dossier di studio da 1 a ${MAX_DECISIONS} sentenze indicate a parole come le scrive un avvocato («Cass. civ., sez. un., n. 31310/2024», «Corte cost. n. 71/2020», «CGUE, C-634/21», «Cons. Stato, sez. VI, n. 2270/2019», «TAR Lazio, Roma, ord. n. 1234/2020»), una decisione per riferimento. ` +
          'Oggi legge la Corte di cassazione, la Corte costituzionale, la Corte di giustizia e il Tribunale dell’Unione europea (per numero di causa), il Consiglio di Stato, il C.G.A.R.S. e i TAR (senza «ord.» o «decr.» cerca una sentenza; un TAR va indicato con la regione o la sede; i pareri no) e la Corte EDU (ric. n. e data); di un’altra corte risponde quale ha riconosciuto e non la aggiunge. ' +
          'Aggiunge allo stesso modo i provvedimenti del Garante privacy («Garante privacy, provv. 30 marzo 2023, n. 112»; senza numero di registro, «doc. web n. 1712680») e della Consob («delibera Consob n. 23623», «Consob, comunicazione n. 13/25»). ' +
          'Ogni decisione è verificata sulla sua fonte prima di essere salvata: l’esito di ciascuna è aggiunta, già presente, non riconosciuta, corte non supportata, ambigua, inesistente o non verificabile. ' +
          'Una decisione non aggiunta non va riportata in una nota come se fosse verificata. Non modifica né cancella nulla.' +
          (app ? `${SOURCES_WORDS} Le sentenze e i provvedimenti scritti a parole si leggono solo con le fonti sul computer.` : ''),
        inputSchema: z.object({
          dossier: z.string().min(1).max(200).describe('Id del dossier di studio, o il suo nome esatto'),
          sentenze: z
            .array(z.string().trim().min(1).max(300))
            .min(1)
            .max(MAX_DECISIONS)
            .describe('Le sentenze, una per riferimento: corte, numero e anno («Cass. pen., sez. VII, n. 10787/2024»)'),
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      ({ dossier, sentenze }, ctx) =>
        run('lexcraft_aggiungi_sentenze_dossier', ctx, async (caller) => {
          const found = await findDossier(api, caller, dossier, 'dossier:read', surface);
          const answer = await api.call<{ results: (Record<string, unknown> & { candidates?: unknown })[] }>(caller, 'dossier:write',
            `/dossiers/${encodeURIComponent(found.id)}/decisions`,
            { method: 'POST', body: { references: sentenze }, unreachable: CHECK_DOSSIER },
          );
          // `candidates` repeats what `detail` already says in words (it is there for lexcraft_crea_dossier's answer).
          return data({ dossier: { id: found.id, nome: found.name }, esiti: answer.results.map(({ candidates: _, ...rest }) => rest) });
        }),
    );
  });

  writes(() => {
    server.registerTool(
      'lexcraft_aggiungi_nota_dossier',
      {
        title: 'Aggiungi note a un dossier di studio',
        description:
          `Aggiunge da 1 a ${MAX_NOTES} note a un dossier di studio, o a un suo articolo indicato con voce (l’id della voce, da lexcraft_leggi_dossier). ` +
          `Markdown semplice: **grassetto**, titoletti con ##, elenchi con - o 1.; niente HTML; fino a ${MAX_NOTE_LENGTH} caratteri per nota. ` +
          'Le note restano segnate come scritte da questa applicazione. Aggiunge soltanto: non modifica né cancella note.',
        inputSchema: z.object({
          dossier: z.string().min(1).max(200).describe('Id del dossier di studio, o il suo nome esatto'),
          note: z
            .array(
              z.object({
                testo: noteSchema(),
                voce: z.string().min(1).max(64).optional().describe('L’id dell’articolo del dossier a cui si riferisce la nota'),
              }),
            )
            .min(1)
            .max(MAX_NOTES),
        }),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      },
      ({ dossier, note }, ctx) =>
        run('lexcraft_aggiungi_nota_dossier', ctx, async (caller) => {
          const found = await findDossier(api, caller, dossier, 'dossier:read', surface);
          const entrate: { nota: number; id: string; nota_su: string | null }[] = [];
          const nonEntrate: { nota: number; motivo: string }[] = [];
          // One note per request to the server's route (its checks and its daily count of notes); one refused, the rest go on.
          for (const [i, { testo, voce }] of note.entries()) {
            try {
              const created = await api.call<ApiDossierItem>(caller, 'dossier:write',
                `/dossiers/${encodeURIComponent(found.id)}/notes`,
                { method: 'POST', body: { text: testo, ...(voce ? { aboutItemId: voce } : {}) }, unreachable: CHECK_DOSSIER },
              );
              entrate.push({ nota: i + 1, id: created.id, nota_su: created.about_item_id ?? null });
            } catch (error) {
              if (!(error instanceof ToolError)) throw error;
              nonEntrate.push({ nota: i + 1, motivo: error.message });
            }
          }
          // Every note refused for the same reason (the daily limit, a revoked connection): an error, said once.
          const reasons = new Set(nonEntrate.map((n) => n.motivo));
          if (entrate.length === 0 && reasons.size === 1) throw new ToolError([...reasons][0]);
          return data({ dossier: { id: found.id, nome: found.name }, entrate, ...(nonEntrate.length ? { non_entrate: nonEntrate } : {}) });
        }),
    );
  });

  writes(() => {
    server.registerTool(
      'lexcraft_elimina_voci_dossier',
      {
        title: 'Elimina voci da un dossier di studio',
        description:
          `Sposta nel cestino da 1 a ${MAX_DELETIONS} voci di un dossier di studio (gli id da lexcraft_leggi_dossier). ` +
          `Prima chiede conferma all’utente con una finestra che il modello non può compilare; ciò che è eliminato resta ripristinabile da LexCraft per ${TRASH_DAYS} giorni. ` +
          (app ? '' : 'Serve il permesso di eliminare, che l’utente concede nelle impostazioni di LexCraft.'),
        inputSchema: z.object({
          dossier: z.string().min(1).max(200).describe('Id del dossier di studio, o il suo nome esatto'),
          voci: z.array(z.string().min(1).max(64)).min(1).max(MAX_DELETIONS).describe('Gli id delle voci da eliminare'),
        }),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      },
      ({ dossier, voci }, ctx) =>
        run('lexcraft_elimina_voci_dossier', ctx, async (caller) => {
          if (!caller.scopes.includes(DELETE_SCOPE)) throw new ToolError(NO_PERMISSION);
          // Before reading anything: a client that cannot ask, or an answer that came too late, costs nothing (spec §4.1).
          if (!asker.canAsk(ctx, server)) throw new ToolError(CANNOT_ASK);
          const stale = asker.stale(ctx);
          if (stale) return unlessConfirmed(stale);
          const found = await findDossier(api, caller, dossier, 'dossier:read', surface);
          const items = found.items ?? [];
          const wanted = [...new Set(voci)];
          const missing = wanted.filter((id) => !items.some((item) => item.id === id));
          if (missing.length > 0) throw new ToolError(`Voci non trovate in questo dossier: ${missing.join(', ')}. Nulla è stato eliminato.`);
          // The targets are fixed here: the dialog names exactly these, and exactly these are sent.
          const targets = wanted.map((id) => items.find((item) => item.id === id)!);
          const notesStaying = items.filter(
            (item) => item.item_type === 'note' && item.about_item_id && wanted.includes(item.about_item_id) && !wanted.includes(item.id),
          ).length;
          const message = deletionMessage({
            dossierName: found.name,
            dossierId: found.id,
            lines: targets.map((item) => entryLine(item, items)),
            kinds: targets.map((item) => item.item_type),
            total: targets.length,
            attachedNotesStaying: notesStaying,
          });
          // The confirmation is of exactly this: the tool and its arguments, these targets in this order, this text.
          const unconfirmed = unlessConfirmed(
            await asker.confirm(ctx, server, { tool: 'lexcraft_elimina_voci_dossier', args: { dossier, voci }, dossierId: found.id, ids: wanted, message }),
          );
          if (unconfirmed) return unconfirmed;
          // The delete-scoped token is exchanged only now, after the user's Accept.
          const moved = await api.call<{ moved: string[]; notFound: string[] }>(caller, DELETE_SCOPE,
            `/dossiers/${encodeURIComponent(found.id)}/trash-items`,
            { method: 'POST', body: { itemIds: wanted }, notFound: 'Le voci indicate non sono più nel dossier: nulla è stato eliminato.', unreachable: UNREACHABLE_AFTER_CONFIRM },
          );
          return data({ spostate_nel_cestino: moved.moved.length, non_trovate: moved.notFound, ripristinabili_fino_al: restorableUntil() });
        }),
    );
  });

  writes(() => {
    server.registerTool(
      'lexcraft_elimina_dossier',
      {
        title: 'Elimina un dossier di studio',
        description:
          `Sposta nel cestino un intero dossier di studio con le sue voci e i suoi compiti. Prima chiede conferma all’utente con una finestra che il modello non può compilare; ` +
          `il dossier resta ripristinabile da LexCraft per ${TRASH_DAYS} giorni.${app ? '' : ' Serve il permesso di eliminare, che l’utente concede nelle impostazioni di LexCraft.'}`,
        inputSchema: z.object({ dossier: z.string().min(1).max(200).describe('Id del dossier di studio, o il suo nome esatto') }),
        annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      },
      ({ dossier }, ctx) =>
        run('lexcraft_elimina_dossier', ctx, async (caller) => {
          if (!caller.scopes.includes(DELETE_SCOPE)) throw new ToolError(NO_PERMISSION);
          // Before reading anything: a client that cannot ask, or an answer that came too late, costs nothing (spec §4.1).
          if (!asker.canAsk(ctx, server)) throw new ToolError(CANNOT_ASK);
          const stale = asker.stale(ctx);
          if (stale) return unlessConfirmed(stale);
          const found = await findDossier(api, caller, dossier, 'dossier:read', surface);
          const items = found.items ?? [];
          const taskCount = found.task_count ?? 0;
          const message = deletionMessage({ dossierName: found.name, dossierId: found.id, lines: items.map((item) => entryLine(item, items)), kinds: items.map((item) => item.item_type), total: items.length, wholeDossier: true, tasks: taskCount });
          const itemIds = items.map((item) => item.id);
          const unconfirmed = unlessConfirmed(
            await asker.confirm(ctx, server, { tool: 'lexcraft_elimina_dossier', args: { dossier }, dossierId: found.id, ids: itemIds, tasks: taskCount, message }),
          );
          if (unconfirmed) return unconfirmed;
          // The entries and the number of tasks shown travel with the move: the server refuses it if the dossier changed meanwhile.
          const moved = await api.call<{ itemCount: number; taskCount?: number }>(caller, DELETE_SCOPE, `/dossiers/${encodeURIComponent(found.id)}/trash`, {
            method: 'POST',
            body: { itemIds, taskCount },
            unreachable: UNREACHABLE_AFTER_CONFIRM,
          });
          return data({ dossier_nel_cestino: found.name, voci: moved.itemCount, compiti: moved.taskCount ?? taskCount, ripristinabili_fino_al: restorableUntil() });
        }),
    );
  });

  // The online quota of connected applications: the desktop app has none.
  if (!app) {
    server.registerTool(
      'lexcraft_stato_account',
      {
        title: 'Stato dell’account',
        description: 'Quanto resta della quota giornaliera delle applicazioni collegate, e quando si rinnova.',
        inputSchema: z.object({}),
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      },
      (_args, ctx) =>
        run('lexcraft_stato_account', ctx, async (caller) => {
          const quota = await api.call<Record<string, unknown>>(caller, 'dossier:read', '/oauth/quota');
          return data(quota);
        }),
    );
  }
}

/** What a tool reads of its request: who is calling (set by the endpoint for this very request) and whether the call was cancelled. */
export interface ToolContext {
  http?: { authInfo?: AuthInfo };
  mcpReq: { signal: AbortSignal };
}

/** What a tool answers: its result or, for a deletion that waits for the user, the question (MCP 2026-07-28). */
export type ToolAnswer = CallToolResult | InputRequiredResult;

/** Runs a tool for the caller of this request (from the SDK's context), logging the outcome. */
export type RunTool = (
  tool: string,
  ctx: ToolContext,
  body: (caller: Caller) => Promise<ToolAnswer>,
) => Promise<ToolAnswer>;

/** Whether a tool's answer is the question to the user rather than a result. */
export const isQuestion = (answer: ToolAnswer): answer is InputRequiredResult => isInputRequiredResult(answer);
