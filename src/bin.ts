#!/usr/bin/env node
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { main } from './cli.ts';

const stop = new AbortController();
process.once('SIGINT', () => stop.abort());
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

process.exitCode = await main(process.argv.slice(2), {
  home: homedir(),
  out: line => console.log(line),
  ask: interactive ? ask : undefined,
  progress: process.stderr.isTTY ? text => process.stderr.write(`\r\x1b[K${text}`) : undefined,
  signal: stop.signal,
  color: process.stdout.isTTY && !process.env.NO_COLOR,
});
