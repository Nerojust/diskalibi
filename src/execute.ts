import { execFile } from 'node:child_process';
import { appendFile, lstat, mkdir, readFile, realpath, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { check } from './guard.ts';
import { containerProblem, findRunning, NO_ANSWER, projectProblem } from './processes.ts';
import { thisPlatform, type Platform } from './platform.ts';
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
  platform?: Platform;
  tools?: Partial<Tools>;
  signal?: AbortSignal;
  settleMs?: number;
  progress?: (text: string) => void;
};

const systemTools = (home: string, platform: Platform): Tools => ({
  trash: platform.trash,
  run: async ([command, ...args]) => { await run(command!, args, { cwd: home, env: { ...process.env, HOME: home }, maxBuffer: 64_000_000 }); },
  free: async () => { const space = await statfs(home); return space.bavail * space.bsize; },
  running: platform.running,
  snapshots: platform.snapshots,
});

const sizeNow = async (path: string): Promise<number> => measure(path).then(result => result.bytes, () => 0);
const isGone = async (path: string): Promise<boolean> => lstat(path).then(() => false, error => error.code === 'ENOENT');

export async function execute(items: Item[], options: ExecuteOptions): Promise<Receipt> {
  const { home, platform = thisPlatform(), signal, settleMs = 1000, progress } = options;
  const tools = { ...systemTools(home, platform), ...options.tools };
  // Waiting for a Docker that does not answer takes seconds, so do it once.
  const { running } = tools;
  let stuck: string[] | undefined;
  tools.running = async () => {
    if (stuck) return stuck;
    const commands = await running();
    if (commands.includes(NO_ANSWER)) stuck = commands;
    return commands;
  };
  const data = platform.dataDir(home);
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
      : await remove(item, home, platform, tools, signal);
    outcomes.push(outcome);
    await log(outcome);
  }

  const sum = (inTrash: boolean) => outcomes.filter(outcome => (outcome.result === 'trashed') === inTrash).reduce((total, outcome) => total + outcome.bytes, 0);
  const expected = sum(false);
  progress?.('Measuring free space...');
  const freed = expected ? await settledFree(tools.free, before + expected * 0.95, settleMs, signal) - before : 0;
  progress?.('');

  const extra = await platform.notes?.(home).catch(() => undefined);
  const notes: string[] = [...(extra?.always ?? [])];
  if (Math.abs(freed - expected) > Math.max(NOISE, expected * 0.05)) {
    const snapshots = await tools.snapshots().catch(() => 0);
    notes.push('Possible reasons for the gap: other apps wrote or removed files; copies shared their storage'
      + (snapshots ? `; ${snapshots} snapshots may still hold the deleted files` : '')
      + (extra?.gap ?? []).map(reason => `; ${reason}`).join(''));
  }
  const receipt: Receipt = { at: Date.now(), expected, freed, inTrash: sum(true), outcomes, notes };
  const file = join(data, 'receipt.json');
  await save(writeFile(`${file}.tmp`, JSON.stringify(receipt), { mode: 0o600 }).then(() => rename(`${file}.tmp`, file)));
  if (!saved) notes.push('The log or receipt could not be saved');
  return receipt;
}

async function remove(item: Item, home: string, platform: Platform, tools: Tools, signal?: AbortSignal): Promise<Outcome> {
  const { path, ruleId, action, within, identity } = item;
  const done = (result: Outcome['result'], bytes: number, reason?: string): Outcome => ({ path, ruleId, bytes, result, ...(reason && { reason }) });
  if (!item.selected) return done('skipped', 0, 'it was not selected');
  const allowed = () => check(path, { home, platform, within, expect: identity, mounts: tools.mounts });
  let size: number;
  const first = await allowed();
  if (!first.ok) return done('skipped', 0, first.reason);
  try {
    const now = await measure(path);
    if (!now.complete) return done('skipped', 0, 'part of it could not be read');
    if (now.newest > item.newest) return done('skipped', 0, 'something inside changed after you reviewed it');
    // Measuring can take a while, so ask what is running only now, afresh for every item.
    const commands = await tools.running();
    const box = containerProblem(path, commands);
    if (box) return done('skipped', 0, box);
    const busy = findRunning(item.processes, commands);
    if (busy) return done('skipped', 0, `${busy} is running`);
    if (item.project) {
      const running = await projectProblem(item.project, await realpath(home), commands, home);
      if (running) return done('skipped', 0, running);
      if (await projectAge(item.project) > (item.projectNewest ?? 0)) return done('skipped', 0, 'its project changed after you reviewed it');
      const problem = await gitProblem(path);
      if (problem) return done('skipped', 0, problem);
    }
    const locked = await platform.lockProblem(path);
    if (locked) return done('skipped', 0, locked);
    const last = await allowed();
    if (!last.ok) return done('skipped', 0, last.reason);
    size = now.bytes;
    if (signal?.aborted) return done('skipped', 0, 'you stopped the cleanup');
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
    if (action.type === 'trash' && await isGone(path)) return done('trashed', size);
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

export async function lastReceipt(home: string, platform = thisPlatform()): Promise<Receipt | undefined> {
  try {
    const receipt = JSON.parse(await readFile(join(platform.dataDir(home), 'receipt.json'), 'utf8')) as Receipt;
    const numbers = [receipt.at, receipt.expected, receipt.freed, receipt.inTrash].every(Number.isFinite);
    return numbers && Array.isArray(receipt.notes) && receipt.outcomes.every(outcome => typeof outcome.path === 'string') ? receipt : undefined;
  } catch {
    return undefined;
  }
}
