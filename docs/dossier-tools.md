# The dossier tools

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
