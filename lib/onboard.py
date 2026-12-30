"""Install local shared-memory tools without importing native agent data."""
import argparse
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from bridge import STATE, memory, private

HOME = Path.home()
BRIDGE = str(Path(__file__).resolve().with_name("bridge.py"))
NAME = "aisyncing"
FILES = {"claude": ".claude.json", "codex": ".codex/config.toml",
         "gemini": ".gemini/settings.json", "cursor": ".cursor/mcp.json",
         "lmstudio": ".lmstudio/mcp.json", "hermes": ".hermes/config.yaml",
         "openclaw": ".openclaw/openclaw.json"}
NATIVE = {"codex": ("CODEX_HOME",), "hermes": ("HERMES_HOME", "HERMES_PROFILE"),
          "openclaw": ("OPENCLAW_CONFIG_PATH", "OPENCLAW_STATE_DIR", "OPENCLAW_PROFILE")}
APPS = {"cursor": "Cursor", "lmstudio": "LM Studio", "hermes": "Hermes", "openclaw": "OpenClaw"}
GUIDES = {
    "openclaw": """OpenClaw on iPhone or Android
1. Install the official app via https://docs.openclaw.ai/cli/qr
   iPhone instructions: https://docs.openclaw.ai/ios
2. On the gateway host run openclaw gateway status, then openclaw qr.
   Keep this code private. Use a trusted network or private tailnet.
3. In Settings > Gateway scan the code. Approve only your device in Devices.
4. In a fresh chat ask the agent to search AiSyncing for your test note.""",
    "hermes": """Hermes Mobile on iPhone or Android
1. Get the official app and follow https://hermesagent.com/docs/user-guide/mobile
2. Run hermes gateway status. In Hermes Desktop configure Machines > Web access
   per the guide. Use authenticated HTTPS, for example Tailscale Serve.
3. On the phone connect to the same tailnet, tap Connect to a Self-Hosted Server,
   enter the HTTPS URL under Direct, sign in and choose your agent.
4. In a fresh chat ask the agent to search AiSyncing for your test note."""}


def detected(agent):
    app = APPS.get(agent)
    return bool((HOME / FILES[agent]).exists() or (HOME / ("." + agent)).is_dir()
                or shutil.which("lms" if agent == "lmstudio" else agent)
                or (app and any((d / (app + ".app")).exists()
                                for d in (Path("/Applications"), HOME / "Applications"))))


