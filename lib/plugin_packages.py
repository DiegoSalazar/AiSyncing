"""Build distributable AiSyncing plug-ins without touching installed clients."""
import argparse
import json
from pathlib import Path
import shutil
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
NAME = "aisyncing"
VERSION = "0.1.0"
DESCRIPTION = "Search approved shared context and propose notes for review."
SCHEMA = "https://agent-plugins.org/schemas/1.0.0/"
PORTABLE = ("portable", "codex", "hermes", "copilot", "grokbuild", "antigravity",
            "vscode", "kiro", "nanoclaw", "openhands", "devin", "commandcode")
TARGETS = PORTABLE + ("claude", "cursor", "gemini", "openclaw", "hosted")
RUNTIME = ("lib/bridge.py", "lib/memory.py", "lib/safety.sh", "memory.sh")
REPOSITORY = "https://github.com/DiegoSalazar/AiSyncing"


def write_json(root, name, data):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def endpoint(value):
    """Only accept a credential-free HTTPS endpoint; never interpolate secrets."""
    try:
        url = urlsplit(value)
        if (url.scheme != "https" or not url.hostname or url.username is not None
                or url.password is not None or url.query or url.fragment
                or not url.path or url.path == "/" or not value.isascii()
                or any(c.isspace() or ord(c) < 32 or c in "\\${}" for c in value)):
            raise ValueError
        # Accessing port also validates malformed ports.
        if url.port is not None and not 1 <= url.port <= 65535:
            raise ValueError
    except ValueError:
        raise argparse.ArgumentTypeError("Use a credential-free HTTPS MCP endpoint.") from None
    return value


def manifest():
    return {"name": NAME, "version": VERSION, "description": DESCRIPTION}


def local_config(prefix, client, portable=False):
    # The harness resolves its documented plugin-root token after install.
    spec = {"command": "python3", "args": ["-B", prefix + "/lib/bridge.py", client]}
    if portable:
        spec["type"] = "stdio"
    return {"mcpServers": {NAME: spec}}


def portable(root, target, hosted_url=None, oauth=None):
    write_json(root, "plugin.json", {"$schema": SCHEMA + "plugin.schema.json",
                                     **manifest(), "license": "MIT", "repository": REPOSITORY})
    config = ({"mcpServers": {NAME: {"type": "streamable-http", "url": hosted_url}}}
              if hosted_url is not None else local_config("${PLUGIN_ROOT}", target, True))
    if oauth:
        config["mcpServers"][NAME]["extensions"] = {"com.openai": {"auth": oauth}}
    write_json(root, "mcp.json", {"$schema": SCHEMA + "mcp.schema.json", **config})


def package(root, target, hosted_url=None, oauth=None):
    """Export only static source allowlist. Never read or copy ~/.aisyncing."""
    root.mkdir(mode=0o700, parents=False, exist_ok=False)
    shutil.copy2(ROOT / "LICENSE", root / "LICENSE")
    skill = Path("skills/aisyncing-context/SKILL.md")
    (root / skill).parent.mkdir(parents=True)
    shutil.copy2(ROOT / "plugins" / skill, root / skill)
    if target != "hosted":
        for relative in RUNTIME:
            dest = root / relative
            dest.parent.mkdir(exist_ok=True)
            shutil.copy2(ROOT / relative, dest)

    if target in PORTABLE or target == "hosted":
        portable(root, target, hosted_url, oauth)
    elif target == "claude":
        write_json(root, ".claude-plugin/plugin.json", manifest())
        write_json(root, ".mcp.json", local_config("${CLAUDE_PLUGIN_ROOT}", "claude", True))
    elif target == "cursor":
        write_json(root, ".cursor-plugin/plugin.json", manifest())
        write_json(root, "mcp.json", local_config("${CURSOR_PLUGIN_ROOT}", "cursor"))
    elif target == "gemini":
        conf = local_config("${extensionPath}", "gemini")
        write_json(root, "gemini-extension.json", {**manifest(), **conf})
    elif target == "openclaw":
        for filename in ("bridge-client.mjs", "index.mjs"):
            shutil.copy2(ROOT / "plugins/openclaw" / filename, root / filename)
        write_json(root, "openclaw.plugin.json", {
            "id": NAME, "name": "AiSyncing", "description": DESCRIPTION,
            "configSchema": {"type": "object", "additionalProperties": False, "properties": {}},
            "skills": ["./skills"],
        })
        # Local development package; add exact tested SDK compatibility and
        # build versions before publication. No install hooks/dependencies.
        write_json(root, "package.json", {
            **manifest(), "type": "module", "license": "MIT", "private": True,
            "openclaw": {"extensions": ["./index.mjs"]},
        })

    guide = {
        "portable": "For compatible Agent Plugins clients (Codex, Hermes, Copilot CLI, Grok Build).",
        "claude": "Claude Code native plugin; add to a marketplace or test with --plugin-dir.",
        "cursor": "Cursor native plugin; test via its local plugin import.",
        "gemini": "Install using gemini extensions install <this directory>.",
        "openclaw": "OpenClaw local native plugin; install from this directory. Enable the optional suggest tool explicitly.",
        "hosted": "Remote MCP plus skills; configure authorization in the client. The endpoint must already be deployed.",
    }.get(target, "Agent Plugins package for " + target + ".")
    (root / "README.md").write_text(
        "# AiSyncing\n\n" + guide + "\n\n"
        "Read the compatibility and security checklist at " + REPOSITORY + "/blob/main/plugins/README.md.\n"
        "This package does not approve notes, back up credentials or capture native chat history.\n"
        "Local tools require Python 3, Bash and gitleaks for suggestions on macOS/Linux.\n",
        encoding="utf-8")


