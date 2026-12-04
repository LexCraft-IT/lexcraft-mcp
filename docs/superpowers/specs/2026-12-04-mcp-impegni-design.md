# MCP: the impegni tools (draft)

Status: draft for the maintainers. This repository's side is done; lexcraft-core's side is written below and **not** done
(lexcraft-core is not touched by this change). Nothing here is merged or switched on: the tools are listed only when the
core's `GET /features` says `work: true`, which no core says yet.

## 1. What it is

Five tools over lexcraft-core's `/api/work/impegni` (branch `feat/agenda-impegni`), in Italian, with the vocabulary of the
app's interface:

| Tool | Does | Core route | Scopes (this server's table) |
| --- | --- | --- | --- |
| `omnilex_crea_impegno` | creates a task, hearing, term or check | `POST /work/impegni` | `work:write` |
| `omnilex_modifica_impegno` | edits one, in one transaction | `GET`, then `PATCH /work/impegni/:id` | `work:read work:write` |
| `omnilex_completa_impegno` | completes one | `GET`, then `POST /work/impegni/:id/complete` | `work:read work:write` |
| `omnilex_elimina_impegno` | moves one to the trash (30 days) | `GET`, then `DELETE /work/impegni/:id` | `work:read`, and `content:delete` read live |
| `omnilex_elenca_impegni` | lists an interval, the undated tasks, or one whole | `GET /work/impegni` (`from`/`to`, or `undated=true`), `GET /work/impegni/:id` | `work:read` |

Vocabulary: `tipo` is `compito | udienza | termine | verifica` (core: `task | hearing | deadline | check`); `titolo`;
`priorita` 1–4 (1 the most urgent); `etichette`; `responsabile` (a name of the firm's list); `pratica` and `procedimento`
(codes, for the three event kinds; a plain task takes a `dossier` id instead); `data` and `ora`, or a date computed by a rule
(`origine`, the code of the event it starts from, and `regola`); `scadenza` and `scadenza_ora` (plain task only);
`ripetizione` (`giornaliera | giorni_lavorativi | settimanale | mensile | annuale`) and `ripetizione_da`.

## 2. Two architectural facts, stated plainly

1. **The core's `/api/work` exists only in the desktop app's local mode** (`app.ts` mounts it under `LEXCRAFT_MODE=local`;
   online it answers 404). In local mode the core also answers 503 `online_section` on `/oauth`, `/api/oauth` and
   `/.well-known` (`local/online.ts`), and the delegated-token check reads the grant from the online database
   (`middleware/delegated.ts`). So today **this server cannot authenticate against a local core at all**: its introspection
   (`/oauth/introspect`) and token exchange (`/oauth/token`) have nothing to call there. Whether the hosted MCP server can
   ever reach a user's local core, or a local core gets a token scheme of its own for a connected application, is an
   **open decision for the maintainers**. This change does not decide it. It only makes sure that nothing is offered until
   the core says it can serve the tools.
2. **Adding a route to the delegated table is a security decision** (`oauth/delegatedRoutes.ts`: «every entry is reachable by
   any MCP client the user connected»), and the table today allows only GET and POST. The tools need PATCH and DELETE, and
   two new scopes. They also write what a model composes (title, labels, description, responsible); the core's own comment
   says a title may name a client. The consequences for the maintainers: a connected application would read and write the
   firm's agenda, hearings and terms included.

## 3. What this repository does

- `src/tools/impegni.ts`: the tools and `IMPEGNI_TOOL_SCOPES`; `src/server.ts` adds the table to the scope check that runs
  before the tools (a call whose token lacks a scope is a 403 `insufficient_scope`, tested over HTTP) and registers the tools
  last, so the existing list does not move.
- **A `work` switch**: `src/features.ts` reads `work` from the public `GET /features`, closed when the core cannot say (as for the
  glosses and the courses). The pattern fits because the tools only make sense where the core has them. Off, the five tools
  are not listed.
- `src/exchange.ts`: `callApi`'s `method` widens to `PATCH | DELETE`.
- **`omnilex_modifica_impegno` is the first tool that updates** (`CLAUDE.md`'s «No tool updates or moves» is amended for it).
  Reason: it is the app's own edit, one core transaction that writes an event and its task together, and an event's edit is
  versioned. The tool reads the impegno first and refuses to touch an event (title, responsible, date, time, origin, rule)
  without the `versione` the caller read with `omnilex_elenca_impegni`; that version also goes to the core, which checks it
  again inside its transaction. A plain task has no version. The kind never changes.
- **`omnilex_elimina_impegno`** is the fourth destructive tool, built exactly like `omnilex_elimina_voci_dossier`: the
  connection's `content:delete` read live, a client that cannot ask is refused before anything is read, a form elicitation
  (`src/confirm.ts`) built from stored data only, only Accept with the box ticked exchanges the delete token and sends the
  `DELETE`; Decline, Cancel, an unticked box, a timeout: nothing is deleted. The dialog says what goes and how many things:
  «1 impegno: un'udienza del 10 marzo 2027 (E-0007)», then «Insieme vanno il suo compito e il suo evento in calendario.» (or,
  for a plain task, «Con il compito vanno i suoi eventuali sotto-compiti.»). It **never shows a title**, a label, a description
  or a responsible: only the kind, the date and the event's code, each read back in its fixed shape. No error, log or result
  of a failure here repeats a title either (the log line has never carried arguments).
- Known limit of the deletion: the core's `DELETE /impegni/:id` takes no version, so unlike `omnilex_elimina_dossier` (which
  sends the count it showed) the move is not pinned to the state the user confirmed. A hardening for later: the core accepts
  the event's `version` (and, for a plain task, its subtree count) and answers 409 on a change.
- `ALL_SCOPES` (what a client asks for at sign-in) and `scopes_supported` **do not** list `work:read` and `work:write` yet:
  the core's authorization server does not know them, and a sign-in asking for an unknown scope may fail for every client.
  The 403 step-up already asks a client for exactly the scopes a call lacks. They join `ALL_SCOPES` in the change that moves the
  core.

## 4. What lexcraft-core must add (not done here)

### 4.1 `oauth/config.ts`

Add the two scopes to `SCOPES` and to the consent page's labels (the words need the maintainers' decision):

