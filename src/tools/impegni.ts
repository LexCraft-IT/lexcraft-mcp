import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { McpConfig } from '../config.js';
import { ToolError } from '../errors.js';
import { callApi } from '../exchange.js';
import { canAsk, confirmWithUser, impegnoDeletionMessage } from '../confirm.js';
import { CANNOT_ASK, DELETE_SCOPE, NOT_CONFIRMED, NO_PERMISSION, data, restorableUntil, type RunTool } from './dossier.js';

/**
 * The impegni (tasks, hearings, terms, checks), the way the app's interface names them: `tipo` (compito, udienza,
 * termine, verifica), titolo, priorita 1-4 (1 the most urgent), etichette, responsabile, pratica and procedimento
 * (codes), data and ora or a date computed by a rule (origine and regola), ripetizione. Spec
 * `docs/superpowers/specs/2026-12-04-mcp-impegni-design.md`; over lexcraft-core's `/api/work/impegni`, which exists only
 * in the desktop app's local mode (404 online), hence the `work` switch of `GET /features` (`src/features.ts`).
 *
 * The first tools that update: `omnilex_modifica_impegno` is the app's own edit, one transaction in the core, and an
 * event's edit is versioned (the caller passes the `versione` it read). Deleting goes to the trash after the user's
 * confirmation, as the dossiers' deletions do. A title may name a client: no error, no log and no dialog here repeats one.
 */
export const WORK_READ = 'work:read';
export const WORK_WRITE = 'work:write';

export const IMPEGNI_TOOL_SCOPES: Record<string, string[]> = {
  omnilex_crea_impegno: [WORK_WRITE],
  // Reads the impegno first (its kind and the event's version), then writes.
  omnilex_modifica_impegno: [WORK_READ, WORK_WRITE],
  omnilex_completa_impegno: [WORK_READ, WORK_WRITE],
  // content:delete is checked by the tool itself, live, so that it can say how to turn it on.
  omnilex_elimina_impegno: [WORK_READ],
  omnilex_elenca_impegni: [WORK_READ],
};

const TIPI = ['compito', 'udienza', 'termine', 'verifica'] as const;
type Tipo = (typeof TIPI)[number];
const KIND_OF: Record<Tipo, string> = { compito: 'task', udienza: 'hearing', termine: 'deadline', verifica: 'check' };
const TIPO_OF: Record<string, Tipo> = { task: 'compito', hearing: 'udienza', deadline: 'termine', check: 'verifica' };

const RIPETIZIONI = ['giornaliera', 'giorni_lavorativi', 'settimanale', 'mensile', 'annuale'] as const;
const RRULE_OF: Record<(typeof RIPETIZIONI)[number], string> = {
  giornaliera: 'FREQ=DAILY',
  giorni_lavorativi: 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR',
  settimanale: 'FREQ=WEEKLY',
  mensile: 'FREQ=MONTHLY',
  annuale: 'FREQ=YEARLY',
};
const RIPETIZIONE_OF = Object.fromEntries(Object.entries(RRULE_OF).map(([name, rule]) => [rule, name]));

/** Listed rows at most; a year of a busy firm is more than a model should read at once. */
export const MAX_LISTED = 200;

const NOT_FOUND = 'Non trovato: nessun impegno con questo id (non esiste, o è già nel cestino).';
const NOT_FOUND_ON_CREATE = 'Non trovato: la pratica, il procedimento o il dossier indicati non esistono, oppure questo LexCraft non ha gli impegni (li ha l’app desktop).';
const NOT_FOUND_ON_LIST = 'Gli impegni non sono disponibili su questo LexCraft (li ha l’app desktop).';
const WRITE_UNREACHABLE = 'LexCraft non ha risposto e l’operazione potrebbe essere avvenuta: controlla con omnilex_elenca_impegni prima di riprovare.';
const DELETE_UNREACHABLE = 'LexCraft non ha risposto e non so se l’eliminazione è avvenuta: controlla il cestino di LexCraft prima di riprovare.';
const STALE = 'L’impegno è cambiato dopo la tua lettura: rileggilo con omnilex_elenca_impegni (id) e riprova.';

