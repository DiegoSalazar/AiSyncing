# Shared engineering standard

Apply this contract to every new AiSyncing component, including paid ones.

- Use a statically typed language with strict checking. Use TypeScript for shared services, adapters and command-line logic. Use native code only where platform APIs justify it. Keep policy in the tested core.
- On every pull request and merge queue entry, run a reproducible lockfile install, formatting, strict type checking, type-aware linting, unit coverage, build, a synthetic scenario and dependency audit. Use the same commands locally. No warning budget or path filters on required jobs.
- Enforce 100% of lines, functions, branches and statements **per production source file** including unimported modules. No coverage ignore comments or silent omissions. Tests, fixture data, demos and configuration stay outside the production source tree. Never put behavior in a demo to avoid coverage.
- Use ESLint strict type-checked and stylistic presets. Cap cyclomatic complexity at 8, nesting at 3, parameters at 4, executable lines per function at 48 and per file at 250. Disallow inline lint suppression. Treat external data as unknown and validate it.
- Test invariants as well as examples. Verify order independence, duplicate delivery, edit/delete races, stale reviews, corruption, namespace separation and recovery. Use isolated fake homes and disposable remotes for integration tests. Never test with private memory.
- Require the GitHub Actions `quality` check on main. Keep the backup CLI suites separate and required as it migrates. Do not label the historical shell, Swift or Python code as meeting the TypeScript coverage contract. Port by behavior with compatibility fixtures, starting with handoffs and the file planner.
- Use read-only CI permissions by default, SHA-pinned actions for new workflows and reviewed dependency updates. Build releases from a passing protected commit. Sign release artifacts and generate a software bill of materials before enabling distribution. No automatic npm publication.

## Local review

Run `npm run check`, `npm run demo` and `npm audit --audit-level=high`. Inspect `coverage/index.html` or the per-file counts in `coverage/coverage-summary.json`. A green test suite cannot show whether a recovery key is available, whether users understand a conflict or whether an unsupported client can use MCP. Verify those claims in pilots.
