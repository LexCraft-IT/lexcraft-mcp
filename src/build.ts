import { McpServer } from '@modelcontextprotocol/server';
import type { CallToolResult, ServerOptions } from '@modelcontextprotocol/server';
import { callerOf } from './auth.js';
import type { McpConfig } from './config.js';
import type { Asker } from './confirmation.js';
import { ToolError } from './errors.js';
import type { Features } from './features.js';
import { isQuestion, registerDossierTools, type RunTool } from './tools/dossier.js';
import { registerCardTools } from './tools/cards.js';
import { COURSE_SCHEMA_TEXT, registerCourseTools } from './tools/courses.js';
import { registerGlossTools, registerTextTool } from './tools/glosses.js';
import { registerPraticaTools } from './tools/pratica.js';
import { TRACES_INSTRUCTIONS, registerTraceTools } from './tools/traces.js';
import { registerRassegneTools } from './tools/rassegne.js';

/**
 * What the server is for (MCP `instructions`, sent at `initialize` to a 2025 client and in `server/discover`
 * to a 2026-07-28 one): a client that also has a sources server should not bounce between the two to file an
 * article, and a dossier is one call (D8 S1).
 */
export const SERVER_INSTRUCTIONS =
  'LexCraft: le pratiche dell’utente (casi di lavoro e temi di studio, con norme, sentenze e note) e le sue schede di studio di Learn. ' +
  'Qui si leggono e si arricchiscono. Per una pratica basta una chiamata: omnilex_crea_dossier con l’elenco delle norme e delle sentenze a parole ' +
  '(«art. 2043 c.c.», «Cass. civ., n. 31310/2024») e le note. Non verificare prima i riferimenti con altri strumenti: LexCraft li verifica alla fonte. ' +
  'Cercare o studiare il testo di norme e sentenze fuori da una pratica si fa con altri strumenti.';

/** A tool switched on in the API shows in a client's list within this time (MCP 2026-07-28, `ttlMs`). */
const LIST_CACHE = { ttlMs: 5 * 60_000, cacheScope: 'private' } as const;

/**
 * One log line per tool call: which tool and how it went. Never who (no user or client id: G-678 §6 #17), arguments,
 * tokens or an error's message (it may quote what was asked): an unexpected error is logged by its kind.
 */
const runner: RunTool = async (tool, ctx, body) => {
  const caller = callerOf(ctx);
  try {
    const result = await body(caller);
    // A call the client cancelled ran its last step and stopped: its answer goes nowhere. A deletion that
    // answered with its question to the user has done nothing yet.
    const outcome = ctx.mcpReq.signal.aborted ? 'cancelled' : isQuestion(result) ? 'asked' : 'ok';
    console.info(`[mcp] tool=${tool} outcome=${outcome}`);
    return result;
  } catch (error) {
    const known = error instanceof ToolError;
    console.info(`[mcp] tool=${tool} outcome=${known ? 'refused' : 'error'}`);
    if (!known) console.error(`[mcp] ${tool} failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    const text = known ? error.message : 'Errore imprevisto: riprova tra poco.';
    return { isError: true, content: [{ type: 'text', text }] } satisfies CallToolResult;
  }
};

/** What differs between the two legs: how the user is asked to confirm a deletion, and the options that go with it. */
export interface Leg {
  asker: Asker;
  options?: Pick<ServerOptions, 'requestState' | 'inputRequired' | 'capabilities'>;
}

/**
 * The server as a client sees it: the instructions and every tool, in this order, whatever serves it.
 * `features` is what `apps/server` has switched on (closed when it cannot say): the glosses (D8), the
 * courses (Percorsi, M1) and the exam traces, whose tools and card parameters are listed only then.
 */
export function buildServer(config: McpConfig, features: Features, leg: Leg): McpServer {
  // The traces' lines only while their tools exist: instructions never name a tool the server lacks.
  const instructions = features.traces ? `${SERVER_INSTRUCTIONS}${TRACES_INSTRUCTIONS}` : SERVER_INSTRUCTIONS;
  const server = new McpServer(
    { name: 'visualex', version: '0.1.0' },
    {
      capabilities: { tools: {} },
      instructions,
      // MCP 2026-07-28: how long a client may keep the list and the server's description. Private: nothing in them
      // is a user's, but they are served behind a token and no shared cache has a reason to hold them.
      cacheHints: { 'tools/list': LIST_CACHE, 'server/discover': LIST_CACHE },
      ...leg.options,
    },
  );
  registerDossierTools(server, config, runner, leg.asker, { articleParts: features.articleParts });
  registerPraticaTools(server, config, runner);
  registerCardTools(server, config, runner, leg.asker, features.courses ? COURSE_SCHEMA_TEXT : undefined);
  // An entry's text, always (G-372).
  registerTextTool(server, config, runner);
  if (features.glosses) registerGlossTools(server, config, runner);
  if (features.courses) registerCourseTools(server, config, runner);
  if (features.traces) registerTraceTools(server, config, runner);
  // The Massimario's volumes (G-749), behind no switch: last, so the list's earlier order does not move.
  registerRassegneTools(server, config, runner);
  return server;
}
