#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { main, nodeProblem } from './cli.ts';
import { pick } from './picker.ts';
import { clear, drawsBlocks, plainText } from './ui.ts';

const old = nodeProblem(process.versions.node);
if (old) {
  console.error(old);
  process.exit(2);
}

// If the window closes during a cleanup, there is nobody to tell, but the receipt must still be saved.
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {});
const stop = new AbortController();
// Stays installed, so pressing again cannot kill a removal halfway.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.on(signal, () => {
    if (!stop.signal.aborted && signal !== 'SIGHUP') process.stderr.write('\nStopping safely after the current step...\n');
    stop.abort();
  });
}
const interactive = process.stdin.isTTY && process.stdout.isTTY;

/** Throws away keys pressed before the question appeared, so they cannot answer it. */
async function discardTyped(): Promise<void> {
  const { stdin } = process;
  const drop = (data: Buffer) => { if (data.includes(3)) stop.abort(); };
  stdin.setRawMode(true);
  stdin.on('data', drop);
  await new Promise(done => setTimeout(done, 150));
  stdin.off('data', drop);
  stdin.setRawMode(false);
  stdin.pause();
}

async function ask(question: string): Promise<string> {
  await discardTyped();
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  prompt.once('SIGINT', () => stop.abort());
  try {
    return await prompt.question(question, { signal: stop.signal });
  } catch {
    return ''; // Ctrl-C at the prompt means no.
  } finally {
    prompt.close();
  }
}

const plain = !drawsBlocks(process.platform, process.env);
const color = process.stdout.isTTY && !process.env.NO_COLOR;

process.exitCode = await main(process.argv.slice(2), {
  home: homedir(),
  out: line => console.log(plain ? plainText(line) : line),
  err: line => console.error(plain ? plainText(line) : line),
  ask: interactive ? ask : undefined,
  progress: process.stderr.isTTY ? text => process.stderr.write(`\r\x1b[K${text}`) : undefined,
  openSettings: async () => {
    await promisify(execFile)('/usr/bin/open', ['x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles']);
  },
  signal: stop.signal,
  color,
  pick: interactive ? (items, trash, noTrash) => pick(items, { home: homedir(), color, plain, trash, noTrash, signal: stop.signal, stop: () => stop.abort() }) : undefined,
}).catch((error: Error) => {
  console.error(`diskalibi stopped: ${clear(error.message.split('\n')[0]!)}`);
  return 1;
});
