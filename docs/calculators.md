# The lawyer's calculators (LexCraft (app) only)

The desktop app ships mcp-legal-it; its 171 local tools reach the AI application behind three tools, not one by one, which
would take some 146,000 tokens of every session (G-872). The design and the figures: lexcraft-core's
`docs/superpowers/specs/2026-12-21-app-calculators-design.md`. The code is `src/local/calculators/`.

| File | What |
| --- | --- |
| `bundle.ts` | what the app ships, found beside this process's own folder and never named by the environment; null, and no tool listed, without it |
| `search.ts` | words → the few that fit, on the names and lines first; one found by its long description alone is not shown |
| `tools.ts` | the three tools, the refusals, what an answer says |
| `limits.ts` | how large an argument may be |
| `engine.ts` | the Python process |

- **Refused before any process starts**: a name that is off, unknown or not in the bundle, an argument not in its schema, a
  size past any real case. Which are on is asked of the app at each call (`GET /__lexcraft/mcp/calculators`), so a switch
  holds at once. The app's allow-list is lexcraft-core's `src/local/calculators/catalog.ts`.
- **A refusal is never told as a sum.** mcp-legal-it says most of its refusals as a plain answer (`{"errore": …}`, or a text
  that begins with «Errore»): `saidError` reads both.
- **A result worth less than exact always carries its sentence** (`gradeSentence`): the grade is mcp-legal-it's, never what the
  AI put in `accetta_precisione`, whose values are not offered to it.
- **Whether a table is out of date** is mcp-legal-it's to say, for the period asked: never by today's date here.
- **The process** starts at the first calculation, stops after five minutes without one and dies with the session. It is given the
  tools on, the folder for its files and nothing else of this process's environment.
- **What is recorded** in the app is a calculator's name, its outcome and its time: never an argument or a result.
- The tool that writes a file is separate, because an AI application asks its permission by tool; a «Solo leggere» connection has
  not got it, and `nome_file` is withheld (it would write over another file).
