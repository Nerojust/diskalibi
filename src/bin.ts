#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { promisify } from 'node:util';
import { main } from './cli.ts';
import { pick } from './picker.ts';

const stop = new AbortController();
// Stays installed, so pressing again cannot kill a removal halfway.
process.on('SIGINT', () => {
  if (!stop.signal.aborted) process.stderr.write('\nStopping safely after the current step...\n');
  stop.abort();
});
const interactive = process.stdin.isTTY && process.stdout.isTTY;

async function ask(question: string): Promise<string> {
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

const color = process.stdout.isTTY && !process.env.NO_COLOR;

process.exitCode = await main(process.argv.slice(2), {
  home: homedir(),
  out: line => console.log(line),
  ask: interactive ? ask : undefined,
  progress: process.stderr.isTTY ? text => process.stderr.write(`\r\x1b[K${text}`) : undefined,
  openSettings: async () => {
    await promisify(execFile)('/usr/bin/open', ['x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_AllFiles']);
  },
  signal: stop.signal,
  color,
  pick: interactive ? (items, trash) => pick(items, { home: homedir(), color, trash, signal: stop.signal, stop: () => stop.abort() }) : undefined,
});
