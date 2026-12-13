import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { rpc, rpcBody, startStubs } from './stubs.js';
import { SERVER_INSTRUCTIONS } from '../src/build.js';

// One endpoint, two legs (spec 2026-12-05-mcp-2026-07-28-design, §4.2): a request of MCP 2026-07-28 carries its
// revision and its client in every request and is served on its own; a 2025 client opens a session.
let env: Awaited<ReturnType<typeof startStubs>>;
beforeAll(async () => {
  env = await startStubs();
});
afterAll(async () => env.close());
beforeEach(async () => {
  await env.store.closeAll();
  env.stub.tokens = {
    good: { active: true },
    readonly: { active: true, scope: 'dossier:read' },
    revoked: { active: false },
  };
  env.stub.apiCalls = [];
  env.stub.exchanges = [];
  env.stub.apiOverride = undefined;
  env.stub.introspectionDown = false;
  env.stub.features = undefined;
});

const REVISION = '2026-07-28';
const envelope = (capabilities: Record<string, unknown> = {}) => ({
  'io.modelcontextprotocol/protocolVersion': REVISION,
  'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '0' },
  'io.modelcontextprotocol/clientCapabilities': capabilities,
});
/** A request as a 2026-07-28 client sends it: the envelope in `_meta`, and the headers that repeat it. */
function modern(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}, token = 'good') {
  const name = typeof params.name === 'string' ? { 'mcp-name': params.name } : {};
  return rpc(
    env.mcpUrl,
    { jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: envelope() } },
    { authorization: `Bearer ${token}`, 'mcp-protocol-version': REVISION, 'mcp-method': method, ...name, ...headers },
  );
}
const legacy = (body: unknown, headers: Record<string, string> = {}, token = 'good') =>
  rpc(env.mcpUrl, body, { authorization: `Bearer ${token}`, ...headers });
const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } };

async function connect(pinned: boolean, token = 'good') {
  const client = new Client({ name: 'test-client', version: '1.0.0' }, pinned ? { versionNegotiation: { mode: { pin: REVISION } } } : {});
  const transport = new StreamableHTTPClientTransport(new URL(env.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } });
  await client.connect(transport);
  return { client, transport };
}

