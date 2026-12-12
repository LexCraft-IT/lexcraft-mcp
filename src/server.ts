import express, { type NextFunction, type Request, type Response } from 'express';
import { hostHeaderValidation, toWebRequest } from '@modelcontextprotocol/node';
import { rateLimit } from 'express-rate-limit';
import { PROTOCOL_VERSION_META_KEY, isLegacyRequest, type AuthInfo } from '@modelcontextprotocol/server';
import { authenticate, authInfoFor, type Caller } from './auth.js';
import type { McpConfig } from './config.js';
import { createConfirmations } from './confirmation.js';
import { createFeaturesReader } from './features.js';
import { createLegacyLeg } from './legacy/leg.js';
import { SessionStore } from './legacy/sessions.js';
import { createModernLeg } from './modern.js';
import { TOOL_SCOPES } from './tools/dossier.js';
import { CARD_TOOL_SCOPES, COURSE_CARD_SCOPE } from './tools/cards.js';
import { COURSE_TOOL_SCOPES } from './tools/courses.js';
import { GLOSS_TOOL_SCOPES } from './tools/glosses.js';
import { PRATICA_TOOL_SCOPES } from './tools/pratica.js';
import { TRACE_TOOL_SCOPES } from './tools/traces.js';
import { RASSEGNE_TOOL_SCOPES } from './tools/rassegne.js';

/** Hostnames always accepted besides the endpoint's: the health check calls the loopback. */
const LOOPBACK_NAMES = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Requests per address per minute on the endpoint: a backstop, so one caller
 * sending invalid tokens cannot spend the introspection ceiling every user
 * shares (spec 2026-10-05-mcp-production-design.md, section 5).
 */
export const REQUESTS_PER_MINUTE = 300;
// What a client asks for at sign-in; deletion (content:delete) is never asked: the user switches it on in VisuaLex.
// The courses' two join the one consent (G-379), asked whether or not the server has the courses on: a connection
// made while they are off needs no new sign-in when they come; the same for the traces' (`lingo:traces:read`).
const ALL_SCOPES = ['dossier:read', 'dossier:write', 'dossier:text', 'lingo:cards:read', 'lingo:cards:write', 'lingo:courses:read', 'lingo:courses:write', 'lingo:traces:read'];

/** The protected resource metadata URL for the endpoint (RFC 9728 §3.1). */
export function resourceMetadataUrl(config: McpConfig): string {
  const url = new URL(config.resource);
  const path = url.pathname === '/' ? '' : url.pathname;
  return `${url.origin}/.well-known/oauth-protected-resource${path}`;
}

function challenge(config: McpConfig, extra: Record<string, string> = {}): string {
  const params = { resource_metadata: resourceMetadataUrl(config), scope: ALL_SCOPES.join(' '), ...extra };
  return `Bearer ${Object.entries(params)
    .map(([key, value]) => `${key}="${value}"`)
    .join(', ')}`;
}

/** The scopes a JSON-RPC message needs before it reaches the tools: only `tools/call` needs any. */
function scopesNeeded(message: unknown): string[] {
  if (!message || typeof message !== 'object') return [];
  const { method, params } = message as { method?: unknown; params?: { name?: unknown; arguments?: { modulo?: unknown } } };
  if (method !== 'tools/call' || typeof params?.name !== 'string') return [];
  // A table's own entry only: `constructor` or `toString` is a name a client can send, and every object has one.
  const name = params.name;
  const scopes = [TOOL_SCOPES, PRATICA_TOOL_SCOPES, CARD_TOOL_SCOPES, GLOSS_TOOL_SCOPES, COURSE_TOOL_SCOPES, TRACE_TOOL_SCOPES, RASSEGNE_TOOL_SCOPES].find((table) => Object.hasOwn(table, name))?.[name] ?? [];
  // Cards tied to a course's module write into the course: a token without its scope is asked to step up here.
  if (params.name === 'lingolex_salva_card' && params.arguments?.modulo !== undefined) return [...scopes, COURSE_CARD_SCOPE];
  return scopes;
}

type AuthedRequest = Request & { auth?: AuthInfo };

/** Whether a message claims to be of MCP 2026-07-28: it names a protocol revision in its own `_meta`. */
const claimsEnvelope = (body: unknown): boolean => {
  const meta = (body as { params?: { _meta?: unknown } }).params?._meta;
  return Boolean(meta) && typeof meta === 'object' && Object.hasOwn(meta as object, PROTOCOL_VERSION_META_KEY);
};

