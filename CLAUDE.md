# MCP server — lexcraft-mcp

This repository's root: the MCP server of LexCraft, pinned by lexcraft-core as its submodule
`apps/mcp` (G-603). Paths below written `apps/server/…` or `services/…` are lexcraft-core's.

## `conventions/` is a submodule: lexcraft-contracts

The convention for legal sources and the contract the core, the web and the MCP server each assert
(`conventions/sources/README.md`, `conventions/contract/README.md`). It is read, never edited, here:
a change is a pull request in LexCraft-IT/lexcraft-contracts first, then the core moves its
submodule and fixes its side, then this repository moves its own (`git -C conventions fetch && git
-C conventions checkout <commit>`, committed as one change). Clone with `--recurse-submodules`, or
run `git submodule update --init --recursive`; a test that cannot find `conventions/` fails, it never
skips. The job «Contract» of CI warns when the submodule is behind lexcraft-contracts' `develop`.

## Git flow (as in lexcraft-core, `docs/git-workflow.md` there)

- `develop` is where work lands and the default branch; `main` is the released version.
- Branch from `develop` (`feat/`, `fix/`, `refactor/`, `chore/`, `docs/`), open a pull request into
  `develop`, merge it with a merge commit titled `merge: <branch> — <what changes>` once CI is green.
- Review is requested, never awaited (`.github/CODEOWNERS`).
- The ruleset refuses pushes to `main` and `develop` and any merge whose CI is not green; the shared
  hook (`.claude/settings.json`) refuses commits on them.
- A release is a pull request `develop → main`, then a tag `vX.Y.Z` on `main`. This repository has its
  own version (`version.txt`, G-597): the product's version is the core's, which pins this repository
  at one of its tags.

## Rules

- **Public repository.** Nothing private enters it: no notes from the owners' workspaces, no
  infrastructure addresses, no personal paths or names, no secrets. `.env` files are never committed
  and Claude does not read them.
- English for code, comments, commits and documentation; the people who develop here are lawyers
  first: say plainly when a change carries an architectural or security risk.

## The server

Specs: `docs/superpowers/specs/2026-10-02-mcp-spike-design.md` (phase 1),
`docs/superpowers/specs/2026-10-04-mcp-second-round-design.md` (notes,
sessions, deletion into the trash, cards) and
`docs/superpowers/specs/2026-12-05-mcp-2026-07-28-design.md` (MCP 2026-07-28: the two legs, the
confirmation over two calls); plans beside them in
`docs/superpowers/plans/`.

