import { z } from 'zod';
import type { CoreAnswer } from './core.js';
import type { CoreRequest, ToolDef } from './tools.js';

/**
 * The sources' reads on the local MCP (lexcraft-core's spec `2026-12-21-local-mcp-sources-design.md`, phase 1, T214):
 * norms, decisions, the EU courts, the Massimario's volumes, the Garante's and CONSOB's measures. Each tool asks the
 * app's local server what its window would ask, at the server's root (the channel's `MCP_SOURCE_ROUTES`), so the
 * lawyer's switch «Fonti» decides where the text is read: on the computer, or LexCraft online with the app's account.
 * The names are the online server's wherever the thing is the same.
 */

const post = (path: string, body: Record<string, unknown>): CoreRequest => ({ method: 'POST', path, body: defined(body), root: true });

/** The fields that were given: an absent one is not sent as `undefined`. */
function defined(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined));
}

/** Said in each search's description: with the sources online, the words reach LexCraft online. */
const SEARCH_WORDS = 'Con le fonti online le parole cercate arrivano a LexCraft online: non metterci nomi o fatti dei clienti.';

const year = z.number().int().min(1900).max(2100);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Una data si scrive AAAA-MM-GG');
const page = z.number().int().min(1).max(10).describe('Pagina dei risultati, da 1; 20 per pagina').optional();

/** What the Python API answers for a refusal it writes: `{ error }`, or `{ esito, errori }`. */
export function sourceRefusal(answer: CoreAnswer): string | null {
  const body = answer.body as { detail?: unknown; error?: unknown; esito?: unknown; errori?: unknown } | null;
  if (typeof body?.detail === 'string') return null; // the local server's own sentence: said as it is
  if (typeof body?.error === 'string') return body.error;
  if (typeof body?.esito === 'string' && body.esito !== 'risultati') {
    const errors = body.errori && typeof body.errori === 'object' ? Object.values(body.errori as Record<string, unknown>).filter((e) => typeof e === 'string') : [];
    const said: Record<string, string> = {
      richiesta_non_valida: 'Richiesta non valida.',
      fonte_non_raggiungibile: 'La fonte non risponde ora: riprova tra poco.',
      non_supportata: 'Questa ricerca non è supportata per questo atto.',
      errore_interno: 'Errore della fonte.',
    };
    return [said[body.esito] ?? body.esito, ...errors].join(' ');
  }
  return null;
}

/** A norm's reading, as the AI reads it: who, where, in force or not, then the text. */
function showNorm(body: unknown): string[] {
  const results = Array.isArray(body) ? body : [];
  if (results.length === 0) return ['Nessun testo trovato.'];
  return results.map((result: Record<string, unknown>) => {
    if (typeof result.error === 'string') return `Non letto: ${result.error}`;
    const data = (result.norma_data ?? {}) as Record<string, unknown>;
    const head = [
      typeof data.urn === 'string' ? `URN: ${data.urn}` : null,
      typeof result.url === 'string' ? `Fonte: ${result.url}` : null,
      result.validity ? `Vigenza: ${JSON.stringify(result.validity)}` : null,
    ].filter(Boolean);
    return `${head.join('\n')}\n\n${typeof result.article_text === 'string' ? result.article_text : ''}`.trim();
  });
}

