import { execFile } from 'node:child_process';
import { access, constants, lstat, readdir, realpath } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { check } from './guard.ts';
import { inside } from './history.ts';
import { findLeftovers } from './leftovers.ts';
import { KINDS } from './projects.ts';
import { RULES } from './rules.ts';
import { measure } from './scan.ts';
import { LIMITS, sweep } from './sweep.ts';
import type { Action, Item, Limits, Plan, Rule } from './types.ts';

const DAY = 86_400_000;
const UNUSED_DAYS = 14;
const SMALLEST = 1_000_000;

export type PlanOptions = {
  home: string;
  rules?: Rule[];
  all?: boolean;
  /** Move items to the Trash instead of deleting them. */
  trash?: boolean;
  now?: number;
  limits?: Partial<Limits>;
  signal?: AbortSignal;
  progress?: (text: string) => void;
  running?: () => Promise<string[]>;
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
  review?: boolean; upTo?: boolean;
  /** Judge age by this folder instead, leaving build folders out. */
  project?: string;
  smallest?: number;
  anyAge?: boolean;
};

async function systemProcesses(): Promise<string[]> {
  const { stdout } = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,command='], { maxBuffer: 64_000_000 });
  return stdout.split('\n').map(line => /^\s*(\d+)\s+(.*)$/.exec(line))
    .filter(match => match && Number(match[1]) !== process.pid).map(match => match![2]!);
}

async function onPath(name: string): Promise<boolean> {
  const tries = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => access(join(dir, name), constants.X_OK).then(() => true, () => false));
  return (await Promise.all(tries)).includes(true);
}

/** Matches a whole program name or argument, so "npm" does not match "/.npm/". */
function isRunning(name: string, commands: string[]): boolean {
  const pattern = new RegExp(`(^|[/ ])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[/ ])`, 'i');
  return commands.some(command => pattern.test(command));
}

