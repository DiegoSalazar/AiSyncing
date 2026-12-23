#!/usr/bin/env python3
"""Shared memory store for AiSyncing: file format, cascade and duplicate folding.

Called by memory.sh. Standard library only, so it runs wherever python3 does.

Layout inside the store (the private AISynced repo):

    memory/global/<id>.md                  level "you": about you in general
    memory/projects/<repo-id>/<id>.md      level "project": about one git repo

One memory per file. The id is a ULID made once and never changed, so two
machines adding memories at the same time never write the same file.

Design: "AiSyncing: merging memories across agents (M3 merge rules)" in Notion.
"""

import argparse
import hashlib
import os
import re
import secrets
import socket
import subprocess
import sys
import time
import tempfile
from datetime import datetime, timezone

MAX_BODY = 500
KINDS = ("preference", "rule", "fact", "decision", "lesson")
STATUSES = ("pending", "active", "superseded", "retired", "quarantined")
# Tools whose saves count as yours on arrival. Everything else waits for review.
YOUR_TOOLS = ("manual",)
CLOUD_TOOLS = ("chatgpt", "notion", "claude-ai", "gemini-app")

# Frontmatter keys in the order they are written. Lists are written one item
# per line so git merges of two machines' sightings stay readable.
FIELDS = (
    "id", "scope", "kind", "status", "trust", "sync",
    "source_tool", "source_machine", "source_origin", "captured_at",
    "seen_in", "created_at", "updated_at", "last_confirmed",
    "valid_until", "approved_at", "supersedes", "superseded_by",
    "content_hash",
)
LIST_FIELDS = ("seen_in", "supersedes")


class MemoryError_(Exception):
    """A problem the user can fix; printed without a traceback."""


# ---------------------------------------------------------------- ids, time

_CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"


def new_id(now_ms=None):
    """A ULID: 48-bit millisecond time + 80 random bits, Crockford base32."""
    ms = int(time.time() * 1000) if now_ms is None else now_ms
    value = (ms << 80) | secrets.randbits(80)
    out = []
    for _ in range(26):
        out.append(_CROCKFORD[value & 31])
        value >>= 5
    return "".join(reversed(out))


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def machine_id():
    """A short, stable id for this computer that doesn't reveal its hostname."""
    override = os.environ.get("AISYNC_MACHINE_ID")
    if override:
        return override
    digest = hashlib.sha256(socket.gethostname().encode()).hexdigest()
    return "m-" + digest[:6]


# ---------------------------------------------------------------- text

def normalize(text):
    """Lowercase, collapse whitespace, drop trailing punctuation."""
    text = re.sub(r"\s+", " ", text.strip().lower())
    return text.rstrip(" .!?;:,")


def content_hash(text):
    return "sha256:" + hashlib.sha256(normalize(text).encode()).hexdigest()


# ---------------------------------------------------------------- the cascade

def _git(path, *args):
    result = subprocess.run(
        ["git", "-C", path, *args],
        capture_output=True, text=True, check=False,
    )
    return result.stdout.strip() if result.returncode == 0 else ""


def normalize_remote(url):
    """Turns any form of a remote URL into one stable, file-safe repo id.

    git@github.com:Owner/Repo.git, https://github.com/owner/repo and
    ssh://git@github.com/owner/repo all give github.com-owner-repo, so both of
    your Macs agree on the id wherever the clone lives.
    """
    url = url.strip()
    url = re.sub(r"^[a-z+]+://", "", url)          # scheme
    url = re.sub(r"^[^@/]+@", "", url)             # user@
    url = re.sub(r"\.git/?$", "", url).rstrip("/")
    url = url.replace(":", "/")
    parts = [p for p in url.lower().split("/") if p]
    return re.sub(r"[^a-z0-9._-]", "-", "-".join(parts))


def resolve_scope(path):
    """Returns (level, repo_id, repo_root) for a folder.

    Inside a git repo the level is "project", keyed by the innermost repo, so a
    nested repo or submodule is its own project. Anywhere else, the home folder
    included, the level is "you" and repo_id is None.
    """
    path = os.path.abspath(os.path.expanduser(path))
    root = _git(path, "rev-parse", "--show-toplevel")
    if not root:
        return "you", None, None
    remote = _git(root, "remote", "get-url", "origin")
    if remote:
        return "project", normalize_remote(remote), root
    first = _git(root, "rev-list", "--max-parents=0", "HEAD").splitlines()
    if first:
        return "project", "root-" + sorted(first)[0][:12], root
    # A repo with no remote and no commits yet: fall back to its folder.
    return "project", "path-" + hashlib.sha256(root.encode()).hexdigest()[:12], root


def scope_value(level, repo_id):
    return "global" if level == "you" else "project:" + repo_id


def local_store(store):
    # Git never stages its private administration directory. Fail closed for
    # uninitialized stores rather than leaving local-only data in the worktree.
    root = _git(store, "rev-parse", "--show-toplevel")
    if not root or os.path.realpath(root) != os.path.realpath(store):
        raise MemoryError_("--local needs an initialized backup repository")
    private = _git(store, "rev-parse", "--absolute-git-dir")
    if not private or os.path.islink(os.path.join(private, "aisync-local")):
        raise MemoryError_("no safe local memory directory")
    return os.path.join(private, "aisync-local")