export const SOURCE_TOOLS: ToolDef[] = [
  {
    name: 'lexcraft_leggi_norma', title: 'Leggi una norma', kind: 'read',
    description:
      'Il testo di un articolo, scritto a parole come lo scrive un avvocato: «art. 2043 c.c.», «art. 6 GDPR», «art. 3 l. 241/1990». ' +
      'Testo ufficiale (Normattiva, EUR-Lex), vigente alla data indicata o a oggi.',
    input: {
      riferimento: z.string().min(2).max(200).describe('La norma a parole, un articolo solo'),
      alla_data: day.describe('Il testo vigente a questa data (AAAA-MM-GG); senza, quello di oggi').optional(),
    },
    to: (a) => post('/parse_query', { query: a.riferimento }),
    then: (a, parsed) => {
      const body = parsed.body as { recognized?: unknown; parsed?: Record<string, unknown> | null; ambiguous?: unknown; refusal?: unknown } | null;
      if (!body?.recognized || !body.parsed) {
        if (Array.isArray(body?.ambiguous)) return { fail: `Riferimento ambiguo: può essere ${body.ambiguous.map((c: { display?: string; name?: string }) => c.display ?? c.name).filter(Boolean).join('; ')}. Indica l’atto.` };
        if (body?.refusal === 'regional_law' || body?.refusal === 'provincial_law') return { fail: 'Leggi regionali e provinciali: LexCraft non le legge ancora.' };
        return { fail: 'Non ho riconosciuto la norma: scrivila come «art. 2043 c.c.» o «art. 3 l. 241/1990».' };
      }
      return post('/fetch_article_text', { ...body.parsed, ...(a.alla_data ? { version_date: a.alla_data } : {}) });
    },
    show: showNorm,
  },
  {
    name: 'lexcraft_cerca_sentenze', title: 'Cerca nella giurisprudenza', kind: 'read',
    description:
      'Sentenze che parlano di un tema o citano un articolo. Corti: la Cassazione (ultimi cinque anni, civile o penale), la Corte costituzionale, ' +
      'il Consiglio di Stato e i TAR (giustizia_amministrativa), la Corte EDU (parole in inglese o francese). 20 risultati per pagina. ' + SEARCH_WORDS,
    input: {
      tema: z.string().min(2).max(300).describe('Le parole o la frase da cercare'),
      corte: z.enum(['cassazione', 'corte_costituzionale', 'giustizia_amministrativa', 'corte_edu']).optional().describe('Senza: la Cassazione'),
      archivio: z.enum(['civile', 'penale']).optional().describe('Solo per la Cassazione'),
      anno_dal: year.optional(),
      anno_al: year.optional(),
      pagina: page,
    },
    to: (a) => post('/search_decisions', { tema: a.tema, corte: a.corte === 'cassazione' ? undefined : a.corte, archivio: a.archivio, anno_dal: a.anno_dal, anno_al: a.anno_al, pagina: a.pagina }),
  },
  {
    name: 'lexcraft_leggi_sentenza', title: 'Leggi una sentenza', kind: 'read',
    description:
      'Il testo di una pronuncia, dalla fonte ufficiale. I campi sono quelli che dà lexcraft_cerca_sentenze: per la Cassazione numero, anno e archivio; ' +
      'per la Corte costituzionale e le corti UE (numero della causa) numero e anno; per Consiglio di Stato, CGARS e TAR anche il tipo di provvedimento ' +
      'e, per un TAR, la sede; per la Corte EDU il numero e l’anno del primo ricorso e la data della sentenza.',
    input: {
      corte: z.enum(['cassazione', 'corte_costituzionale', 'corte_giustizia_ue', 'tribunale_ue', 'consiglio_di_stato', 'cgars', 'tar', 'corte_edu']).describe('La corte'),
      numero: z.number().int().min(1).describe('Il numero della pronuncia (o della causa, o del ricorso)'),
      anno: year,
      archivio: z.enum(['civile', 'penale']).optional().describe('Cassazione: civile o penale'),
      sezione: z.string().max(40).optional(),
      sede: z.string().max(60).optional().describe('TAR: la sede'),
      regione: z.string().max(60).optional(),
      provvedimento: z.string().max(40).optional().describe('Giustizia amministrativa: sentenza, ordinanza, decreto, parere'),
      tipo: z.string().max(40).optional(),
      data: day.optional().describe('Corte EDU: la data della sentenza'),
    },
    to: (a) => post('/fetch_decision', { corte: a.corte, numero: a.numero, anno: a.anno, archivio: a.archivio, sezione: a.sezione, sede: a.sede, regione: a.regione, provvedimento: a.provvedimento, tipo: a.tipo, data: a.data }),
  },
  {
    name: 'lexcraft_giurisprudenza_ue', title: 'Giurisprudenza della Corte di giustizia su un atto UE', kind: 'read',
    description: 'Le sentenze della Corte di giustizia e del Tribunale UE che citano un articolo di un regolamento, di una direttiva o di una decisione, dal suo CELEX.',
    input: {
      celex: z.string().regex(/^3\d{4}[RLD]\d{4}$/, 'Un CELEX di regolamento, direttiva o decisione, per esempio 32016R0679').describe('Il CELEX dell’atto (32016R0679 per il GDPR)'),
      articolo: z.string().min(1).max(20).optional(),
    },
    to: (a) => post('/search_eu_case_law', { celex: a.celex, articolo: a.articolo }),
  },
  {
    name: 'lexcraft_leggi_volumi_massimario', title: 'Volumi del Massimario', kind: 'read',
    description: 'Le rassegne di giurisprudenza del Massimario della Cassazione lette come libri: senza volume l’elenco; con il volume l’indice; con volume e sezione il capitolo.',
    input: {
      volume: z.string().min(1).max(80).optional(),
      sezione: z.string().min(1).max(80).optional(),
    },
    to: (a) => (a.volume === undefined ? post('/fetch_rassegne_volumi', {}) : a.sezione === undefined ? post('/fetch_rassegne_indice', { volume: a.volume }) : post('/fetch_rassegne_capitolo', { volume: a.volume, sezione: a.sezione })),
  },
  {
    name: 'lexcraft_cerca_provvedimenti', title: 'Cerca provvedimenti del Garante o della CONSOB', kind: 'read',
    description: 'I provvedimenti del Garante per la protezione dei dati personali o le delibere della CONSOB, per parole. ' + SEARCH_WORDS,
    input: {
      autorita: z.enum(['garante', 'consob']),
      q: z.string().min(2).max(300).describe('Le parole da cercare'),
      tipo: z.string().max(40).optional(),
      dal: day.optional(),
      al: day.optional(),
      pagina: page,
    },
    to: (a) => post('/search_measures', { autorita: a.autorita, q: a.q, tipo: a.tipo, dal: a.dal, al: a.al, pagina: a.pagina }),
  },
  {
    name: 'lexcraft_leggi_provvedimento', title: 'Leggi un provvedimento del Garante o della CONSOB', kind: 'read',
    description: 'Il testo di un provvedimento, con i campi che dà lexcraft_cerca_provvedimenti (per il Garante basta il docweb).',
    input: {
      autorita: z.enum(['garante', 'consob']),
      docweb: z.string().max(20).optional(),
      numero: z.string().max(40).optional(),
      data: day.optional(),
      anno: year.optional(),
      tipo: z.string().max(40).optional(),
    },
    to: (a) => post('/fetch_measure', { autorita: a.autorita, docweb: a.docweb, numero: a.numero, data: a.data, anno: a.anno, tipo: a.tipo }),
  },
];
