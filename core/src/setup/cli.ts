import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
import { run } from './run.ts';

// Closing the prompt (Ctrl-D) counts as an empty answer, which means no.
function ask(question: string): Promise<string> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    prompt.once('close', () => {
      resolve('');
    });
    prompt.question(question, (answer) => {
      resolve(answer);
      prompt.close();
    });
  });
}

process.exitCode = await run(process.argv.slice(2), {
  env: process.env,
  home: homedir(),
  now: () => new Date(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  ask: process.stdin.isTTY ? ask : null,
});
