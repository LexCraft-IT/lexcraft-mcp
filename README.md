# lexcraft-mcp

LexCraft's two MCP servers. **LexCraft (web)** (`lexcraft-web`, Streamable HTTP, `/mcp`): the study dossiers and
Learn's cards for an application a user connected (Claude Code, LibreLex). **LexCraft (app)** (`lexcraft-app`, stdio,
`npm run build:local`): Work and the practices, and the sources (norms, decisions, the EU courts, the Massimario), through the desktop app's local server. It speaks MCP 2026-07-28, request by request, and still serves
clients of 2025-11-25 and earlier over sessions. It holds no database and talks only to the LexCraft server
(lexcraft-core's `apps/server`), with the OAuth tokens that server issues. `CLAUDE.md` describes it.

lexcraft-core pins this repository as the submodule `apps/mcp` at one of its tags, and builds its
container from it. `conventions/` is the submodule lexcraft-contracts.

```bash
npm ci && npm run build && npm test   # against stub servers: no database
```

Licence: MPL-2.0 (`LICENSE`).