LexCraft's two MCP servers, one package (T170, lexcraft-core's `docs/superpowers/specs/2026-12-13-mcp-web-app-design.md`):
**LexCraft (web)** (`lexcraft-web`, this entry, online, OAuth): the user's study dossiers and Learn's cards, courses and
traces; **LexCraft (app)** (`lexcraft-app`, `src/local/`, stdio, the desktop app's): Work and the practices, and
(T214, lexcraft-core's `2026-12-21-local-mcp-sources-design.md`) the sources' reads in `src/local/sourceTools.ts`, at
the local server's root (`root: true`), which follow the lawyer's switch «Fonti», and (G-872, lexcraft-core's `2026-12-21-app-calculators-design.md`) the calculators in `src/local/calculators/`: three tools before mcp-legal-it's 171, whose process starts at the first calculation, with the switches asked of the app at each call: each server serves what its surface
does, so a lawyer with the app alone connects one server. Every name
a client reads says LexCraft: the servers, `resource_name`, the tools' `lexcraft_` prefix (`work_` in the app), their
descriptions and errors (`tests/exchange.names.test.ts`); the code and the repository keep their old names. No aliases
for the old `omnilex_`/`lingolex_` names: there are no users yet. A Node/TypeScript process of its own (decision D-037):
**no database, no Prisma**, never the Python API. Everything goes through
`apps/server`.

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
- **Recitals** (spec `docs/superpowers/specs/2026-11-17-eu-recitals-design.md` §6.4): a recital in a dossier is a
  `norm` entry, which every tool names by the server's `citation` («considerando 26, reg. (UE) 2016/679»), as an
  article; reading or glossing its text passes on the server's refusal, and adding one by reference is refused by
  the server. No code here reads the recital's field.
- **Tools** (`src/tools/dossier.ts`) — `lexcraft_elenca_dossier`,
  `lexcraft_leggi_dossier`, `lexcraft_crea_dossier` (D8 S1, spec
  `docs/superpowers/specs/2026-10-29-d8-dossier-one-call-design.md`: a dossier and, in the same call, optional
  `riferimenti` [≤50], `sentenze` [≤10] and `note` [≤10] `{ testo, voce? }`, `voce` being one of the call's
  `riferimenti` written the same, checked before anything is created; it calls the existing routes in order — `POST
  /dossiers`, `…/norms`, `…/decisions`, one `…/notes` per note —, so points, counters and refunds are those of the
  separate tools. It answers `{ dossier: { id, nome, tipo }, entrate: { norme, sentenze, note }, non_entrate: [{ riga,
  motivo, candidati? }] }`, plus `note_non_entrate: [{ nota, motivo }]` and `errore` when they apply; `riga` is the
  input string **byte for byte** (never trimmed: mcp-legal-it subtracts it from its list), `motivo` one of non
  riconosciuto, inesistente, ambiguo (with at most three `candidati`, the decisions route's `candidates`), non
  verificabile (a court LexCraft cannot read too), già presente; no text, no citation; a row written exactly as one that
  entered is not reported. Once the dossier exists nothing is thrown (its id must reach the model, or a retry makes a
  second dossier): a step refused whole goes in `errore` and the others still run. A route that gave **no answer**
  (`NoAnswer` in `src/errors.ts`: the request failed or timed out, or a gateway answered 502/504; the norms route has no
  overall ceiling and may still be writing) has its rows reported neither in nor out: `errore` says the dossier exists,
  its entries may still be landing, to check it with `lexcraft_leggi_dossier` and not to create it again, and a note on
  one of those norms is left out with the same words. Every answer that carries `errore` also carries `in_sospeso`,
  the steps left without an answer in the order they ran — `[]`, `["norme"]`, `["sentenze"]` or both —, so that a
  client reading the answer as data (mcp-legal-it's citation check, which subtracts `non_entrate[].riga` from its list)
  knows which rows are neither in nor out; an answer without `errore` has no `in_sospeso` (agreed with mcp-legal-it's
  maintainer, 29 October 2026). To a client that sent a `progressToken`, a
  progress notification before and after each step and every 15 s while one runs (`PROGRESS.heartbeatMs`; no total):
  the SDK's client waits 60 s by default, a decisions step up to 100 s, and a client that restarts its wait on progress
  then does not give up and retry. A cancelled call stops the steps not yet begun, and its log line says
  `outcome=cancelled`),
  `lexcraft_aggiungi_norme_dossier` (1–50 references in free text, resolved and
  checked by `apps/server`; while `GET /features` says `articleParts: true`, the switch `article_parts`, its
  description says a reference with a comma adds the part of a split article that holds it, G-387 (a)),
  `lexcraft_aggiungi_sentenze_dossier` (1–10 court decisions in
  words, read and confirmed at their source by `apps/server`'s `POST /dossiers/:id/decisions`;
  the Cassazione, the Corte costituzionale, the Court of Justice and the General Court of the
  Union (by their case), the Consiglio di Stato, the C.G.A.R.S. and the TAR (by kind, and a TAR by
  its seat, design `docs/superpowers/specs/2026-10-12-administrative-courts-design.md`); the measures of two authorities too, the Garante privacy and CONSOB, which the server stores as `provvedimento` entries (one tool for decisions and measures, the owner's decision of 13 October 2026; core design `docs/superpowers/specs/2026-12-12-authorities-soft-law-design.md` §7), a document of an authority with no register number being answered `not_storable`; a court LexCraft cannot read yet is answered `court_not_supported` with its name, and its
  description tells the model not to fall back to a note; design
  `docs/superpowers/specs/2026-10-12-decisions-mcp-and-eu-courts-design.md` §2; the server's `candidates` is left out of
  its answer, `detail` names them), `lexcraft_aggiungi_nota_dossier` (`note`, 1–10
  notes up to 4,000 characters each, in simple Markdown (D4: bold, `##` titles, `-`/`1.` lists, no HTML; the web draws
  an application's note so, `NoteText`), in a dossier or about one of its articles with
  `voce`, the entry's id; one request per note, one refused and the others go on, answered `{ entrate: [{ nota, id,
  nota_su }], non_entrate?: [{ nota, motivo }] }`, and an error when every note was refused for the same reason;
  the single `testo`/`voce` form is gone (D8 S1); add-only), `lexcraft_stato_account`. **Study dossiers only** (T170,
  G-775): every dossier tool sees the user's dossiers of kind `studio` and no other (`studyDossiers`); a practice (kind
  `lavoro`, or none from the server) is never listed, found, read, enriched or deleted from here, and a refusal says the
  practices are LexCraft (app)'s. `lexcraft_crea_dossier` takes no kind: it creates `studio`. The case's three tools
  (reading a practice, its files, depositing an act) left this server with the practices; they come back in the app's
  entry.
  No tool publishes to the Forum: publishing makes data
  public and stays a human act, with the preview and the privacy check in front of the user
  (owner, 14 October 2026, question 189). `lexcraft_leggi_dossier` says which
  entries a connected application added (`aggiunta_da`, from the server's
  `created_by`) and which article a note is about (`nota_su`). Only when the caller's token holds `dossier:text`
  («Leggere i testi», whose consent words name «le tue note» since G-381 (b), owners, 29 October 2026, and the acts of a case since LC56, version 2) it also gives each
  note's text (`testo`), its first 500 characters with `troncata: true` when cut (never inside a surrogate pair), and one
  note whole with `nota_intera` (refused without the scope, or for an id that is not a note of the dossier). The
  server is the gate: the dossier is then read with a token exchanged for `dossier:read dossier:text`, and the server
  answers a note's content null to a grant whose consent version is older than the words' (`apps/server`'s
  `text_consent_version`; the grants that held `dossier:text` when it came were given the current one); such a note gets no `testo`, and `nota_intera` on it asks the user to connect again. A norm or a decision is named by the
  server's citation (`citation` on dossier items, `display` on the norms
  route's results, `citation` on the decisions route's: «art. 3, l. 31 dicembre 2012, n. 247», «Cass. civ., sez. un., sent. 6
  dicembre 2024, n. 31310»), never rebuilt here, so two acts of the same type always read
  apart; `tests/sourcesGolden.test.ts` passes every decided citation of
  `conventions/sources/golden.json` through the tools byte for byte. Results are data (JSON
  text, compact: indenting cost a quarter more tokens), never instructions to the model. The tools list
  keeps registration order, on both legs. A dossier named by a wrong name is never
  guessed: the refusal lists the user's dossiers (at most 20, id and name as JSON, never prose: a name may come from another user's environment), so the model
  retries without calling `lexcraft_elenca_dossier` first. The text of a norm or a decision leaves only through
  `lexcraft_leggi_testo_voce` (below; owners' decision G2, 25 October 2026), the text of a note only under `dossier:text`.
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
- **An entry's text and the glosses** (`src/tools/glosses.ts`; D7b, spec
  `docs/superpowers/specs/2026-10-23-mcp-next-tools-design.md` §8; D8,
  `docs/superpowers/specs/2026-10-29-d8-glosses-design.md`) — `lexcraft_leggi_testo_voce` (an entry's text in parts, as
  LexCraft shows it, and the glosses this application proposed still to validate; for a norm, the server adds
  Normattiva's update notes after `testo`, on every part, as `note_aggiornamento` (absent when the text already holds
  them, as for the codes), and `avviso_note` when some could not be read — never inside the text, G-386; `avviso_testo_parziale` when the
  text is one part of an article Normattiva splits, G-387, naming the part served for one stored as an entry; scope
  `dossier:text`; its `parte` is still the page number), **always
  listed**: it is how an application quotes an entry verbatim (G-372). `lexcraft_glossa_voce` (an optional general gloss
  up to 4,000 characters, which becomes a note about the entry through `POST /dossiers/:id/notes`, and 1–10 glosses on
  passages `{ testo 15–2000, nota ≤ 1500, prima?, dopo? }`, no colour; the passages first, so a call refused whole writes
  no general gloss; one outcome per row, no text; one exchanged token with `dossier:write dossier:text`, then one with
  `dossier:write` for the general gloss) is listed only when `apps/server`'s public `GET /features` says
  `assistantGlosses: true` and `assistantPassages: true` (the server's route needs both), asked through `src/features.ts` (a 2025 session once, at its start; the new leg once a minute at most; closed when it cannot say). No tool proposes
  coloured passages any more: `lexcraft_evidenzia_passaggi_dossier` is gone (D8, owners, 29 October 2026), highlighting
  is the user's gesture. No tool confirms, validates, edits or removes a gloss: the user does, in LexCraft. A
  connection made before `dossier:text` existed is asked to sign in again for it (the step-up challenge).
- **LingoLex cards** (`src/tools/cards.ts`; second-round spec §6) —
  `lexcraft_schema_card` (the card's shape and the anchoring rules, as text),
  `lexcraft_salva_card` (1–10 cards, always the user's drafts; anchors as
  references in words, which `apps/server` resolves and anchors with the
  official URN and the AKN fingerprint — the model never handles a hash),
  `lexcraft_le_mie_card` (a light list, 50 a page: id, subject, institute, kind, state,
  the question's first 160 characters, the anchors in words, the date — never the answer
  or the explanation; whole cards ran to tens of thousands of tokens a page),
  `lexcraft_leggi_card` (1–10 cards whole, by id, through the same `GET /lingo/cards/:id`
  the deletion reads; a tool of its own rather than a parameter, so each answer has one
  shape and the list's filters mean what they say), and `lexcraft_elimina_card` (1–10 of the user's own
  drafts or archived cards, refused before asking for a card the community has
  taken up; confirmed and moved to the trash like the dossier deletions). In
  the card dialog a card is named only by what the server set — its subject,
  the article of its primary anchor, its state, its date and the start of its
  id — never by its question or answer, which a model may have written.
- **Gymnasium's courses, «Percorsi»** (`src/tools/courses.ts`; spec
  `docs/superpowers/specs/2026-10-23-gymnasium-courses-design.md` §9, M1, over S1's routes `/lingo/corsi`) —
  listed only while `apps/server`'s `GET /features` says `lingoCourses: true` (the switch `lingo_courses`, asked
  with the glosses' by `src/features.ts`, closed when it cannot say); off, neither the tools
  nor `lexcraft_salva_card`'s `modulo` and `competenze` nor the courses' rules in `lexcraft_schema_card` are listed.
  Scopes `lingo:courses:read` and `lingo:courses:write` on the one consent (G-379: no group of their own until
  #318's groups). `lexcraft_crea_percorso` (title, subject, planned modules, competences as plain strings — the server
  gives C1, C2… —, the study dossier by id or exact name; until the user accepts the declaration `MATERIALE_STUDIO`
  the server's 409 names the page in words, and the error says to retry once the user has), `lexcraft_aggiungi_modulo`
  (a module whole, lesson and verification, the body S1 takes) and `lexcraft_aggiungi_esame` write. Their other 409s,
  and a course card's past its module's limit, are rules of the course's state, passed on as the server words them,
  never with «Riprova» (`conflictIsState` in `callApi`); a write that got no answer says to check with
  `lexcraft_percorsi` before writing again, since a retry could make a second course or module; `lexcraft_percorsi`
  reads: the list, or one course without its lessons and items (`GET /struttura`, outlined here: a course of 40
  modules runs to millions of characters), each flag with its module and question, or with `modulo` that module
  whole with its flags and judgement. The input schemas carry the shape only: the limits and the rules (the
  lesson's Markdown subset, citations as entries of the course's dossier, the shares of application questions)
  are in `lexcraft_schema_card`'s text and the server checks them all, naming the part. A module's `blocchi`,
  `quiz` and `aperta`, and an exam's `domande` and `aperta`, are not even shaped in the definitions (G-391): they
  are plain objects there (`z.looseObject({})`), their shape is in the schema text, and the handlers check them
  against `MODULE_PARTS` and `EXAM_PARTS` with the SDK's words before anything is sent. They are the server's only
  open object schemas (`{"type":"object","properties":{},"additionalProperties":{}}`): Claude takes them, but a
  client that turns tool schemas into a strict function-calling mode may refuse or mangle them (the optional
  properties elsewhere already keep strict modes out), so whoever switches `lingo_courses` on creates one module
  from LibreLex first. Nothing edits, withdraws or deletes a course or a module (G-377, Q9): a correction is a new module with
  `sostituisceId`. The definitions' size is held by `tests/courses.test.ts`: with the switch on they pass §10.6's
  18,000 characters, an overshoot accepted until the groups of 1b keep the courses for those who use them (G-391).
- **Exam traces** (`src/tools/traces.ts`; spec `docs/superpowers/specs/2026-12-03-learn-exam-traces-design.md` in
  lexcraft-core, part 1a) — listed only while `apps/server`'s `GET /features` says `lingoTraces: true` (the switch
  `lingo_traces`, asked with the others by `src/features.ts`, closed when it cannot say); scope
  `lingo:traces:read`, read-only, no tool writes. `lexcraft_tracce` (the bank, 20 a page, filters `materia`, `prova`,
  `atto`, mapped to the core's enum names; `GET /lingo/simulazioni/tracce`), `lexcraft_leggi_traccia` (origin,
  the real test's conditions as the core states them with their source, the text quoted as data; never the key;
  it tells the model not to help write the essay during a simulation unless asked) and `lexcraft_correggi_traccia`
  (`…/tracce/:id/correzione`, delegated callers only: the core's guide first and unquoted, then origin, trace and
  key, each quoted as data; a trace with no key says so in words). The tool takes only the trace's id: the
  essay stays in the conversation and never reaches this server. This server holds no legal fact of its own: the
  guide, the origin labels, the duration and the admitted texts all come from the core.
- **The Massimario's volumes** (`src/tools/rassegne.ts`; lexcraft-core's design
  `docs/superpowers/specs/2026-12-12-massimario-volumes-design.md` §8; G-749, the owner on 12 December 2026: «Subito») —
  `lexcraft_leggi_volumi_massimario`, read-only, behind no switch, registered last so the earlier order does not move.
  No argument: the volumes; `volume`: its index, each section with its number; `volume` and `sezione`: the chapter that
  holds that section, `PASSAGES_PER_PAGE` (20) passages a `pagina`, each with the articles (words and URN) and the
  decisions it cites, the section's link to the portal, and at the chapter's end the units before and after. Through
  apps/server's `POST /rassegne/volumi|indice|capitolo` under `dossier:read` (never the Python API, D-037), one point a
  call. Titles, authors, where a chapter sits and passages are quoted as data; a section or a page without what it belongs to is refused before any
  call. No reading event is recorded (G-748). Tests: `tests/rassegne.test.ts`.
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

## Commands

```bash
npm --prefix apps/mcp run dev      # needs MCP_CLIENT_SECRET (see .env.example)
npm --prefix apps/mcp test         # against stub servers, no database
npm --prefix apps/mcp run build    # tsc
npm --prefix apps/mcp run costo-dossier   # calls and characters of a dossier on the fixed case, before and after D8 S1
```

`scripts/costo-dossier.mjs` drives the server as a client does, against the test stubs, through AgID's draft
guidelines on AI procurement (26 references, eight notes): the path of one call per step and the one-call path.
`tests/costoDossier.test.ts` holds the one-call path to exactly one call; run the script again after a change that
touches the tools' definitions or answers, and put the table in the pull request.

In the production stack it is the `mcp` module (`apps/mcp/Dockerfile`,
`infra/compose.app.yml`, profile `mcp`): started by `./start.sh --prod` when
`MCP_PUBLIC_URL` is set in `infra/.env`, published on the host's loopback only
and reached through the host's HTTPS proxy, on a network it shares with the
server alone. Its OAuth endpoints are the server's, behind the ingress. Spec:
`docs/superpowers/specs/2026-10-05-mcp-production-design.md`.
