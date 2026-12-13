import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rpc, rpcBody, startStubs } from './stubs.js';
import { createApp } from '../src/server.js';

// A deletion on MCP 2026-07-28 (spec 2026-12-05-mcp-2026-07-28-design, §4.4), as raw requests: the first call is
// answered with the question and a sealed state, the second brings the user's answer and the state back. Both
// come through the client, so every one of these is something a client, or whoever holds its token, can send.
let env: Awaited<ReturnType<typeof startStubs>>;
beforeAll(async () => {
  env = await startStubs();
});
afterAll(async () => env.close());

const ALL = 'dossier:read dossier:write lingo:cards:read lingo:cards:write content:delete';
beforeEach(() => {
  env.stub.tokens = {
    alice: { active: true, scope: ALL },
    // The same user through another connection of the same application, and through another application.
    aliceOtherGrant: { active: true, scope: ALL, grant: 'grant-2' },
    aliceOtherClient: { active: true, scope: ALL, client: 'client-2' },
    // The same connection after its token was refreshed.
    aliceRefreshed: { active: true, scope: ALL },
    mallory: { active: true, scope: ALL, sub: 'user-2', grant: 'grant-9' },
  };
  env.stub.apiCalls = [];
  env.stub.exchanges = [];
  env.stub.apiOverride = undefined;
  env.stub.dossiers = [
    {
      id: 'd1',
      name: 'Prova',
      task_count: 0,
      items: [
        { id: 'i1', item_type: 'norm', title: 'legge', citation: 'art. 3, l. 31 dicembre 2012, n. 247', content: {}, about_item_id: null },
        { id: 'i2', item_type: 'norm', title: 'legge', citation: 'art. 25, l. 31 dicembre 2012, n. 247', content: {}, about_item_id: null },
      ],
    },
    { id: 'd2', name: 'Altra', task_count: 0, items: [{ id: 'k1', item_type: 'norm', title: 'legge', citation: 'art. 2043 c.c.', content: {}, about_item_id: null }] },
  ];
  env.stub.cards = [{ id: 'c1', materia: 'DIRITTO_CIVILE', stato: 'BOZZA_PERSONALE', istituto: 'Responsabilità', domanda: 'Che cos’è?', createdAt: '2026-11-02T10:00:00.000Z' }];
});
afterEach(() => vi.useRealTimers());

const REVISION = '2026-07-28';
const FORMS = { elicitation: { form: {} } };
type Extra = { inputResponses?: unknown; requestState?: unknown };
let nextId = 1;

/** One `tools/call` of a 2026-07-28 client. `extra` is what a retry adds beside the arguments. */
async function call(name: string, args: Record<string, unknown>, extra: Extra = {}, options: { token?: string; capabilities?: unknown; url?: string } = {}) {
  const response = await rpc(
    options.url ?? env.mcpUrl,
    {
      jsonrpc: '2.0',
      id: nextId++,
      method: 'tools/call',
      params: {
        name,
        arguments: args,
        ...extra,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': REVISION,
          'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '0' },
          'io.modelcontextprotocol/clientCapabilities': options.capabilities ?? FORMS,
        },
      },
    },
    { authorization: `Bearer ${options.token ?? 'alice'}`, 'mcp-protocol-version': REVISION, 'mcp-method': 'tools/call', 'mcp-name': name },
  );
  const body = await rpcBody(response);
  return { status: response.status, result: body.result as Result | undefined, error: body.error as { code: number; message: string } | undefined };
}
interface Result {
  resultType?: string;
  isError?: boolean;
  content?: { text: string }[];
  inputRequests?: Record<string, { method: string; params: { message: string } }>;
  requestState?: string;
}
const text = (result: Result | undefined) => result?.content?.[0]?.text ?? '';
const ACCEPT = { conferma: { action: 'accept', content: { conferma: true } } };
const VOCI = 'lexcraft_elimina_voci_dossier';
const trashCalls = () => env.stub.apiCalls.filter((c) => c.method === 'POST' && c.path.includes('/trash'));
const deleteExchanges = () => env.stub.exchanges.filter((e) => e.scope === 'content:delete');
const nothingDeleted = () => {
  expect(trashCalls()).toEqual([]);
  expect(deleteExchanges()).toEqual([]);
};

