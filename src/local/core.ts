import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

/**
 * The desktop app's local server, as the local MCP reaches it (lexcraft-core's spec
 * `2026-12-08-desktop-local-mcp-design.md` §3): HTTP over the private socket (macOS, Linux) or named pipe (Windows)
 * the app named when the lawyer connected this application, with the connection's token. Never the window's TCP port,
 * never the network.
 */

/** The app is not running (no socket), or stopped while we talked: the tool says to open it (G-718). */
export class AppClosed extends Error {
  /** It went while a request was on its way (a reset, a broken pipe, the answer cut): that request may have been done. */
  constructor(readonly midway = false) {
    super('app_closed');
  }
}
/** The errors of a connection that was there and went: what was sent may have arrived. */
const MIDWAY = new Set(['ECONNRESET', 'EPIPE']);

/**
 * What answered on the app's address did not prove it is LexCraft (another program, or on Windows another user of the
 * computer, holding the pipe's name): nothing was sent to it.
 */
export class NotLexCraft extends Error {
  constructor() {
    super('not_lexcraft');
  }
}

/**
 * The app did not answer in time: it may have done what it was asked. A write's caller must not say it was not done.
 */
export class NoReply extends Error {
  constructor() {
    super('no_reply');
  }
}

export interface CoreAnswer {
  status: number;
  body: unknown;
}

export interface CoreCall {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** The tool that calls, for the app's typed events (`[a-z0-9_]`). */
  tool?: string;
  /** The ticket of the user's yes, for a write that needs one. */
  ticket?: string;
  /** How long to wait for this request, when not `CORE_TIMEOUT_MS` (a dossier's decisions can take minutes). */
  timeoutMs?: number;
}

export interface Core {
  call(method: string, path: string, options?: CoreCall): Promise<CoreAnswer>;
}

/** The token's shape, as the app's shell makes it. */
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const CLOSED = new Set(['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ENOTSOCK', 'EACCES']);
/** A request the app has not answered in this time is given up: a long one (a large file) still answers before. */
export const CORE_TIMEOUT_MS = 60_000;

export function queryString(query: CoreCall['query']): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) if (value !== undefined) params.set(key, String(value));
  const text = params.toString();
  return text ? `?${text}` : '';
}

interface Raw {
  status: number;
  body: unknown;
}

function send(address: string, method: string, path: string, headers: Record<string, string>, payload: string | undefined, timeoutMs: number): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath: address, method, path, headers, agent: false, timeout: timeoutMs }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body: unknown = null;
        if (text && (response.headers['content-type'] ?? '').includes('application/json')) {
          try {
            body = JSON.parse(text);
          } catch {
            body = null;
          }
        }
        resolve({ status: response.statusCode ?? 0, body });
      });
      response.on('error', () => reject(new AppClosed(true)));
    });
    request.on('timeout', () => request.destroy(new NoReply()));
    request.on('error', (error: NodeJS.ErrnoException) => reject(error instanceof NoReply ? error : error.code && CLOSED.has(error.code) ? new AppClosed(MIDWAY.has(error.code)) : error));
    if (payload !== undefined) request.write(payload);
    request.end();
  });
}

/**
 * Before the token goes anywhere, whoever answers on the address proves it holds the token's hash (lexcraft-core's
 * `serverProof`, the attack review of 8 December): a nonce out, `HMAC-SHA256(SHA-256(token), "lexcraft-mcp-server:" +
 * nonce)` back. The hint names the connection and tells nothing of the token.
 */
async function proveServer(address: string, tokenHash: string, timeoutMs: number): Promise<void> {
  const nonce = randomBytes(32).toString('base64url');
  const hint = createHash('sha256').update(`lexcraft-mcp-hint:${tokenHash}`).digest('hex');
  const answer = await send(address, 'GET', `/__lexcraft/mcp/hello?hint=${hint}&nonce=${nonce}`, { accept: 'application/json' }, undefined, timeoutMs);
  const proof = (answer.body as { proof?: unknown } | null)?.proof;
  const expected = createHmac('sha256', tokenHash).update(`lexcraft-mcp-server:${nonce}`).digest();
  const given = typeof proof === 'string' && /^[0-9a-f]{64}$/.test(proof) ? Buffer.from(proof, 'hex') : Buffer.alloc(0);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new NotLexCraft();
}

export function socketCore(address: string, token: string, timeoutMs = CORE_TIMEOUT_MS): Core {
  const tokenHash = createHash('sha256').update(token).digest('hex');
  return {
    async call(method, path, options = {}) {
      // Every request: the pipe's name may change hands between two (the app closed meanwhile).
      await proveServer(address, tokenHash, timeoutMs);
      const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
      const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json' };
      if (payload !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(payload));
      }
      if (options.tool) headers['x-lexcraft-tool'] = options.tool;
      if (options.ticket) headers['x-lexcraft-confirmation'] = options.ticket;
      return send(address, method, `${path}${queryString(options.query)}`, headers, payload, options.timeoutMs ?? timeoutMs);
    },
  };
}