def marketplace(root, target):
    """Create a catalog in a new directory, never edit a personal marketplace."""
    root.mkdir(mode=0o700, parents=False, exist_ok=False)
    (root / "plugins").mkdir()
    package(root / "plugins" / NAME, target)
    if target == "codex":
        write_json(root, ".agents/plugins/marketplace.json", {
            "name": "aisyncing-local", "interface": {"displayName": "AiSyncing Local"},
            "plugins": [{"name": NAME, "source": {"source": "local", "path": "./plugins/" + NAME},
                         "policy": {"installation": "AVAILABLE", "authentication": "ON_INSTALL"},
                         "category": "Productivity"}],
        })
    else:
        write_json(root, ".claude-plugin/marketplace.json", {
            "name": "aisyncing-local", "owner": {"name": "AiSyncing"},
            "plugins": [{**manifest(), "source": "./plugins/" + NAME}],
        })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", choices=TARGETS)
    parser.add_argument("--output", required=True, type=Path,
                        help="New package directory (must not exist)")
    parser.add_argument("--marketplace", action="store_true",
                        help="Build a local marketplace wrapper (Claude or Codex only)")
    parser.add_argument("--endpoint", type=endpoint, help="Already-deployed HTTPS MCP URL, for hosted only")
    parser.add_argument("--oauth-authorize", type=endpoint, help="OAuth authorization URL for public OpenAI packaging")
    parser.add_argument("--oauth-token", type=endpoint, help="OAuth token URL")
    oauth_client = parser.add_mutually_exclusive_group()
    oauth_client.add_argument("--oauth-register", type=endpoint, help="OAuth dynamic client registration URL")
    oauth_client.add_argument("--oauth-client-id", help="Registered public client identifier, never a client secret")
    args = parser.parse_args()
    oauth = None
    if any((args.oauth_authorize, args.oauth_token, args.oauth_register, args.oauth_client_id)):
        if args.target != "hosted" or not (args.oauth_authorize and args.oauth_token and
                                           (args.oauth_register or args.oauth_client_id)):
            parser.error("OAuth packaging requires hosted target, authorization URL, token URL and registration URL or public client ID")
        oauth = {"type": "oauth", "authorizationUrl": args.oauth_authorize, "tokenUrl": args.oauth_token}
        if args.oauth_register:
            oauth["registrationUrl"] = args.oauth_register
            oauth["client"] = {"mode": "dcr"}
        else:
            oauth["client"] = {"mode": "provided", "clientId": args.oauth_client_id}
    if (args.target == "hosted") != (args.endpoint is not None):
        parser.error("--endpoint is required for hosted and forbidden for local packages")
    if args.marketplace and args.target not in ("claude", "codex"):
        parser.error("--marketplace is supported for claude and codex")
    if args.output.exists() or args.output.is_symlink():
        parser.error("Output already exists; choose a new directory")
    try:
        if args.marketplace:
            marketplace(args.output, args.target)
        else:
            package(args.output, args.target, args.endpoint, oauth)
    except OSError as exc:
        parser.error(str(exc))
    print("Built", args.target, "package at", args.output)


if __name__ == "__main__":
    main()
