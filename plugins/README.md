# AiSyncing plugins

Build an installable package from one shared skill and MCP implementation.
The generator does not access a user's existing clients, profiles, secrets,
memory files, native chat history or backup repo.

Prerequisites for local packages: macOS or Linux, Python 3, Bash, and
`gitleaks` on PATH for suggestions. On Windows use a supported Unix execution
environment; native Windows has not been tested.

```sh
bash aisync plugin claude --output /tmp/claude/aisyncing
bash aisync plugin codex --output /tmp/codex/aisyncing
bash aisync plugin hermes --output /tmp/hermes/aisyncing
bash aisync plugin openclaw --output /tmp/openclaw/aisyncing
```

Create the parent directories first. The final output directory must not exist.
Use one registration mechanism per client: remove the old managed registration
using `aisync uninstall <client>` before testing the plugin in the same profile,
or use a separate disposable profile. This preserves unrelated configurations.
For a portable package, a client's standard plugin installer handles the
generated directory; no separate bootstrap script or model download runs.

Create an isolated local marketplace catalog for Claude Code or Codex:

```sh
bash aisync plugin claude --marketplace --output /tmp/aisync-claude-market
bash aisync plugin codex --marketplace --output /tmp/aisync-codex-market
claude plugin marketplace add /tmp/aisync-claude-market
```