/**
 * Which leg serves a request. One that claims the envelope is the new leg's, always, its refusals included (a
 * malformed envelope, a revision it does not serve): it must never be handed to a session. Of the rest, the
 * handshake (`initialize`) is a 2025 client's whatever header it comes under: MCP 2026-07-28 has none, and the
 * SDK's own test would refuse one sent under a header that names the new revision, which a client that connected
 * yesterday may still send; it is served as before, negotiated down. Everything else is the SDK's test to say.
 */
async function isForSession(req: Request): Promise<boolean> {
  if (claimsEnvelope(req.body)) return false;
  if ((req.body as { method?: unknown }).method === 'initialize') return true;
  return isLegacyRequest(await toWebRequest(req, req.body), req.body);
}

/**
 * The MCP server: Streamable HTTP on one endpoint, behind the authorization server, in two legs (spec
 * 2026-12-05-mcp-2026-07-28-design, §4.2). A request of MCP 2026-07-28 carries its revision and its client and
 * is served on its own (`modern.ts`); a client of an earlier revision opens a session at `initialize`
 * (`legacy/`). Whatever the leg, every request passes here first: the Host and Origin checks, the limit,
 * introspection, the scope its tool needs. No token: 401 with the discovery header. A token without the scope a
 * tool needs: 403 `insufficient_scope`. It never reads the database and never forwards the client's token to
 * the API.
 */
