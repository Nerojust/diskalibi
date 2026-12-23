import { execFile } from 'node:child_process';
import { appendFile, lstat, mkdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { check } from './guard.ts';
import { dataDir } from './history.ts';
import { measure } from './scan.ts';
import type { Item, Outcome, Receipt } from './types.ts';

const run = promisify(execFile);
/** Other programs write all the time; smaller changes than this are noise. */
const NOISE = 10_000_000;

export type Tools = {
  trash: (path: string) => Promise<void>;
  run: (argv: string[]) => Promise<void>;
  free: () => Promise<number>;
  snapshots: () => Promise<number>;
  mounts?: () => Promise<string[]>;
};

export type ExecuteOptions = {
  home: string;
  tools?: Partial<Tools>;
  signal?: AbortSignal;
  settleMs?: number;
  progress?: (text: string) => void;
};

const systemTools = (home: string): Tools => ({
  trash: async path => { await run('/usr/bin/trash', [path]); },
  run: async ([command, ...args]) => { await run(command!, args, { cwd: home, maxBuffer: 64_000_000 }); },
  free: async () => { const space = await statfs(home); return space.bavail * space.bsize; },
  snapshots: async () => (await run('/usr/bin/tmutil', ['listlocalsnapshots', '/System/Volumes/Data'])).stdout.split('\n').filter(line => line.startsWith('com.')).length,
});

const sizeNow = async (path: string): Promise<number> => measure(path).then(result => result.bytes, () => 0);
const isGone = async (path: string): Promise<boolean> => lstat(path).then(() => false, error => error.code === 'ENOENT');

export async function execute(items: Item[], options: ExecuteOptions): Promise<Receipt> {
  const { home, signal, settleMs = 1000, progress } = options;
  const tools = { ...systemTools(home), ...options.tools };
  const data = dataDir(home);
  await mkdir(data, { recursive: true, mode: 0o700 });
  const before = await tools.free();
  const outcomes: Outcome[] = [];

  for (const item of items) {
    progress?.(`Removing ${outcomes.length + 1} of ${items.length}...`);
    const outcome: Outcome = signal?.aborted
      ? { path: item.path, ruleId: item.ruleId, bytes: 0, result: 'skipped', reason: 'you stopped the cleanup' }
      : await remove(item, home, tools);
    outcomes.push(outcome);
    await appendFile(join(data, 'log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...outcome })}\n`, { mode: 0o600 });
  }

  const sum = (inTrash: boolean) => outcomes.filter(outcome => (outcome.result === 'trashed') === inTrash).reduce((total, outcome) => total + outcome.bytes, 0);
  const expected = sum(false);
  progress?.('Measuring free space...');
  const freed = expected ? await settledFree(tools.free, before + expected * 0.95, settleMs) - before : 0;
  progress?.('');

  const notes: string[] = [];
  if (Math.abs(freed - expected) > Math.max(NOISE, expected * 0.05)) {
    const snapshots = await tools.snapshots().catch(() => 0);
    notes.push('Possible reasons for the gap: other apps wrote or removed files; copies shared their storage'
      + (snapshots ? `; ${snapshots} snapshots may still hold the deleted files` : ''));
  }
  const receipt: Receipt = { at: Date.now(), expected, freed, inTrash: sum(true), outcomes, notes };
  const file = join(data, 'receipt.json');
  await writeFile(`${file}.tmp`, JSON.stringify(receipt), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
  return receipt;
}

async function remove(item: Item, home: string, tools: Tools): Promise<Outcome> {
  const { path, ruleId, action, within, identity } = item;
  const done = (result: Outcome['result'], bytes: number, reason?: string): Outcome => ({ path, ruleId, bytes, result, ...(reason && { reason }) });
  const verdict = await check(path, { home, within, expect: identity, action: action.type, mounts: tools.mounts });
  if (!verdict.ok) return done('skipped', 0, verdict.reason);
  const size = action.type === 'command' ? await sizeNow(path) : item.bytes;
  try {
    if (action.type === 'trash') {
      await tools.trash(path);
      return await isGone(path) ? done('trashed', size) : done('failed', 0, 'it could not be moved to the Trash');
    }
    if (action.type === 'command') await tools.run(action.argv);
    else await rm(path, { recursive: true });
    return done('removed', Math.max(0, size - await sizeNow(path)));
  } catch (error) {
    // A failed removal may still have removed part of it, so count what is gone.
    const bytes = action.type === 'trash' ? 0 : Math.max(0, size - await sizeNow(path));
    return done('failed', bytes, (error as Error).message.split('\n')[0]);
  }
}

/** macOS frees space a little late: wait for three matching readings at the expected level. */
async function settledFree(free: () => Promise<number>, enough: number, ms: number): Promise<number> {
  let last = await free();
  for (let tries = 1, same = 1; tries < 10 && !(same >= 3 && last >= enough); tries++) {
    await wait(ms);
    const now = await free();
    same = Math.abs(now - last) < NOISE ? same + 1 : 1;
    last = now;
  }
  return last;
}

export async function lastReceipt(home: string): Promise<Receipt | undefined> {
  try {
    return JSON.parse(await readFile(join(dataDir(home), 'receipt.json'), 'utf8')) as Receipt;
  } catch {
    return undefined;
  }
}