export async function plan(options: PlanOptions): Promise<Plan> {
  const { rules = RULES, all = false, trash = false, now = Date.now(), signal, progress, running = systemProcesses, hasTool = onPath, mounts } = options;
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

  async function add(candidate: Candidate): Promise<void> {
    if (signal?.aborted) return;
    const { ruleId, name, path, within, why, cost, command, review = false, upTo = false, project, smallest = SMALLEST, anyAge } = candidate;
    progress?.(`Checking ${name}...`);
    const { bytes, newest, complete } = await measure(path, { signal });
    if (signal?.aborted || bytes < smallest) return;
    if (!complete) return skip(name, 'part of it could not be read', bytes);
    let changed = newest;
    if (project) {
      const rest = await measure(project, { signal, ignore: new Set(KINDS.map(kind => kind.folder)) });
      changed = Math.max(rest.newest, (await lstat(path)).mtimeMs);
    }
    if (!anyAge && now - changed < UNUSED_DAYS * DAY) return skip(name, `used recently (within ${UNUSED_DAYS} days)`, bytes);
    const action: Action = command ? { type: 'command', argv: command } : { type: trash ? 'trash' : 'delete' };
    const verdict = await check(path, { home, within, mounts });
    if (!verdict.ok) return skip(name, verdict.reason, bytes);
    items.push({ ruleId, name, path, within, bytes, why, cost, action, identity: verdict.identity, selected: !review, review, upTo });
  }

  const commands = await running();
  for (const rule of rules) {
    const location = join(home, rule.path);
    const info = await lstat(location).catch(() => undefined);
    if (!info?.isDirectory()) continue;
    const busy = rule.processes.find(name => isRunning(name, commands));
    if (busy) {
      skip(rule.name, `${busy.replace(/^org\..*\.|\.(sh|rb)$/g, '')} is running; close it and try again`, (await measure(location, { signal }).catch(() => ({ bytes: 0 }))).bytes);
      continue;
    }
    if (rule.action.type === 'command' && !(await hasTool(rule.action.argv[0]!))) {
      skip(rule.name, `${rule.action.argv[0]} is not installed`);
      continue;
    }
    if (rule.action.type === 'command' && trash) {
      skip(rule.name, 'its tool can only delete permanently');
      continue;
    }
    const command = rule.action.type === 'command' ? rule.action.argv.map(part => part.replace('<home>', home)) : undefined;
    const paths = rule.items === 'whole' ? [location] : await folders(location);
    for (const path of paths) {
      await add({
        ruleId: rule.id, name: rule.items === 'whole' ? rule.name : `${rule.name}: ${basename(path)}`, path, within: location,
        why: rule.why, cost: rule.cost, command, review: rule.review, upTo: rule.toolDecides, anyAge: rule.toolDecides,
      }).catch(() => skip(rule.name, 'it could not be checked'));
    }
  }

  progress?.('Looking for leftovers from removed apps...');
  const leftovers = new Set(await findLeftovers({ home, installedIds: options.installedIds }));
  for (const path of leftovers) {
    await add({
      ruleId: 'app-leftovers', name: `Leftovers: ${basename(path)}`, path, within: dirname(path), review: true,
      why: 'No app with this ID was found on this Mac', cost: 'Settings and data for that app, if you reinstall it',
    }).catch(() => {});
  }

  const caches = join(home, 'Library/Caches');
  for (const path of await folders(caches)) {
    const claimed = rules.some(rule => inside(join(home, rule.path), path) || inside(path, join(home, rule.path)));
    if (claimed || leftovers.has(path) || basename(path).startsWith('com.apple.')) continue;
    await add({
      ruleId: 'app-caches', name: `App cache: ${basename(path)}`, path, within: caches, smallest: limits.cache, review: true,
      why: 'Apps are meant to recreate anything stored here', cost: 'The app may be slower at first',
    }).catch(() => {});
  }

  progress?.('Searching for projects and forgotten files...');
  const found = await sweep({ home, all, now, limits, signal });
  for (const { ruleId, name, path } of found.projects) {
    const project = dirname(path);
    const kind = KINDS.find(candidate => candidate.id === ruleId)!;
    const tracked = await isTracked(path);
    if (tracked) {
      skip(`${name}: ${basename(project)}`, tracked);
      continue;
    }
    const release = ruleId === 'gradle-build' ? await releaseApp(path) : undefined;
    await add({ ruleId, name: `${name}: ${basename(project)}`, path, within: project, project, why: 'Rebuilt from the project beside it', cost: release ? `Contains a release app (${release}). ${kind.cost}` : kind.cost, review: Boolean(release) }).catch(() => {});
  }
  for (const { ruleId, name, path } of found.files) {
    await add({
      ruleId, name: `${name}: ${basename(path)}`, path, within: dirname(path), review: true,
      why: ruleId === 'installers' ? 'Not needed once the app is installed' : 'Not changed for 90 days or more',
      cost: 'Check you do not need it; this cannot be rebuilt',
    }).catch(() => {});
  }
  progress?.('');

  items.sort((a, b) => Number(a.review) - Number(b.review) || b.bytes - a.bytes);
  return { items, skipped: [...skipped.values()].sort((a, b) => Number(isBusy(b)) - Number(isBusy(a)) || b.bytes - a.bytes) };
}

/** The one kind of skip a person can fix right now. */
const isBusy = (entry: { reason: string }): boolean => entry.reason.includes(' is running;');

/** A folder someone committed is not just build output. Returns why it must stay. */
async function isTracked(path: string): Promise<string | undefined> {
  let root = dirname(path);
  while (!(await access(join(root, '.git')).then(() => true, () => false))) {
    if (root === dirname(root)) return undefined;
    root = dirname(root);
  }
  try {
    // fsmonitor is off because a repository's own settings could make it run a program.
    const { stdout } = await promisify(execFile)('git', ['-c', 'core.fsmonitor=false', '-C', dirname(path), 'ls-files', '-z', '--', `./${basename(path)}`], { maxBuffer: 64_000_000 });
    return stdout ? 'it contains files tracked by git' : undefined;
  } catch {
    return 'git could not confirm it is safe';
  }
}

/** Finished release apps may be the only copy of what was shipped. */
async function releaseApp(build: string): Promise<string | undefined> {
  const files = await readdir(join(build, 'outputs'), { recursive: true }).catch(() => []);
  const found = files.find(file => /release/i.test(file) && /\.(apk|aab)$/i.test(file));
  return found && basename(found);
}

async function folders(path: string): Promise<string[]> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory()).map(entry => join(path, entry.name));
}