/** The first call: the question, and the state to bring back. */
async function ask(name = VOCI, args: Record<string, unknown> = { dossier: 'Prova', voci: ['i1'] }, options: Parameters<typeof call>[3] = {}) {
  const { result } = await call(name, args, {}, options);
  expect(result?.resultType).toBe('input_required');
  return { state: result!.requestState!, message: result!.inputRequests!.conferma.params.message };
}
const isQuestion = (result: Result | undefined) => result?.resultType === 'input_required' && typeof result.requestState === 'string';

describe('the two calls', () => {
  it('the first call answers with the question and deletes nothing', async () => {
    const { result } = await call(VOCI, { dossier: 'Prova', voci: ['i1'] });
    expect(result?.resultType).toBe('input_required');
    const question = result!.inputRequests!.conferma;
    expect(question.method).toBe('elicitation/create');
    expect(question.params).toMatchObject({
      mode: 'form',
      requestedSchema: { type: 'object', properties: { conferma: { type: 'boolean', title: 'Confermo', default: false } }, required: ['conferma'] },
    });
    expect(question.params.message).toContain('ELIMINAZIONE — Spostare nel cestino 1 voce del dossier «Prova»?');
    expect(question.params.message).toContain('art. 3, l. 31 dicembre 2012, n. 247');
    expect(result!.requestState).toMatch(/^v1\./);
    nothingDeleted();
  });

  it('the state shows the client nothing of the user, the connection or the token', async () => {
    const { state } = await ask();
    const readable = Buffer.from(state.split('.')[1], 'base64url').toString();
    for (const hidden of ['user-1', 'grant-1', 'client-1', 'alice']) expect(readable).not.toContain(hidden);
  });

  it('the second call, with the Accept and the state, moves exactly what was shown', async () => {
    const { state } = await ask(VOCI, { dossier: 'Prova', voci: ['i2', 'i1'] });
    const { result } = await call(VOCI, { dossier: 'Prova', voci: ['i2', 'i1'] }, { inputResponses: ACCEPT, requestState: state });
    expect(result?.resultType).toBe('complete');
    expect(result?.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ spostate_nel_cestino: 2, non_trovate: [] });
    expect(trashCalls()).toEqual([expect.objectContaining({ path: '/dossiers/d1/trash-items', bearer: 'api-token-for-content:delete', body: { itemIds: ['i2', 'i1'] } })]);
    // The delete token is exchanged once, and only on the call that brought the confirmation.
    expect(env.stub.exchanges.map((e) => e.scope)).toEqual(['dossier:read', 'dossier:read', 'content:delete']);
  });

  it('a token refreshed between the two calls is the same connection', async () => {
    const { state } = await ask();
    const { result } = await call(VOCI, { dossier: 'Prova', voci: ['i1'] }, { inputResponses: ACCEPT, requestState: state }, { token: 'aliceRefreshed' });
    expect(JSON.parse(text(result))).toMatchObject({ spostate_nel_cestino: 1 });
  });

  it('works the same for a whole dossier and for cards', async () => {
    const whole = await ask('lexcraft_elimina_dossier', { dossier: 'Altra' });
    expect(whole.message).toContain('il dossier «Altra» con 1 voce');
    const gone = await call('lexcraft_elimina_dossier', { dossier: 'Altra' }, { inputResponses: ACCEPT, requestState: whole.state });
    expect(JSON.parse(text(gone.result))).toMatchObject({ dossier_nel_cestino: 'Altra', voci: 1 });
    expect(trashCalls()).toEqual([expect.objectContaining({ path: '/dossiers/d2/trash', body: { itemIds: ['k1'], taskCount: 0 } })]);

    const cards = await ask('lexcraft_elimina_card', { schede: ['c1'] });
    expect(cards.message).toContain('1 scheda di Learn');
    const moved = await call('lexcraft_elimina_card', { schede: ['c1'] }, { inputResponses: ACCEPT, requestState: cards.state });
    expect(JSON.parse(text(moved.result))).toMatchObject({ spostate_nel_cestino: 1 });
  });
});

