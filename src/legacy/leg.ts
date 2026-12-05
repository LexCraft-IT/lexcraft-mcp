import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import type { McpServer } from '@modelcontextprotocol/server';
import type { Caller } from '../auth.js';
import { buildServer } from '../build.js';
import type { McpConfig } from '../config.js';
import type { Features } from '../features.js';
import { pushedForm } from './ask.js';
import type { SessionStore } from './sessions.js';

const sessionNotFound = (res: Response) =>
  res.status(404).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });

const sessionId = (req: Request): string | undefined => {
  const value = req.headers['mcp-session-id'];
  return typeof value === 'string' && value ? value : undefined;
};

/**
 * The 2025 leg (second round, §4.5): clients of MCP 2025-11-25 and earlier, over sessions. A session starts
 * at `initialize` and belongs to the user and grant of its token; it is what lets a tool ask such a client
 * to confirm mid-call, since those revisions have no other way back to the client. The endpoint has already
 * introspected the request's token and set `req.auth`: a session never stands in for authentication.
 */
export function createLegacyLeg(config: McpConfig, store: SessionStore, features: () => Promise<Features>) {
  // A session is asked to confirm with a form pushed inside the open call. The SDK could instead serve these
  // sessions the question of MCP 2026-07-28 through its shim; it is switched off, so that nothing changes for a
  // 2025 client (one reading of the data, this server's words when the wait ends), and so that an
  // `input_required` answered here by mistake fails loudly.
  const leg = { asker: pushedForm(config.confirmationTimeoutMs), options: { inputRequired: { legacyShim: false } } };
  return {
    /** A POST of a 2025 client: a request of an open session, or the `initialize` that opens one. */
    async post(req: Request, res: Response, caller: Caller): Promise<void> {
      const id = sessionId(req);
      if (id) {
        const session = store.find(id, caller);
        if (!session) return void sessionNotFound(res);
        await session.transport.handleRequest(req, res, req.body);
        return;
      }
      if ((req.body as { method?: unknown }).method !== 'initialize') {
        res.status(400).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Bad Request: no session; start with initialize' }, id: null });
        return;
      }
      await store.sweep();
      if (!store.reserve()) {
        res.status(503).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Too many open sessions: retry later' }, id: null });
        return;
      }
      let server: McpServer | undefined;
      let transport: NodeStreamableHTTPServerTransport | undefined;
      try {
        // What the server has on, asked once per session (closed when it cannot say).
        server = buildServer(config, await features(), leg);
        const opened = server;
        // No JSON responses: a tool that asks the user to confirm sends that
        // request back on the call's own SSE stream.
        const created: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (newId) =>
            store.add({ id: newId, userId: caller.userId, grantId: caller.grantId, transport: created, server: opened, lastSeen: Date.now() }),
        });
        transport = created;
        created.onclose = () => {
          if (created.sessionId) void store.close(created.sessionId);
        };
        await server.connect(created);
        await created.handleRequest(req, res, req.body);
      } finally {
        store.release();
        // What did not become a session in the store (refused, failed, not taken) must not stay alive.
        if (!transport?.sessionId || !store.has(transport.sessionId)) {
          await transport?.close();
          await server?.close();
        }
      }
    },

    /** GET opens the session's server-to-client stream; DELETE ends the session. */
    async session(req: Request, res: Response, caller: Caller): Promise<void> {
      const id = sessionId(req);
      if (!id) {
        res.status(400).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Bad Request: Mcp-Session-Id required' }, id: null });
        return;
      }
      const session = store.find(id, caller);
      if (!session) return void sessionNotFound(res);
      await session.transport.handleRequest(req, res);
    },
  };
}
