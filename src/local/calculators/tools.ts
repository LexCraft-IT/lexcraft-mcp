import { AjvJsonSchemaValidator } from '@modelcontextprotocol/server/validators/ajv';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Core } from '../core.js';
import type { Bundle, TableDates } from './bundle.js';
import { EngineFailed, type Engine, type EngineResult } from './engine.js';
import { calculatorSearch } from './search.js';
import { tooLarge } from './limits.js';

/**
 * The lawyer's calculators behind three tools (G-872; lexcraft-core's spec `2026-12-21-app-calculators-design.md` §4):
 * one finds the few that fit, one runs one, one runs the four that write a file. Listed one by one, the 171 would take
 * some 146,000 tokens of every session. Which are on is asked of the app at each call, so a switch holds at once; a name
 * that is off, unknown or of the network is refused here, before any process is started.
 */
export const CALCULATORS_PATH = '/__lexcraft/mcp/calculators';
const WHERE = 'LexCraft, Impostazioni → Calcolatori per la tua IA';
/** How many come back with their arguments: a definition is some 2 KB. */
export const SHOWN = 4;

interface AppCalculator {
  name: string;
  title: string;
  line: string;
  group: string;
  on: boolean;
  writes: boolean;
  superseded: boolean;
}
interface State {
  tools: AppCalculator[];
  folder: string | null;
}

/** The app's answer, as far as it can be used: null when this app has no calculators (an older one answers 404). */
export function parseState(body: unknown, bundle: Bundle): State | null {
  const raw = body as { tools?: unknown; folder?: unknown } | null;
  if (!Array.isArray(raw?.tools)) return null;
  // Only what the bundled version has: its catalogue names no tool of the network.
  const tools = (raw.tools as AppCalculator[]).filter((tool) => typeof tool?.name === 'string' && bundle.definitions.has(tool.name));
  return tools.length > 0 ? { tools, folder: typeof raw.folder === 'string' ? raw.folder : null } : null;
}

export const CALCULATOR_INSTRUCTIONS =
  ' Calcolatori: per ogni importo, termine, scadenza, interesse, compenso, imposta, quota, pena, sanzione o soglia, e per la bozza di un atto, chiama SEMPRE prima lexcraft_cerca_calcolatore, anche se sai già la risposta, ' +
  'poi lexcraft_usa_calcolatore; non rispondere a memoria. Di’ all’utente quale calcolatore hai usato, con quali dati e fino a quando valgono le tabelle. Se non ce n’è uno adatto, dillo.';

const text = (...values: string[]): CallToolResult => ({ content: values.map((value) => ({ type: 'text', text: value })) });
const failure = (value: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text: value }] });
const day = (iso: string) => iso.split('-').reverse().join('/');

/** mcp-legal-it's states of a table (3.0.1), in the lawyer's words; one it adds later is still a warning. */
const STATES: Record<string, string> = {
  scaduta: 'ATTENZIONE, periodo finito, da verificare',
  periodo_non_coperto: 'ATTENZIONE, non arrivano al periodo chiesto',
  non_verificata: 'ATTENZIONE, provenienza non verificata: controlla la fonte',
};

/**
 * «tassi legali: valide fino al 31/12/2027», for each table a calculation read. Whether one is out of date is
 * mcp-legal-it's to say, for the period asked: a sum on 2026 made in 2027 rests on a table that is good for it.
 */
export function tableNotes(names: readonly string[], tables: ReadonlyMap<string, TableDates>, warnings: EngineResult['warnings'] = []): string[] {
  return [...new Set([...names, ...warnings.map((warning) => warning.table)])].map((name) => {
    const dates = tables.get(name);
    const when = dates?.until ? `valide fino al ${day(dates.until)}` : dates?.updated ? `aggiornate al ${day(dates.updated)}` : 'senza data';
    const warning = warnings.find((entry) => entry.table === name);
    return `${name.replaceAll('_', ' ')}: ${when}${warning ? ` (${STATES[warning.state] ?? 'ATTENZIONE, da verificare'})` : ''}`;
  });
}

const GRADES: Record<string, string> = {
  INDICATIVO: 'Questo risultato è indicativo: orienta, ma va verificato prima di usarlo in un atto.',
  STIMATO: 'Questo risultato è solo una stima, un ordine di grandezza: non usarlo in un atto senza verificarlo.',
};