describe('the two legs', () => {
  it('a 2025 client opens a session at initialize', async () => {
    const { client, transport } = await connect(false);
    expect(client.getNegotiatedProtocolVersion()).toBe('2025-11-25');
    expect(transport.sessionId).toBeTruthy();
    expect(env.store.size()).toBe(1);
    expect((await client.listTools()).tools.length).toBeGreaterThan(10);
    await client.close();
  });

  it('a 2026-07-28 client is served request by request, with no session', async () => {
    const { client, transport } = await connect(true);
    expect(client.getNegotiatedProtocolVersion()).toBe(REVISION);
    expect(client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    expect((await client.listTools()).tools.length).toBeGreaterThan(10);
    const status = await client.callTool({ name: 'lexcraft_elenca_dossier', arguments: {} });
    expect(status.isError).toBeFalsy();
    expect(transport.sessionId).toBeUndefined();
    expect(env.store.size()).toBe(0);
    await client.close();
  });

  it('never mints or follows a session for a request that carries the envelope', async () => {
    const opened = await legacy(initialize);
    const session = opened.headers.get('mcp-session-id')!;
    expect(session).toBeTruthy();
    // Even with a live session's id beside it, the request is served on its own and answers no session header.
    const response = await modern('tools/list', {}, { 'mcp-session-id': session });
    expect(response.status).toBe(200);
    expect(response.headers.get('mcp-session-id')).toBeNull();
    expect(((await rpcBody(response)).result as { tools: unknown[] }).tools.length).toBeGreaterThan(10);
    expect(env.store.size()).toBe(1);
  });

  it('a 2025 request never reaches the new leg: without a session it is told to initialize', async () => {
    const response = await legacy({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toMatch(/no session/);
  });

  it('GET and DELETE are a session’s: without one they are refused', async () => {
    for (const method of ['GET', 'DELETE']) {
      const response = await fetch(env.mcpUrl, { method, headers: { authorization: 'Bearer good', accept: 'text/event-stream' } });
      expect(response.status).toBe(400);
    }
  });

  it('names the revision it serves to a request that asks for another', async () => {
    const response = await rpc(
      env.mcpUrl,
      { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { ...envelope(), 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } } },
      { authorization: 'Bearer good', 'mcp-protocol-version': '2099-01-01', 'mcp-method': 'tools/list' },
    );
    expect(response.status).toBe(400);
    const body = await response.json();
    expect(body.error.code).toBe(-32022);
    expect(body.error.data.supported).toEqual([REVISION]);
  });
});

describe('what the new leg publishes', () => {
  it('lists the tools in the 2025 leg’s order, the same twice, with the cache fields', async () => {
    const old = await connect(false);
    const names = (await old.client.listTools()).tools.map((tool) => tool.name);
    await old.client.close();
    const lists = [await rpcBody(await modern('tools/list')), await rpcBody(await modern('tools/list'))].map(
      (body) => body.result as { tools: { name: string }[]; ttlMs: number; cacheScope: string },
    );
    for (const list of lists) {
      expect(list.tools.map((tool) => tool.name)).toEqual(names);
      expect(list.ttlMs).toBe(300_000);
      expect(list.cacheScope).toBe('private');
    }
  });

  it('answers server/discover with the revision, the instructions and the cache fields', async () => {
    const result = (await rpcBody(await modern('server/discover'))).result as Record<string, unknown>;
    expect(result.supportedVersions).toEqual([REVISION]);
    expect(result.instructions).toBe(SERVER_INSTRUCTIONS);
    expect(result.ttlMs).toBe(300_000);
    expect(result.cacheScope).toBe('private');
    // It has tools, and never announces a change of them: a client has nothing to listen for.
    expect(result.capabilities).toEqual({ tools: { listChanged: false } });
  });

  it('opens no stream to listen for changes it never announces', async () => {
    const started = Date.now();
    const response = await modern('subscriptions/listen', { notifications: { toolsListChanged: true } });
    // Refused and over: the answer is whole, not a stream left open.
    const body = await rpcBody(response);
    expect(body.error ?? (body.result as { isError?: boolean } | undefined)?.isError).toBeTruthy();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('lists a switched tool only while the API says it is on', async () => {
    const names = async () => ((await rpcBody(await modern('tools/list'))).result as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    expect(await names()).not.toContain('lexcraft_tracce');
    env.stub.features = { lingoTraces: true };
    expect(await names()).toContain('lexcraft_tracce');
    env.stub.features = 'down';
    expect(await names()).not.toContain('lexcraft_tracce');
  });
});

describe('shutdown and logs', () => {
  it('closes both legs: a session’s stream and what the new leg has in flight', async () => {
    const own = await startStubs();
    try {
      own.stub.tokens = { good: { active: true } };
      const session = (await rpc(own.mcpUrl, initialize, { authorization: 'Bearer good' })).headers.get('mcp-session-id')!;
      expect(own.store.size()).toBe(1);
      const stream = await fetch(own.mcpUrl, { headers: { authorization: 'Bearer good', accept: 'text/event-stream', 'mcp-session-id': session, 'mcp-protocol-version': '2025-11-25' } });
      expect(stream.status).toBe(200);
      await own.app.closeLegs();
      expect(own.store.size()).toBe(0);
      // The stream ends: reading it to the end returns instead of hanging.
      await stream.text();
      // Closing twice is harmless.
      await own.app.closeLegs();
    } finally {
      await own.close();
    }
  });

  it('logs the kind of a refused request, never the words the client sent', async () => {
    const lines: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' ')));
    const error = vi.spyOn(console, 'error').mockImplementation((...parts: unknown[]) => void lines.push(parts.join(' ')));
    try {
      await modern('tools/call', { name: 'strumento-inventato-dal-client', arguments: {} });
      await rpc(
        env.mcpUrl,
        { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { ...envelope(), 'io.modelcontextprotocol/protocolVersion': 'versione-inventata' } } },
        { authorization: 'Bearer good', 'mcp-protocol-version': 'versione-inventata', 'mcp-method': 'tools/list' },
      );
      const written = lines.join('\n');
      expect(written).not.toContain('strumento-inventato-dal-client');
      expect(written).not.toContain('versione-inventata');
    } finally {
      warn.mockRestore();
      error.mockRestore();
    }
  });
});

describe('authentication, the same on both legs', () => {
  it('no token: 401 with the discovery header', async () => {
    const response = await rpc(env.mcpUrl, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: envelope() } }, { 'mcp-protocol-version': REVISION, 'mcp-method': 'tools/list' });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('a revoked connection stops at the next request', async () => {
    const { client } = await connect(true);
    expect((await client.callTool({ name: 'lexcraft_elenca_dossier', arguments: {} })).isError).toBeFalsy();
    env.stub.tokens.good = { active: false };
    // A call, not the list: the client keeps the list for as long as its `ttlMs` says and would not ask.
    await expect(client.callTool({ name: 'lexcraft_elenca_dossier', arguments: {} })).rejects.toThrow();
    const response = await modern('tools/list');
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('a tool whose scope the token lacks is a 403 with the step-up challenge, before any tool runs', async () => {
    const call = { name: 'lexcraft_crea_dossier', arguments: { nome: 'Prova' } };
    const onNew = await modern('tools/call', call, {}, 'readonly');
    const session = (await legacy(initialize, {}, 'readonly')).headers.get('mcp-session-id')!;
    const onOld = await legacy({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: call }, { 'mcp-session-id': session }, 'readonly');
    for (const response of [onNew, onOld]) {
      expect(response.status).toBe(403);
      const header = response.headers.get('www-authenticate') ?? '';
      expect(header).toContain('error="insufficient_scope"');
      expect(header).toContain('scope="dossier:read dossier:write"');
    }
    expect(env.stub.apiCalls).toEqual([]);
  });

  it('the authorization server down is a 503 on the new leg too', async () => {
    env.stub.introspectionDown = true;
    expect((await modern('tools/list')).status).toBe(503);
  });
});
