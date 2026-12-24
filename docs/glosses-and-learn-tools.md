# Glosses, cards, courses, traces, the Massimario

## An entry's text and the glosses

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

## Cards

- **LingoLex cards** (`src/tools/cards.ts`; second-round spec §6) —
  `lexcraft_schema_card` (the card's shape and the anchoring rules, as text),
  `lexcraft_salva_card` (1–10 cards, always the user's drafts; anchors as
  references in words, which `apps/server` resolves and anchors with the
  official URN and the AKN fingerprint — the model never handles a hash),
  `lexcraft_le_mie_card` (a light list, 50 a page: id, subject, institute, kind, state, `generata_con_ia` when the server says so,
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

## Courses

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

## Exam traces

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

## The Massimario's volumes

- **The Massimario's volumes** (`src/tools/rassegne.ts`; lexcraft-core's design
  `docs/superpowers/specs/2026-12-12-massimario-volumes-design.md` §8; G-749, the owner on 12 December 2026: «Subito») —
  `lexcraft_leggi_volumi_massimario`, read-only, behind no switch, registered last so the earlier order does not move.
  No argument: the volumes; `volume`: its index, each section with its number; `volume` and `sezione`: the chapter that
  holds that section, `PASSAGES_PER_PAGE` (20) passages a `pagina`, each with the articles (words and URN) and the
  decisions it cites, the section's link to the portal, and at the chapter's end the units before and after. Through
  apps/server's `POST /rassegne/volumi|indice|capitolo` under `dossier:read` (never the Python API, D-037), one point a
  call. Titles, authors, where a chapter sits and passages are quoted as data; a section or a page without what it belongs to is refused before any
  call. No reading event is recorded (G-748). Tests: `tests/rassegne.test.ts`.
