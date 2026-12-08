import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, inputRequired, inputResponse } from '@modelcontextprotocol/server';
import type { InputRequiredResult, McpServer, ServerContext } from '@modelcontextprotocol/server';
import { callerOf } from './auth.js';
import { CONFIRM_LABEL } from './confirm.js';

/**
 * The confirmation of a deletion, between the two calls of MCP 2026-07-28 (spec
 * 2026-12-05-mcp-2026-07-28-design, §4.4). That revision has no request from the server to the client: the tool
 * answers `input_required` with the form, and the client calls the tool again with the user's answer. Between
 * the two calls the server keeps nothing, so what joins them travels through the client, as `requestState`, and
 * comes back as input an attacker may have written. (A 2025 session is asked otherwise, inside the open call:
 * `legacy/ask.ts`. Nothing travels through the client there, and nothing of this file but the form is used.)
 *
 * What makes an answer a confirmation, all of it:
 * - the state verifies (HMAC-SHA256, the SDK's codec) under a key made when the process starts, never stored:
 *   a state forged, altered, or minted before a restart is refused;
 * - it has not expired (the wait for the answer, five minutes);
 * - it is bound to the method, the user, the grant and the client of the request that presents it: a state
 *   presented by another user or through another connection is refused (this is what would otherwise be an IDOR);
 * - its digest is the one of this very operation, computed again from this call and from the server's data: the
 *   tool, its arguments, the targets, the text the user was shown;
 * - the answer under the form's key is an Accept with the box ticked;
 * - its identifier has not been used: single use is the server's to keep, in this process's memory.
 *
 * One process: the key and the used list live here, as the sessions do. A second instance would refuse the
 * first's confirmations (the safe side).
 */

/** The key of the question in `inputRequests`, and of the box in the form. */
export const CONFIRM_KEY = 'conferma';
/** Identifiers of confirmations already used that are remembered at once; beyond it nothing more is confirmed. */
export const MAX_USED = 50_000;
/**
 * And of one connection (grant) at once: the API lets a connection delete twenty times a day, so one that has
 * spent twenty confirmations within their short life is refused here, and only that one: it cannot fill the list
 * for everybody else.
 */
export const MAX_USED_PER_GRANT = 20;

/** What the tools read of the state a call came with: sound, or why not. Never the raw string. */
export type RoundState = { ok: true; jti: string; digest: string } | { ok: false; reason: 'expired' | 'invalid' };

export interface Confirmations {
  /** The server's `requestState.verify` hook: it never throws, so that a tool can say in words why it refuses. */
  verify(state: string, ctx: ServerContext): Promise<RoundState>;
  /** A state for this digest, bound to the caller of `ctx`'s request. */
  mint(digest: string, ctx: ServerContext): Promise<string>;
  /**
   * Marks an identifier used, for the connection (grant) that spends it: `ok` the first time only, then `used`.
   * `full` when the connection, or the process, already holds as many as it may: nothing is marked. Check and
   * mark are one step.
   */
  consume(jti: string, grantId: string): 'ok' | 'used' | 'full';
  /** Whose confirmations a call spends: the key `consume` counts them under (online, the grant). */
  spenderOf(ctx: ServerContext): string;
  size(): number;
}

/**
 * Who a confirmation belongs to. `binding` is sealed into the state (as a keyed tag, never as these values): a state
 * presented by anyone else is refused. `spender` is the key the used identifiers are counted under, so that one
 * connection cannot fill the list for the others. Each part in its own place, so no value of one can pass for the start
 * of the next.
 */
export interface Holder {
  binding: string;
  spender: string;
}

/**
 * The online server's holder: the user, the grant and the client of the token introspected for this request. The
 * token is not part of it: a client that refreshed its token meanwhile is the same caller. The desktop app's local
 * server, which has no OAuth caller, passes its own (the connection that called).
 */
export function onlineHolder(ctx: ServerContext): Holder {
  const caller = callerOf(ctx);
  return { binding: JSON.stringify([caller.userId, caller.grantId, caller.clientId]), spender: caller.grantId };
}

interface Sealed {
  jti: string;
  digest: string;
}