/** What a calculator declares of itself: the paragraph after «Precisione:» in its description, on one line. */
function declared(description: string): string {
  const found = /^[ \t]*Precisione:[ \t]*([\s\S]*?)(?=\n[ \t]*\n|\n[ \t]*(?:Vigenza|Usa questo|NON usare|Chaining|Regime|Args|Nota|Fonte)\b|$(?![\s\S]))/m.exec(description);
  return found ? found[1].replace(/\s+/g, ' ').trim() : '';
}

/**
 * The sentence a result worth less than exact always carries, whatever the AI asked or accepted. mcp-legal-it says the
 * grade in three places, and each counts: beside the answer (`grade`, for the state of its tables), in the answer's own
 * words («Risultato INDICATIVO»: an index not out yet), in the calculator's description, which may be exact for a part
 * alone («ESATTO per …; INDICATIVO per …»): that part is then told in its words. Null for an exact one.
 */
export function gradeSentence(grade: EngineResult['grade'], description: string, answer = ''): string | null {
  const itself = declared(description);
  const first = /^[A-ZÀ-Ý]+/.exec(itself)?.[0] ?? 'ESATTO';
  // Its capitals are its convention: «spese vive stimate» in a sentence is no grade.
  const written = /\bSTIMAT[OA]\b/.test(answer) ? 'STIMATO' : /\bINDICATIV[OA]\b/.test(answer) ? 'INDICATIVO' : 'ESATTO';
  const order = ['ESATTO', 'INDICATIVO', 'STIMATO'];
  // A grade that is not one of the three is still less than exact.
  const rank = (value: string) => (order.includes(value) ? order.indexOf(value) : 2);
  const worth = Math.max(rank(grade?.effective ?? first), rank(written));
  if (worth > 0) return `${GRADES[order[worth]]}${grade ? ' Vale meno di quanto il calcolatore dà di solito, per lo stato delle sue tabelle.' : ''}`;
  const part = /\b(?:INDICATIVO|STIMATO)\b[^.;]*/.exec(itself)?.[0].trim();
  return part ? `Questo risultato può essere esatto solo in parte. Il calcolatore avverte: “${part.slice(0, 300)}”.` : null;
}

/**
 * mcp-legal-it says some refusals as an answer: `{ "errore": … }`, or «Errore di validazione: …». Null when it is a sum.
 * Where `errore` is a code (`dati_non_affidabili`) the reason is in `messaggio`; its `come_sbloccare` speaks to who keeps
 * the tables, and only the lower grade it would grant is told, for the lawyer to accept.
 */
export function saidError(answer: string): string | null {
  if (/^Errore\b/.test(answer)) return answer;
  let body: { errore?: unknown; messaggio?: unknown; come_sbloccare?: unknown; valori_ammessi?: unknown; valido?: unknown } | null;
  try {
    body = JSON.parse(answer) as typeof body;
  } catch {
    return null;
  }
  // «valido: false» is the outcome of a check (a VAT number of ten figures), and `errore` its reason.
  if (typeof body?.errore !== 'string' || body.valido === false) return null;
  // The values it lists must not be read as a choice for the AI to make: which grade is enough is the lawyer's to say.
  if (/^accetta_precisione non valida/.test(body.errore)) return 'accetta_precisione ha un valore che non esiste: ripeti senza, si usa solo se l’utente ha detto che gli basta un risultato meno preciso';
  const allowed = Array.isArray(body.valori_ammessi) ? body.valori_ammessi.filter((value) => typeof value === 'string' || typeof value === 'number').join(', ') : '';
  const reason = typeof body.messaggio === 'string' ? body.messaggio : body.errore;
  const why = allowed && !/valori ammessi/i.test(reason) ? `${reason.replace(/\.$/, '')}. Valori ammessi: ${allowed}` : reason;
  const grade = /accetta_precisione: "(INDICATIVO|STIMATO)"/.exec(JSON.stringify(body.come_sbloccare ?? '').replaceAll('\\"', '"'))?.[1];
  return grade ? `${why} Può darne uno ${grade}: chiedi all’utente se gli basta e, solo se dice di sì, ripeti con accetta_precisione "${grade}"` : why;
}

type Run = (name: string, handler: () => Promise<CallToolResult>) => Promise<CallToolResult>;

export interface CalculatorToolsOptions {
  core: Core;
  bundle: Bundle;
  engine: Engine;
  /** `read`: not the tool that writes a file. */
  access: 'full' | 'read' | null;
  /** The server's own wrapping of a call: the app closed, the log line. */
  run: Run;
}

