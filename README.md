<p align="center">
  <a href="https://github.com/LexCraft-IT">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/LexCraft-IT/.github/main/profile/assets/logo-scuro.svg">
      <img src="https://raw.githubusercontent.com/LexCraft-IT/.github/main/profile/assets/logo-chiaro.svg" alt="LexCraft" width="320">
    </picture>
  </a>
</p>

<h1 align="center">lexcraft-mcp</h1>

<p align="center">Connect your AI to LexCraft</p>

<p align="center">
  <a href="https://lexcraft.it/#ia">What it does for you</a> ·
  <a href="docs">Documentation</a> ·
  <a href="https://modelcontextprotocol.io">About MCP</a>
</p>

**In italiano.** Questi due server collegano a LexCraft l’app di IA che usi già, come Claude. Per usarli non serve scaricare niente da qui: segui la pagina «Collega la tua IA» nell’app o su [app.lexcraft.it](https://app.lexcraft.it).

## Two servers

| | LexCraft (web) | LexCraft (app) |
|---|---|---|
| **For** | study | the practice |
| **Reaches** | study dossiers, Learn’s cards, exam traces | matters, calendar, documents; accounts; legislation and case law; study dossiers, marks and notes; calculators from app 0.5.1 |
| **Runs** | online, at `https://app.lexcraft.it/mcp` | on the lawyer’s computer, inside the [desktop app](https://github.com/LexCraft-IT/lexcraft-app) |
| **Transport** | Streamable HTTP, with OAuth | stdio |
| **Name** | `lexcraft-web` | `lexcraft-app` |

Both speak MCP 2026-07-28 and still serve clients of 2025-11-25 and earlier. Neither holds a database. The web one talks only to the [LexCraft server](https://github.com/LexCraft-IT/lexcraft-core); the app’s talks to the app’s local server, and runs the calculators in a process on the computer.

**What the AI can and cannot do.** On the web no tool publishes to the Forum, and deleting asks for the user’s confirmation first. In the app the lawyer approves the connection and chooses read-only or full access. With full access the AI can create, change and delete; deletions, changes to rules, holidays or lists, and every file it imports need the lawyer’s yes. What the AI reads goes to its provider, unless it runs on the same computer.

## Start it

```bash
git clone --recurse-submodules https://github.com/LexCraft-IT/lexcraft-mcp.git
cd lexcraft-mcp
npm ci && npm run build && npm test    # against stub servers: no database
npm run build:local                    # the app's server, in one file
```

To try it against a real server, run [lexcraft-core](https://github.com/LexCraft-IT/lexcraft-core)’s `./start.sh`, which starts this one on `http://localhost:3002/mcp`.

## Where things are

| Path | What |
|---|---|
| [`src/`](src) | the web server; [`src/local/`](src/local) is the app’s |
| [`docs/`](docs) | tools, deletions, transport and access, by topic |
| [`tests/`](tests) | the suite, run on both protocol versions |
| `conventions/` | submodule [lexcraft-contracts](https://github.com/LexCraft-IT/lexcraft-contracts) |
| [`CLAUDE.md`](CLAUDE.md) | the rules, starting from the security ones |

Looking for tools on Italian law that work without LexCraft? See [mcp-legal-it](https://github.com/LexCraft-IT/mcp-legal-it).

## Contributing

Errors and ideas are welcome, in Italian or English: [open an issue](https://github.com/LexCraft-IT/lexcraft-mcp/issues/new/choose) or write in the [Discussions](https://github.com/LexCraft-IT/.github/discussions). Never post client data. Before writing code, read [how to contribute](https://github.com/LexCraft-IT/.github/blob/main/CONTRIBUTING.md); report a vulnerability [in private](https://github.com/LexCraft-IT/.github/blob/main/SECURITY.md).

## Licence

[Mozilla Public License 2.0](LICENSE). The LexCraft name and logo are all rights reserved.
