import { z } from 'zod';

const nameSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/);
const launchSchema = z.strictObject({
  command: z.string().trim().min(1),
  args: z.array(z.string()).default([]),
  type: z.literal('stdio').optional(),
});

type Servers = Readonly<Record<string, unknown>>;
export interface SetupPreview {
  server: string;
  action: 'review-add' | 'review-update' | 'unchanged';
  candidate: Servers;
}

// Callers supply the parsed mcpServers and mcp_servers tables. No file or process access.
// A preview is local and sensitive. Secret scanning and user consent precede any apply.
export function previewServer(name: string, source: Servers, destination: Servers): SetupPreview {
  const server = nameSchema.parse(name);
  if (!Object.hasOwn(source, server)) throw new Error('Unknown source server');
  const incoming = launchSchema.parse(source[server]);
  const exists = Object.hasOwn(destination, server);
  const existing = exists ? z.record(z.string(), z.unknown()).parse(destination[server]) : {};
  if (Object.hasOwn(existing, 'url')) throw new Error('Cannot replace a remote transport');
  const { command, args } = incoming;
  const updated = { ...existing, command, args };
  const unchanged =
    existing.command === command && JSON.stringify(existing.args) === JSON.stringify(args);
  const candidate = structuredClone({ ...destination, [server]: updated });
  if (!exists) return { server, action: 'review-add', candidate };
  return { server, action: unchanged ? 'unchanged' : 'review-update', candidate };
}