export function createConfirmations(options: {
  ttlMs: number;
  now?: () => number;
  maxUsed?: number;
  maxUsedPerGrant?: number;
  /** Who a call's confirmations belong to; the online server's caller when absent. */
  holderOf?: (ctx: ServerContext) => Holder;
}): Confirmations {
  const { ttlMs, now = Date.now, maxUsed = MAX_USED, maxUsedPerGrant = MAX_USED_PER_GRANT, holderOf = onlineHolder } = options;
  // The codec counts in seconds: a state lives the wait rounded up.
  const ttlSeconds = Math.ceil(ttlMs / 1000);
  const codec = createRequestStateCodec<Sealed>({
    key: randomBytes(32),
    ttlSeconds,
    // Stored in the state as a keyed tag, never as these values (`Holder`). As JSON, each part in its own place: no
    // value of one part can pass for the start of the next.
    bind: (ctx) => JSON.stringify([ctx.mcpReq.method, holderOf(ctx).binding]),
  });
  /** jti → whose it was, and when its state can no longer verify, so the identifier need not be remembered. */
  const used = new Map<string, { grantId: string; until: number }>();
  const forget = () => {
    const time = now();
    for (const [jti, { until }] of used) if (until < time) used.delete(jti);
  };

  return {
    async verify(state, ctx) {
      try {
        const sealed = await codec.verify(state, ctx);
        if (typeof sealed?.jti !== 'string' || typeof sealed?.digest !== 'string') return { ok: false, reason: 'invalid' };
        return { ok: true, jti: sealed.jti, digest: sealed.digest };
      } catch (error) {
        // The codec's reasons are fixed words; only the expiry is told apart, to say so to the user.
        return { ok: false, reason: error instanceof Error && error.message === 'expired' ? 'expired' : 'invalid' };
      }
    },
    mint: (digest, ctx) => codec.mint({ jti: randomUUID(), digest }, ctx),
    consume(jti, grantId) {
      forget();
      if (used.has(jti)) return 'used';
      if (used.size >= maxUsed) return 'full';
      let own = 0;
      for (const entry of used.values()) if (entry.grantId === grantId) own += 1;
      if (own >= maxUsedPerGrant) return 'full';
      used.set(jti, { grantId, until: now() + ttlSeconds * 1000 + 1000 });
      return 'ok';
    },
    spenderOf: (ctx) => holderOf(ctx).spender,
    size: () => used.size,
  };
}

/** What is about to be deleted, as the user is asked about it. */
export interface Operation {
  tool: string;
  /** The call's arguments, as the tool received them. */
  args: Record<string, unknown>;
  dossierId?: string;
  /** The targets, in the order they are shown and sent. */
  ids: string[];
  /** For a whole dossier: the planner tasks that go with it. */
  tasks?: number;
  /** The dialog's text. */
  message: string;
}

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(object).sort().map((key) => [key, canonical(object[key])]));
  }
  return value;
};

/** SHA-256 over the operation, each part in its own place: two operations share a digest only if they are the same. */
export function operationDigest(operation: Operation): string {
  const parts = [operation.tool, operation.args, operation.dossierId ?? null, operation.ids, operation.tasks ?? null, operation.message];
  return createHash('sha256').update(JSON.stringify(canonical(parts))).digest('base64url');
}

/** How a call that needs a confirmation goes on. Only `confirmed` deletes. */
export type Outcome =
  | { kind: 'confirmed' }
  /** The question (again): what the tool answers with. */
  | { kind: 'ask'; result: InputRequiredResult }
  /** The user answered otherwise, did not answer in time, or was never reached: nothing is deleted. */
  | { kind: 'cancelled'; why: 'declined' | 'unticked' | 'timeout' | 'failed' }
  /**
   * The state does not verify, was used already, or cannot be marked used now (too many confirmations at once):
   * nothing is deleted, and it is said as an error.
   */
  | { kind: 'refused'; why: 'invalid' | 'used' | 'busy' };

/** An outcome that ends the call with nothing deleted and nothing asked. */
export type Unconfirmed = Extract<Outcome, { kind: 'cancelled' | 'refused' }>;

/**
 * How a leg asks the user to confirm. The tools are written once against this: on MCP 2026-07-28 the question is
 * the `input_required` answer and the confirmation comes with the next call (`roundTrip`, below); on a 2025
 * session the form is pushed inside the open call, as it always was (`legacy/ask.ts`).
 */
