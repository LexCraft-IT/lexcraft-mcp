import type { Core, CoreAnswer } from './core.js';
import type { FileAsk } from './tools.js';

/**
 * A file of the computer, asked of the lawyer (G-726, lexcraft-core's spec `2026-12-08-desktop-local-mcp-design.md`
 * §6.1). This process never looks at the file, nor asks for the yes: it gives the app the path, the app asks him in a
 * dialog of its own, and here one waits. He may take longer than an AI application keeps a call open, so the call ends
 * after `waitMs` with the request's id, and `work_esito_file` asks again.
 */

const FILES_PATH = '/__lexcraft/mcp/files';
/** Below the shortest limit an AI application puts on a call (a minute). */
export const FILE_WAIT_MS = 45_000;
export const FILE_POLL_MS = 1_000;

export type FileOutcome =
  | { kind: 'refused'; answer: CoreAnswer }
  | { kind: 'waiting'; request: string }
  | { kind: 'imported'; document: unknown }
  | { kind: 'not_imported' }
  | { kind: 'failed'; detail: string | null };

export async function askFile(core: Core, tool: string, ask: FileAsk, { waitMs = FILE_WAIT_MS, pollMs = FILE_POLL_MS } = {}): Promise<FileOutcome> {
  let request: string;
  if ('request' in ask) request = ask.request;
  else {
    const asked = await core.call('POST', FILES_PATH, { body: ask, tool });
    const id = (asked.body as { request?: unknown } | null)?.request;
    if (asked.status !== 202 || typeof id !== 'string') return { kind: 'refused', answer: asked };
    request = id;
  }
  const end = Date.now() + waitMs;
  for (;;) {
    const answer = await core.call('GET', `${FILES_PATH}/${request}`, { tool });
    if (answer.status !== 200) return { kind: 'refused', answer };
    const said = answer.body as { state?: unknown; document?: unknown; detail?: unknown } | null;
    if (said?.state === 'imported') return { kind: 'imported', document: said.document };
    if (said?.state === 'not_imported') return { kind: 'not_imported' };
    if (said?.state !== 'waiting') return { kind: 'failed', detail: typeof said?.detail === 'string' ? said.detail : null };
    if (Date.now() + pollMs > end) return { kind: 'waiting', request };
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