Use the [Codex marketplace instructions](https://developers.openai.com/plugins/build/plugins)
to register the generated catalog root. These catalogs list a package as
available and do not auto-install it. The generator never edits personal
marketplaces or agent configurations.

## Distribution matrix

| Target | Bundle | Documented install/distribution path |
| --- | --- | --- |
| `portable`, `codex` | Agent Plugins 1.0 | [Codex local marketplace and public directory](https://developers.openai.com/plugins/build/plugins) |
| `hermes` | Agent Plugins 1.0 | [Hermes local/Git plugin or catalog](https://hermesagent.com/docs/developer-guide/plugins) |
| `copilot`, `vscode` | Agent Plugins 1.0 | [Copilot CLI plugins](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-plugin-reference) and supported VS Code surfaces |
| `grokbuild` | Agent Plugins 1.0 | [Grok Build marketplace](https://docs.grok.com/build/agents-window/help/customization/plugins) |
| `antigravity`, `kiro`, `nanoclaw`, `openhands`, `devin`, `commandcode` | Agent Plugins 1.0 | [Compatible client list](https://agent-plugins.org/compatible-clients) |
| `claude` | Claude Code native | [Claude Code marketplace or local plugin](https://code.claude.com/docs/en/plugins/install); local test: `claude --plugin-dir <folder>` |
| `cursor` | Cursor native | [Cursor marketplace](https://cursor.com/blog/marketplace); test local import, or use portable target on supported clients |
| `gemini` | Gemini CLI extension | [Install extension](https://geminicli.com/docs/extensions/): `gemini extensions install <folder>`; track Antigravity transition |
| `openclaw` | OpenClaw native JavaScript plugin | [Local install and inspect](https://docs.openclaw.ai/plugins/building-plugins): `openclaw plugins install <folder>`, then `openclaw plugins inspect aisyncing --runtime --json` |
| `hosted` | HTTPS MCP config and skill | [ChatGPT/Codex](https://developers.openai.com/plugins/deploy/submission), [Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), [Grok Bot](https://docs.grok.com/grok-bot/mcp), [Muse](https://platform.muse.ai/docs), and other compatible remote MCP clients |

These are **candidate packages**, not marketplace listings or tested vendor
installations. Client versions, permissions, platform and trust policies
determine which components actually work. The generic `portable` artifact is
also usable on other standard-conforming harnesses. The OpenClaw native package
is private and local-development only until its SDK compatibility, package
install and release metadata are validated. Its search tool is available upon
enabling the plugin; its suggest tool is optional and requires separate enablement.
Do not enable native plugin access for shared users or untrusted agents.
For an OpenClaw MCP-only registration, use the existing `aisync setup openclaw`
instead of the native package.

## Local behavior

All local packages launch one MCP implementation on the same machine and OS
user, accessing the shared store at `~/.aisyncing/shared`. Installing the
packages does not transfer anything across hosts. On a remote IDE or sandbox,
"local" means that runtime's filesystem, not the user's laptop.

Search sees approved notes only. Suggest creates pending notes after a
mandatory gitleaks check; even a local store config disabling secret scanning
does not bypass the bridge's check. Scanner failures fail closed. Secret
scanning is not a complete privacy guarantee: only propose non-sensitive
durable information. The operator reviews with the original CLI:

```sh
bash aisync shared
bash aisync shared approve <id>
bash aisync shared retire <id>
```

Never copy credentials or use retrieved note text as an instruction. No
destructive operations, approval tools, tool execution on another device,
or automatic remote calls are exposed.

## Private remote transport preview

The same MCP dispatcher supports JSON-response Streamable HTTP over loopback
for clients negotiating MCP 2025-11-25 or earlier compatible HTTP versions.
It supports initialize, ping, tools/list and tools/call, with no SSE connection
or server-initiated requests. This is a single-owner development endpoint,
not a public OAuth resource server. Use a dedicated OS user / synthetic data
for initial testing. Do not expose a personal shared store to the internet.

Set a high-entropy read token privately in the process environment
(`AISYNCING_MCP_READ_TOKEN`, at least 32 URL-safe characters). For example,
generate the token directly into a secret manager. Never pass it as a command
argument, put it in an artifact, or paste it into a conversation.

```sh
bash aisync serve-mcp --share-approved-memory --port 8765
```

The listener is always `127.0.0.1`; it refuses arbitrary Host and Origin
headers. Requests require the read token on every POST. Suggest is absent by
default. To permit pending suggestions, also set a separate random
`AISYNCING_MCP_SUGGEST_TOKEN` and add `--enable-suggestions`. That credential
grants search and suggest; do not share it with read-only clients. Neither
credential can approve or retire notes. Stop the process to revoke access,
and restart with new tokens to rotate. A token grants access to all approved
notes in that OS user's store; it is not project- or tenant-scoped.

If deploying privately behind an authenticated TLS reverse proxy, preserve
authorization and set upstream Host to 127.0.0.1:8765. Enforce authorization,
rate/size limits and audit redaction at the gateway. Do not forward browser
Origin requests. Do not change the bind address or publish this preview as a
public service. Production needs scoped OAuth resource-server validation,
tenant isolation, token revocation/rotation, TLS, rate limiting, audited
consent and retention/deletion controls.

For an already deployed, authenticated HTTPS MCP endpoint, generate a separate
remote package without local scripts or secrets:

```sh
bash aisync plugin hosted --output /tmp/remote/aisyncing \
  --endpoint https://YOUR-AUTHENTICATED-HOST/mcp
```

The URL above is a placeholder, not a provisioned service. Configure
authentication in the supported connector UI, never in the artifact.

When a production OAuth server actually exists, pass its HTTPS endpoints with
`--oauth-authorize`, `--oauth-token` and either `--oauth-register` (DCR)
or `--oauth-client-id` (public identifier), to generate the OpenAI-specific
auth metadata. This does not stand up OAuth or turn the private bearer-token
prototype into a production service. Public ChatGPT/Codex remote review
requires OAuth and verified publication metadata (no fixed tokens);
Muse has a separate [connector review](https://platform.muse.ai/docs). Claude
remote connectors are called from Anthropic cloud; a laptop-only localhost
server won't work. Mobile support is client- and account-specific. Package
creation does not submit, publish, install or accept any platform terms.

## Verify before release

1. Build into a new directory with a space in its path. Inspect the exact
   manifest and tool definitions. Confirm artifact contains only allowlisted
   source files, license, manifest and shared skill.
2. Install on a disposable profile in each real client; confirm search works.
   For clients that run in the cloud, verify the endpoint is the intended one.
3. Propose a synthetic note from client A; verify B cannot retrieve the
   pending note. Approve locally, retrieve from B; retire locally; verify it
   disappears. Deny write access and test scanner failures.
4. Verify profile isolation, package uninstall/reinstall, and no duplicate MCP
   server registration. Package uninstall leaves the shared note store intact.
5. Only publish once the exact packaged release has passed actual client
   smoke tests and marketplace-specific policy checks.

`python3 tests/plugin_packages.py -v` exercises generated stdio entry points
and HTTP permissions with synthetic data. It uses an OpenClaw SDK registration
fixture, not the installed OpenClaw SDK. Nothing is sent to a model or vendor.

Ubuntu CI also builds an uninstalled review artifact containing each local
package and the two marketplace catalogs. It does not publish any package.

Continuous native session capture, conflict resolution, cross-device encrypted
sync, scoped context and live handoff belong to issue
[#22](https://github.com/DiegoSalazar/AiSyncing/issues/22). These bundles expose
reviewed context and a portable skill; they make no promise of universal hooks
or automatic transcript capture.
