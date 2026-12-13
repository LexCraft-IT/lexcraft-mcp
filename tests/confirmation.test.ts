import { afterEach, describe, expect, it, vi } from 'vitest';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { authInfoFor, type Caller } from '../src/auth.js';
import { CONFIRM_KEY, confirm, createConfirmations, onlineHolder, operationDigest, roundTrip, showsForms, staleState, type Holder, type RoundState } from '../src/confirmation.js';
import { pushedForm } from '../src/legacy/ask.js';

// The deletion confirmation between the two calls of MCP 2026-07-28 (spec 2026-12-05, §4.4): what joins them
// travels through the client and comes back as input an attacker may have written.

const alice: Caller = { userId: 'alice', clientId: 'app-1', grantId: 'grant-1', scopes: ['content:delete'], token: 'token-a' };

/** A tool call's context, as the SDK gives it: the caller of this request, and what the client sent back. */
function context(options: { caller?: Caller; method?: string; state?: RoundState; responses?: Record<string, unknown>; capabilities?: unknown } = {}): ServerContext {
  return {
    mcpReq: {
      method: options.method ?? 'tools/call',
      inputResponses: options.responses,
      requestState: () => options.state,
      ...(options.capabilities !== undefined ? { envelope: { 'io.modelcontextprotocol/clientCapabilities': options.capabilities } } : {}),
    },
    http: { authInfo: authInfoFor(options.caller ?? alice) },
  } as unknown as ServerContext;
}
const accept = { [CONFIRM_KEY]: { action: 'accept', content: { conferma: true } } };
const OPERATION = { tool: 'lexcraft_elimina_voci_dossier', args: { dossier: 'Prova', voci: ['i1'] }, dossierId: 'd1', ids: ['i1'], message: 'ELIMINAZIONE — …' };

afterEach(() => vi.useRealTimers());

describe('operationDigest', () => {
  const base = operationDigest(OPERATION);

  it('is the same for the same operation, however the arguments’ keys are ordered', () => {
    expect(operationDigest({ ...OPERATION, args: { voci: ['i1'], dossier: 'Prova' } })).toBe(base);
  });

  it('changes with the tool, the arguments, the dossier, the targets, their order, the tasks and the text', () => {
    const others = [
      { ...OPERATION, tool: 'lexcraft_elimina_dossier' },
      { ...OPERATION, args: { dossier: 'Prova', voci: ['i1', 'i2'] } },
      { ...OPERATION, dossierId: 'd2' },
      { ...OPERATION, ids: ['i1', 'i2'] },
      { ...OPERATION, ids: ['i2'] },
      { ...OPERATION, tasks: 0 },
      { ...OPERATION, tasks: 3 },
      { ...OPERATION, message: 'ELIMINAZIONE — altro' },
    ].map(operationDigest);
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
    expect(operationDigest({ ...OPERATION, ids: ['i1', 'i2'] })).not.toBe(operationDigest({ ...OPERATION, ids: ['i2', 'i1'] }));
  });

  it('cannot be made equal by moving text between its parts', () => {
    expect(operationDigest({ ...OPERATION, dossierId: 'd', ids: ['1i1'] })).not.toBe(operationDigest({ ...OPERATION, dossierId: 'd1', ids: ['i1'] }));
  });
});

