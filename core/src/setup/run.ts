import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { removeBlock, upsertBlock } from './block.ts';
import { readText, replaceText, type TextChange } from './files.ts';
import { removeTargets, setupTargets, type Environment, type Target } from './targets.ts';
import { appText, blockText, notionLink } from './text.ts';

export interface Io {
  env: Environment;
  home: string;
  now: () => Date;
  out: (text: string) => void;
  err: (text: string) => void;
  // null when nobody is there to answer.
  ask: ((question: string) => Promise<string>) | null;
}

interface Options {
  database: string | undefined;
  skill: string | undefined;
  yes: boolean;
  dryRun: boolean;
}

const usage = `Usage:
  aisync handoff setup --database LINK --skill LINK [--dry-run] [--yes]
  aisync handoff remove [--dry-run] [--yes]
  aisync handoff app-text --database LINK

setup adds a short block to the global CLAUDE.md and AGENTS.md so Claude Code and
Codex can save and resume hand-offs in Notion. remove takes it out again.
app-text prints the matching text for ChatGPT and Claude account settings.
`;

function parse(args: string[]): { command: string; options: Options } {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      database: { type: 'string' },
      skill: { type: 'string' },
      yes: { type: 'boolean', short: 'y', default: false },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [command = 'help', ...extra] = positionals;
  if (extra.length > 0) throw new Error(`Unexpected argument: ${extra.join(' ')}`);
  const { database, skill, yes } = values;
  const options = { database, skill, yes, dryRun: values['dry-run'] };
  return { command: values.help ? 'help' : command, options };
}

function link(name: string, value: string | undefined): string {
  if (value === undefined) throw new Error(`--${name} is needed. See: aisync handoff setup --help`);
  try {
    return notionLink(value);
  } catch (error) {
    throw new Error(`--${name}: ${message(error)}`, { cause: error });
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function inFile<T>(path: string, action: () => T): T {
  try {
    return action();
  } catch (error) {
    throw new Error(`${path}: ${message(error)}`, { cause: error });
  }
}

function plan(targets: Target[], edit: (text: string) => string): TextChange[] {
  return targets.flatMap(({ label, path }) =>
    inFile(path, () => {
      const before = readText(path);
      const after = edit(before ?? '');
      return after === (before ?? '') ? [] : [{ label, path, before, after }];
    }),
  );
}

async function approved(io: Io, options: Options): Promise<boolean> {
  if (options.dryRun) {
    io.out('Dry run. Nothing was changed.\n');
    return false;
  }
  if (options.yes) return true;
  if (io.ask === null) throw new Error('Nothing was changed. Add --yes to run without a prompt.');
  const answer = await io.ask('Continue? [y/N] ');
  if (/^y(es)?$/i.test(answer.trim())) return true;
  io.out('Nothing was changed.\n');
  return false;
}

function apply(changes: TextChange[], io: Io): void {
  const stamp = io.now().toISOString().replaceAll(/[:.]/g, '-');
  const backupDir = join(io.home, '.config', 'aisync', 'backups', stamp);
  for (const change of changes) {
    const backup = inFile(change.path, () => replaceText(change, backupDir));
    io.out(`Changed ${change.path}${backup === null ? '' : `\n  backup: ${backup}`}\n`);
  }
}

async function setup(options: Options, io: Io): Promise<number> {
  const links = {
    database: link('database', options.database),
    skill: link('skill', options.skill),
  };
  const targets = setupTargets(io.env, io.home);
  if (targets.length === 0) throw new Error('Neither Claude Code nor Codex was found.');
  const block = blockText(links);
  const changes = plan(targets, (text) => upsertBlock(text, block));
  if (changes.length === 0) {
    io.out('Everything is up to date.\n');
    return 0;
  }
  const files = changes.map(({ path }) => `  ${path}\n`).join('');
  io.out(`This block will be added or updated in:\n${files}\n${block}\n\n`);
  if (!(await approved(io, options))) return 0;
  apply(changes, io);
  io.out(`
Left for you:
  1. Connect Notion in each tool above, using the workspace that holds these pages.
  2. For ChatGPT and Claude, run this and add the text to your account's instructions:
     aisync handoff app-text --database ${links.database}
`);
  return 0;
}

async function remove(options: Options, io: Io): Promise<number> {
  const changes = plan(removeTargets(io.env, io.home), removeBlock);
  if (changes.length === 0) {
    io.out('No hand-off block found. Nothing to remove.\n');
    return 0;
  }
  io.out(`The hand-off block will be removed from:\n`);
  for (const { path } of changes) io.out(`  ${path}\n`);
  if (!(await approved(io, options))) return 0;
  apply(changes, io);
  io.out('Your Notion pages are untouched. Clear the text from ChatGPT and Claude by hand.\n');
  return 0;
}

async function dispatch(args: string[], io: Io): Promise<number> {
  const { command, options } = parse(args);
  switch (command) {
    case 'setup':
      return setup(options, io);
    case 'remove':
      return remove(options, io);
    case 'app-text':
      io.out(`${appText(link('database', options.database))}\n`);
      return 0;
    case 'help':
      io.out(usage);
      return 0;
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

export async function run(args: string[], io: Io): Promise<number> {
  try {
    return await dispatch(args, io);
  } catch (error) {
    io.err(`Error: ${message(error)}\n`);
    return 1;
  }
}
