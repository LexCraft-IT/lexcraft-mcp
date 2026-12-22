import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { CONFIRMATION_TIMEOUT_MS } from '../confirm.js';
import { createConfirmations, roundTrip, type Asker } from '../confirmation.js';
import { pushedForm } from '../legacy/ask.js';
import { TOKEN, socketCore, type Core } from './core.js';
import { buildLocalServer } from './server.js';
import { fileURLToPath } from 'node:url';
import { readBundle } from './calculators/bundle.js';
import { calculatorEngine } from './calculators/engine.js';

/**
 * The desktop app's local MCP (lexcraft-core's spec `2026-12-08-desktop-local-mcp-design.md`): launched by the lawyer's
 * AI application over stdio, with the two variables the app's shell wrote in that application's configuration when
 * the lawyer connected it:
 * - `LEXCRAFT_MCP_TOKEN_FILE`: the file that holds the connection's token (or `LEXCRAFT_MCP_TOKEN`, the token itself);
 * - `LEXCRAFT_MCP_ADDRESS`: the app's socket (macOS, Linux) or named pipe (Windows).
 *
 * stdout is the protocol's: every line of the process's own goes to stderr, and never an argument, a token or an
 * answer. Both revisions of the protocol are served (`serveStdio`): 2026-07-28 asks the user to confirm over two calls,
 * the 2025 ones inside the open call.
 */

// Nothing but the protocol on stdout: a stray console line would break the client's reading of it.
console.log = console.info = console.warn = console.debug = (...parts: unknown[]) => void process.stderr.write(`${parts.map(String).join(' ')}\n`);

/**
 * The token: from `LEXCRAFT_MCP_TOKEN_FILE`, the file the app's shell wrote (the attack review of 8 December: never on a
 * command line or in text to copy), which must be a regular file of this user that no one else can read or write; or
 * from `LEXCRAFT_MCP_TOKEN` itself.
 */
function readToken(): string {
  const file = process.env.LEXCRAFT_MCP_TOKEN_FILE;
  if (!file) return process.env.LEXCRAFT_MCP_TOKEN ?? '';
  try {
    if (!path.isAbsolute(file)) return '';
    const stat = fs.lstatSync(file);
    if (!stat.isFile()) return '';
    if (process.platform !== 'win32' && ((stat.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && stat.uid !== process.getuid()))) return '';
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    return '';
  }
}

const token = readToken();
const address = process.env.LEXCRAFT_MCP_ADDRESS ?? '';
if (!TOKEN.test(token) || !address) {
  process.stderr.write('[lexcraft-app] the connection\'s token or address is missing or unreadable: connect this application again from LexCraft\'s Settings\n');
  process.exit(1);
}

/**
 * Whose a confirmation is: this process serves one connection, so the connection (the token's digest, never the
 * token) is the holder, and the spender of its share.
 */
const connection = createHash('sha256').update(token).digest('base64url').slice(0, 22);
const confirmations = createConfirmations({ ttlMs: CONFIRMATION_TIMEOUT_MS, holderOf: () => ({ binding: connection, spender: connection }) });

/** How the user is asked, by the revision the request speaks: its envelope says 2026-07-28. */
const modern = roundTrip(confirmations);
const legacy = pushedForm(CONFIRMATION_TIMEOUT_MS);
const isModern = (ctx: ServerContext) => (ctx.mcpReq as { envelope?: unknown }).envelope !== undefined;
const asker: Asker = {
  canAsk: (ctx, server: McpServer) => (isModern(ctx) ? modern : legacy).canAsk(ctx, server),
  stale: (ctx) => (isModern(ctx) ? modern : legacy).stale(ctx),
  confirm: (ctx, server, operation) => (isModern(ctx) ? modern : legacy).confirm(ctx, server, operation),
};

const core: Core = socketCore(address, token);

/** What this connection may do, as the lawyer chose it, and whether the app has the glosses on; unknown while it is closed. */
async function connectionState(): Promise<{ access: 'full' | 'read' | null; glosses: boolean; calculators: boolean }> {
  try {
    const answer = await core.call('GET', '/__lexcraft/mcp/connection');
    const body = answer.body as { access?: unknown; glosses?: unknown; calculators?: unknown } | null;
    const value = body?.access;
    return { access: value === 'read' || value === 'full' ? value : null, glosses: body?.glosses === true, calculators: body?.calculators === true };
  } catch {
    // The tools of a closed app are listed, and each says to open it.
    return { access: null, glosses: false, calculators: true };
  }
}

/** The calculators the app ships beside this file (G-872): their process starts at the first calculation. */
const bundle = readBundle(path.dirname(fileURLToPath(import.meta.url)));
const calculators = bundle ? { bundle, engine: calculatorEngine({ command: bundle.python, args: ['-I', '-B', '-X', 'utf8', bundle.main] }) } : null;

const log = (line: string) => void process.stderr.write(`${line}\n`);
const handle = serveStdio(
  async () => {
    // The state of a confirmation over two calls is verified before any tool sees it (`confirmation.ts`).
    const state = await connectionState();
    return buildLocalServer({ core, ...state, calculators: state.calculators ? calculators : null, asker, log, options: { requestState: { verify: confirmations.verify } } });
  },
  {
    onerror: (error) => log(`[lexcraft-app] ${error.name}`),
    // The server announces nothing: no stream to listen on.
    maxSubscriptions: 0,
  },
);

// The application gone, or this process ending: the calculators' process goes at once, and does not keep this one alive.
process.stdin.once('end', () => calculators?.engine.close());
process.stdin.once('close', () => calculators?.engine.close());
process.on('exit', () => calculators?.engine.close());
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void handle.close().finally(() => process.exit(0)));
