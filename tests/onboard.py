"""Run with python3 tests/onboard.py. No installed clients or network required."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
CLIENTS = "claude codex gemini cursor lmstudio hermes openclaw".split()


class Onboard(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory(prefix="test home ")
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name)
        self.env = {"HOME": folder.name, "PATH": folder.name + os.pathsep + os.environ["PATH"]}
        self.state = self.home / ".aisyncing"
        self.cursor = self.home / ".cursor/mcp.json"
        self.cursor.parent.mkdir()
        self.cursor.write_text('{"mcpServers":{"other":{"command":"other"}}}')
        self.stub("gitleaks", "exit 0")
        for name, dest, flags in [
            ("codex", ".codex/config.toml", "--"),
            ("hermes", ".hermes/config.yaml", "--command"),
            ("openclaw", ".openclaw/openclaw.json", "--command"),
        ]:
            self.stub(name, f"""set -eu
test "$1 $2 $3 $4" = "mcp add aisyncing {flags}"
mkdir -p "$HOME/.{name}"
printf '%s\\n' "$@" >> "$HOME/{dest}"
""")

    def stub(self, name, body):
        path = self.home / name
        path.write_text("#!/bin/sh\n" + body + "\n")
        path.chmod(0o700)

    def cli(self, *args, success=True):
        p = subprocess.run(["bash", str(ROOT / "aisync"), *args], env=self.env, cwd=self.home,
                           capture_output=True, text=True, stdin=subprocess.DEVNULL)
        self.assertEqual(p.returncode == 0, success, p.stdout + p.stderr)
        return p.stdout

    def call(self, client, name, **kwargs):
        request = dict(jsonrpc="2.0", id=1, method="tools/call",
                       params={"name": name, "arguments": kwargs})
        p = subprocess.run([sys.executable, str(ROOT / "lib/bridge.py"), client], env=self.env,
                           input=json.dumps(request) + "\n", capture_output=True, text=True, check=True)
        return json.loads(p.stdout)

    def test_preview(self):
        self.assertIn("cursor detected", self.cli("discover"))
        self.cli("setup", "--dry-run")
        self.cli("setup", success=False)
        self.assertIn("openclaw qr", self.cli("pair"))
        self.assertIn("Self-Hosted", self.cli("pair", "hermes"))
        self.assertFalse(self.state.exists())

    def test_round_trip(self):
        original = self.cursor.read_bytes()
        self.cli("setup", *CLIENTS, "--yes")
        after = self.cursor.read_bytes()
        self.assertIn("other", json.loads(after)["mcpServers"])
        self.assertEqual((self.state / "cursor.json").stat().st_mode & 0o777, 0o600)
        self.cli("setup", *CLIENTS, "--yes")
        self.assertEqual(self.cli("doctor").count("registered"), 7)
        self.cursor.write_bytes(original)
        self.cli("repair", "cursor", "--yes")
        self.assertEqual(self.cursor.read_bytes(), after)
        self.cli("uninstall", "--yes")
        self.assertEqual(original, self.cursor.read_bytes())
        self.assertFalse((self.home / ".hermes/config.yaml").exists())

    def test_drift(self):
        self.cli("setup", "cursor", "codex", "--yes")
        obj = json.loads(self.cursor.read_bytes())
        obj["extra"] = True
        self.cursor.write_text(json.dumps(obj))
        toml = self.home / ".codex/config.toml"
        toml.write_text("changed")
        self.cli("uninstall", "cursor", "codex", "--yes", success=False)
        self.assertTrue(json.loads(self.cursor.read_bytes())["extra"])
        self.assertEqual(toml.read_text(), "changed")

    def test_conflicts(self):
        for value in ["broken", '{"mcpServers":{"aisyncing":{}}}', '{"a":1,"a":2}']:
            self.cursor.write_text(value)
            self.cli("connect", "cursor", "--yes", success=False)
            self.assertEqual(value, self.cursor.read_text())
        self.cursor.unlink()
        self.cursor.symlink_to(self.home / "target")
        self.cli("setup", "cursor", "--yes", success=False)
        self.assertFalse(self.cursor.exists())

    def test_review(self):
        def search():
            return self.call("hermes", "search", query="purple")["result"]["content"][0]["text"]
        self.call("openclaw", "suggest", text="Prefer purple.")
        row = self.cli("shared")
        self.assertIn("bridge-openclaw [pending]", row)
        self.assertNotIn("purple", search())
        ident = row.split("\t")[1]
        self.cli("shared", "approve", ident)
        self.assertIn("Prefer purple.", search())
        self.cli("shared", "retire", ident)
        self.assertNotIn("purple", search())
        self.assertIn("error", self.call("hermes", "suggest", text="x", tool="manual"))
        self.stub("gitleaks", "exit 1")
        self.assertTrue(self.call("hermes", "suggest", text="blocked")["result"]["isError"])
        self.assertNotIn("blocked", self.cli("shared"))


if __name__ == "__main__":
    unittest.main()
