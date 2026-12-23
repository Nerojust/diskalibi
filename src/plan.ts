import { execFile } from 'node:child_process';
import { access, constants, lstat, readdir, realpath } from 'node:fs/promises';
import { basename, delimiter, dirname, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { check } from './guard.ts';
import { inside } from './history.ts';
import { APP_ID, findLeftovers } from './leftovers.ts';
import { containerProblem, findRunning, projectProblem } from './processes.ts';
import { thisPlatform, type Platform } from './platform.ts';
import { gitProblem, inspector, KINDS, unknownPackage, versionControl } from './projects.ts';
import { commandFor, placeFor } from './rules.ts';
import { measure, projectAge } from './scan.ts';
import { LIMITS, sweep } from './sweep.ts';
import type { Action, Item, Limits, Plan, Rule } from './types.ts';

const DAY = 86_400_000;
const UNUSED_DAYS = 14;
const SMALLEST = 1_000_000;

export type PlanOptions = {
  home: string;
  platform?: Platform;
  rules?: Rule[];
  all?: boolean;
  now?: number;
  limits?: Partial<Limits>;
  signal?: AbortSignal;
  progress?: (text: string) => void;
  running?: () => Promise<string[]>;
  /** Started by npx, which is itself using npm's cache. */
  viaNpx?: boolean;
  hasTool?: (name: string) => Promise<boolean>;
  installedIds?: () => Promise<string[]>;
  mounts?: () => Promise<string[]>;
};

/** What `add` needs to know about one candidate. */
export type Candidate = {
  ruleId: string; name: string; path: string; within: string;
  why: string; cost: string;
  /** Set when the tool's own command does the work. */
  command?: string[];
  processes?: string[];
  review?: boolean;
  kindId?: string;
  /** Judge age by this folder instead, leaving build folders out. */
  project?: string;
  smallest?: number;
};

async function onPath(name: string): Promise<boolean> {
  const tries = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => access(join(dir, name), constants.X_OK).then(() => true, () => false));
  return (await Promise.all(tries)).includes(true);
}