interface ApiTask {
  id: string;
  title: string;
  description: string | null;
  priority: number;
  labels: string[];
  dossier_id: string | null;
  planned_date: string | null;
  planned_time: string | null;
  due_date: string | null;
  due_time: string | null;
  recurrence: string | null;
  recurrence_from: string;
  completed_at: string | null;
  responsible?: string | null;
}
interface ApiEvent {
  code: string;
  proceeding: string;
  practice: string;
  type: string;
  title: string;
  time: string | null;
  origin: string | null;
  rule: string | null;
  effectiveDate: string | null;
  responsible: string | null;
  status: string;
  open: boolean;
  version: number;
  /** The task that IS the event, when it was made as an impegno; null for an event born in the register. */
  impegno: { id: string; priority: number; labels: string[]; recurrence: string | null; recurrenceFrom: string } | null;
}
interface ApiPair {
  task: ApiTask;
  event: ApiEvent | null;
}

/** An object without its empty values: results are compact JSON text. */
const compact = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0)));

const repeats = (rule: string | null | undefined, from: string | undefined) =>
  rule ? { ripetizione: RIPETIZIONE_OF[rule] ?? rule, ripetizione_da: from } : {};

function fromTask(task: ApiTask, whole: boolean) {
  return compact({
    id: task.id,
    tipo: 'compito',
    titolo: task.title,
    priorita: task.priority,
    etichette: task.labels,
    ...(whole ? { descrizione: task.description } : {}),
    responsabile: task.responsible,
    data: task.planned_date,
    ora: task.planned_time,
    scadenza: task.due_date,
    scadenza_ora: task.due_time,
    dossier: task.dossier_id,
    ...repeats(task.recurrence, task.recurrence_from),
    completato: task.completed_at ? true : undefined,
  });
}

/** An event as the impegno it is; `task` is its task when the answer carries it whole. */
function fromEvent(event: ApiEvent, task?: ApiTask) {
  const own = task ?? event.impegno;
  const rule = task ? task.recurrence : event.impegno?.recurrence;
  const from = task ? task.recurrence_from : event.impegno?.recurrenceFrom;
  return compact({
    id: task?.id ?? event.impegno?.id ?? null,
    tipo: TIPO_OF[event.type] ?? event.type,
    titolo: event.title,
    priorita: task ? task.priority : event.impegno?.priority,
    etichette: task ? task.labels : event.impegno?.labels,
    ...(task ? { descrizione: task.description } : {}),
    responsabile: event.responsible,
    data: event.effectiveDate,
    ora: event.time,
    pratica: event.practice,
    procedimento: event.proceeding,
    codice: event.code,
    versione: event.version,
    origine: event.origin,
    regola: event.rule,
    ...repeats(rule, from),
    stato: event.status,
    aperto: event.open,
    // An event with no task of its own (born in the register) has no id to edit or close it by here.
    gestibile: own ? undefined : false,
  });
}

const fromPair = (pair: ApiPair, whole = true) => (pair.event ? fromEvent(pair.event, pair.task) : fromTask(pair.task, whole));

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Una data si scrive AAAA-MM-GG');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Un’ora si scrive HH:MM');
const ID = z.string().min(1).max(64);

const fields = {
  titolo: z.string().trim().min(1).max(300),
  descrizione: z.string().max(10_000),
  priorita: z.number().int().min(1).max(4).describe('Da 1 (la più urgente) a 4'),
  etichette: z.array(z.string().trim().min(1).max(50)).max(20),
  responsabile: z.string().trim().min(1).max(300).describe('Un nome dell’elenco dello studio'),
  pratica: z.string().regex(/^P-\d{3,}$/, 'Codice pratica, per esempio P-001').describe('Codice della pratica (P-001), per udienza, termine e verifica'),
  procedimento: z.string().regex(/^P-\d{3,}-[A-Z]{1,4}$/, 'Codice procedimento, per esempio P-001-A').describe('Codice del procedimento (P-001-A)'),
  origine: z.string().regex(/^E-\d{4,}$/, 'Codice evento, per esempio E-0001').describe('Codice dell’evento da cui si calcola la data (con regola)'),
  regola: z.string().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/, 'Codice regola').describe('Codice della regola di calcolo (con origine)'),
  ripetizione: z.enum(RIPETIZIONI).describe('Solo per compito e verifica: un’udienza non si ripete, un termine si calcola una volta'),
  ripetizione_da: z.enum(['pianificata', 'completamento']).describe('La ripetizione parte dalla data pianificata o dal completamento'),
};

