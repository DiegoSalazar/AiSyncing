"""Private, single-owner Streamable HTTP bridge for a TLS/auth gateway.

Loopback only. Never expose this process or its bearer tokens publicly.
OAuth, tenant separation, rate limiting and public connector review are
separate deployment work. All tool writes are pending suggestions.
"""
import argparse
import hmac
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
import re
import socket

from bridge import dispatch

LIMIT = 16 * 1024
TOKEN = re.compile(r"[A-Za-z0-9_-]{32,256}\Z")


class Server(HTTPServer):
    def __init__(self, port, read_token, suggest_token=None):
        if not TOKEN.fullmatch(read_token or ""):
            raise ValueError("Set a random AISYNCING_MCP_READ_TOKEN (32+ URL-safe characters).")
        if suggest_token is not None and (not TOKEN.fullmatch(suggest_token)
                                         or suggest_token == read_token):
            raise ValueError("Suggest token must be random and distinct from the read token.")
        self.read_token = read_token
        self.suggest_token = suggest_token
        super().__init__(("127.0.0.1", port), Handler)

    def get_request(self):
        conn, address = super().get_request()
        conn.settimeout(5)
        return conn, address


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        # No request paths, headers, tool arguments or credentials in logs.
        pass

    def reply(self, code, payload=None):
        data = b"" if payload is None else json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if data:
            self.send_header("Content-Type", "application/json")
        if code == 401:
            self.send_header("WWW-Authenticate", "Bearer")
        if code == 405:
            self.send_header("Allow", "POST")
        self.end_headers()
        if data:
            self.wfile.write(data)

    def authorize(self):
        # Server-to-server requests only. Reverse proxy must set the loopback
        # Host; accepting arbitrary Host/Origin permits DNS-rebinding attacks.
        if self.headers.get_all("Host") != ["127.0.0.1:" + str(self.server.server_port)]:
            self.reply(403)
            return None
        if self.headers.get("Origin") is not None:
            self.reply(403)
            return None
        auth = self.headers.get_all("Authorization") or []
        if len(auth) != 1 or not auth[0].startswith("Bearer "):
            self.reply(401)
            return None
        supplied = auth[0][7:]
        if not TOKEN.fullmatch(supplied):
            self.reply(401)
            return None
        if hmac.compare_digest(supplied, self.server.read_token):
            return False
        if self.server.suggest_token and hmac.compare_digest(supplied, self.server.suggest_token):
            return True
        self.reply(401)
        return None

    def do_GET(self):
        self.reply(405)

    def do_DELETE(self):
        self.reply(405)

    def do_POST(self):
        if self.path != "/mcp":
            self.reply(404)
            return
        permission = self.authorize()
        if permission is None:
            return
        if self.headers.get_content_type() != "application/json":
            self.reply(415)
            return
        length = self.headers.get_all("Content-Length") or []
        if (self.headers.get("Transfer-Encoding") is not None or len(length) != 1
                or not re.fullmatch(r"[0-9]{1,8}", length[0])):
            self.reply(400)
            return
        size = int(length[0])
        if not 1 <= size <= LIMIT:
            self.reply(413)
            return
        try:
            raw = self.rfile.read(size)
            if len(raw) != size:
                raise ValueError
            req = json.loads(raw)
            if not isinstance(req, dict) or req.get("jsonrpc") != "2.0":
                raise ValueError
        except (ValueError, UnicodeError, socket.timeout):
            self.reply(400)
            return
        result = dispatch("bridge-hosted", req, allow_suggest=permission)
        self.reply(202 if result is None else 200, result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--share-approved-memory", action="store_true",
                        help="Explicitly permit authenticated callers to retrieve local approved shared notes.")
    parser.add_argument("--enable-suggestions", action="store_true",
                        help="Enable a second credential for pending suggestions.")
    args = parser.parse_args()
    if not args.share_approved_memory:
        parser.error("Explicit --share-approved-memory required.")
    try:
        token = os.environ.pop("AISYNCING_MCP_READ_TOKEN", None)
        suggest = os.environ.pop("AISYNCING_MCP_SUGGEST_TOKEN", None)
        if args.enable_suggestions and not suggest:
            raise ValueError("Set AISYNCING_MCP_SUGGEST_TOKEN for suggestion access.")
        with Server(args.port, token, suggest if args.enable_suggestions else None) as server:
            print("Private MCP listening at http://127.0.0.1:%d/mcp" % server.server_port, flush=True)
            server.serve_forever()
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    os.umask(0o077)
    main()