export function createApp(
  config: McpConfig,
  options: {
    store?: SessionStore;
    requestsPerMinute?: number;
    /** How long the API's features are remembered (`features.ts`); the tests ask every time. */
    featuresFreshMs?: number;
    featuresStaleMs?: number;
    /** Confirmations one connection may spend at once (`confirmation.ts`); the suites spend hundreds in seconds. */
    confirmationsPerGrant?: number;
  } = {},
) {
  const store = options.store ?? new SessionStore();
  const app = express();
  app.disable('x-powered-by');

  // Behind the overlay proxy and Docker's gateway: the client's address is the
  // first one, from the right, outside the loopback and the private ranges.
  // Named presets only (GHSA-jqcg-44mw-7w3h).
  app.set('trust proxy', 'loopback, uniquelocal');

  // DNS rebinding: only the endpoint's own hostname, and the loopback names
  // (a rebinding page sends its own hostname, never these). On every bind.
  const hostAllowed = hostHeaderValidation([...new Set([new URL(config.resource).hostname, ...LOOPBACK_NAMES])]);
  app.use((req, res, next) => {
    // A Host is a name and a port. Anything more (`user@name` parses to the name, and would pass the guard) is refused.
    if (!/^[A-Za-z0-9.\-:[\]]*$/.test(req.headers.host ?? '')) {
      res.status(403).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Invalid Host header' }, id: null });
      return;
    }
    // The guard answers 403 itself when the Host is not one of ours.
    if (hostAllowed(req, res)) next();
  });

  // A browser page may not drive the server unless its origin is listed;
  // native clients (Claude Code, LibreLex) send no Origin header.
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && !config.allowedOrigins.includes(origin)) {
      res.status(403).json({ error: 'forbidden_origin' });
      return;
    }
    next();
  });

  const metadata = {
    resource: config.resource,
    authorization_servers: [config.issuer],
    scopes_supported: ALL_SCOPES,
    bearer_methods_supported: ['header'],
    resource_name: 'VisuaLex',
  };
  const metadataPath = new URL(resourceMetadataUrl(config)).pathname;
  app.get([metadataPath, '/.well-known/oauth-protected-resource'], (_req, res) => {
    res.json(metadata);
  });

  const endpoint = new URL(config.resource).pathname;
  app.use(
    endpoint,
    rateLimit({
      windowMs: 60_000,
      limit: options.requestsPerMinute ?? REQUESTS_PER_MINUTE,
      // One address, one count: overlay IPv6 addresses share a /48, so grouping by
      // subnet (the library's default /56) would put every IPv6 peer in one bucket.
      ipv6Subnet: false,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { jsonrpc: '2.0', error: { code: -32000, message: 'Too many requests: retry in a minute' }, id: null },
    }),
  );

  /** The caller of this request, or the 401/503 answer already sent. */
  async function callerOrRefuse(req: Request, res: Response): Promise<Caller | undefined> {
    const auth = await authenticate(config, req.headers.authorization);
    if (auth.ok) return auth.caller;
    if (auth.status === 503) {
      res.status(503).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Authorization server unavailable' }, id: null });
      return undefined;
    }
    res.setHeader('WWW-Authenticate', challenge(config, auth.error ? { error: auth.error } : {}));
    res.status(401).json({ error: auth.error ?? 'unauthorized' });
    return undefined;
  }

  const features = createFeaturesReader(config, { freshMs: options.featuresFreshMs, staleMs: options.featuresStaleMs });
  const legacy = createLegacyLeg(config, store);
  // One per process: the key that seals a confirmation between two requests, and the confirmations already used.
  const confirmations = createConfirmations({ ttlMs: config.confirmationTimeoutMs, maxUsedPerGrant: options.confirmationsPerGrant });
  const modern = createModernLeg(config, features, confirmations);

  const failed = (res: Response, error: unknown) => {
    // The kind of error, never its words: they may quote what the caller sent (a header, a name).
    console.error(`[mcp] request failed: ${error instanceof Error ? error.name : 'unknown error'}`);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  };

  app.post(endpoint, express.json({ limit: '1mb' }), async (req: AuthedRequest, res: Response) => {
    const caller = await callerOrRefuse(req, res);
    if (!caller) return;
    // 2025-11-25 has no JSON-RPC batching; a batch would also carry tool
    // calls past the scope check below, which reads one message.
    if (Array.isArray(req.body) || !req.body || typeof req.body !== 'object') {
      res.status(400).json({ jsonrpc: '2.0', error: { code: -32600, message: 'Invalid Request: one JSON-RPC message per request' }, id: null });
      return;
    }
    const needed = scopesNeeded(req.body);
    const missing = needed.filter((scope) => !caller.scopes.includes(scope));
    if (missing.length > 0) {
      // The scopes the token has plus the ones it lacks: a client that signs in
      // again with exactly this list keeps what it had (MCP 2025-11-25, step-up).
      // Deletion is not a token scope here: the consent page shows its box ticked
      // when the connection already may delete, so the user keeps it by leaving it.
      const scope = [...new Set([...caller.scopes, ...needed])].join(' ');
      res.setHeader('WWW-Authenticate', challenge(config, { error: 'insufficient_scope', scope }));
      res.status(403).json({ error: 'insufficient_scope' });
      return;
    }

    req.auth = authInfoFor(caller);
    try {
      const legacyRequest = await isForSession(req);
      await (legacyRequest ? legacy.post(req, res, caller) : modern.handle(req, res));
    } catch (error) {
      failed(res, error);
    }
  });

  // GET opens a session's server-to-client stream; DELETE ends the session.
  const onSession = async (req: AuthedRequest, res: Response) => {
    const caller = await callerOrRefuse(req, res);
    if (!caller) return;
    req.auth = authInfoFor(caller);
    try {
      await legacy.session(req, res, caller);
    } catch (error) {
      failed(res, error);
    }
  };
  app.get(endpoint, onSession);
  app.delete(endpoint, onSession);

  app.all(endpoint, (_req, res) => {
    res.setHeader('Allow', 'GET, POST, DELETE');
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null });
  });

  // A body that is not JSON (or too large): a JSON-RPC error, never Express's
  // HTML page with its stack, and nothing of the body in the logs (the
  // parser's message quotes it).
  app.use((error: { type?: string; status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    if (error.type === 'entity.parse.failed') {
      res.status(400).json({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
      return;
    }
    const status = error.status && error.status >= 400 && error.status < 500 ? error.status : 500;
    if (status === 500) console.error(`[mcp] unhandled ${error.type ?? 'error'}`);
    res.status(status).json({ jsonrpc: '2.0', error: { code: status === 500 ? -32603 : -32600, message: status === 500 ? 'Internal error' : 'Invalid Request' }, id: null });
  });

  return Object.assign(app, {
    sessions: store,
    /** Ends what is open on both legs: the sessions' streams, and the new leg's requests in flight. */
    closeLegs: async (): Promise<void> => {
      // Each on its own: one leg failing to close must not leave the other open.
      const closed = await Promise.allSettled([store.closeAll(), modern.close()]);
      for (const outcome of closed) if (outcome.status === 'rejected') console.error('[mcp] a leg did not close cleanly');
    },
  });
}