/** The impegno's own fields, as the core names them, from the ones both create and update take. */
function commonBody(a: {
  titolo?: string;
  descrizione?: string | null;
  priorita?: number;
  etichette?: string[];
  responsabile?: string | null;
  ripetizione?: (typeof RIPETIZIONI)[number] | null;
  ripetizione_da?: 'pianificata' | 'completamento';
}): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (a.titolo !== undefined) body.title = a.titolo;
  if (a.descrizione !== undefined) body.description = a.descrizione;
  if (a.priorita !== undefined) body.priority = a.priorita;
  if (a.etichette !== undefined) body.labels = a.etichette;
  if (a.responsabile !== undefined) body.responsible = a.responsabile;
  if (a.ripetizione !== undefined) body.recurrence = a.ripetizione === null ? null : RRULE_OF[a.ripetizione];
  if (a.ripetizione_da !== undefined) body.recurrenceFrom = a.ripetizione_da;
  return body;
}

const refuse = (reason: string): never => {
  throw new ToolError(reason);
};

/** Reads an impegno by its id (the task's), with its event; the 404 says there is none. */
const readPair = (config: McpConfig, caller: Parameters<Parameters<RunTool>[2]>[0], id: string) =>
  callApi<ApiPair>(config, caller, WORK_READ, `/work/impegni/${encodeURIComponent(id)}`, { notFound: NOT_FOUND });