export async function plan(options: PlanOptions): Promise<Plan> {
  const { platform = thisPlatform(), rules = platform.rules, all = false, now = Date.now(), signal, progress, running = platform.running, hasTool = onPath, viaNpx = process.env.npm_command === 'exec', mounts } = options;
  if (!platform.cleans) return { items: [], skipped: [], blocked: [] };
  const limits = { ...LIMITS, ...options.limits };
  const home = await realpath(options.home);
  const items: Item[] = [];
  const skipped = new Map<string, Plan['skipped'][number]>();

  function skip(name: string, reason: string, bytes = 0): void {
    const key = `${name}\n${reason}`;
    const entry = skipped.get(key) ?? { name, reason, bytes: 0 };
    entry.bytes += bytes;
    skipped.set(key, entry);
  }

  progress?.('Checking what is running...');
  const commands = await running();

  async function add(candidate: Candidate): Promise<void> {
    if (signal?.aborted) return;
    const { ruleId, name, path, within, why, command, processes = [], project, kindId, smallest = SMALLEST } = candidate;
    let { cost, review = false } = candidate;
    progress?.(`Checking ${name}...`);
    const contents = inspector(path, kindId);
    const { bytes, newest, complete } = await measure(path, { signal, onEntry: contents.visit });
    if (signal?.aborted || bytes < smallest) return;
    if (!complete) return skip(name, 'part of it could not be read', bytes);
    const { keep, decide } = contents.result();
    if (keep) return skip(name, keep, bytes);
    const unsure: string[] = [];
    let changed = newest;
    let projectNewest: number | undefined;
    const box = containerProblem(path, commands);
    if (box) return skip(name, box, bytes);
    if (project) {
      const running = await projectProblem(project, home, commands, options.home);
      if (running) return skip(name, running, bytes);
      projectNewest = await projectAge(project, signal);
      if (projectNewest === Infinity) return skip(name, 'part of its project could not be read', bytes);
      changed = Math.max(newest, projectNewest);
    }
    if (now - changed < UNUSED_DAYS * DAY) return skip(name, `used recently (within ${UNUSED_DAYS} days)`, bytes);
    if (project) {
      const problem = await gitProblem(path);
      if (problem) return skip(name, problem, bytes);
      const unknown = kindId === 'node-modules' ? await unknownPackage(path) : undefined;
      if (unknown) unsure.push(`Contains ${unknown}, which the lockfile does not mention.`);
      if (!(await versionControl(path))) unsure.push('Its project is not in git, so nothing confirms this can be rebuilt.');
    }
    if (unsure.length) {
      review = true;
      cost = `${unsure.join(' ')} ${cost}`;
    }
    if (decide) {
      review = true;
      cost = `Contains ${decide}. ${cost}`;
    }
    const locked = await platform.lockProblem(path);
    if (locked) return skip(name, locked, bytes);
    const action: Action = command ? { type: 'command', argv: command } : { type: 'delete' };
    const verdict = await check(path, { home, platform, within, mounts });
    if (!verdict.ok) return skip(name, verdict.reason, bytes);
    items.push({ ruleId, name, path, within, bytes, why, cost, action, identity: verdict.identity, newest, processes, selected: false, review, project, projectNewest });
  }

  const caches = platform.caches(home);
  const place = (path: string) => placeFor(path, home, caches);
  for (const rule of rules) {
    const location = place(rule.path);
    if (!location) continue;
    const info = await lstat(location).catch(() => undefined);
    if (!info?.isDirectory()) continue;
    if (rule.id === 'npm' && viaNpx) {
      const { bytes } = await measure(location, { signal }).catch(() => ({ bytes: 0 }));
      skip(rule.name, 'npx is using it to run diskalibi; to clean it, install with npm install -g diskalibi and run diskalibi clean', bytes);
      continue;
    }
    const busy = findRunning(rule.processes, commands);
    if (busy) {
      skip(rule.name, `${busy} is running; close it and try again`, (await measure(location, { signal }).catch(() => ({ bytes: 0 }))).bytes);
      continue;
    }
    if (rule.action.type === 'command' && !(await hasTool(rule.action.argv[0]!))) {
      skip(rule.name, `${rule.action.argv[0]} is not installed`);
      continue;
    }
    const command = commandFor(rule, home, caches);
    const paths = rule.items === 'whole' ? [location] : await folders(location, rule.items === 'files');
    for (const path of paths) {
      await add({
        ruleId: rule.id, name: rule.items === 'whole' ? rule.name : `${rule.name}: ${basename(path)}`, path, within: location,
        why: rule.why, cost: rule.cost, kindId: rule.id === 'xcode-derived' ? rule.id : undefined, command, processes: rule.processes, review: rule.review,
      }).catch(() => skip(rule.name, 'it could not be checked'));
    }
  }

  progress?.('Looking for leftovers from removed apps...');
  const leftovers = new Set(platform.hasLeftovers ? await findLeftovers({ home, installedIds: options.installedIds }) : []);
  const isRunning = (id: string) => APP_ID.test(id) && commands.some(command => command.toLowerCase().includes(id.toLowerCase()));
  for (const path of leftovers) {
    if (isRunning(basename(path))) continue;
    await add({
      ruleId: 'app-leftovers', name: `Leftovers: ${basename(path)}`, path, within: dirname(path), review: true, processes: [basename(path)],
      why: 'Spotlight found no app with this ID; it cannot see apps on disks that are not connected', cost: 'May include documents you made in that app; they cannot be recovered',
    }).catch(() => {});
  }

  for (const path of caches ? await folders(caches) : []) {
    const claimed = rules.some(rule => {
      const at = place(rule.path);
      return at && (inside(at, path) || inside(path, at));
    });
    if (claimed || leftovers.has(path) || basename(path).startsWith('com.apple.') || platform.realData.has(basename(path)) || isRunning(basename(path))) continue;
    await add({
      ruleId: 'app-caches', name: `App cache: ${basename(path)}`, path, within: dirname(path), smallest: limits.cache, review: true, processes: APP_ID.test(basename(path)) ? [basename(path)] : [],
      why: 'Apps usually recreate what they store here', cost: 'The app may be slower at first; some apps keep real data here, so check you know this one',
    }).catch(() => {});
  }

  progress?.('Searching for projects and forgotten files...');
  const found = await sweep({ home, platform, all, now, limits, signal });
  for (const { ruleId, name, path } of found.projects) {
    const project = dirname(path);
    const kind = KINDS.find(candidate => candidate.id === ruleId)!;
    await add({
      ruleId, kindId: ruleId, name: `${name}: ${project.slice(home.length + 1).split(sep).slice(-2).join('/')}`, path, within: project, project,
      why: 'Rebuilt from the project beside it', cost: kind.cost,
    }).catch(() => {});
  }
  for (const { ruleId, name, path } of found.files) {
    await add({
      ruleId, name: `${name}: ${basename(path)}`, path, within: dirname(path), review: true,
      why: ruleId === 'installers' ? 'A disk image or installer, not changed for 14 days or more' : 'Not changed for 90 days or more',
      cost: 'It may hold personal files, or be part of a database, backup or virtual machine; open it first, because it cannot be recovered',
    }).catch(() => {});
  }
  progress?.('');

  items.sort((a, b) => Number(a.review) - Number(b.review) || b.bytes - a.bytes);
  return { items, skipped: [...skipped.values()].sort((a, b) => Number(isBusy(b)) - Number(isBusy(a)) || b.bytes - a.bytes), blocked: found.blocked };
}

/** The one kind of skip a person can fix right now. */
const isBusy = (entry: { reason: string }): boolean => entry.reason.includes(' is running;');

async function folders(path: string, files = false): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => (files ? entry.isFile() : entry.isDirectory())).map(entry => join(path, entry.name));
}
