"""Exercise generated plugins and the private HTTP MCP transport in dummy homes."""
import http.client
import json
import os
from pathlib import Path
import shutil
import select
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
READ = "synthetic-read-" + "x" * 32
WRITE = "synthetic-write-" + "y" * 32
PORTABLE = ("portable", "codex", "hermes", "copilot", "grokbuild", "antigravity",
            "vscode", "kiro", "nanoclaw", "openhands", "devin", "commandcode")


def rpc(method, params=None, ident=1):
    return {"jsonrpc": "2.0", "id": ident, "method": method, "params": params or {}}


class Plugins(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="aisync plugins ")
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.output = self.home / "output"
        self.output.mkdir()
        self.env = {"HOME": str(self.home), "PATH": str(self.home) + os.pathsep + os.environ["PATH"]}
        self.scanner = self.home / "gitleaks"
        self.scanner.write_text("#!/bin/sh\nexit 0\n")
        self.scanner.chmod(0o700)
        # A private native file never belongs in a distribution.
        (self.home / ".claude.json").write_text("never-copy-synthetic-secret")

    def cli(self, *args, ok=True, env=None):
        result = subprocess.run(["bash", str(ROOT / "aisync"), *args], cwd=self.home,
                                env=env or self.env, capture_output=True, text=True, timeout=45)
        self.assertEqual(result.returncode == 0, ok, result.stdout + result.stderr)
        return result.stdout

    def build(self, target, *args):
        folder = self.output / target / "aisyncing"
        folder.parent.mkdir(exist_ok=True)
        self.cli("plugin", target, "--output", str(folder), *args)
        return folder

    def spec(self, folder, target):
        file = {"claude": ".mcp.json", "gemini": "gemini-extension.json"}.get(target, "mcp.json")
        spec = json.loads((folder / file).read_text())["mcpServers"]["aisyncing"]
        return spec

    def stdio(self, target, folder, request):
        spec = self.spec(folder, target)
        args = [arg.replace("${PLUGIN_ROOT}", str(folder))
                .replace("${CLAUDE_PLUGIN_ROOT}", str(folder))
                .replace("${CURSOR_PLUGIN_ROOT}", str(folder))
                .replace("${extensionPath}", str(folder)) for arg in spec["args"]]
        process = subprocess.run([spec["command"], *args], env=self.env, cwd=self.home,
                                 input=json.dumps(request) + "\n", capture_output=True,
                                 text=True, check=True, timeout=40)
        return json.loads(process.stdout)

    def test_all_targets_and_review(self):
        folders = {t: self.build(t) for t in (*PORTABLE, "claude", "cursor", "gemini", "openclaw")}
        self.assertFalse((self.home / ".aisyncing").exists())
        for target, folder in folders.items():
            self.assertTrue((folder / "skills/aisyncing-context/SKILL.md").exists())
            for p in folder.rglob("*"):
                if p.is_file():
                    self.assertNotIn(b"never-copy-synthetic-secret", p.read_bytes())
                    self.assertFalse(p.is_symlink())
            if target == "openclaw":
                continue
            listed = self.stdio(target, folder, rpc("tools/list"))["result"]["tools"]
            self.assertEqual([t["name"] for t in listed], ["search", "suggest"])
            self.assertEqual([t["annotations"]["readOnlyHint"] for t in listed], [True, False])
            if target in PORTABLE:
                self.assertTrue(json.loads((folder / "plugin.json").read_text())["$schema"]
                                .endswith("/1.0.0/plugin.schema.json"))
                self.assertEqual(self.spec(folder, target)["type"], "stdio")
        result = self.stdio("claude", folders["claude"], rpc("tools/call", {
            "name": "suggest", "arguments": {"text": "Synthetic: use purple for test diagrams."}}))
        self.assertFalse(result["result"].get("isError", False))
        query = rpc("tools/call", {"name": "search", "arguments": {"query": "purple"}})
        self.assertNotIn("purple", self.stdio("hermes", folders["hermes"], query)["result"]["content"][0]["text"])
        row = self.cli("shared")
        self.assertIn("bridge-claude [pending]", row)
        self.cli("shared", "approve", row.split("\t")[1])
        for t in ("hermes", "codex", "cursor", "gemini", "copilot", "grokbuild"):
            self.assertIn("purple", self.stdio(t, folders[t], query)["result"]["content"][0]["text"])
        self.cli("shared", "retire", row.split("\t")[1])
        self.assertNotIn("purple", self.stdio("hermes", folders["hermes"], query)["result"]["content"][0]["text"])

    def test_marketplaces_do_not_modify_profiles(self):
        for target, path in (("claude", ".claude-plugin/marketplace.json"),
                             ("codex", ".agents/plugins/marketplace.json")):
            folder = self.output / (target + "-market")
            self.cli("plugin", target, "--marketplace", "--output", str(folder))
            catalog = json.loads((folder / path).read_text())
            self.assertEqual(catalog["plugins"][0]["name"], "aisyncing")
            self.assertIn("result", self.stdio(target, folder / "plugins/aisyncing", rpc("tools/list")))
        self.assertFalse((self.home / ".agents").exists())
        self.assertFalse((self.home / ".codex").exists())
        self.assertFalse((self.home / ".aisyncing").exists())

    def test_scanner_cannot_be_disabled_by_store_config(self):
        folder = self.build("claude")
        state = self.home / ".aisyncing"
        state.mkdir(mode=0o700)
        store = state / "shared"
        store.mkdir(mode=0o700)
        (store / "config.json").write_text('{"secret_scan":false}')
        self.scanner.write_text("#!/bin/sh\nexit 1\n")
        result = self.stdio("claude", folder, rpc("tools/call", {
            "name": "suggest", "arguments": {"text": "blocked"}}))
        self.assertTrue(result["result"]["isError"])
        self.assertNotIn("blocked", self.cli("shared"))

    def test_hosted_package_and_validation(self):
        folder = self.build("hosted", "--endpoint", "https://example.invalid/mcp",
                            "--oauth-authorize", "https://example.invalid/authorize",
                            "--oauth-token", "https://example.invalid/token",
                            "--oauth-register", "https://example.invalid/register")
        spec = self.spec(folder, "hosted")
        self.assertEqual(spec["url"], "https://example.invalid/mcp")
        self.assertEqual(spec["extensions"]["com.openai"]["auth"]["client"], {"mode": "dcr"})
        self.assertFalse((folder / "lib").exists())
        self.assertNotIn("headers", spec)
        self.assertFalse((self.home / ".aisyncing").exists())
        for url in ("http://example.invalid/mcp", "https://user:pass@example.invalid/mcp",
                    "https://example.invalid/mcp?token=abc", "https://example.invalid/mcp#x",
                    "https://example.invalid/mcp\n", "https://example.invalid"):
            self.cli("plugin", "hosted", "--endpoint", url,
                     "--output", str(self.output / "bad"), ok=False)
        self.cli("plugin", "hosted", "--output", str(self.output / "bad"), ok=False)
        self.cli("plugin", "claude", "--endpoint", "https://example.invalid/mcp",
                 "--output", str(self.output / "bad"), ok=False)
        self.cli("plugin", "claude", "--output", str(folder), ok=False)
        self.assertFalse((self.output / "bad").exists())

    @unittest.skipUnless(shutil.which("node"), "Node required for OpenClaw smoke test")
    def test_openclaw(self):
        folder = self.build("openclaw")
        # Execute native registration against a minimal SDK interface fixture.
        # This is not evidence of actual OpenClaw runtime compatibility.
        sdk = folder / "node_modules/openclaw"
        sdk.mkdir(parents=True)
        (sdk / "package.json").write_text('{"type":"module","exports":{"./plugin-sdk/plugin-entry":"./entry.mjs"}}')
        (sdk / "entry.mjs").write_text("export const definePluginEntry = entry => entry;")
        script = folder / "smoke.mjs"
        script.write_text("""
import plugin from "./index.mjs";
const tools = new Map();
plugin.register({registerTool: (tool, opts) => tools.set(tool.name, {tool, opts})});
if (tools.size !== 2 || !tools.get("aisyncing_suggest").opts.optional) process.exit(1);
const proposed = await tools.get("aisyncing_suggest").tool.execute("1", {text: "Synthetic OpenClaw note"});
if (proposed.isError) process.exit(2);
const result = await tools.get("aisyncing_search").tool.execute("2", {query: "OpenClaw"});
if (result.isError || result.content[0].text.includes("Synthetic")) process.exit(3);
""")
        proc = subprocess.run(["node", str(script)], env=self.env, cwd=self.home, text=True,
                              capture_output=True, timeout=45)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("bridge-openclaw [pending]", self.cli("shared"))

    def start_http(self, suggestions=True):
        env = dict(self.env, AISYNCING_MCP_READ_TOKEN=READ, AISYNCING_MCP_SUGGEST_TOKEN=WRITE)
        args = ["bash", str(ROOT / "aisync"), "serve-mcp", "--share-approved-memory", "--port", "0"]
        if suggestions:
            args.append("--enable-suggestions")
        proc = subprocess.Popen(args, env=env, cwd=self.home, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True)
        self.addCleanup(self.stop_http, proc)
        # The process prints the bound port once it is ready.
        ready, _, _ = select.select([proc.stdout], [], [], 10)
        self.assertTrue(ready, "HTTP preview did not start within 10 seconds")
        line = proc.stdout.readline()
        self.assertIn("http://127.0.0.1:", line)
        return int(line.split(":")[-1].split("/")[0])

    @staticmethod
    def stop_http(proc):
        proc.terminate()
        try:
            proc.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.communicate(timeout=5)

    def request(self, port, payload, token=READ, *, headers=None, path="/mcp", method="POST"):
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=45)
        hdr = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
        if token:
            hdr["Authorization"] = "Bearer " + token
        hdr.update(headers or {})
        try:
            conn.request(method, path, json.dumps(payload), hdr)
            response = conn.getresponse()
            data = response.read()
            return response.status, json.loads(data) if data else None
        finally:
            conn.close()

    def test_private_http_permissions_and_review(self):
        self.cli("serve-mcp", ok=False)
        self.cli("serve-mcp", "--share-approved-memory", ok=False)
        port = self.start_http()
        request = rpc("tools/list")
        self.assertEqual(self.request(port, request, token=None)[0], 401)
        self.assertEqual(self.request(port, request, token="incorrect")[0], 401)
        self.assertEqual(self.request(port, request, headers={"Origin": "https://example.invalid"})[0], 403)
        self.assertEqual(self.request(port, request, headers={"Host": "example.invalid"})[0], 403)
        self.assertEqual(self.request(port, request, path="/")[0], 404)
        self.assertEqual(self.request(port, request, method="GET")[0], 405)
        self.assertEqual(self.request(port, "a" * 17000)[0], 413)
        self.assertEqual(self.request(port, request, headers={"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(self.request(port, {"jsonrpc": "2.0", "method": "notifications/initialized"})[0], 202)
        self.assertEqual(self.request(port, rpc("initialize", {"protocolVersion": "2025-11-25"}))[1]["result"]["protocolVersion"], "2025-11-25")
        self.assertEqual([t["name"] for t in self.request(port, request)[1]["result"]["tools"]], ["search"])
        self.assertEqual([t["name"] for t in self.request(port, request, WRITE)[1]["result"]["tools"]], ["search", "suggest"])
        propose = rpc("tools/call", {"name": "suggest", "arguments": {"text": "Synthetic hosted context"}})
        self.assertTrue(self.request(port, propose)[1]["result"]["isError"])
        self.assertFalse(self.request(port, propose, WRITE)[1]["result"].get("isError", False))
        query = rpc("tools/call", {"name": "search", "arguments": {"query": "hosted"}})
        self.assertNotIn("Synthetic hosted", self.request(port, query)[1]["result"]["content"][0]["text"])
        row = self.cli("shared")
        self.assertIn("bridge-hosted [pending]", row)
        self.cli("shared", "approve", row.split("\t")[1])
        self.assertIn("Synthetic hosted", self.request(port, query)[1]["result"]["content"][0]["text"])
        self.cli("shared", "retire", row.split("\t")[1])
        self.assertNotIn("Synthetic hosted", self.request(port, query)[1]["result"]["content"][0]["text"])

    def test_http_suggest_disabled_by_default(self):
        port = self.start_http(suggestions=False)
        self.assertEqual(self.request(port, rpc("tools/list"), WRITE)[0], 401)
        self.assertEqual([t["name"] for t in self.request(port, rpc("tools/list"))[1]["result"]["tools"]], ["search"])


if __name__ == "__main__":
    unittest.main()
