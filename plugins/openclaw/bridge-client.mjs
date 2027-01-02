// This adapter never invokes a shell, starts a daemon or accesses native
// OpenClaw state. All operations delegate to the same stdio MCP bridge.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const BRIDGE = fileURLToPath(new URL("./lib/bridge.py", import.meta.url));
const ERR = () => ({
  isError: true,
  content: [{ type: "text", text: "AiSyncing operation failed; inspect local setup." }],
});

export function runBridge(name, args) {
  const key = { search: "query", suggest: "text" }[name];
  if (!key || !args || Object.keys(args).length !== 1 ||
      typeof args[key] !== "string" || !args[key].trim() ||
      args[key].length > 500) return Promise.resolve(ERR());
  return new Promise((resolve) => {
    const child = spawn("python3", ["-B", BRIDGE, "openclaw"], {
      stdio: ["pipe", "pipe", "ignore"],
      shell: false,
    });
    const chunks = [];
    let size = 0;
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(ERR()); }, 40_000);
    const fail = () => { clearTimeout(timer); resolve(ERR()); };
    child.on("error", fail);
    child.stdin.on("error", fail);
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size > 128 * 1024) { child.kill("SIGKILL"); fail(); }
      else chunks.push(chunk);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return resolve(ERR());
      try {
        const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (message.jsonrpc !== "2.0" || message.id !== 1 || !message.result ||
            !Array.isArray(message.result.content)) return resolve(ERR());
        resolve(message.result);
      } catch {
        resolve(ERR());
      }
    });
    child.stdin.end(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
    }) + "\n");
  });
}
