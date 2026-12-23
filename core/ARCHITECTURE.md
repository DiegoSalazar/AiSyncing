# AiSyncing architecture proposal

## The first user journey

Save a checkpoint in Claude Code on laptop A. Turn A off. From a new chat on the phone, recover the goal, last verified result, decisions, code revision and next action for that project. Later continue in Codex on laptop B. If both laptops disappear, a clean machine can recover the last independently backed-up state with the recovery kit.

Measure how often a person can complete the next step without repeating prior decisions. Record missing facts separately from missing files, credentials and permissions. Measure time to a useful first action. Run ten scripted switches across two real agents before expanding supported clients.

## Components and trust boundaries

| Component          | Responsibility                                                                                                                                                       | First acceptance test                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Device adapter     | Discover enabled sources, map a stable project to local roots, classify eligible paths, observe content and mode, watch for changes and journal writes.              | A missing mount or disabled tool causes zero deletions.                                                               |
| Context store      | Keep separate histories, keys, indexes and grants for each space. Resolve project overrides before space defaults.                                                   | Two identical repo names in different spaces cannot see each other, including through search, notifications and logs. |
| Sync engine        | Exchange versioned operations, keep a durable outbox, reconcile changes and publish with a compare-and-swap against the fetched revision.                            | Simultaneous edits on three offline devices converge after replay.                                                    |
| Handoff service    | Capture a portable checkpoint with provenance, freshness, branch, commit, pending diff reference, open questions and next action.                                    | Resume in a different client with the source laptop off. No implicit execution.                                       |
| Memory adapters    | Map Markdown notes and supported Memorix exports to records with stable external IDs. Keep source metadata, version and a reference to the original.                 | Export, import twice, re-export and compare. No duplicate memories or smuggled approvals.                             |
| Setup adapter      | Translate supported fields of an explicitly selected capability. Keep unknown destination fields, resolve secret references locally, review and check prerequisites. | Adding one stdio server leaves all other servers, environment names and timeouts intact.                              |
| Relay              | Self-host or use a managed endpoint for opaque encrypted objects, heads, change feeds, device membership and quotas.                                                 | Rebuild a replica on a second host. The relay cannot read the test note.                                              |
| MCP gateway        | Authorize narrowly scoped search, read, propose and checkpoint operations. Keep authorization separate from prompts.                                                 | A token bound to one space cannot list another space or approve a proposed instruction.                               |
| Recovery           | Store versioned encrypted snapshots on independent storage with retention, signed manifests and recovery-key wrapping.                                               | Recover on a blank machine with no original device, then detect an incomplete backup.                                 |
| Mobile and web     | Enroll and revoke devices, unlock a selected space, inspect freshness, request handoff, review conflicts and see active workers.                                     | A lost phone loses future access. The UI shows the exact data released to a remote model.                             |
| Worker coordinator | Maintain job ownership, status, cancellation, expiry, budgets and side-effect receipts.                                                                              | When one lease expires the old worker cannot commit another result.                                                   |

Only the in-memory reconciliation and previews in the package README exist in this prototype. The other rows are product requirements.

## How records merge

Each partition contains items keyed by kind and stable ID. An immutable revision carries a value or a tombstone, source device and agent, and sorted parent IDs. Snapshot exchange takes the union of validated revisions. A head has no known child for that item. Replaying a stale snapshot cannot revive an ancestor. Replaying a previously unseen concurrent branch opens a conflict. Resolving it appends a child of every reviewed head. If the review is stale, the caller must reload.

This is a multi-value register backed by a revision graph. Replicas can accept offline edits because they do not need a leader to order them. A total order would tell us which write arrived last without telling us which memory is still true. A text CRDT can help with live editing of a document the app owns. It cannot decide whether a production deploy is now permitted.