export function registerImpegniTools(server: McpServer, config: McpConfig, run: RunTool): void {
  server.registerTool(
    'omnilex_crea_impegno',
    {
      title: 'Crea un impegno',
      description:
        'Crea un impegno: compito, udienza, termine o verifica. Udienza, termine e verifica stanno in un procedimento (procedimento, o pratica se ne ha uno solo) ' +
        'e hanno una data scritta (data, ora) oppure calcolata (origine e regola). Il compito ha data, ora, scadenza, e un dossier a scelta. ' +
        'L’udienza nasce con priorità 1. Solo compito e verifica si ripetono.',
      inputSchema: {
        tipo: z.enum(TIPI),
        titolo: fields.titolo,
        descrizione: fields.descrizione.optional(),
        priorita: fields.priorita.optional(),
        etichette: fields.etichette.optional(),
        responsabile: fields.responsabile.optional(),
        data: day.optional().describe('La data dell’impegno (per un compito, quella pianificata)'),
        ora: time.optional(),
        scadenza: day.optional().describe('Solo compito'),
        scadenza_ora: time.optional().describe('Solo compito'),
        dossier: ID.optional().describe('Solo compito: l’id di un dossier, da omnilex_elenca_dossier'),
        pratica: fields.pratica.optional(),
        procedimento: fields.procedimento.optional(),
        origine: fields.origine.optional(),
        regola: fields.regola.optional(),
        ripetizione: fields.ripetizione.optional(),
        ripetizione_da: fields.ripetizione_da.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (a, extra) =>
      run('omnilex_crea_impegno', extra, async (caller) => {
        const body: Record<string, unknown> = { kind: KIND_OF[a.tipo], ...commonBody(a) };
        if (a.tipo === 'compito') {
          if (a.pratica || a.procedimento || a.origine || a.regola) refuse('Un compito non sta in un procedimento e non si calcola: sono cose di udienza, termine e verifica.');
          if (a.data !== undefined) body.plannedDate = a.data;
          if (a.ora !== undefined) body.plannedTime = a.ora;
          if (a.scadenza !== undefined) body.dueDate = a.scadenza;
          if (a.scadenza_ora !== undefined) body.dueTime = a.scadenza_ora;
          if (a.dossier !== undefined) body.dossierId = a.dossier;
        } else {
          if (a.scadenza || a.scadenza_ora || a.dossier) refuse('La scadenza e il dossier sono del compito: udienza, termine e verifica hanno la data dell’evento e la pratica del procedimento.');
          if (!a.procedimento && !a.pratica) refuse('Indica il procedimento (o la pratica, se ne ha uno solo).');
          if (a.procedimento) body.proceeding = a.procedimento;
          if (a.pratica) body.practice = a.pratica;
          if (a.data && (a.origine || a.regola)) refuse('Indica la data scritta (data) oppure la data calcolata (origine e regola), non entrambe.');
          if (a.data) body.event = { date: a.data, ...(a.ora ? { time: a.ora } : {}) };
          else if (a.origine && a.regola) {
            if (a.ora) refuse('L’ora si indica solo con una data scritta a mano.');
            body.event = { origin: a.origine, rule: a.regola };
          } else if (a.origine || a.regola) refuse('Una data calcolata ha bisogno sia dell’origine sia della regola.');
          else refuse('Indica la data (data, e ora) oppure calcolala (origine e regola).');
        }
        const created = await callApi<ApiPair>(config, caller, WORK_WRITE, '/work/impegni', {
          method: 'POST',
          body,
          notFound: NOT_FOUND_ON_CREATE,
          unreachable: WRITE_UNREACHABLE,
        });
        return data({ impegno: fromPair(created) });
      }),
  );

  server.registerTool(
    'omnilex_modifica_impegno',
    {
      title: 'Modifica un impegno',
      description:
        'Modifica un impegno (l’id da omnilex_crea_impegno o omnilex_elenca_impegni), come la modifica dell’app: in una sola operazione. ' +
        'Per udienza, termine e verifica la data è quella dell’evento, che è versionato: se cambi titolo, responsabile, data, ora, origine o regola passa la versione letta con omnilex_elenca_impegni (id). ' +
        'null toglie un valore. Solo compito: scadenza, scadenza_ora. Il tipo non cambia.',
      inputSchema: {
        id: ID.describe('L’id dell’impegno'),
        versione: z.number().int().min(1).optional().describe('La versione dell’evento letta con omnilex_elenca_impegni (id): serve a udienza, termine e verifica'),
        titolo: fields.titolo.optional(),
        descrizione: fields.descrizione.nullable().optional(),
        priorita: fields.priorita.optional(),
        etichette: fields.etichette.optional(),
        responsabile: fields.responsabile.nullable().optional(),
        data: day.nullable().optional(),
        ora: time.nullable().optional(),
        scadenza: day.nullable().optional(),
        scadenza_ora: time.nullable().optional(),
        origine: fields.origine.nullable().optional(),
        regola: fields.regola.nullable().optional(),
        ripetizione: fields.ripetizione.nullable().optional(),
        ripetizione_da: fields.ripetizione_da.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ id, versione, data: date, ora, scadenza, scadenza_ora, origine, regola, ...rest }, extra) =>
      run('omnilex_modifica_impegno', extra, async (caller) => {
        const current = await readPair(config, caller, id);
        const body: Record<string, unknown> = commonBody(rest);
        if (!current.event) {
          // A plain task: its own dates, nothing of an event.
          if (origine || regola) refuse('Un compito non si calcola da un evento: origine e regola sono di udienza, termine e verifica.');
          if (date !== undefined) body.plannedDate = date;
          if (ora !== undefined) body.plannedTime = ora;
          if (scadenza !== undefined) body.dueDate = scadenza;
          if (scadenza_ora !== undefined) body.dueTime = scadenza_ora;
        } else {
          if (scadenza !== undefined || scadenza_ora !== undefined) refuse('La scadenza è del compito: la data di udienza, termine e verifica è quella dell’evento (data, ora).');
          const event: Record<string, unknown> = {};
          if (date !== undefined) event.date = date;
          if (ora !== undefined) event.time = ora;
          if (origine !== undefined) event.origin = origine;
          if (regola !== undefined) event.rule = regola;
          // The event takes the title and the responsible too (the core writes them with it): all of these are versioned.
          const touchesEvent = Object.keys(event).length > 0 || rest.titolo !== undefined || rest.responsabile !== undefined;
          if (touchesEvent) {
            if (versione === undefined) refuse('L’evento è versionato: indica `versione`, quella letta con omnilex_elenca_impegni (id).');
            if (versione !== current.event.version) refuse(STALE);
            body.event = { version: versione, ...event };
          }
        }
        if (Object.keys(body).length === 0) refuse('Niente da modificare: indica almeno un campo.');
        const updated = await callApi<ApiPair>(config, caller, WORK_WRITE, `/work/impegni/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body,
          notFound: NOT_FOUND,
          unreachable: WRITE_UNREACHABLE,
          // A stale version, a date that is the event's, a computation refused: rules of the data's state.
          conflictIsState: true,
        });
        return data({ impegno: fromPair(updated) });
      }),
  );

  server.registerTool(
    'omnilex_completa_impegno',
    {
      title: 'Completa un impegno',
      description:
        'Completa un impegno (l’id da omnilex_elenca_impegni). Un compito che si ripete passa alla data successiva: indica data, quella della ricorrenza che spunti; sempre ferma la ripetizione. ' +
        'Un’udienza si segna tenuta: serve l’esito (esito), e si può fissare la prossima (prossima_udienza). Termine e verifica si segnano fatti (data: il giorno, di default oggi); una verifica che si ripete ne crea la prossima.',
      inputSchema: {
        id: ID.describe('L’id dell’impegno'),
        versione: z.number().int().min(1).optional().describe('La versione dell’evento, se l’hai letta: la chiusura fallisce se è cambiato'),
        data: day.optional(),
        sempre: z.boolean().optional().describe('Solo compito che si ripete: completalo per sempre'),
        esito: z.string().trim().min(1).max(10_000).optional().describe('Solo udienza: l’esito'),
        prossima_udienza: z
          .object({ data: day, ora: time.optional() })
          .strict()
          .optional()
          .describe('Solo udienza: la prossima, con lo stesso titolo'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    ({ id, versione, data: date, sempre, esito, prossima_udienza }, extra) =>
      run('omnilex_completa_impegno', extra, async (caller) => {
        const current = await readPair(config, caller, id);
        const body: Record<string, unknown> = {};
        const type = current.event?.type;
        if (!current.event) {
          if (esito !== undefined || prossima_udienza) refuse('L’esito e la prossima udienza sono di un’udienza.');
          if (current.task.recurrence && current.task.planned_date) {
            if (!date) refuse(`Questo compito si ripete: indica \`data\`, la data della ricorrenza che spunti (ora è il ${current.task.planned_date}).`);
            body.plannedDate = date;
            if (sempre) body.forever = true;
          }
        } else {
          if (sempre) refuse(type === 'check' ? 'Per fermare una verifica che si ripete togli la ripetizione con omnilex_modifica_impegno (ripetizione: null), poi completala.' : 'Solo un compito che si ripete si completa per sempre.');
          const event: Record<string, unknown> = {};
          if (versione !== undefined) {
            if (versione !== current.event.version) refuse(STALE);
            event.version = versione;
          }
          if (type === 'hearing') {
            if (date) refuse('Un’udienza si segna tenuta nel giorno dell’udienza: `data` non serve.');
            if (esito !== undefined) event.outcome = esito;
            if (prossima_udienza) event.nextHearing = { date: prossima_udienza.data, ...(prossima_udienza.ora ? { time: prossima_udienza.ora } : {}) };
          } else {
            if (esito !== undefined || prossima_udienza) refuse('L’esito e la prossima udienza sono di un’udienza.');
            if (date) event.date = date;
          }
          if (Object.keys(event).length > 0) body.event = event;
        }
        const done = await callApi<{
          task: ApiTask;
          recurred?: { plannedDate: string } | null;
          // The event's closing: for a hearing `{ event, nextHearing }`, for a term or a check the event with `nextCheck`.
          event?: { nextHearing?: { code: string; effectiveDate: string | null } | null; nextCheck?: string | null };
        }>(config, caller, WORK_WRITE, `/work/impegni/${encodeURIComponent(id)}/complete`, {
          method: 'POST',
          body,
          notFound: NOT_FOUND,
          unreachable: WRITE_UNREACHABLE,
          // «Già chiuso», «è già passato alla data successiva»: the state of the data, not a retry.
          conflictIsState: true,
        });
        return data(
          compact({
            completato: id,
            tipo: current.event ? (TIPO_OF[current.event.type] ?? current.event.type) : 'compito',
            prossima_data: done.recurred?.plannedDate,
            prossima_udienza: done.event?.nextHearing ? compact({ codice: done.event.nextHearing.code, data: done.event.nextHearing.effectiveDate }) : undefined,
            prossima_verifica: done.event?.nextCheck,
          }),
        );
      }),
  );

  server.registerTool(
    'omnilex_elimina_impegno',
    {
      title: 'Elimina un impegno',
      description:
        'Sposta nel cestino un impegno (l’id da omnilex_elenca_impegni): per udienza, termine e verifica, con il suo evento in calendario. ' +
        'Prima chiede conferma all’utente con una finestra che il modello non può compilare; resta ripristinabile da LexCraft per 30 giorni. ' +
        'Serve il permesso di eliminare, che l’utente concede nelle impostazioni di LexCraft.',
      inputSchema: { id: ID.describe('L’id dell’impegno') },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ id }, extra) =>
      run('omnilex_elimina_impegno', extra, async (caller) => {
        if (!caller.scopes.includes(DELETE_SCOPE)) throw new ToolError(NO_PERMISSION);
        // Before reading anything: a client that cannot ask costs nothing.
        if (!canAsk(server)) throw new ToolError(CANNOT_ASK);
        const found = await readPair(config, caller, id);
        // What the dialog names comes from the stored kind, date and code only: never the title.
        const message = impegnoDeletionMessage({
          kind: found.event?.type ?? 'task',
          date: found.event ? found.event.effectiveDate : (found.task.planned_date ?? found.task.due_date),
          eventCode: found.event?.code,
        });
        const answer = await confirmWithUser(server, message, { relatedRequestId: extra.requestId, timeoutMs: config.confirmationTimeoutMs, signal: extra.signal });
        if (answer === 'unsupported') throw new ToolError(CANNOT_ASK);
        if (answer !== 'confirmed') return data({ esito: 'annullata', messaggio: NOT_CONFIRMED[answer] });
        // The delete-scoped token is exchanged only now, after the user's Accept.
        await callApi<{ id: string }>(config, caller, DELETE_SCOPE, `/work/impegni/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          notFound: 'L’impegno non c’è più: nulla è stato eliminato.',
          unreachable: DELETE_UNREACHABLE,
          conflictIsState: true,
        });
        return data({
          impegno_nel_cestino: id,
          tipo: found.event ? (TIPO_OF[found.event.type] ?? found.event.type) : 'compito',
          ripristinabili_fino_al: restorableUntil(),
        });
      }),
  );

  server.registerTool(
    'omnilex_elenca_impegni',
    {
      title: 'Elenca gli impegni',
      description:
        `Gli impegni in un intervallo di date (da, a: al più un anno), oppure i compiti senza data (senza_data), oppure uno solo per intero (id). Al più ${MAX_LISTED} righe. ` +
        'Per ogni impegno: id, tipo, data, e per udienza, termine e verifica codice e versione dell’evento. Un evento senza id non si gestisce da qui.',
      inputSchema: {
        da: day.optional(),
        a: day.optional(),
        senza_data: z.boolean().optional().describe('I compiti senza data'),
        id: ID.optional().describe('Un impegno per intero, con la descrizione'),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ da, a, senza_data, id }, extra) =>
      run('omnilex_elenca_impegni', extra, async (caller) => {
        const modes = [id !== undefined, senza_data === true, da !== undefined || a !== undefined].filter(Boolean).length;
        if (modes !== 1) refuse('Indica una cosa sola: un intervallo (da e a), senza_data, oppure un id.');
        if (id !== undefined) return data({ impegno: fromPair(await readPair(config, caller, id)) });
        if (senza_data === true) {
          const undated = await callApi<{ tasks: ApiTask[] }>(config, caller, WORK_READ, '/work/impegni?undated=true', { notFound: NOT_FOUND_ON_LIST });
          const rows = undated.tasks.map((task) => fromTask(task, false));
          return data({ senza_data: rows.slice(0, MAX_LISTED), ...(rows.length > MAX_LISTED ? { altri: rows.length - MAX_LISTED } : {}) });
        }
        if (!da || !a) refuse('Un intervallo ha bisogno di da e a.');
        const range = await callApi<{ from: string; to: string; tasks: ApiTask[]; events: ApiEvent[] }>(
          config,
          caller,
          WORK_READ,
          `/work/impegni?${new URLSearchParams({ from: da as string, to: a as string })}`,
          { notFound: NOT_FOUND_ON_LIST },
        );
        const rows = [
          ...range.events.map((event) => ({ day: event.effectiveDate ?? '', row: fromEvent(event) })),
          ...range.tasks.map((task) => ({ day: task.planned_date ?? task.due_date ?? '', row: fromTask(task, false) })),
        ]
          .sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0))
          .map(({ row }) => row);
        return data({ da: range.from, a: range.to, impegni: rows.slice(0, MAX_LISTED), ...(rows.length > MAX_LISTED ? { altri: rows.length - MAX_LISTED } : {}) });
      }),
  );
}
