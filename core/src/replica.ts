import { createHash } from 'node:crypto';
import { z } from 'zod';

const identifier = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const scopeSchema = z.strictObject({ space: identifier, project: identifier });
const keySchema = z.strictObject({
  kind: z.enum(['memory', 'markdown', 'config', 'handoff']),
  id: identifier,
});
const checksum = z.string().regex(/^[0-9a-f]{64}$/);
const bodySchema = z.strictObject({
  scope: scopeSchema,
  key: keySchema,
  source: z.strictObject({ device: identifier, agent: identifier }),
  parents: z.array(checksum),
  value: z.string().max(262144).nullable(),
});
const revisionSchema = bodySchema.extend({ hash: checksum });
const archiveSchema = z.strictObject({
  version: z.literal(1),
  scope: scopeSchema,
  revisions: z.array(revisionSchema),
  digest: checksum,
});

export type Scope = z.infer<typeof scopeSchema>;
export type Key = z.infer<typeof keySchema>;
type Body = z.infer<typeof bodySchema>;
export type Revision = z.infer<typeof revisionSchema>;
export type Snapshot = z.infer<typeof archiveSchema>;
export type Change = Pick<Body, 'key' | 'source' | 'value'> & { expected: readonly string[] };

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function equalKey(a: Key, b: Key): boolean {
  return a.id === b.id && a.kind === b.kind;
}

function assertScope(expected: Scope, actual: Scope): void {
  if (expected.space !== actual.space || expected.project !== actual.project) {
    throw new Error('Wrong space or project');
  }
}

function validateRevision(record: Revision, history: Map<string, Revision>): void {
  const { hash, ...body } = record;
  if (hash !== digest(body)) throw new Error('Invalid revision digest');
  const normalized = [...new Set(body.parents)].sort();
  if (JSON.stringify(normalized) !== JSON.stringify(body.parents))
    throw new Error('Invalid parent order');
  for (const parent of body.parents) {
    const ancestor = history.get(parent);
    if (!ancestor || !equalKey(body.key, ancestor.key))
      throw new Error('Missing or unrelated parent');
  }
}

function validateArchive(scope: Scope, input: unknown): Snapshot {
  const archive = archiveSchema.parse(input);
  assertScope(scope, archive.scope);
  const { digest: claim, ...data } = archive;
  if (digest(data) !== claim) throw new Error('Invalid snapshot digest');
  const history = new Map(archive.revisions.map((r) => [r.hash, r]));
  if (history.size !== archive.revisions.length) throw new Error('Duplicate revision');
  for (const record of archive.revisions) {
    assertScope(scope, record.scope);
    validateRevision(record, history);
  }
  return archive;
}

// A replica is a single partition. Import accepts complete histories, in any order.
// Hashes detect corruption. Callers must authenticate and authorize peers separately.
export class Replica {
  readonly #scope: Scope;
  readonly #records = new Map<string, Revision>();

  constructor(scope: Scope) {
    this.#scope = scopeSchema.parse(scope);
  }

  snapshot(): Snapshot {
    const revisions = Array.from(this.#records.keys())
      .sort()
      .map((id) => this.#records.get(id));
    const data = { version: 1, scope: this.#scope, revisions };
    return archiveSchema.parse({ ...data, digest: digest(data) });
  }

  merge(input: unknown): void {
    const { revisions } = validateArchive(this.#scope, input);
    for (const record of revisions) this.#records.set(record.hash, record);
  }

  // An unresolved key has multiple heads. Never pick a winner by time or sort order.
  heads(key: Key): Revision[] {
    const matches = [...this.#records.values()].filter((r) => equalKey(key, r.key));
    const superseded = new Set(matches.flatMap((r) => r.parents));
    return structuredClone(
      matches
        .filter((r) => !superseded.has(r.hash))
        .sort((a, b) => Buffer.compare(Buffer.from(a.hash), Buffer.from(b.hash))),
    );
  }

  // Ordinary edits must observe a single predecessor, or explicitly create a new key.
  edit(change: Change): Revision {
    if (change.expected.length > 1) throw new Error('Explicit resolution required');
    return this.#append(change);
  }

  resolve(change: Change): Revision {
    if (change.expected.length < 2) throw new Error('Resolution requires competing versions');
    return this.#append(change);
  }

  #append(change: Change): Revision {
    const parents = this.heads(change.key).map((r) => r.hash);
    if (JSON.stringify([...change.expected].sort()) !== JSON.stringify(parents)) {
      throw new Error('Stale review: inspect the current versions');
    }
    const body = bodySchema.parse({
      scope: this.#scope,
      key: change.key,
      source: change.source,
      parents,
      value: change.value,
    });
    const record = { ...body, hash: digest(body) };
    this.#records.set(record.hash, record);
    return structuredClone(record);
  }
}