def stores(store):
    yield store
    if os.path.exists(os.path.join(store, ".git")):
        yield local_store(store)


def scope_dir(store, scope):
    if scope == "global":
        return os.path.join(store, "memory", "global")
    repo_id = scope.split(":", 1)[1]
    if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,199}", repo_id):
        raise MemoryError_("invalid project id")
    return os.path.join(store, "memory", "projects", repo_id)


def cascade(level, repo_id):
    """Scopes to read for a session, most specific first."""
    if level == "project":
        return [scope_value(level, repo_id), "global"]
    return ["global"]


# ---------------------------------------------------------------- file format

def render(meta, body):
    lines = ["---"]
    for key in FIELDS:
        value = meta.get(key)
        if key in LIST_FIELDS:
            items = sorted(set(value or []))
            if items:
                lines.append(key + ":")
                lines.extend("  - " + item for item in items)
            else:
                lines.append(key + ": []")
        else:
            lines.append(key + ": " + ("" if value is None else str(value)))
            lines[-1] = lines[-1].rstrip()
    lines.append("---")
    lines.append(body.strip())
    return "\n".join(lines) + "\n"


def parse(text):
    if not text.startswith("---\n"):
        raise MemoryError_("not a memory file (no frontmatter)")
    try:
        head, body = text[4:].split("\n---\n", 1)
    except ValueError:
        raise MemoryError_("not a memory file (frontmatter never closes)")
    meta, current = {}, None
    for line in head.splitlines():
        if line.startswith("  - ") and current in LIST_FIELDS:
            meta[current].append(line[4:].strip())
            continue
        key, _, value = line.partition(":")
        key, value = key.strip(), value.strip()
        current = key
        if key in LIST_FIELDS:
            meta[key] = [] if value in ("", "[]") else [value]
        else:
            meta[key] = value or None
    return meta, body.strip()


def load_scope(store, scope):
    folder = scope_dir(store, scope)
    entries = []
    if os.path.realpath(folder) != os.path.join(os.path.realpath(store), os.path.relpath(folder, store)):
        raise MemoryError_("refusing linked memory directory")
    if not os.path.isdir(folder):
        return entries
    for name in sorted(os.listdir(folder)):
        if not name.endswith(".md"):
            continue
        path = os.path.join(folder, name)
        if os.path.islink(path) or not os.path.isfile(path):
            continue
        with open(path, encoding="utf-8") as handle:
            text = handle.read()
        if "\n<<<<<<< " in "\n" + text or "\n>>>>>>> " in text:
            # Unresolved git conflict: leave it out until someone fixes it.
            continue
        meta, body = parse(text)
        entries.append((path, meta, body))
    return entries


def write(path, meta, body):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8",
                                     dir=os.path.dirname(path), delete=False) as handle:
        handle.write(render(meta, body))
    os.replace(handle.name, path)


def find(store, memory_id):
    for root in stores(store):
        base = os.path.join(root, "memory")
        if os.path.islink(base):
            raise MemoryError_("refusing linked memory directory")
        for folder, _dirs, files in os.walk(base):
            if memory_id + ".md" not in files:
                continue
            path = os.path.join(folder, memory_id + ".md")
            if os.path.islink(path) or not os.path.isfile(path):
                continue
            with open(path, encoding="utf-8") as handle:
                meta, body = parse(handle.read())
            return path, meta, body
    raise MemoryError_("no memory with id " + memory_id)


# ---------------------------------------------------------------- commands

def trust_for(tool):
    if tool in YOUR_TOOLS:
        return "you"
    if tool in CLOUD_TOOLS:
        return "cloud"
    return "local"


def find_duplicate(store, scopes, digest):
    """First live memory with this content hash, searching scopes in order."""
    for scope in scopes:
        for path, meta, body in load_scope(store, scope):
            if meta.get("content_hash") != digest:
                continue
            if meta.get("status") not in ("pending", "active") or _expired(meta, now_iso()[:10]):
                continue
            return path, meta, body
    return None


