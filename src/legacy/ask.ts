import { SdkError, SdkErrorCode } from '@modelcontextprotocol/server';
import { CONFIRM_KEY, confirmationForm, showsForms, type Asker } from '../confirmation.js';

/**
 * How a 2025 session is asked to confirm (second round, spec §4.1): a form elicitation pushed to the client
 * inside the open call, on the call's own stream (`relatedRequestId`), and answered before the call goes on.
 * Nothing travels through the client between two calls here, so there is no state to verify: the answer
 * belongs to this call, in this session, which belongs to the user and grant of its token.
 *
 * Only an explicit Accept with the box ticked confirms; an Accept with the box empty is 'unticked'; Decline and
 * Cancel are 'declined'; no answer within `timeoutMs` is 'timeout'; any other failure 'failed'. Never a fallback.
 */
export const pushedForm = (timeoutMs: number): Asker => ({
  // What the client said at `initialize`, and only that: a request of a session cannot grant itself, in its
  // `_meta`, a capability its handshake did not declare.
  canAsk: (_ctx, server) => showsForms(server.server.getClientCapabilities()),
  stale: () => undefined,
  async confirm(ctx, server, operation) {
    try {
      const result = await server.server.request(
        { method: 'elicitation/create', params: { mode: 'form', ...confirmationForm(operation.message) } },
        // The tool call's own signal: a cancelled call closes its question.
        { relatedRequestId: ctx.mcpReq.id, timeout: timeoutMs, signal: ctx.mcpReq.signal },
      );
      if (result.action !== 'accept') return { kind: 'cancelled', why: 'declined' };
      return result.content?.[CONFIRM_KEY] === true ? { kind: 'confirmed' } : { kind: 'cancelled', why: 'unticked' };
    } catch (error) {
      // Nothing was confirmed either way; the user is told which.
      return { kind: 'cancelled', why: error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout ? 'timeout' : 'failed' };
    }
  },
});