describe('the sealed state', () => {
  it('comes back as the digest it was minted for, for the same caller', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    const state = await confirmations.mint('digest-1', context());
    const read = await confirmations.verify(state, context());
    expect(read).toMatchObject({ ok: true, digest: 'digest-1' });
    // Nothing of the caller is readable in what the client holds.
    const body = Buffer.from(state.split('.')[1], 'base64url').toString();
    for (const secret of ['alice', 'grant-1', 'app-1', 'token-a']) expect(body).not.toContain(secret);
  });

  it('is refused when one character is changed, or when it is not a state at all', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    const state = await confirmations.mint('digest-1', context());
    const flipped = (at: number) => state.slice(0, at) + (state[at] === 'A' ? 'B' : 'A') + state.slice(at + 1);
    for (const forged of [flipped(8), flipped(state.length - 3), `${state}x`, state.slice(0, -1), '', 'v1.e30.AAAA', '{"ok":true}']) {
      expect(await confirmations.verify(forged, context())).toEqual({ ok: false, reason: 'invalid' });
    }
  });

  it('is refused when another process minted it: the key is made at start and never stored', async () => {
    const state = await createConfirmations({ ttlMs: 300_000 }).mint('digest-1', context());
    expect(await createConfirmations({ ttlMs: 300_000 }).verify(state, context())).toEqual({ ok: false, reason: 'invalid' });
  });

  it('binds each of its parts in its own place: an identifier cannot pass for the start of the next', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    const state = await confirmations.mint('digest-1', context({ caller: { ...alice, userId: 'u1\0g1', grantId: 'x' } }));
    expect(await confirmations.verify(state, context({ caller: { ...alice, userId: 'u1', grantId: 'g1\0x' } }))).toEqual({ ok: false, reason: 'invalid' });
    const quoted = await confirmations.mint('digest-1', context({ caller: { ...alice, userId: 'u1","g1', grantId: 'x' } }));
    expect(await confirmations.verify(quoted, context({ caller: { ...alice, userId: 'u1', grantId: 'g1","x' } }))).toEqual({ ok: false, reason: 'invalid' });
  });

  it('is refused for another user, another grant of the same user, another client, another method', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    const state = await confirmations.mint('digest-1', context());
    const others = [
      context({ caller: { ...alice, userId: 'mallory' } }),
      context({ caller: { ...alice, grantId: 'grant-2' } }),
      context({ caller: { ...alice, clientId: 'app-2' } }),
      context({ method: 'resources/read' }),
    ];
    for (const other of others) expect(await confirmations.verify(state, other)).toEqual({ ok: false, reason: 'invalid' });
    // A refreshed token of the same grant is the same caller.
    expect(await confirmations.verify(state, context({ caller: { ...alice, token: 'token-b' } }))).toMatchObject({ ok: true });
  });

  it('expires with the wait for the answer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    const state = await confirmations.mint('digest-1', context());
    vi.setSystemTime(new Date('2026-12-05T10:04:59Z'));
    expect(await confirmations.verify(state, context())).toMatchObject({ ok: true });
    vi.setSystemTime(new Date('2026-12-05T10:05:01Z'));
    expect(await confirmations.verify(state, context())).toEqual({ ok: false, reason: 'expired' });
  });
});

describe('single use', () => {
  it('takes an identifier once', () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    expect(confirmations.consume('a', 'grant-1')).toBe('ok');
    expect(confirmations.consume('a', 'grant-1')).toBe('used');
    // Whoever presents it again: an identifier is used for everyone.
    expect(confirmations.consume('a', 'grant-2')).toBe('used');
    expect(confirmations.consume('b', 'grant-1')).toBe('ok');
  });

  it('forgets an identifier only when its state can no longer verify', () => {
    let now = 0;
    const confirmations = createConfirmations({ ttlMs: 300_000, now: () => now });
    confirmations.consume('a', 'grant-1');
    now = 300_000;
    expect(confirmations.consume('a', 'grant-1')).toBe('used');
    expect(confirmations.size()).toBe(1);
    // A state lives ttlMs rounded up to a second: one second more, and the identifier is no longer needed.
    now = 301_001;
    confirmations.consume('b', 'grant-1');
    expect(confirmations.size()).toBe(1);
  });

  it('refuses when the list is full, rather than forgetting what it holds', () => {
    const confirmations = createConfirmations({ ttlMs: 300_000, maxUsed: 2 });
    expect([confirmations.consume('a', 'g1'), confirmations.consume('b', 'g2'), confirmations.consume('c', 'g3')]).toEqual(['ok', 'ok', 'full']);
    expect(confirmations.consume('a', 'g3')).toBe('used');
  });

  it('one connection cannot fill the list for the others: it has a share of its own', () => {
    let now = 0;
    const confirmations = createConfirmations({ ttlMs: 300_000, now: () => now, maxUsedPerGrant: 3 });
    expect(['m1', 'm2', 'm3', 'm4'].map((jti) => confirmations.consume(jti, 'mallory'))).toEqual(['ok', 'ok', 'ok', 'full']);
    // Another connection, of the same user or not, is untouched by it.
    expect(confirmations.consume('a1', 'alice')).toBe('ok');
    // What was refused was not marked: once the share frees up, it can be spent.
    now = 301_001;
    expect(confirmations.consume('m4', 'mallory')).toBe('ok');
  });
});

