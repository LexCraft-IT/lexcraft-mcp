import type { Request, Response } from 'express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { buildServer } from './build.js';
import type { McpConfig } from './config.js';
import { roundTrip, type Confirmations } from './confirmation.js';
import type { Features } from './features.js';

const report = (error: Error) => console.error('[mcp] request failed:', error.message);

/**
 * The leg of MCP 2026-07-28: every request carries its revision, its client and its capabilities, and is
 * served by a server built for it and thrown away; there is no session and nothing is kept between requests.
 * `legacy: 'reject'`: a request without the envelope is never served here (the endpoint sends it to the 2025
 * leg; one that got here all the same is told which revision this leg speaks). The endpoint has already
 * introspected the request's token and set `req.auth`, which reaches the tools as their caller.
 */
export function createModernLeg(config: McpConfig, features: () => Promise<Features>, confirmations: Confirmations) {
  // A deletion is confirmed over two requests (`confirmation.ts`): the state that joins them is verified here,
  // before any tool sees it, and reaches the tools as sound or not, never as the string the client sent.
  const leg = { asker: roundTrip(confirmations), options: { requestState: { verify: confirmations.verify } } };
  const handler = createMcpHandler(async () => buildServer(config, await features(), leg), { legacy: 'reject', onerror: report });
  const node = toNodeHandler(handler, { onerror: report });
  return {
    /** Serves one request; the body is the one Express has already parsed. */
    handle: (req: Request, res: Response): Promise<void> => node(req, res, req.body),
    /** Ends the requests in flight (shutdown). */
    close: (): Promise<void> => handler.close(),
  };
}
