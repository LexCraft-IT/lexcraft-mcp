# Deletions and their confirmation

**No tool updates or moves; two tools delete, into the trash**:
`lexcraft_elimina_dossier` and `lexcraft_elimina_voci_dossier` (1–50 entries).
Each needs the connection's `content:delete` (read live by `apps/server`;
without it the tool says where to switch it on) and a client that said it can show a form, fixes its targets,
then asks the user with a form built from stored data only (`src/confirm.ts`, the texts); only Accept with the
box ticked exchanges a delete token and moves exactly those ids. Decline, Cancel, an unticked box, no answer
within `MCP_CONFIRMATION_TIMEOUT_MS` (5 minutes) or a client
that declared no elicitation: nothing is deleted, never a fallback (owner's
decision «B»); an Accept with the box empty is told to tick it, apart from a
Decline. How the form reaches the user is the leg's (`Asker`, `src/confirmation.ts`), and the tools are written
once against it; so is whether the client can show a form: what the request's own envelope says on MCP
2026-07-28, what the handshake said on a 2025 session, never one for the other (a session cannot grant itself the
capability in a request's `_meta`). **On a 2025 session** (`src/legacy/ask.ts`) the form is pushed inside the open call, on the
call's own stream, and answered before the call goes on; the SDK's shim, which could serve those sessions the
new way, is off (`legacyShim: false`). **On MCP 2026-07-28** there is no such push: the tool answers
`input_required` with the form, and the client calls it again with the answer. What joins the two calls travels
through the client (`requestState`) and comes back as input an attacker may have written, so an answer is a
confirmation only if all of this holds (`confirm`): the state verifies under a key made when the process starts
and never stored (HMAC-SHA256, the SDK's codec; the server verifies it before any tool sees it, and a tool
reads it as sound or not, never as a string); it has not expired; it is bound to the method, the user, the grant
and the client of the request that presents it (not to the token: a refreshed one is the same connection); its
digest equals the one computed again, on this call, over the tool, its arguments, the targets in order, the
tasks and the dialog's text; the answer under the key `conferma`, as the answers' own key, is an Accept with the
box ticked; and its identifier was not used before (marked before the delete token is exchanged; of
presentations at the same moment one wins). The used identifiers are kept until their state can no longer
verify, at most 20 of one connection at once and 50 000 in all: a connection that has spent its share is told to
wait («troppe conferme…»), and cannot fill the list for the others. A state that does not verify ends the call before anything is read («non vale per questa
richiesta»; an expired one «nessuna risposta … in tempo»); a sound state for another operation, or for data
that changed since, is no error: the user is asked about what would go now. The retry reads the targets once
more than a session does. One process: the key and the used list are in memory, so a restart voids what was
pending, and a second instance would refuse the first's confirmations (the safe side; scaling out moves the
confirmation to `apps/server`). `tests/deleteRoundTrip.test.ts` sends by hand what a client could. The
box's label is «Confermo», short enough for a terminal. The
dossier's title (another user's, when it came with an environment) sits in
«» and is cut at 60 characters. A whole dossier's dialog also says how many planner tasks go
with it («con 3 voci e 3 compiti», from the server's `task_count`; never their titles, which may
name a client), and that number travels with the move as `taskCount`, so a dossier that gained or
lost a task meanwhile is a 409 (owner, 20 October 2026). `lexcraft_elimina_card` is the third destructive tool
(below); `tests/tools.test.ts` fails if any other tool becomes destructive. Adding a tool means adding its route to `apps/server`'s
`oauth/delegatedRoutes.ts`, which is a security decision.
