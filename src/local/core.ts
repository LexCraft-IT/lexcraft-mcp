import http from 'node:http';

/**
 * The desktop app's local server, as the local MCP reaches it (lexcraft-core's spec
 * `2026-12-08-desktop-local-mcp-design.md` §3): HTTP over the private socket (macOS, Linux) or named pipe (Windows)
 * the app named when the lawyer connected this application, with the connection's token. Never the window's TCP port,
 * never the network.
 */

/** The app is not running (no socket), or stopped while we talked: the tool says to open it (G-718). */
export class AppClosed extends Error {
  constructor() {
    super('app_closed');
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

export function socketCore(address: string, token: string, timeoutMs = CORE_TIMEOUT_MS): Core {
  return {
    call(method, path, options = {}) {
      const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
      const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: 'application/json' };
      if (payload !== undefined) {
        headers['content-type'] = 'application/json';
        headers['content-length'] = String(Buffer.byteLength(payload));
      }
      if (options.tool) headers['x-lexcraft-tool'] = options.tool;
      if (options.ticket) headers['x-lexcraft-confirmation'] = options.ticket;
      return new Promise((resolve, reject) => {
        const request = http.request(
          { socketPath: address, method, path: `${path}${queryString(options.query)}`, headers, agent: false, timeout: timeoutMs },
          (response) => {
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
            response.on('error', () => reject(new AppClosed()));
          },
        );
        request.on('timeout', () => request.destroy(new Error('timeout')));
        request.on('error', (error: NodeJS.ErrnoException) => reject(error.code && CLOSED.has(error.code) ? new AppClosed() : error));
        if (payload !== undefined) request.write(payload);
        request.end();
      });
    },
  };
}