describe('confirm', () => {
  const digest = operationDigest(OPERATION);
  const sound = (jti = 'j1'): RoundState => ({ ok: true, jti, digest });

  it('asks when there is no state, whatever answer came with the call', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    for (const ctx of [context(), context({ responses: accept })]) {
      const outcome = await confirm(ctx, confirmations, OPERATION);
      expect(outcome.kind).toBe('ask');
      if (outcome.kind !== 'ask') continue;
      const question = outcome.result.inputRequests?.[CONFIRM_KEY] as { method: string; params: { message: string; requestedSchema: { properties: Record<string, { type: string; default: unknown }>; required: string[] } } };
      expect(question.method).toBe('elicitation/create');
      expect(question.params.message).toBe(OPERATION.message);
      expect(question.params.requestedSchema.properties.conferma).toMatchObject({ type: 'boolean', default: false, title: 'Confermo' });
      expect(question.params.requestedSchema.required).toEqual(['conferma']);
      expect(await confirmations.verify(outcome.result.requestState!, ctx)).toMatchObject({ ok: true, digest });
    }
  });

  it('confirms only an Accept with the box ticked, under a sound state for this very operation', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    expect(await confirm(context({ state: sound(), responses: accept }), confirmations, OPERATION)).toEqual({ kind: 'confirmed' });
  });

  it('a sound state with no answer asks again', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    expect((await confirm(context({ state: sound() }), confirmations, OPERATION)).kind).toBe('ask');
    expect(confirmations.size()).toBe(0);
  });

  it('a sound state for another operation asks for this one, even with an Accept', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    const other = { ...OPERATION, ids: ['i1', 'i2'] };
    const outcome = await confirm(context({ state: sound(), responses: accept }), confirmations, other);
    expect(outcome.kind).toBe('ask');
    // The answer given for something else was not spent, and confirms nothing here.
    expect(confirmations.size()).toBe(0);
  });

  it('anything but an Accept with the box ticked cancels, and spends the state', async () => {
    const cases: [unknown, string][] = [
      [{ action: 'decline' }, 'declined'],
      [{ action: 'cancel' }, 'declined'],
      [{ action: 'accept' }, 'unticked'],
      [{ action: 'accept', content: {} }, 'unticked'],
      [{ action: 'accept', content: { conferma: false } }, 'unticked'],
      [{ action: 'accept', content: { conferma: 'true' } }, 'unticked'],
      [{ action: 'accept', content: { conferma: 1 } }, 'unticked'],
    ];
    for (const [answer, why] of cases) {
      const confirmations = createConfirmations({ ttlMs: 300_000 });
      expect(await confirm(context({ state: sound(), responses: { [CONFIRM_KEY]: answer } }), confirmations, OPERATION)).toEqual({ kind: 'cancelled', why });
      expect(await confirm(context({ state: sound(), responses: accept }), confirmations, OPERATION)).toEqual({ kind: 'refused', why: 'used' });
    }
  });

  it('reads the answer only under the form’s own key: what sits on the object’s prototype is not an answer', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    // As a client's JSON `{"__proto__": {"conferma": …}}` ends up once the SDK has copied it key by key.
    const inherited = Object.create({ [CONFIRM_KEY]: accept[CONFIRM_KEY] }) as Record<string, unknown>;
    expect((await confirm(context({ state: sound(), responses: inherited }), confirmations, OPERATION)).kind).toBe('ask');
    expect(confirmations.size()).toBe(0);
  });

  it('a connection that has spent its share of confirmations is told to wait, and nothing is deleted', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000, maxUsedPerGrant: 1 });
    expect(await confirm(context({ state: sound('j1'), responses: accept }), confirmations, OPERATION)).toEqual({ kind: 'confirmed' });
    expect(await confirm(context({ state: sound('j2'), responses: accept }), confirmations, OPERATION)).toEqual({ kind: 'refused', why: 'busy' });
    // Another connection confirms as usual.
    const other = context({ caller: { ...alice, grantId: 'grant-2' }, state: sound('j3'), responses: accept });
    expect(await confirm(other, confirmations, OPERATION)).toEqual({ kind: 'confirmed' });
  });

  it('an answer that is not an elicitation answer is no answer', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    for (const answer of [true, 'accept', { conferma: true }, { action: 'yes', content: { conferma: true } }, [accept[CONFIRM_KEY]]]) {
      expect((await confirm(context({ state: sound(), responses: { [CONFIRM_KEY]: answer } }), confirmations, OPERATION)).kind).not.toBe('confirmed');
    }
    // Under another key, too.
    expect((await confirm(context({ state: sound(), responses: { altro: accept[CONFIRM_KEY] } }), confirmations, OPERATION)).kind).toBe('ask');
  });

  it('confirms once: the second presentation is refused, one after the other and at the same moment', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000 });
    const again = () => confirm(context({ state: sound(), responses: accept }), confirmations, OPERATION);
    expect(await again()).toEqual({ kind: 'confirmed' });
    expect(await again()).toEqual({ kind: 'refused', why: 'used' });
    const together = await Promise.all([1, 2, 3].map(() => confirm(context({ state: sound('j2'), responses: accept }), confirmations, OPERATION)));
    expect(together.filter((outcome) => outcome.kind === 'confirmed')).toHaveLength(1);
    expect(together.filter((outcome) => outcome.kind === 'refused')).toHaveLength(2);
  });
});