def atomic(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
            os.replace(tmp, path)
        finally:
            if tmp.exists():
                tmp.unlink()


def read(path):
    if path.is_symlink() or path.parent.is_symlink():
        raise ValueError("symlinked path, skipping")
    return path.read_bytes() if path.exists() else None


def digest(data):
    return hashlib.sha256(data).hexdigest() if data is not None else "absent"


def unique(items):
    d = dict(items)
    if len(d) != len(items):
        raise ValueError("duplicate JSON keys")
    return d


def config(data):
    obj = {} if data is None else json.loads(data, object_pairs_hook=unique)
    if not isinstance(obj, dict) or not isinstance(obj.setdefault("mcpServers", {}), dict):
        raise ValueError("unexpected MCP config")
    return obj


def native(agent, args):
    exe = shutil.which(agent)
    if not exe or not os.path.isabs(exe):
        raise ValueError("install the CLI on PATH first")
    if any(os.getenv(key) for key in NATIVE[agent]):
        raise ValueError("custom profile detected, use default profile or register manually")
    options = {"codex": ["--", sys.executable, *args],
               "hermes": ["--command", sys.executable, "--args", *args],
               "openclaw": ["--command", sys.executable, "--arg", args[0], "--arg", args[1]]}
    subprocess.run([exe, "mcp", "add", NAME, *options[agent]], cwd=STATE,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=60, check=True)


def restore(path, old):
    if old is None:
        if path.exists():
            path.unlink()
    else:
        atomic(path, old)


def manage(agent, action):
    path = HOME / FILES[agent]
    record = STATE / (agent + ".json")
    raw = read(path)
    saved = read(record)
    args = [BRIDGE, agent]
    spec = {"command": sys.executable, "args": args}
    if agent == "claude":
        spec["type"] = "stdio"
    if saved is not None:
        info = json.loads(saved)
        old = None if info["before"] is None else base64.b64decode(info["before"])
        if digest(raw) == digest(old):
            if action in ("status", "doctor"):
                raise ValueError("registration missing, run repair")
            record.unlink()
            if action == "repair":
                action = "setup"
            if action == "uninstall":
                return "already restored"
        else:
            if digest(raw) != info.get("after"):
                if agent in NATIVE:
                    raise ValueError("config changed, inspect before restoring from " + str(record))
                obj = config(raw)
                if obj["mcpServers"].get(NAME) != info["spec"]:
                    raise ValueError("registration changed, leaving it untouched")
                if action == "uninstall":
                    del obj["mcpServers"][NAME]
                    old = (json.dumps(obj, indent=2) + "\n").encode()
            if action == "uninstall":
                if read(path) != raw:
                    raise ValueError("config changed during uninstall")
                restore(path, old)
                record.unlink()
                return "removed"
            if info["spec"] != spec:
                raise ValueError("launcher moved, uninstall and run setup again")
            return "registered"
    if action in ("status", "doctor", "uninstall"):
        return "unmanaged" if detected(agent) else "not detected"
    if action == "repair":
        return "unmanaged, use setup"
    if agent in NATIVE:
        if NAME.encode() in (raw or b"").lower():
            raise ValueError("possible existing entry, inspect manually")
    else:
        obj = config(raw)
        if NAME in obj["mcpServers"]:
            raise ValueError("existing unmanaged entry")
        obj["mcpServers"][NAME] = spec
    info = {"spec": spec, "before": None if raw is None else base64.b64encode(raw).decode()}
    atomic(record, json.dumps(info).encode())
    if read(path) != raw:
        record.unlink()
        raise ValueError("config changed during setup")
    try:
        if agent in NATIVE:
            native(agent, args)
        else:
            atomic(path, (json.dumps(obj, indent=2) + "\n").encode())
        result = read(path)
        if not result or not all(x.encode() in result for x in (NAME, "bridge.py")):
            raise ValueError("could not verify registration")
        info["after"] = digest(result)
        atomic(record, json.dumps(info).encode())
    except Exception:
        if read(path) == raw:
            record.unlink()
        else:
            raise ValueError("incomplete change, inspect private backup " + str(record)) from None
        raise
    return "registered, restart client and check tool access"


def probe():
    messages = [{"jsonrpc": "2.0", "id": 1, "method": "initialize"},
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
                {"jsonrpc": "2.0", "id": 3, "method": "tools/call",
                 "params": {"name": "search", "arguments": {"query": "aisync-health"}}}]
    out = subprocess.run([sys.executable, BRIDGE, "doctor"], check=True, timeout=40,
                         input="".join(json.dumps(m) + "\n" for m in messages),
                         text=True, capture_output=True)
    replies = [json.loads(line)["result"] for line in out.stdout.splitlines()]
    if len(replies) != 3 or len(replies[1]["tools"]) != 2 or replies[2].get("isError"):
        raise ValueError("bridge check failed")
    print("Local bridge handshake and search passed. Check tool access inside each client.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices="setup connect discover status doctor repair uninstall pair shared".split())
    parser.add_argument("agents", nargs="*", help=", ".join(FILES))
    parser.add_argument("--yes", action="store_true", help="apply without a prompt")
    parser.add_argument("--dry-run", action="store_true", help="preview only")
    parser.add_argument("--qr", action="store_true", help="print a private OpenClaw pairing QR")
    opts = parser.parse_args()
    action, agents = opts.action, opts.agents
    if opts.qr and (action != "pair" or agents != ["openclaw"]):
        parser.error("use pair openclaw --qr")
    if action == "pair":
        for a in agents or GUIDES:
            if a not in GUIDES:
                parser.error("choose hermes or openclaw")
            print(GUIDES[a])
        if opts.qr and not opts.dry_run:
            if not sys.stdout.isatty():
                parser.error("pairing codes require a private terminal")
            return subprocess.run(["openclaw", "qr"], cwd=HOME).returncode
        return 0
    if action == "shared":
        if not agents or agents == ["list"]:
            agents = ["list", "--pending"]
        elif len(agents) != 2 or agents[0] not in ("approve", "retire") or agents[1].startswith("-"):
            parser.error("shared [list|approve ID|retire ID]")
        if not opts.dry_run:
            print(memory(*agents), end="")
        return 0
    if any(a not in FILES for a in agents):
        parser.error("choose from " + ", ".join(FILES))
    if action == "discover":
        for a in agents or FILES:
            print(a, "detected" if detected(a) else "not detected", HOME / FILES[a])
        return 0
    if action in ("setup", "connect"):
        agents = agents or [a for a in FILES if detected(a)]
        if not agents:
            print("No clients detected. Run aisync discover.")
            return 1
        print("Selected clients can search all approved shared notes and suggest new ones.")
        print("Private config snapshots in", STATE, "may contain credentials. Close clients first.")
    agents = agents or list(FILES)
    if opts.dry_run and action in ("status", "doctor"):
        return 0
    if action not in ("status", "doctor"):
        for a in agents:
            print(action, a, HOME / FILES[a])
        if opts.dry_run:
            return 0
        if not opts.yes and (not sys.stdin.isatty() or input("Apply changes? [y/N] ").lower() != "y"):
            return 1
    if action in ("doctor", "connect", "setup", "repair") and not opts.dry_run:
        probe()
        if not shutil.which("gitleaks"):
            print("Missing gitleaks. Suggestions fail closed until installed (brew install gitleaks).")

    failed = action == "doctor" and not shutil.which("gitleaks")
    private(STATE)
    with (STATE / "setup.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        for a in agents:
            try:
                outcome = manage(a, action)
                print(a, outcome)
                if action == "doctor" and opts.agents and outcome != "registered":
                    failed = True
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                print(a, str(exc) if isinstance(exc, ValueError) else type(exc).__name__, file=sys.stderr)
                failed = True
    if action in ("setup", "connect") and any(a in GUIDES for a in agents):
        print("For iPhone or Android setup run aisync pair.")
    return int(failed)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        sys.exit(main())
    except (ValueError, OSError, subprocess.SubprocessError, KeyError) as exc:
        sys.exit("AiSyncing failed: " + type(exc).__name__ + ". Check permissions and configuration.")