describe('nothing is deleted without the user’s answer', () => {
  const args = { dossier: 'Prova', voci: ['i1'] };

  it('an Accept with no state is no confirmation: the question again', async () => {
    const { result } = await call(VOCI, args, { inputResponses: ACCEPT });
    expect(isQuestion(result)).toBe(true);
    nothingDeleted();
  });

  it('a state with no answer is no confirmation: the question again', async () => {
    const { state } = await ask();
    const { result } = await call(VOCI, args, { requestState: state });
    expect(isQuestion(result)).toBe(true);
    nothingDeleted();
  });

  it('an answer under another key, or one that is not an answer, is no confirmation', async () => {
    for (const inputResponses of [{ altro: ACCEPT.conferma }, { conferma: true }, { conferma: 'accept' }, { conferma: { conferma: true } }, { conferma: [ACCEPT.conferma] }]) {
      const { state } = await ask();
      const { result, error } = await call(VOCI, args, { inputResponses, requestState: state });
      // Refused as a malformed request, or simply not an answer: the question again.
      expect(Boolean(error) || isQuestion(result)).toBe(true);
      nothingDeleted();
    }
  });

  it('an answer under the key __proto__ is not the form’s answer', async () => {
    const { state } = await ask();
    // Written by hand: JSON.stringify would drop a `__proto__` set this way.
    const body = `{"jsonrpc":"2.0","id":99,"method":"tools/call","params":{"name":"${VOCI}","arguments":{"dossier":"Prova","voci":["i1"]},` +
      `"inputResponses":{"__proto__":{"conferma":{"action":"accept","content":{"conferma":true}}}},"requestState":${JSON.stringify(state)},` +
      `"_meta":{"io.modelcontextprotocol/protocolVersion":"${REVISION}","io.modelcontextprotocol/clientInfo":{"name":"raw","version":"0"},"io.modelcontextprotocol/clientCapabilities":{"elicitation":{"form":{}}}}}}`;
    const response = await fetch(env.mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer alice', 'mcp-protocol-version': REVISION, 'mcp-method': 'tools/call', 'mcp-name': VOCI },
      body,
    });
    const answered = await rpcBody(response);
    expect(Boolean(answered.error) || isQuestion(answered.result as Result)).toBe(true);
    nothingDeleted();
  });

  for (const [label, answer, words] of [
    ['Decline', { action: 'decline' }, /non è stata confermata/],
    ['Cancel', { action: 'cancel' }, /non è stata confermata/],
    ['Accept with the box empty', { action: 'accept', content: { conferma: false } }, /senza spuntare la casella «Confermo»/],
    ['Accept with no content', { action: 'accept' }, /senza spuntare la casella «Confermo»/],
    ['Accept with a box that is not a boolean', { action: 'accept', content: { conferma: 'true' } }, /senza spuntare la casella «Confermo»/],
  ] as const) {
    it(`${label} deletes nothing, with its own words, and the state is spent`, async () => {
      const { state } = await ask();
      const { result } = await call(VOCI, args, { inputResponses: { conferma: answer }, requestState: state });
      expect(result?.resultType).toBe('complete');
      expect(JSON.parse(text(result))).toMatchObject({ esito: 'annullata', messaggio: expect.stringMatching(words) });
      // The same state cannot be turned into a confirmation afterwards.
      const after = await call(VOCI, args, { inputResponses: ACCEPT, requestState: state });
      expect(after.result?.isError).toBe(true);
      expect(text(after.result)).toMatch(/già stata usata/);
      nothingDeleted();
    });
  }

  it('a client that did not say it can show a form is refused before anything is read', async () => {
    for (const capabilities of [{}, { elicitation: { url: {} } }]) {
      const { result } = await call(VOCI, args, {}, { capabilities });
      expect(result?.isError).toBe(true);
      expect(text(result)).toMatch(/non può chiederti conferma/);
      // Not even with an Accept and a sound state minted for a client that could.
      const { state } = await ask();
      env.stub.exchanges = [];
      const forced = await call(VOCI, args, { inputResponses: ACCEPT, requestState: state }, { capabilities });
      expect(forced.result?.isError).toBe(true);
      expect(env.stub.exchanges).toEqual([]);
    }
    nothingDeleted();
  });

  it('without the permission to delete nothing is asked or read, state or not', async () => {
    env.stub.tokens.alice = { active: true, scope: 'dossier:read dossier:write' };
    const { result } = await call(VOCI, args, { inputResponses: ACCEPT, requestState: 'v1.e30.AAAA' });
    expect(result?.isError).toBe(true);
    expect(text(result)).toMatch(/Impostazioni → Applicazioni collegate/);
    expect(env.stub.exchanges).toEqual([]);
  });
});