export function registerCalculatorTools(server: McpServer, { core, bundle, engine, access, run }: CalculatorToolsOptions): void {
  const ajv = new AjvJsonSchemaValidator();

  /** Which are on, asked at each call; or the sentence to answer with, when they cannot be used now. */
  const state = async (tool: string): Promise<State | CallToolResult> => {
    const answer = await core.call('GET', CALCULATORS_PATH, { tool });
    if (answer.status >= 400 && answer.status !== 404) {
      const detail = (answer.body as { detail?: unknown } | null)?.detail;
      return failure(`${typeof detail === 'string' ? detail : 'LexCraft non ha risposto come previsto: riprova tra poco.'} Non è stato fatto nessun conto.`);
    }
    return (answer.status < 400 && parseState(answer.body, bundle)) || failure('In questa versione di LexCraft i calcolatori non ci sono.');
  };

  server.registerTool(
    'lexcraft_cerca_calcolatore',
    {
      title: 'Cerca un calcolatore',
      description:
        'Primo passo per OGNI domanda di un avvocato su un importo, un termine o una scadenza, interessi e rivalutazione, compensi e parcelle, contributo unificato e atti giudiziari, danni, eredità e immobili, imposte, ' +
        'licenziamento e lavoro, pene e prescrizione, soglie e quorum delle società, crisi d’impresa, data breach, sanzioni e informative privacy, BOT e BTP, codice fiscale e date, modelli e bozze di atti (decreto ingiuntivo, precetto, procura…). ' +
        'Usalo anche quando sai già rispondere: i calcolatori hanno le tabelle aggiornate. Dà i pochi adatti, con i loro argomenti per lexcraft_usa_calcolatore, e dice se quello che serve c’è ma è spento. La ricerca resta sul computer.',
      inputSchema: z.object({ cerca: z.string().min(2).max(300).describe('Che cosa calcolare, con le parole del diritto e senza nomi: «interessi di mora», «termine appello sentenza notificata», «quote di legittima»') }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    ({ cerca }: { cerca: string }) => run('lexcraft_cerca_calcolatore', async () => {
      const now = await state('lexcraft_cerca_calcolatore');
      if ('content' in now) return now;
      const found = calculatorSearch(now.tools.map((tool) => ({ ...tool, description: bundle.definitions.get(tool.name)!.description })))(cerca);
      const on = found.filter((tool) => tool.on).slice(0, SHOWN);
      // One that is off is said only when it would have been among the first.
      const off = found.slice(0, SHOWN).filter((tool) => !tool.on);
      const spenti = off.map((tool) => ({ nome: tool.name, titolo: tool.title, riga: tool.line }));
      if (on.length === 0 && off.length === 0) {
        return text(`Nessun calcolatore di LexCraft è adatto a «${cerca}». Puoi riprovare una volta con altre parole; se non c’è, dillo all’utente e non presentare un conto tuo come fatto da un calcolatore.`);
      }
      return text(JSON.stringify({
        adatti: on.map((tool) => {
          const { description, input } = bundle.definitions.get(tool.name)!;
          return { nome: tool.name, titolo: tool.title, usa_con: tool.writes ? 'lexcraft_crea_file_calcolatore' : 'lexcraft_usa_calcolatore', ...(tool.superseded ? { regime: 'previgente: solo per i casi che ancora lo seguono' } : {}), descrizione: description, argomenti: input };
        }),
        ...(spenti.length > 0 ? { spenti, come_accenderli: `L’utente li accende in ${WHERE}.` } : {}),
        nota: 'Se nessuno fa quello che serve, dillo: non usarne uno diverso.',
      }));
    }),
  );

  const use = (tool: string, writes: boolean) => ({ nome, argomenti }: { nome: string; argomenti: Record<string, unknown> }) => run(tool, async () => {
    const now = await state(tool);
    if ('content' in now) return now;
    const calculator = now.tools.find((candidate) => candidate.name === nome);
    if (!calculator) return failure('Questo calcolatore non esiste: cercalo con lexcraft_cerca_calcolatore e usa il suo «nome».');
    if (!calculator.on) return failure(`Il calcolatore «${calculator.title}» è spento: l’utente lo accende in ${WHERE}. Diglielo; non fare il conto a memoria come se venisse da lì.`);
    if (calculator.writes !== writes) {
      return failure(calculator.writes ? `«${calculator.title}» crea un file: usa lexcraft_crea_file_calcolatore.` : `«${calculator.title}» non crea un file: usa lexcraft_usa_calcolatore.`);
    }
    const { input } = bundle.definitions.get(nome)!;
    const unknown = Object.keys(argomenti).filter((name) => !Object.hasOwn((input.properties ?? {}) as object, name));
    if (unknown.length > 0) return failure(`Argomenti che «${calculator.title}» non ha: ${unknown.join(', ')}. Ammessi: ${Object.keys((input.properties ?? {}) as object).join(', ')}.`);
    const checked = ajv.getValidator(input)(argomenti);
    if (!checked.valid) return failure(`Argomenti non validi per «${calculator.title}»: ${checked.errorMessage}. Lo schema è nella risposta di lexcraft_cerca_calcolatore.`);

    const large = tooLarge(argomenti);
    if (large) return failure(`«${calculator.title}» non ha fatto il conto: ${large}.`);

    const started = Date.now();
    const record = (outcome: 'ok' | 'refused' | 'failed') =>
      core.call('POST', CALCULATORS_PATH, { tool, body: { calculator: nome, outcome, durationMs: Date.now() - started } }).catch(() => undefined);
    let result;
    try {
      result = await engine.run(nome, argomenti, now.tools.filter((candidate) => candidate.on).map((candidate) => candidate.name), now.folder);
    } catch (error) {
      await record('failed');
      if (error instanceof EngineFailed) return failure('Il calcolatore non ha risposto: non è stato fatto nessun conto. Riprova una volta; se succede ancora, l’utente può riavviare LexCraft.');
      throw error;
    }
    const refused = result.isError ? result.text : saidError(result.text);
    await record(refused === null ? 'ok' : 'refused');
    if (refused !== null) return failure(`«${calculator.title}» non ha fatto il conto: ${refused.replace(/\.$/, '')}. Non dare tu un importo o un termine al suo posto.`);
    const notes = tableNotes(result.tables.length > 0 ? result.tables : bundle.definitions.get(nome)!.tables, bundle.tables, result.warnings);
    const sentence = gradeSentence(result.grade, bundle.definitions.get(nome)!.description, result.text);
    const given = Object.entries(argomenti).map(([name, value]) => `${name} = ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('; ');
    return text(
      [
        `Fatto dal calcolatore «${calculator.title}» di LexCraft, sul computer dell’utente.`,
        // A file's fields can be a whole act: they are in the file, not said twice.
        ...(writes ? [] : [`Dati usati: ${given || 'nessuno'}.`]),
        `Tabelle: ${notes.length > 0 ? notes.join('; ') : 'nessuna, il conto non dipende da dati che cambiano'}.`,
        ...(sentence ? [`Riporta all’utente questa frase, così com’è: «${sentence}»`] : []),
        ...(writes ? ['Il file non è cifrato: è in una cartella sul computer, che LexCraft svuota dopo 7 giorni. L’utente lo salvi dove gli serve.'] : []),
        `Nella risposta scrivi il nome del calcolatore, i dati usati e le date delle tabelle.`,
      ].join('\n'),
      result.text,
    );
  });
  const inputSchema = z.object({
    nome: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).describe('Il «nome» dato da lexcraft_cerca_calcolatore'),
    argomenti: z.record(z.string(), z.unknown()).describe('Gli argomenti che quel calcolatore descrive, con i loro nomi'),
  });

  server.registerTool(
    'lexcraft_usa_calcolatore',
    {
      title: 'Usa un calcolatore',
      description: 'Esegue un calcolatore trovato con lexcraft_cerca_calcolatore. Il conto si fa sul computer, senza internet. La risposta dice quale calcolatore, con quali dati e fino a quando valgono le tabelle: riportalo all’utente. Se manca un dato, chiedilo invece di supporlo. accetta_precisione si usa solo se l’utente ha detto che gli basta un risultato meno preciso.',
      inputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    use('lexcraft_usa_calcolatore', false),
  );
  if (access === 'read') return;
  server.registerTool(
    'lexcraft_crea_file_calcolatore',
    {
      title: 'Crea un file con un calcolatore',
      description: 'Esegue un calcolatore che crea un file Word o Excel (un atto, la procura, la quotazione, l’analisi dei fornitori), trovato con lexcraft_cerca_calcolatore. Il file non è cifrato: finisce in una cartella di LexCraft sul computer, svuotata dopo 7 giorni. Solo se l’utente vuole il file.',
      inputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    use('lexcraft_crea_file_calcolatore', true),
  );
}