describe('another holder (the desktop app\'s local server)', () => {
  // The local server has no OAuth caller: a confirmation belongs to the connection that called. Here the connection
  // rides in the context the way the local entry will carry it; what matters is that the module asks only `holderOf`.
  const connectionOf = (ctx: ServerContext): Holder => {
    const id = (ctx as unknown as { connection?: string }).connection;
    if (!id) throw new Error('no connection');
    return { binding: JSON.stringify(['local', id]), spender: id };
  };
  const local = (connection: string, options: { state?: RoundState; responses?: Record<string, unknown> } = {}): ServerContext =>
    ({ mcpReq: { method: 'tools/call', inputResponses: options.responses, requestState: () => options.state }, connection }) as unknown as ServerContext;

  it('binds the state to the connection, and needs no online caller', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000, holderOf: connectionOf });
    // A connection's name that no random uuid or digest of the state can hold by chance.
    const state = await confirmations.mint('digest-1', local('connection-alpha'));
    expect(await confirmations.verify(state, local('connection-alpha'))).toMatchObject({ ok: true, digest: 'digest-1' });
    expect(await confirmations.verify(state, local('connection-beta'))).toEqual({ ok: false, reason: 'invalid' });
    expect(Buffer.from(state.split('.')[1], 'base64url').toString()).not.toContain('connection-alpha');
  });

  it('counts the used identifiers under the connection that spends them', async () => {
    const confirmations = createConfirmations({ ttlMs: 300_000, holderOf: connectionOf, maxUsedPerGrant: 1 });
    const digest = operationDigest(OPERATION);
    const sound = (jti: string): RoundState => ({ ok: true, jti, digest });
    expect(await confirm(local('c1', { state: sound('j1'), responses: accept }), confirmations, OPERATION)).toEqual({ kind: 'confirmed' });
    expect(await confirm(local('c1', { state: sound('j2'), responses: accept }), confirmations, OPERATION)).toEqual({ kind: 'refused', why: 'busy' });
    // Another connection has its own share.
    expect(await confirm(local('c2', { state: sound('j3'), responses: accept }), confirmations, OPERATION)).toEqual({ kind: 'confirmed' });
  });

  it('a state of the online holder is not one of a local connection, nor the other way round', async () => {
    const online = createConfirmations({ ttlMs: 300_000 });
    expect(online.spenderOf(context())).toBe('grant-1');
    expect(onlineHolder(context()).spender).toBe('grant-1');
    const shared = createConfirmations({ ttlMs: 300_000, holderOf: (ctx) => ((ctx as unknown as { connection?: string }).connection ? connectionOf(ctx) : onlineHolder(ctx)) });
    const minted = await shared.mint('digest-1', context());
    expect(await shared.verify(minted, local('grant-1'))).toEqual({ ok: false, reason: 'invalid' });
  });
});

