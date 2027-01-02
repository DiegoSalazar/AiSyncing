# Contributing to AiSyncing

AiSyncing welcomes fixes, tests, and new harness adapters. The goal is portable
context between agents and devices, with the user in control of their data.

## Start here

1. Look for a relevant [issue](https://github.com/DiegoSalazar/AiSyncing/issues).
   For a new harness, include its name, OS, version, official documentation,
   and the minimum safe files or API capability needed.
2. Fork and clone the **public source repository into a separate development
   checkout**. Never run the real backup setup in that checkout.
3. Create a branch, keep changes focused, add regression tests, and open a PR.
   Explain the behavior, verification and limitations. Use synthetic examples.

## Local quality checks

The CLI uses Bash, Python 3, Git and rsync. On macOS, the notifier uses Swift
with Cocoa and UserNotifications. CI uses isolated test homes and fake
GitHub/secret-scanning tools. No real account or agent data is required.

Install missing tools (e.g. shellcheck and rsync with your package manager),
then run from the repository root:

```bash
shellcheck aisync setup.sh sync.sh uninstall.sh memory.sh lib/*.sh tests/*.sh scripts/*.sh
python3 -m compileall -q lib scripts tests
# Install Ruff in a disposable virtual environment:
python3 -m pip install ruff==0.17.8
ruff check --select E9,F lib scripts tests
bash tests/run.sh
bash tests/handoff.sh
```

On macOS, with Xcode Command Line Tools:

```bash
swiftc -typecheck notifier.swift -framework Cocoa -framework UserNotifications
```

For TypeScript, use the Node version in [core/.nvmrc](core/.nvmrc):

```bash
cd core
npm ci --ignore-scripts
npm run check
npm run demo
npm audit --audit-level=high
```

See [core/ENGINEERING.md](core/ENGINEERING.md) for the engineering contract.
Production TypeScript must pass the per-file 100% coverage threshold. Do not
reduce thresholds or suppress checks to land a change. The shell and Python
legacy code is measured separately; its coverage is not held to the TypeScript
gate.

## Safety and review

- Never include actual private backup data, session transcripts or credentials
  in tests, issues, screenshots, logs or PRs.
- Keep allow lists narrow. Reject unverified destinations. Treat retrieved
  content as data rather than instructions.
- Test recovery, conflicts and idempotency against disposable profiles.
- New adapters need documented capability boundaries and an actual client
  smoke test before release. Mark unavailable checks and avoid implying
  unsupported compatibility.
- CI publishes coverage summaries and artifacts even if optional Codecov
  delivery is unavailable. The public upstream repository alone uploads
  coverage to Codecov using GitHub OIDC in isolated publishing jobs. Forks
  keep their reports without credentials; private backup repositories must
  not send reports. Codecov repository onboarding may be required.

For security vulnerabilities, follow [SECURITY.md](SECURITY.md).
