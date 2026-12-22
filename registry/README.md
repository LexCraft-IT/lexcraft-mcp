# LexCraft in the official MCP Registry

`server.json` describes **LexCraft (web)**, the online server, for the official MCP Registry
(`registry.modelcontextprotocol.io`). Nothing here publishes anything: publishing is an act towards the outside, done
by hand, once the owners say so (T214, decision D5: «verrà fatta, però voglio prestarci un'attenzione particolare
perché voglio che passi assolutamente»).

LexCraft (app), the desktop app's server, is not in the Registry: it runs inside the app, which installs it. A later
`.mcpb` package could list it; not now.

## What the Registry checks, and how `server.json` meets it

Read on 21 December 2026: the Registry's docs (`docs/reference/server-json/`, `docs/modelcontextprotocol-io/`) and the
schema `2025-12-11`.

| Rule | Here |
| --- | --- |
| `$schema` | `2025-12-11` |
| `name`: reverse DNS of a namespace we prove, one `/` | `it.lexcraft/lexcraft-web`, proved by DNS on `lexcraft.it` |
| `description`: 1 to 100 characters | 91 |
| `version`: unique per publish, never republished; semver recommended | lexcraft-mcp's `version.txt` at the publish (1.77.0 today). A metadata-only change: `1.77.0-1` |
| at least one remote, package or HTTPS `websiteUrl` | one remote, `streamable-http`, `https://app.lexcraft.it/mcp` |
| the remote must be reachable from the internet | it is: `POST` without a token → 401 with `resource_metadata` (fixed in production on 21 Dec 2026) |
| icons: HTTPS, `src` ≤ 255 characters, png/jpeg/svg/webp | `lexcraft.it/favicon.svg` (any), `app.lexcraft.it/apple-touch-icon.png` (180×180, checked) |
| `_meta`: only `io.modelcontextprotocol.registry/publisher-provided` is kept | none |
| at most 128 KiB | ~1 KB |

`python3 -c "import json, jsonschema, urllib.request; jsonschema.validate(json.load(open('registry/server.json')), json.load(urllib.request.urlopen('https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json')))"`
validates it against the schema. `mcp-publisher validate` checks the same and the Registry's own rules.

## Publishing, step by step (by hand, after the owners' go)

Before:
1. A real client connected to production: Claude (claude.ai custom connector) and one more (VS Code or ChatGPT),
   sign-in and a tool call. The Registry only lists. A client that finds LexCraft there and fails is the failure
   we must not have.
2. `version` in `server.json` equals `version.txt` of the deployed lexcraft-mcp.

The key (once):
3. On a machine with OpenSSL 3 (`brew install openssl@3`; macOS's LibreSSL cannot):
   `openssl genpkey -algorithm Ed25519 -out lexcraft-registry.pem`. The private key never enters a repository, a
   chat or a log. It goes to the owners' password manager. Whoever publishes needs it, as hex
   (`openssl pkey -in lexcraft-registry.pem -outform DER | tail -c 32 | xxd -p -c 64`).
4. The public key, base64: `openssl pkey -in lexcraft-registry.pem -pubout -outform DER | tail -c 32 | base64`.
5. A TXT record on the apex `lexcraft.it` (OVH):
   `v=MCPv1; k=ed25519; p=<public key in base64>`. Check: `dig +short TXT lexcraft.it`. The mail's TXT records
   (SPF) stay as they are: this is one more record, not a change of one. On the apex, never under a
   selector. If the key is ever changed, remove the old record: the Registry tries it first and fails.

Publish:
6. `mcp-publisher` from the Registry's releases (github.com/modelcontextprotocol/registry), checksum checked.
7. `mcp-publisher validate registry/server.json`.
8. `mcp-publisher login dns --domain lexcraft.it --private-key <hex>`. The key goes through a prompt or
   `MCP_PRIVATE_KEY`, never on a command line that the shell's history keeps.
9. `mcp-publisher publish registry/server.json`.
10. Check: `curl -s 'https://registry.modelcontextprotocol.io/v0.1/servers?search=it.lexcraft'`.

Afterwards: every release of lexcraft-mcp that changes what a client sees publishes again with the new version. A
withdrawn version: `mcp-publisher status` (`deleted`), never a republish of the same number.

## Known causes of refusal, and where we stand

| Cause | Here |
| --- | --- |
| description over 100 characters | 91 |
| «You do not have permission to publish this server»: the name outside the proved namespace | `it.lexcraft/…` and the DNS proof of `lexcraft.it` |
| JWT expired | log in again |
| a version already published | bump |
| `io.github.<org>/…` with `login github`: organisations are not served | not used: DNS |

The Registry is in preview: its data can be reset. If they are, publish again.

## The providers' directories (after the Registry)

- **VS Code and GitHub's MCP registry** read the official Registry: nothing to send.
- **Claude's connectors directory** (`claude.ai/directory/manage`, paid plan). It asks for:
  - OAuth (we have dynamic registration; CIMD is in the core since #828, switched off);
  - every tool with a `title` and `readOnlyHint` or `destructiveHint` (the online tools have them);
  - a public privacy policy and documentation, a support contact, an icon;
  - a test of every tool;
  - a test account if they ask for the «Verified» review.

  Refused: a tool that mixes reads and writes, missing annotations, descriptions that instruct the model, no
  privacy policy.
- **ChatGPT's apps** (OpenAI Platform). It asks for:
  - the owner's identity checked;
  - `/.well-known/openai-apps-challenge` on our host (an ingress change);
  - OAuth by DCR or CIMD;
  - annotations including `openWorldHint`;
  - a test account without MFA, 5 positive and 3 negative tests, a video;
  - privacy policy, terms, support.

  Refused: a name with «MCP» in it, inaccurate annotations, no test credentials.
- **Cursor**: a plugin on `cursor.com/marketplace/publish` (`plugin.json`, a public repository) or cursor.directory;
  reviews are reported to take weeks.

Each directory is its own act towards the outside, and each needs its own go.