| Data                                 | Default behavior                                                                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Independent records                  | Retain both. Deduplicate delivery by revision hash. Keep multiple sources even if the text agrees.                                                                                                         |
| Conflicting facts                    | Retain all heads. Keep the last reviewed fact visible with a conflict flag if policy permits. Do not increase trust based on repetition. Use search to suggest, never authorize, a semantic merge.         |
| Native Markdown                      | First compare the live file and fetched copy with the last agreed bytes and mode. In v1 pause divergent simultaneous edits. Later preview a three-way text diff for disjoint changes.                      |
| Settings, hooks, skills, MCP servers | Preserve source format and platform-specific fields. Review a typed diff before activation. Keep secret values in the device keychain. No remote command execution on import.                              |
| Deletion                             | Separate unavailable, absent and explicitly deleted. Require review for removal, retain recovery copies and keep tombstones until every enrolled replica acknowledges them or must re-enroll.              |
| Handoffs                             | Use an append-only checkpoint plus per-consumer receipts. Preview does not consume it. Expiry hides it from normal results. Explicitly attach code or a patch if it is needed away from the source device. |

Complete snapshots and linear scans are acceptable for a small prototype. Before scaling, add a SQLite index for heads and pending writes, bounded batches, immutable blob storage, signed operations, schema migrations and an incremental protocol. Simulate reordering, network loss after acceptance, interrupted file replacement, storage exhaustion and recovery after compaction.

## Access from anywhere

A device can read a local encrypted vault after unlock and expose a narrowly scoped local MCP service. For a remote chat client, an encrypted relay alone cannot return plaintext. Offer two explicit modes.

1. **User-controlled gateway.** Decrypt on an enrolled, reachable host. Authorize a client per space with short-lived access, consent and revocation. Keep an always-on gateway if both laptops may be offline.
2. **Published handoffs.** A device releases only selected, time-limited checkpoint fields to the hosted gateway. Make the readable projection explicit in the UI, encrypt it at rest, and exclude secrets, raw configs and unrelated memory. This mode trusts that gateway with the selected plaintext. Never market it as an unreadable vault.

A client without compatible tool support can import a reviewed Markdown export. A running session can use vendor remote controls when available. A checkpoint restores context into a fresh session. It cannot recreate an inaccessible provider transcript, running process or uncommitted code that was never captured.

Start with read-only `handoff.list`, `handoff.preview` and `memory.search`. Follow with `memory.propose` and `handoff.create`. Bind identity, space and allowed projects to the grant. Treat all returned text as data. Only a trusted UI can change access, enable a hook or approve a proposal. Keep approval tied to the reviewed content hash. Never send a bearer token through to an upstream service.

## Recovery is independent of sync

Pair a new device through a trusted device or a separately stored recovery kit. Use established authenticated encryption and key management libraries. Use separate space keys, wrap them for approved devices and the recovery key, rotate on revocation and document what previously decrypted copies cannot be revoked. Store an independently anchored latest manifest to detect rollback. A password reset alone cannot recover a vault whose only keys are lost.

A restore first downloads and verifies into staging. Show snapshot age, missing blobs, project mappings, binaries, unavailable tools and credentials needing reauthorization. Restore inert data before executable capabilities, retain pre-restore copies, run a test query and only then enable scheduled sync. Test recovery after an accidental delete propagates to every online device. A local-only memory intentionally stays outside recovery.

## Delivery and business model

1. Deliver the typed planner and compatibility fixtures. Record a short demo of an offline conflict, a stale resolution and a fresh-device restore.
2. Add the local journal, manual two-way sync and review UI behind an opt-in pilot. Keep the daily backup mode isolated from the pilot remote. Target p95 under 90 seconds between two awake laptops and no writes on the second idle run.
3. Add encrypted off-device snapshots, recovery drills, a single Memorix adapter and a gateway for one phone flow. Validate reconnecting without either laptop. Test a lost-device revocation and rotate keys.
4. Use the same sync protocol and export format for self-hosted and managed deployments. Include local use, review, export, recovery and self-hosting in open source. Offer a capped hosted tier. Charge for retained storage, managed availability, history and operated gateways. Measure storage, transfer and support costs before setting prices.
5. Add a worker dashboard after handoff and recovery work reliably. Use server-issued leases, fencing tokens and idempotency keys for exclusive actions. Require online authority for side effects that must not be duplicated. Replicating memory alone cannot guarantee exactly-once execution.

## References

- [Claude Code Remote Control](https://code.claude.com/docs/en/remote-control)
- [Claude custom connectors](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp)
- [Memorix](https://github.com/AVIDS2/memorix)
- [Automerge conflicts](https://automerge.org/docs/reference/documents/conflicts/)
- [GitHub required checks](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets)
