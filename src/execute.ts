import { execFile } from 'node:child_process';
import { appendFile, lstat, mkdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { check } from './guard.ts';
import { dataDir } from './history.ts';
import { findRunning, isProjectRunning, systemProcesses } from './processes.ts';
import { gitProblem } from './projects.ts';
import { measure, projectAge } from './scan.ts';
import type { Item, Outcome, Receipt } from './types.ts';

const run = promisify(execFile);
/** Other programs write all the time; smaller changes than this are noise. */
const NOISE = 10_000_000;

export type Tools = {
  trash: (path: string) => Promise<void>;
  run: (argv: string[]) => Promise<void>;
  free: () => Promise<number>;
  snapshots: () => Promise<number>;
  running: () => Promise<string[]>;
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
  run: async ([command, ...args]) => { await run(command!, args, { cwd: home, env: { ...process.env, HOME: home }, maxBuffer: 64_000_000 }); },
  free: async () => { const space = await statfs(home); return space.bavail * space.bsize; },
  running: systemProcesses,
  snapshots: async () => (await run('/usr/bin/tmutil', ['listlocalsnapshots', '/System/Volumes/Data'])).stdout.split('\n').filter(line => line.startsWith('com.')).length,
});

const sizeNow = async (path: string): Promise<number> => measure(path).then(result => result.bytes, () => 0);
const isGone = async (path: string): Promise<boolean> => lstat(path).then(() => false, error => error.code === 'ENOENT');

export async function execute(items: Item[], options: ExecuteOptions): Promise<Receipt> {
  const { home, signal, settleMs = 1000, progress } = options;
  const tools = { ...systemTools(home), ...options.tools };
  // Listing programs takes a moment, so items removed within a few seconds share one list.
  const { running } = tools;
  let list: Promise<string[]> | undefined;
  let listedAt = 0;
  tools.running = () => {
    if (!list || Date.now() - listedAt > 3000) {
      list = running();
      listedAt = Date.now();
    }
    return list;
  };
  const data = dataDir(home);
  // On a full disk nothing can be written, and that is when cleaning matters most.
  let saved = true;
  const save = (work: Promise<unknown>) => work.then(() => {}, () => { saved = false; });
  await save(mkdir(data, { recursive: true, mode: 0o700 }));
  const before = await tools.free();
  const outcomes: Outcome[] = [];

  for (const item of items) {
    progress?.(`Removing ${outcomes.length + 1} of ${items.length}...`);
    const log = (entry: object) => save(appendFile(join(data, 'log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 }));
    if (!signal?.aborted) await log({ result: 'starting', path: item.path });
    const outcome: Outcome = signal?.aborted
      ? { path: item.path, ruleId: item.ruleId, bytes: 0, result: 'skipped', reason: 'you stopped the cleanup' }
      : await remove(item, home, tools);
    outcomes.push(outcome);
    await log(outcome);
  }

  const sum = (inTrash: boolean) => outcomes.filter(outcome => (outcome.result === 'trashed') === inTrash).reduce((total, outcome) => total + outcome.bytes, 0);
  const expected = sum(false);
  progress?.('Measuring free space...');
  const freed = expected ? await settledFree(tools.free, before + expected * 0.95, settleMs, signal) - before : 0;
  progress?.('');

  const notes: string[] = [];
  if (Math.abs(freed - expected) > Math.max(NOISE, expected * 0.05)) {
    const snapshots = await tools.snapshots().catch(() => 0);
    notes.push('Possible reasons for the gap: other apps wrote or removed files; copies shared their storage'
      + (snapshots ? `; ${snapshots} snapshots may still hold the deleted files` : ''));
  }
  const receipt: Receipt = { at: Date.now(), expected, freed, inTrash: sum(true), outcomes, notes };
  const file = join(data, 'receipt.json');
  await save(writeFile(`${file}.tmp`, JSON.stringify(receipt), { mode: 0o600 }).then(() => rename(`${file}.tmp`, file)));
  if (!saved) notes.push('The log or receipt could not be saved');
  return receipt;
}

async function remove(item: Item, home: string, tools: Tools): Promise<Outcome> {
  const { path, ruleId, action, within, identity } = item;
  const done = (result: Outcome['result'], bytes: number, reason?: string): Outcome => ({ path, ruleId, bytes, result, ...(reason && { reason }) });
  if (!item.selected) return done('skipped', 0, 'it was not selected');
  const allowed = () => check(path, { home, within, expect: identity, mounts: tools.mounts });
  let size: number;
  const first = await allowed();
  if (!first.ok) return done('skipped', 0, first.reason);
  try {
    const commands = item.processes.length || item.project ? await tools.running() : [];
    const busy = findRunning(item.processes, commands);
    if (busy) return done('skipped', 0, `${busy} is running`);
    if (item.project) {
      if (isProjectRunning(item.project, commands)) return done('skipped', 0, 'its project is running');
      if (await projectAge(item.project) > (item.projectNewest ?? 0)) return done('skipped', 0, 'its project changed after you reviewed it');
      const problem = await gitProblem(path);
      if (problem) return done('skipped', 0, problem);
    }
    const now = await measure(path);
    if (!now.complete) return done('skipped', 0, 'part of it could not be read');
    if (now.newest > item.newest) return done('skipped', 0, 'something inside changed after you reviewed it');
    // Measuring can take a while, so look once more at the very end.
    const last = await allowed();
    if (!last.ok) return done('skipped', 0, last.reason);
    size = now.bytes;
  } catch (error) {
    return done('skipped', 0, `it could not be checked (${(error as Error).message.split('\n')[0]})`);
  }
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
async function settledFree(free: () => Promise<number>, enough: number, ms: number, signal?: AbortSignal): Promise<number> {
  let last = await free();
  for (let tries = 1, same = 1; tries < 10 && !(same >= 3 && (last >= enough || signal?.aborted)); tries++) {
    await wait(ms);
    const now = await free();
    same = Math.abs(now - last) < NOISE ? same + 1 : 1;
    last = now;
  }
  return last;
}

export async function lastReceipt(home: string): Promise<Receipt | undefined> {
  try {
    const receipt = JSON.parse(await readFile(join(dataDir(home), 'receipt.json'), 'utf8')) as Receipt;
    const numbers = [receipt.at, receipt.expected, receipt.freed, receipt.inTrash].every(Number.isFinite);
    return numbers && Array.isArray(receipt.notes) && receipt.outcomes.every(outcome => typeof outcome.path === 'string') ? receipt : undefined;
  } catch {
    return undefined;
  }
}