describe('a state that is not sound is refused, and nothing is read', () => {
  const args = { dossier: 'Prova', voci: ['i1'] };
  const refusedUnread = async (extra: Extra, options: Parameters<typeof call>[3] = {}) => {
    env.stub.exchanges = [];
    const { result } = await call(VOCI, args, extra, options);
    expect(result?.isError).toBe(true);
    expect(text(result)).toMatch(/non vale per questa richiesta/);
    expect(env.stub.exchanges).toEqual([]);
    nothingDeleted();
  };

  it('altered by one character, cut, extended, or made up', async () => {
    const { state } = await ask();
    const flip = (at: number) => state.slice(0, at) + (state[at] === 'A' ? 'B' : 'A') + state.slice(at + 1);
    for (const forged of [flip(10), flip(state.length - 2), state.slice(0, -1), `${state}A`, 'v1.e30.AAAA', 'not a state']) {
      await refusedUnread({ inputResponses: ACCEPT, requestState: forged });
    }
  });

  it('with a payload rewritten to name other targets under the old seal', async () => {
    const { state } = await ask();
    const [version, body, mac] = state.split('.');
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    payload.p.digest = 'another-digest';
    const forged = [version, Buffer.from(JSON.stringify(payload)).toString('base64url'), mac].join('.');
    await refusedUnread({ inputResponses: ACCEPT, requestState: forged });
  });

  it('presented by another user', async () => {
    const { state } = await ask();
    await refusedUnread({ inputResponses: ACCEPT, requestState: state }, { token: 'mallory' });
  });

  it('presented through another connection of the same user: another grant, another application', async () => {
    const { state } = await ask();
    await refusedUnread({ inputResponses: ACCEPT, requestState: state }, { token: 'aliceOtherGrant' });
    await refusedUnread({ inputResponses: ACCEPT, requestState: state }, { token: 'aliceOtherClient' });
  });

  it('minted by another process: after a restart every pending confirmation is void', async () => {
    const { state } = await ask();
    const restarted: Server = await new Promise((resolve) => {
      const s = createApp(env.config, { requestsPerMinute: 100_000, featuresFreshMs: 0, featuresStaleMs: 0 }).listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const url = `http://127.0.0.1:${(restarted.address() as AddressInfo).port}/mcp`;
      await refusedUnread({ inputResponses: ACCEPT, requestState: state }, { url });
    } finally {
      await new Promise((r) => restarted.close(r));
    }
  });

  it('a state that is not a string never reaches a tool', async () => {
    for (const requestState of [{ ok: true, jti: 'j', digest: 'd' }, ['v1.e30.AAAA'], 7, true]) {
      const { result, error } = await call(VOCI, args, { inputResponses: ACCEPT, requestState });
      // Refused as a malformed request, or as a state that does not verify.
      expect(Boolean(error) || result?.isError === true).toBe(true);
      nothingDeleted();
    }
  });

  it('an answer that comes after the wait is told so, and deletes nothing', async () => {
    // The stub's wait is 1.5 s, which a state rounds up to 2.
    const { state } = await ask();
    await new Promise((r) => setTimeout(r, 3100));
    env.stub.exchanges = [];
    const { result } = await call(VOCI, args, { inputResponses: ACCEPT, requestState: state });
    expect(result?.isError).toBeFalsy();
    expect(JSON.parse(text(result))).toMatchObject({ esito: 'annullata', messaggio: expect.stringMatching(/Nessuna risposta alla richiesta di conferma in tempo/) });
    expect(env.stub.exchanges).toEqual([]);
    nothingDeleted();
  });
});

describe('a sound state confirms one operation only', () => {
  it('not another tool', async () => {
    const { state } = await ask(VOCI, { dossier: 'Altra', voci: ['k1'] });
    const { result } = await call('lexcraft_elimina_dossier', { dossier: 'Altra' }, { inputResponses: ACCEPT, requestState: state });
    // It is asked about what this call would delete; the Accept given for something else confirms nothing.
    expect(isQuestion(result)).toBe(true);
    expect(result!.inputRequests!.conferma.params.message).toContain('il dossier «Altra»');
    nothingDeleted();
  });

  it('not another dossier, one more entry, another entry, or the same entries in another order', async () => {
    const { state } = await ask(VOCI, { dossier: 'Prova', voci: ['i1'] });
    for (const other of [{ dossier: 'Altra', voci: ['k1'] }, { dossier: 'Prova', voci: ['i1', 'i2'] }, { dossier: 'Prova', voci: ['i2'] }]) {
      const { result } = await call(VOCI, other, { inputResponses: ACCEPT, requestState: state });
      expect(isQuestion(result)).toBe(true);
    }
    const both = await ask(VOCI, { dossier: 'Prova', voci: ['i1', 'i2'] });
    const reordered = await call(VOCI, { dossier: 'Prova', voci: ['i2', 'i1'] }, { inputResponses: ACCEPT, requestState: both.state });
    expect(isQuestion(reordered.result)).toBe(true);
    nothingDeleted();
  });

  it('not cards with a state for entries', async () => {
    const { state } = await ask();
    const { result } = await call('lexcraft_elimina_card', { schede: ['c1'] }, { inputResponses: ACCEPT, requestState: state });
    expect(isQuestion(result)).toBe(true);
    nothingDeleted();
  });

  it('not what the dossier has become: an entry added, a citation changed, a task added', async () => {
    const changes: (() => void)[] = [
      () => env.stub.dossiers[1].items.push({ id: 'k2', item_type: 'note', title: 'Nota', citation: null, content: 'x', about_item_id: null }),
      () => (env.stub.dossiers[1].items[0].citation = 'art. 2059 c.c.'),
      () => (env.stub.dossiers[1].task_count = 2),
    ];
    for (const change of changes) {
      const before = await ask('lexcraft_elimina_dossier', { dossier: 'Altra' });
      change();
      const { result } = await call('lexcraft_elimina_dossier', { dossier: 'Altra' }, { inputResponses: ACCEPT, requestState: before.state });
      // The user is shown what would go now, and asked again.
      expect(isQuestion(result)).toBe(true);
      expect(result!.inputRequests!.conferma.params.message).not.toBe(before.message);
    }
    nothingDeleted();
  });

  it('once: presented again it deletes nothing more, even after the entries were restored', async () => {
    const args = { dossier: 'Prova', voci: ['i1'] };
    const { state } = await ask(VOCI, args);
    const retry = { inputResponses: ACCEPT, requestState: state };
    expect(JSON.parse(text((await call(VOCI, args, retry)).result))).toMatchObject({ spostate_nel_cestino: 1 });
    // The user restores the entry from the trash within the state's life.
    env.stub.dossiers[0].items.unshift({ id: 'i1', item_type: 'norm', title: 'legge', citation: 'art. 3, l. 31 dicembre 2012, n. 247', content: {}, about_item_id: null });
    const again = await call(VOCI, args, retry);
    expect(again.result?.isError).toBe(true);
    expect(text(again.result)).toMatch(/già stata usata/);
    expect(trashCalls()).toHaveLength(1);
    expect(deleteExchanges()).toHaveLength(1);
  });

  it('once: three presentations at the same moment delete once', async () => {
    const args = { dossier: 'Prova', voci: ['i1'] };
    const { state } = await ask(VOCI, args);
    // The server answers each read slowly, so that the three are inside the tool together.
    env.stub.apiOverride = async (method) => {
      if (method === 'GET') await new Promise((r) => setTimeout(r, 150));
      return undefined;
    };
    const results = await Promise.all([1, 2, 3].map(() => call(VOCI, args, { inputResponses: ACCEPT, requestState: state })));
    expect(results.filter(({ result }) => !result?.isError && text(result).includes('spostate_nel_cestino'))).toHaveLength(1);
    expect(results.filter(({ result }) => result?.isError && /già stata usata/.test(text(result)))).toHaveLength(2);
    expect(trashCalls()).toHaveLength(1);
    expect(deleteExchanges()).toHaveLength(1);
  });
});

describe('one connection’s share of confirmations', () => {
  it('a connection that spent its share is told to wait; another connection is not held back', async () => {
    const small: Server = await new Promise((resolve) => {
      const s = createApp(env.config, { requestsPerMinute: 100_000, featuresFreshMs: 0, featuresStaleMs: 0, confirmationsPerGrant: 2 }).listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const url = `http://127.0.0.1:${(small.address() as AddressInfo).port}/mcp`;
      const args = { dossier: 'Prova', voci: ['i1'] };
      const decline = { conferma: { action: 'decline' } };
      // Two answers, declined: each spends one of the connection's two.
      for (let i = 0; i < 2; i++) {
        const { state } = await ask(VOCI, args, { url });
        expect(JSON.parse(text((await call(VOCI, args, { inputResponses: decline, requestState: state }, { url })).result))).toMatchObject({ esito: 'annullata' });
      }
      const third = await ask(VOCI, args, { url });
      const refused = await call(VOCI, args, { inputResponses: ACCEPT, requestState: third.state }, { url });
      expect(refused.result?.isError).toBe(true);
      expect(text(refused.result)).toMatch(/Troppe conferme di eliminazione/);
      nothingDeleted();
      // The same user's other connection confirms as usual.
      const other = await ask(VOCI, args, { url, token: 'aliceOtherGrant' });
      const moved = await call(VOCI, args, { inputResponses: ACCEPT, requestState: other.state }, { url, token: 'aliceOtherGrant' });
      expect(JSON.parse(text(moved.result))).toMatchObject({ spostate_nel_cestino: 1 });
    } finally {
      await new Promise((r) => small.close(r));
    }
  });
});

describe('what is logged', () => {
  it('a call answered with its question is «asked», and nothing of the state or the answer is written', async () => {
    const lines: string[] = [];
    const info = vi.spyOn(console, 'info').mockImplementation((line: string) => void lines.push(line));
    const error = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' ')));
    try {
      const { state } = await ask();
      await call(VOCI, { dossier: 'Prova', voci: ['i1'] }, { inputResponses: ACCEPT, requestState: state });
      await call(VOCI, { dossier: 'Prova', voci: ['i1'] }, { inputResponses: ACCEPT, requestState: `${state}A` });
      expect(lines.filter((line) => line.includes(`tool=${VOCI}`)).map((line) => line.match(/outcome=(\w+)/)?.[1])).toEqual(['asked', 'ok', 'refused']);
      const written = lines.join('\n');
      expect(written).not.toContain(state);
      expect(written).not.toContain('conferma');
      expect(written).not.toContain('art. 3');
    } finally {
      info.mockRestore();
      error.mockRestore();
    }
  });
});
