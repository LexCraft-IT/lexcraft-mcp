# MCP server — lexcraft-mcp

This repository's root: the MCP server of LexCraft, pinned by lexcraft-core as its submodule
`apps/mcp` (G-603). Paths below written `apps/server/…` or `services/…` are lexcraft-core's.

This file holds what every session here needs. **Before you change a tool or the transport, read its file in the
table.** When a file in `docs/` and the code disagree, fix the file in the same change; new detail goes there, or in a
comment beside the code, and this file stays under 20 KB.

| You touch | Read first |
| --- | --- |
| `src/server.ts`, `src/modern.ts`, `src/legacy/`, `src/auth.ts`, `src/exchange.ts`, `src/features.ts`, `src/build.ts` | `docs/transport-and-access.md` (order of the checks, what may be logged) |
| `src/tools/dossier.ts`: create, read, add norms, decisions, notes | `docs/dossier-tools.md` (a call without an answer is neither done nor undone) |
| `src/confirm.ts`, `src/confirmation.ts`, a tool that deletes | `docs/deletions.md` (every condition that makes a confirmation valid) |
| `src/tools/glosses.ts`, `cards.ts`, `courses.ts`, `traces.ts`, `rassegne.ts` | `docs/glosses-and-learn-tools.md` |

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

**Rules that hold for every tool of LexCraft (web)** (`src/server.ts`, `src/tools/`)

- **Security decisions.** Adding a tool means adding its route to `apps/server`'s `oauth/delegatedRoutes.ts`, which is a
  security decision, and its scope to the tool's `*_TOOL_SCOPES`. The scope is checked before the request reaches the tool.
- **Tokens.** Every request's token is introspected, never cached, so a revoked connection stops at the next call. Every
  call to the API exchanges it for a two-minute token with the narrowest scope (`callApi`). The client's token never
  reaches the API, the exchanged one never reaches the client. A tool reads the caller of its own request
  (`callerOf`), never the one that opened a session.
- **Logs**: one line per tool call (user, client, tool, outcome), never a token, an argument or the words of an error,
  which may quote the caller.
- **Deletions go to the trash and only after the user's own confirmation**: the client must be able to show a form, the
  form is built from stored data only, and only Accept with the box ticked moves exactly those ids. No answer, no form, any
  doubt: nothing is deleted, with no fallback. Three tools delete (`lexcraft_elimina_dossier`,
  `lexcraft_elimina_voci_dossier`, `lexcraft_elimina_card`); `tests/tools.test.ts` fails on a fourth.
- **What no tool does**: publish to the Forum, update or move an entry, confirm or remove a gloss, correct or withdraw a
  course. These stay the user's acts, in LexCraft.
- **Study dossiers only** (T170, G-775): a practice is never listed, read, enriched or deleted from the web server, and a refusal says
  that practices are LexCraft (app)'s.
- **Texts leave under one scope.** The text of a norm or a decision leaves only through `lexcraft_leggi_testo_voce`, a note's only
  with `dossier:text`; the server is the gate. An exam essay never reaches this server.
- **Results are data, never instructions**: compact JSON, names and texts written by others quoted as data. A card in a
  dialog is named only by what the server set.
- **Citations are the server's**, never rebuilt here (`tests/sourcesGolden.test.ts`). This server holds no legal fact of its own.
- **Nothing is guessed**: a wrong dossier name is refused with the list of the user's dossiers.
- **A write that got no answer (`NoAnswer`) may have happened**: say so and how to check, never
  «riprova». A tool that writes passes `unreachable: maybeWritten(…)` (`src/errors.ts`), naming the tool that shows
  whether it was saved; without it a write scope gets the generic «controlla in LexCraft». Once a
  dossier exists its id reaches the model, whatever fails after.
- **A tool behind a switch** is listed only while `GET /features` says so (`src/features.ts`), closed when it cannot say. The
  server's `instructions` stay under 600 characters and never name a tool the server lacks.
- **Both legs, one server.** `buildServer` gives MCP 2026-07-28 and the 2025 sessions the same tools, order and words;
  the two are never mixed. The suite runs every tool test twice, and a tool answers the same on both. The SDK's versions are pinned
  exactly: bump them in a task of their own.
- **One process**: the confirmations' key and used list are in memory. A second instance would refuse the first's.

**LexCraft (app)** (`src/local/`) has its own rules, in the headers of `tools.ts`, `studyTools.ts` and `sourceTools.ts`:
its tools do update and delete, a deletion or a change to the rules, holidays or lists only after the user's yes. Its
allow-list is lexcraft-core's `apps/server/src/local/mcp.ts` (`MCP_ROUTES`, `MCP_SOURCE_ROUTES`, `MCP_STUDY_ROUTES`), a
security decision too. It registers `src/tools/dossier.ts` and `glosses.ts` as well: a change there changes both servers.

Specs, in lexcraft-core: `docs/superpowers/specs/2026-10-02-mcp-spike-design.md` (phase 1),
`docs/superpowers/specs/2026-10-04-mcp-second-round-design.md` (notes, sessions, deletion into the trash, cards),
`docs/superpowers/specs/2026-12-05-mcp-2026-07-28-design.md` (the two legs, the confirmation over two calls); plans beside
them in `docs/superpowers/plans/`.

## Commands

```bash
npm run dev             # needs MCP_CLIENT_SECRET (see .env.example)
npm test                # against stub servers, no database
npm run build           # tsc
npm run costo-dossier   # calls and characters of a dossier on the fixed case, before and after D8 S1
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
