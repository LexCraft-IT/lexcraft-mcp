# The two legs, authentication, calling the API, hardening

## Transport

- **Transport** — Streamable HTTP on one endpoint (`/mcp`), in two legs (`src/server.ts`; lexcraft-core's
  `docs/superpowers/specs/2026-12-05-mcp-2026-07-28-design.md`, §4). Every request, whatever it speaks, first
  passes the same checks, in this order: the Host and Origin, the limit per address, introspection of its token,
  the scope its tool needs (below). Then the leg is chosen (`isForSession`), and the two are never mixed: a request
  that names a protocol revision in its own `_meta` (the per-request envelope's claim) is the new leg's, always,
  its refusals included, and never reaches a session, even with a live session's id beside it. Of the rest, a
  handshake (`initialize`) is a 2025 client's whatever header it comes under, and is served as before, negotiated
  down to 2025-11-25 (the SDK's test would refuse one sent under the new revision's header; a client that connected
  yesterday must still connect); everything else is the SDK's own test, `isLegacyRequest`, to say. What fails here
  is logged by the kind of error, never by its words, which may quote the caller; a `Host` that is more than a name
  and a port is refused before anything parses it.
  - **MCP 2026-07-28** (`src/modern.ts`): a request carries its revision, its client and its capabilities, and is
    served by a server built for it and thrown away (`createMcpHandler`, `legacy: 'reject'`). No session, no
    `GET`, nothing kept between requests but three things of the process: the API's features (`src/features.ts`:
    the API is asked once a minute at most, whether it answers or not; the last good answer stands in for ten
    minutes while it cannot say, then everything is off), the key that seals a deletion's confirmation, and the
    confirmations already used (`src/confirmation.ts`).
    The instructions travel in `server/discover`; the tools list and `server/discover` carry `ttlMs` 300 000 and
    `cacheScope` `private`, so a tool switched on in the API shows in a client's list within five minutes. The
    server never announces a change of its tools, says so (`tools.listChanged: false`), and opens no
    `subscriptions/listen` stream (`maxSubscriptions: 0`): such a stream would stay open with nothing sent on it,
    past its token's life, and one user could hold the whole process's allowance of them. What the SDK reports of
    a request it refused is logged by its kind and code, never by its words, which may quote the client.
  - **MCP 2025-11-25 and earlier** (`src/legacy/`; second-round spec §4.5): sessions, as before the new revision
    came, because those revisions can ask the user to confirm only inside one. A session starts at `initialize`,
    belongs to the user and grant of its token (a refreshed token of the same grant continues it; any other is a
    404), answers on SSE streams; `GET` opens the server-to-client stream, `DELETE` ends it. At most 10 sessions
    per grant and 20 per user (their own oldest closes), 1000 in the process (a new one gets 503, nobody else's is
    closed); idle 30 minutes → closed; a restart drops them all and clients open new ones (Claude Code does so by
    itself). A session asks the API for its features once, when it starts, as before. This leg goes, with
    `src/legacy/` and its tests, when the clients that need it speak the new revision (decision D1 of the spec).

  One function builds the server for both (`buildServer`, `src/build.ts`): the same tools, in the same order, with
  the same words; what differs is only how the user is asked to confirm a deletion (`Leg`). Tools read the caller
  of their own request (`callerOf`), never one that opened a session. The SDK is its v2, pinned exactly:
  `@modelcontextprotocol/server` **2.4.0** and `@modelcontextprotocol/node` **2.1.2** (the Host check is its
  guard; the Express adapter is not used), `@modelcontextprotocol/client` 2.4.0 for the tests and the scripts.
  Bump them in a task of their own. The suite runs the tool tests twice (`vitest.config.mts`): as a 2025 client
  and as a client pinned to 2026-07-28 (`eraOptions` in `tests/stubs.ts`); a tool must answer the same on both.
  The `instructions` (`SERVER_INSTRUCTIONS` in `src/build.ts`, under 600
  characters) say what the server is for, that a dossier is one `lexcraft_crea_dossier` call
  with the norms and decisions in words and the notes, without checking the
  references with other tools first (LexCraft checks them at the source), and that
  reading sources outside a dossier is another server's job — so a client with
  both does not bounce. While the traces are on, one more line is appended (`TRACES_INSTRUCTIONS`, still under 600 in all): the
  instructions never name a tool the server lacks.

## Authentication and calls to the API

- **Authentication** (`src/auth.ts`) — every request's bearer token is
  introspected at `apps/server`'s `/oauth/introspect` with the server's own
  credential (`mcp-omnilex`, `MCP_CLIENT_SECRET`); it must be active and its
  audience must be `MCP_RESOURCE`. Nothing is cached, so a revoked connection
  stops at the next call. No token: 401 with `WWW-Authenticate` pointing at
  the protected resource metadata (RFC 9728,
  `/.well-known/oauth-protected-resource/mcp`). A tool whose scope the token
  lacks: 403 `insufficient_scope` (`TOOL_SCOPES` in `src/tools/dossier.ts`,
  `CARD_TOOL_SCOPES` in `src/tools/cards.ts`, `GLOSS_TOOL_SCOPES`, `COURSE_TOOL_SCOPES`, `TRACE_TOOL_SCOPES`; `lexcraft_salva_card`
  with a `modulo` also needs `lingo:courses:write`),
  decided before the request reaches the tools. A client signing in asks for every scope but `content:delete`
  (`ALL_SCOPES` in `src/server.ts`), the courses' two and `lingo:traces:read` included whether or not their switch is on.
- **Calling the API** (`src/exchange.ts`) — `callApi` exchanges the client's
  token for a two-minute API token for every call (RFC 8693), with the
  narrowest scope, and maps the API's 400/401/403/404/409/429/503 to Italian
  tool errors, passing the server's own Italian reason on where it gives one
  (the 429 says when the daily quota renews). A request that got no answer, or a gateway's 502/504, is a `NoAnswer`
  (a `ToolError`): the API may have done it. The client's token never reaches
  the API; the exchanged token never reaches the client.

## Hardening

- **Hardening** — binds to `127.0.0.1` by default. On every bind it refuses a
  `Host` other than `MCP_RESOURCE`'s hostname or the loopback names (DNS
  rebinding; the port does not count). It refuses a browser `Origin` not in
  `MCP_ALLOWED_ORIGINS`. It caps each address at 300 requests a minute on the
  endpoint (`REQUESTS_PER_MINUTE`; the metadata is not counted), reading the
  address past loopback and private hops (`trust proxy`), so one caller cannot
  spend the introspection ceiling every user shares. Introspection and the
  exchange go to `MCP_AUTH_URL`, which defaults to the issuer; in a container
  it is the server's own address. Logs one line per tool call (user, client, tool,
  outcome), never a token or an argument.
