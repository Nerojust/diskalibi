import { execFile } from 'node:child_process';
import { appendFile, lstat, mkdir, readFile, realpath, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { check } from './guard.ts';
import { containerProblem, findRunning, NO_ANSWER, projectProblem } from './processes.ts';
import { thisPlatform, type Platform } from './platform.ts';
import { buildFolderKind, gitProblem } from './projects.ts';
import { commandFor, placeFor } from './rules.ts';
import { lastChange, measure, projectAge } from './scan.ts';
import type { Item, Outcome, Receipt } from './types.ts';

const run = promisify(execFile);
/** Other programs write all the time; smaller changes than this are noise. */
const NOISE = 10_000_000;
/** The list of removed paths starts again at this size. */
const LOG_LIMIT = 1_000_000;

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

/** What is left of an item. If that cannot be read, assume all of it, so nothing is claimed. */
const sizeNow = async (path: string, before: number): Promise<number> => measure(path).then(result => result.bytes, error => (error.code === 'ENOENT' ? 0 : before));
const firstLine = (error: unknown): string => (error as Error).message.split('\n')[0]!;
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
  const log = join(data, 'log.jsonl');
  if (await stat(log).then(info => info.size > LOG_LIMIT, () => false)) await rm(log, { force: true });
  const before = await tools.free();
  const outcomes: Outcome[] = [];

  for (const item of items) {
    progress?.(`Removing ${outcomes.length + 1} of ${items.length}...`);
    const note = (entry: object) => save(appendFile(log, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 }));
    if (!signal?.aborted) await note({ result: 'starting', path: item.path });
    const outcome: Outcome = signal?.aborted
      ? { path: item.path, ruleId: item.ruleId, bytes: 0, result: 'skipped', reason: 'you stopped the cleanup' }
      : await remove(item, home, platform, tools, signal);
    outcomes.push(outcome);
    await note(outcome);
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
  const draft = `${file}.${randomUUID()}.tmp`;
  await save(writeFile(draft, JSON.stringify(receipt), { mode: 0o600 }).then(() => rename(draft, file)));
  if (!saved) notes.push('The log or receipt could not be saved');
  return receipt;
}

/** Why an item cannot have come from `plan` as it is, if so. */
async function itemProblem(item: Item, home: string, platform: Platform): Promise<string | undefined> {
  const { path, ruleId, action, within, identity, newest, project } = item;
  const known = ['delete', 'trash', 'command'].includes(action?.type) && typeof path === 'string' && typeof within === 'string'
    && Number.isFinite(identity?.dev) && Number.isFinite(identity?.ino) && typeof newest === 'number' && !Number.isNaN(newest) && Array.isArray(item.processes);
  if (!known) return 'its details are incomplete';
  if (project !== dirname(path) && (project || await buildFolderKind(path))) return 'its project is missing or wrong';
  if (project && (typeof item.projectNewest !== 'number' || Number.isNaN(item.projectNewest))) return 'the date of its project is missing or wrong';
  if (action.type !== 'command') return undefined;
  const real = await realpath(home);
  const caches = platform.caches(real);
  const rule = platform.rules.find(one => one.id === ruleId);
  const same = rule && placeFor(rule.path, real, caches) === path && JSON.stringify(commandFor(rule, real, caches)) === JSON.stringify(action.argv);
  return same ? undefined : 'its command is not one diskalibi runs';
}

/**
 * Deletes an item for good. It is first moved aside under a name nothing else knows, so that
 * a swapped folder or a file saved a moment ago is noticed, and put back, before anything is lost.
 * ponytail: Node cannot delete through an open folder, so a folder inside swapped for a link
 * during the deletion itself is still followed.
 */
async function destroy(item: Item, size: number, signal?: AbortSignal): Promise<{ bytes: number; problem?: string; failed?: string }> {
  const { path, identity, newest } = item;
  const aside = join(dirname(path), `.diskalibi-${randomBytes(6).toString('hex')}`);
  /** Something new may have taken its place, and must not be overwritten. */
  const putBack = async () => await isGone(path) && await rename(aside, path).then(() => true, () => false);
  const keep = async (problem: string) => (await putBack() ? { bytes: 0, problem } : { bytes: 0, failed: `${problem}, and it could not be put back: it is now ${aside}` });
  const before = await lstat(path);
  await rename(path, aside);
  try {
    const info = await lstat(aside);
    if (info.dev !== identity.dev || info.ino !== identity.ino) return await keep('it was replaced during the last checks');
    if (info.isDirectory()) {
      const now = await measure(aside, { moved: true });
      if (!now.complete) return await keep('part of it could not be read');
      if (now.newest > newest) return await keep('something inside changed during the last checks');
    } else if (lastChange(before) > newest || info.mtimeMs !== before.mtimeMs || info.size !== before.size) {
      return await keep('it changed during the last checks');
    }
  } catch (error) {
    return keep(`it could not be checked again (${firstLine(error)})`);
  }
  if (signal?.aborted) return keep('you stopped the cleanup');
  try {
    await rm(aside, { recursive: true });
    return { bytes: size };
  } catch (error) {
    const bytes = Math.max(0, size - await sizeNow(aside, size));
    return { bytes, failed: await isGone(aside) || await putBack() ? firstLine(error) : `${firstLine(error)}; what is left is now ${aside}` };
  }
}

async function remove(item: Item, home: string, platform: Platform, tools: Tools, signal?: AbortSignal): Promise<Outcome> {
  const { path, ruleId, action, within, identity } = item;
  const done = (result: Outcome['result'], bytes: number, reason?: string): Outcome => ({ path, ruleId, bytes, result, ...(reason && { reason }) });
  if (!item.selected) return done('skipped', 0, 'it was not selected');
  const broken = await itemProblem(item, home, platform).catch(() => 'its details could not be checked');
  if (broken) return done('skipped', 0, broken);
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
    const again = await measure(path);
    if (!again.complete || again.newest > item.newest) return done('skipped', 0, 'something inside changed during the last checks');
    size = again.bytes;
    if (signal?.aborted) return done('skipped', 0, 'you stopped the cleanup');
  } catch (error) {
    return done('skipped', 0, `it could not be checked (${(error as Error).message.split('\n')[0]})`);
  }
  try {
    if (action.type === 'trash') {
      await tools.trash(path);
      return await isGone(path) ? done('trashed', size) : done('failed', 0, 'it could not be moved to the Trash');
    }
    if (action.type === 'command') {
      await tools.run(action.argv);
      const bytes = Math.max(0, size - await sizeNow(path, size));
      return bytes || !size ? done('removed', bytes) : done('failed', 0, 'the command removed nothing');
    }
    // If this throws, the item was never moved, so nothing was removed by us.
    const { bytes, problem, failed } = await destroy(item, size, signal).catch(error => ({ bytes: 0, problem: undefined, failed: firstLine(error) }));
    return problem ? done('skipped', 0, problem) : failed ? done('failed', bytes, failed) : done('removed', bytes);
  } catch (error) {
    if (action.type === 'trash' && await isGone(path)) return done('trashed', size);
    // A failed removal may still have removed part of it, so count what is gone.
    const bytes = action.type === 'trash' ? 0 : Math.max(0, size - await sizeNow(path, size));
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
    const text = receipt.notes.every(note => typeof note === 'string')
      && receipt.outcomes.every(({ path, reason }) => typeof path === 'string' && (reason === undefined || typeof reason === 'string'));
    return numbers && text && !Number.isNaN(new Date(receipt.at).getTime()) ? receipt : undefined;
  } catch {
    return undefined;
  }
}