def cmd_add(args):
    text = args.text.strip()
    if not text:
        raise MemoryError_("a memory needs some text")
    if len(text) > MAX_BODY:
        raise MemoryError_(
            "a memory holds one statement of at most %d characters; this one has %d. "
            "Split it into smaller memories." % (MAX_BODY, len(text)))
    if args.kind not in KINDS:
        raise MemoryError_("kind must be one of: " + ", ".join(KINDS))

    if args.scope:
        scope = args.scope
        if scope != "global" and not scope.startswith("project:"):
            raise MemoryError_("scope must be global or project:<repo-id>")
        level, repo_id = ("you", None) if scope == "global" else ("project", scope.split(":", 1)[1])
    else:
        level, repo_id, _root = resolve_scope(args.dir)
        scope = scope_value(level, repo_id)

    if args.local:
        args.store = local_store(args.store)
    if any(len(value.splitlines()) > 1 or value != value.strip()
           for value in (args.tool, args.origin or "", args.valid_until or "", machine_id())):
        raise MemoryError_("expected single-line metadata")
    if args.valid_until:
        try:
            datetime.strptime(args.valid_until, "%Y-%m-%d")
        except ValueError as exc:
            raise MemoryError_("invalid expiration date") from exc
    digest = content_hash(text)
    stamp = now_iso()
    sighting = "%s@%s %s" % (args.tool, machine_id(), stamp)

    # Exact duplicate at this level or a more general one: fold, don't add.
    # A project copy of one of your memories folds into yours.
    found = find_duplicate(args.store, cascade(level, repo_id), digest)
    if found:
        path, meta, body = found
        if not (meta.get("source_tool") == args.tool and meta.get("source_machine") == machine_id()):
            meta["seen_in"] = list(meta.get("seen_in") or []) + [sighting]
        meta["last_confirmed"] = stamp
        meta["updated_at"] = stamp
        write(path, meta, body)
        print("folded %s %s" % (meta["id"], meta["scope"]))
        return 0

    trust = trust_for(args.tool)
    memory_id = new_id()
    meta = {
        "id": memory_id,
        "scope": scope,
        "kind": args.kind,
        "status": "active" if trust == "you" else "pending",
        "trust": trust,
        "sync": "local" if args.local else "synced",
        "source_tool": args.tool,
        "source_machine": machine_id(),
        "source_origin": args.origin,
        "captured_at": stamp,
        "seen_in": [],
        "created_at": stamp,
        "updated_at": stamp,
        "last_confirmed": stamp,
        "valid_until": args.valid_until,
        "approved_at": stamp if trust == "you" else None,
        "supersedes": [],
        "superseded_by": None,
        "content_hash": digest,
    }
    write(os.path.join(scope_dir(args.store, scope), memory_id + ".md"), meta, text)
    print("added %s %s %s" % (memory_id, scope, meta["status"]))
    return 0


def _expired(meta, today):
    until = meta.get("valid_until")
    return bool(until) and until[:10] < today


def cmd_list(args):
    level, repo_id, _root = resolve_scope(args.dir)
    scopes = cascade(level, repo_id)
    wanted = ("active", "pending") if args.pending else ("active",)
    today = now_iso()[:10]
    rows = []
    for rank, scope in enumerate(scopes):
        label = "you" if scope == "global" else "project"
        entries = [e for root in stores(args.store) for e in load_scope(root, scope)
                   if e[1].get("status") in wanted and not _expired(e[1], today)]
        entries.sort(key=lambda e: e[1].get("updated_at") or "", reverse=True)
        for _path, meta, body in entries:
            rows.append((rank, label, meta, body))
    for _rank, label, meta, body in rows:
        flag = "" if meta.get("status") == "active" else " [pending]"
        print("%s\t%s\t%s%s\t%s" % (label, meta["id"], meta.get("source_tool"), flag, body.replace("\n", " ")))
    return 0


def cmd_where(args):
    level, repo_id, root = resolve_scope(args.dir)
    print("level: " + level)
    if repo_id:
        print("repo_id: " + repo_id)
        print("repo_root: " + root)
    print("reads: " + " > ".join(cascade(level, repo_id)))
    return 0


def _set_status(args, status):
    path, meta, body = find(args.store, args.id)
    stamp = now_iso()
    meta["status"] = status
    meta["updated_at"] = stamp
    if status == "active":
        meta["trust"] = "you"
        meta["approved_at"] = stamp
    write(path, meta, body)
    print("%s %s" % (status, meta["id"]))
    return 0


def cmd_approve(args):
    path, meta, _body = find(args.store, args.id)
    if meta.get("status") == "quarantined":
        raise MemoryError_("quarantined memories can't be approved here; review them first")
    return _set_status(args, "active")


def cmd_retire(args):
    return _set_status(args, "retired")


def cmd_show(args):
    path, _meta, _body = find(args.store, args.id)
    with open(path, encoding="utf-8") as handle:
        sys.stdout.write(handle.read())
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(prog="memory")
    parser.add_argument("--store", required=True, help="the AISynced repo folder")
    sub = parser.add_subparsers(dest="command", required=True)

    add = sub.add_parser("add")
    add.add_argument("text")
    add.add_argument("--kind", default="fact")
    add.add_argument("--tool", default="manual")
    add.add_argument("--origin")
    add.add_argument("--dir", default=os.getcwd())
    add.add_argument("--scope")
    add.add_argument("--valid-until")
    add.add_argument("--local", action="store_true")
    add.set_defaults(func=cmd_add)

    lst = sub.add_parser("list")
    lst.add_argument("--dir", default=os.getcwd())
    lst.add_argument("--pending", action="store_true")
    lst.set_defaults(func=cmd_list)

    where = sub.add_parser("where")
    where.add_argument("--dir", default=os.getcwd())
    where.set_defaults(func=cmd_where)

    for name, func in (("approve", cmd_approve), ("retire", cmd_retire), ("show", cmd_show)):
        p = sub.add_parser(name)
        p.add_argument("id")
        p.set_defaults(func=func)

    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except MemoryError_ as err:
        print("Error: " + str(err), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