export interface Asker {
  /**
   * Whether this client can show a form to the user, by what this leg knows of it: what the request itself says
   * on MCP 2026-07-28, what the session's handshake said on a 2025 session. Never one for the other.
   */
  canAsk(ctx: ServerContext, server: McpServer): boolean;
  /** A call that cannot go on whatever it would delete; checked before anything is read. Never a confirmation. */
  stale(ctx: ServerContext): Unconfirmed | undefined;
  /** Asks the user about this operation, or reads the answer this call came with. */
  confirm(ctx: ServerContext, server: McpServer, operation: Operation): Promise<Outcome>;
}

/** The form, the same on both legs: one box, unticked, that must be ticked. */
export const confirmationForm = (message: string) => ({
  message,
  requestedSchema: {
    type: 'object' as const,
    properties: { [CONFIRM_KEY]: { type: 'boolean' as const, title: CONFIRM_LABEL, default: false } },
    required: [CONFIRM_KEY],
  },
});

const stateOf = (ctx: ServerContext): RoundState | undefined => ctx.mcpReq.requestState<RoundState>();

/** Before anything is read: a call that came with a state that expired or does not verify ends here. */
export function staleState(ctx: ServerContext): Unconfirmed | undefined {
  const state = stateOf(ctx);
  if (!state || state.ok) return undefined;
  return state.reason === 'expired' ? { kind: 'cancelled', why: 'timeout' } : { kind: 'refused', why: 'invalid' };
}

/**
 * Whether this call carries the user's confirmation of exactly this operation; otherwise the question to answer
 * with. Called after the targets are read and fixed, with the operation as it stands now: a state minted for
 * anything else (other targets, another tool, data that changed since) is not an error, it is simply not a
 * confirmation of this, and the user is asked about what would go now.
 */
export async function confirm(ctx: ServerContext, confirmations: Confirmations, operation: Operation): Promise<Outcome> {
  const stale = staleState(ctx);
  if (stale) return stale;
  const state = stateOf(ctx);
  const digest = operationDigest(operation);
  if (state?.ok && state.digest === digest) {
    // The answer under the form's own key, as a key of its own: `__proto__` in the client's JSON is a key like
    // any other, and what it holds must not be read as if it were the form's.
    const responses = ctx.mcpReq.inputResponses;
    const answer = responses && Object.hasOwn(responses, CONFIRM_KEY) ? inputResponse(responses, CONFIRM_KEY) : { kind: 'missing' as const };
    if (answer.kind === 'elicit') {
      // One state, one answer, whatever it is. Marked before anything is deleted: of two presentations at the
      // same moment, one finds it used.
      const marked = confirmations.consume(state.jti, confirmations.spenderOf(ctx));
      if (marked !== 'ok') return { kind: 'refused', why: marked === 'used' ? 'used' : 'busy' };
      if (answer.action !== 'accept') return { kind: 'cancelled', why: 'declined' };
      return (answer.content as { [CONFIRM_KEY]?: unknown } | undefined)?.[CONFIRM_KEY] === true ? { kind: 'confirmed' } : { kind: 'cancelled', why: 'unticked' };
    }
  }
  return {
    kind: 'ask',
    result: inputRequired({
      inputRequests: { [CONFIRM_KEY]: inputRequired.elicit(confirmationForm(operation.message)) },
      requestState: await confirmations.mint(digest, ctx),
    }),
  };
}

/** The asker of MCP 2026-07-28: the question and its answer over two calls, joined by the sealed state. */
export const roundTrip = (confirmations: Confirmations): Asker => ({
  // What the request says of its client, in its envelope: this leg has no session to have said it. (The SDK types
  // the envelope without its keys.)
  canAsk: (ctx) => showsForms((ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_META_KEY]),
  stale: staleState,
  confirm: (ctx, _server, operation) => confirm(ctx, confirmations, operation),
});

/**
 * Whether a client's capabilities say it can show a form to the user. A bare `elicitation: {}` is the way to say
 * «forms» that came before the modes; a client that can only open links (`{ url: {} }`) cannot. Which
 * capabilities are the client's is the leg's to say (`Asker.canAsk`).
 */
export function showsForms(capabilities: unknown): boolean {
  const elicitation = (capabilities as { elicitation?: unknown } | undefined | null)?.elicitation;
  if (!elicitation || typeof elicitation !== 'object' || Array.isArray(elicitation)) return false;
  return Object.keys(elicitation).length === 0 || Object.hasOwn(elicitation, 'form');
}
