import { z } from 'zod';

const field = z.string().trim().min(1).max(200);
const noteSchema = z.strictObject({
  id: field,
  title: field.optional(),
  source_tool: field,
  machine: field,
  repo: field,
  branch: field.optional(),
  created: z.iso.datetime(),
  expires: z.iso.datetime(),
  status: z.enum(['open', 'picked_up']),
  picked_up_by: field.optional(),
  picked_up_at: z.iso.datetime().optional(),
});

export interface Handoff {
  note: z.infer<typeof noteSchema>;
  body: string;
  trust: 'untrusted';
}

// PR #5 uses a flat "key: value" format. Do not interpret YAML directives or tags.
function parseFields(lines: string[]): Handoff['note'] {
  const entries = new Map<string, string>();
  for (const line of lines) {
    const separator = line.indexOf(': ');
    const name = line.slice(0, separator);
    if (separator <= 0 || entries.has(name)) throw new Error('Malformed handoff metadata');
    entries.set(name, line.slice(separator + 2));
  }
  return noteSchema.parse(Object.fromEntries(entries));
}

export function previewHandoff(raw: string, repository: string, now: Date): Handoff | null {
  const lines = raw.replaceAll('\r\n', '\n').split('\n');
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end < 1) throw new Error('Missing handoff metadata');
  const note = parseFields(lines.slice(1, end));
  if (note.repo !== repository || note.status !== 'open') return null;
  if (!(Date.parse(note.created) <= now.getTime() && now.getTime() < Date.parse(note.expires)))
    return null;
  const body = z
    .string()
    .trim()
    .min(1)
    .max(262144)
    .parse(lines.slice(end + 1).join('\n'));
  return { note, body, trust: 'untrusted' };
}