```ts
'work:read', 'work:write',
```

### 4.2 `oauth/delegatedRoutes.ts`

Widen the method union and add the entries. Weights and the `trash` counter are proposals; the deletion's `readScope` makes
the grant hold `work:read`, as the other deletions do.

```ts
export interface DelegatedRoute {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  // …unchanged
}

// The impegni (spec 2026-12-04-mcp-impegni-design.md): the agenda's tasks, hearings, terms and checks.
{ method: 'GET',    path: '/work/impegni',              scope: 'work:read',  weight: 1 },
{ method: 'GET',    path: '/work/impegni/:id',          scope: 'work:read',  weight: 1 },
{ method: 'POST',   path: '/work/impegni',              scope: 'work:write', weight: 2 },
{ method: 'PATCH',  path: '/work/impegni/:id',          scope: 'work:write', weight: 2 },
{ method: 'POST',   path: '/work/impegni/:id/complete', scope: 'work:write', weight: 2 },
// Into the trash (30 days, restorable), never for good; content:delete is also read live from the grant.
{ method: 'DELETE', path: '/work/impegni/:id',          scope: DELETE_SCOPE, readScope: 'work:read', weight: 1, counter: 'trash' },
```

### 4.3 `middleware/delegated.ts`

- Today the body is parsed (and `application/json` required) only for `POST`; a `PATCH` needs the same branch
  (`req.method === 'POST' || req.method === 'PATCH'`). *Inferred from reading the file, not tested.*
- The header of `DelegatedRoute` and `findDelegatedRoute` take the method as a string, so no change there beyond the type.
- The consent page lists the two scopes in words; the deletion box stays the one that already exists.

### 4.4 `routes/appSwitches.ts`: `GET /features`

Add `work: boolean` to the answer: true only where `/api/work` is mounted (the desktop app's local mode) *and* the
maintainers have decided that a connected application may reach it. This server lists the five tools only on `work: true`.

### 4.5 What the core must also settle first (the open question)

Everything in 2.1: how an MCP client authenticates against, or reaches, a core in local mode. Until then 4.1–4.4 are not worth
merging.

## 5. Verified and inferred

Verified by the tests in this repository (`tests/impegni.test.ts`, `tests/tools.test.ts`, against a stubbed core that
mirrors the shapes read in lexcraft-core's `work/service/impegni.ts`, `router.ts`, `views.ts` and its tests): the five tools'
requests and answers, the scope table over HTTP, the `work` switch, the confirmation and the no-title dialog, the error mapping.

Not verified: that a real core answers as the stub does (no run against a core), the `PATCH` body parsing in 4.3, and
2.1, which is a reading of the core's source, not a measurement.