describe('staleState', () => {
  it('says nothing of a call with no state or a sound one', () => {
    expect(staleState(context())).toBeUndefined();
    expect(staleState(context({ state: { ok: true, jti: 'j', digest: 'd' } }))).toBeUndefined();
  });

  it('ends the call for a state that expired or does not verify, before anything is read', () => {
    expect(staleState(context({ state: { ok: false, reason: 'expired' } }))).toEqual({ kind: 'cancelled', why: 'timeout' });
    expect(staleState(context({ state: { ok: false, reason: 'invalid' } }))).toEqual({ kind: 'refused', why: 'invalid' });
  });
});

describe('whether the client can show a form', () => {
  const session = (capabilities: unknown) => ({ server: { getClientCapabilities: () => capabilities } }) as unknown as McpServer;
  const modern = roundTrip(createConfirmations({ ttlMs: 300_000 }));
  const legacy = pushedForm(1000);

  it('reads capabilities the same way wherever they come from', () => {
    expect(showsForms({ elicitation: { form: {} } })).toBe(true);
    expect(showsForms({ elicitation: { form: {}, url: {} } })).toBe(true);
    // A bare declaration is the way to say «forms» that came before the modes.
    expect(showsForms({ elicitation: {} })).toBe(true);
    for (const cannot of [{ elicitation: { url: {} } }, {}, undefined, null, { elicitation: null }, { elicitation: [] }, { elicitation: 'yes' }, { elicitation: Object.create({ form: {} }) && { url: {} } }]) {
      expect(showsForms(cannot)).toBe(false);
    }
  });

  it('on MCP 2026-07-28: what the request itself says, never a session’s word', () => {
    expect(modern.canAsk(context({ capabilities: { elicitation: { form: {} } } }), session(undefined))).toBe(true);
    expect(modern.canAsk(context({ capabilities: {} }), session({ elicitation: { form: {} } }))).toBe(false);
    expect(modern.canAsk(context(), session({ elicitation: { form: {} } }))).toBe(false);
  });

  it('on a 2025 session: what the handshake said, never what a request adds in its _meta', () => {
    expect(legacy.canAsk(context(), session({ elicitation: { form: {} } }))).toBe(true);
    expect(legacy.canAsk(context(), session({ elicitation: {} }))).toBe(true);
    expect(legacy.canAsk(context(), session({ elicitation: { url: {} } }))).toBe(false);
    expect(legacy.canAsk(context(), session({}))).toBe(false);
    expect(legacy.canAsk(context(), session(undefined))).toBe(false);
    // The request claims forms in its own metadata; its session never declared them.
    expect(legacy.canAsk(context({ capabilities: { elicitation: {} } }), session({}))).toBe(false);
  });
});
