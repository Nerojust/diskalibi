import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import * as cli from '../src/cli.ts';
import * as executing from '../src/execute.ts';
import * as guard from '../src/guard.ts';
import { mac, type Platform } from '../src/platform.ts';
import * as planning from '../src/plan.ts';
import * as scanning from '../src/scan.ts';
import * as sweeping from '../src/sweep.ts';

export const MB = 1_000_000;
export const DAY = 86_400_000;

export async function tempHome(t: TestContext): Promise<string> {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'diskalibi-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  return home;
}

export async function put(path: string, bytes = MB): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, Buffer.alloc(bytes, 1));
  return path;
}

/**
 * Change dates cannot be set back, so tests move "now" forward instead:
 * anything just created is a year old unless `age` says otherwise.
 */
export const NOW = Date.now() + 365 * DAY;

/** Date a file or a whole folder this many days before NOW. */
export async function age(path: string, days: number): Promise<void> {
  const when = new Date(NOW - days * DAY);
  if ((await lstat(path)).isDirectory()) for (const name of await readdir(path)) await age(join(path, name), days);
  await utimes(path, when, when);
}

export const onWindows = process.platform === 'win32';
/** For everything about removing, which Windows does not have yet. */
export const cleaningTest = (onWindows
  ? (name: string, ...rest: unknown[]) => test(name, { skip: 'cleaning is not available on Windows' }, rest.at(-1) as () => void)
  : test) as typeof test;

export const onMac = process.platform === 'darwin';
/** For tests that need tools only a Mac has. */
export const macOnly = { skip: !onMac };
export const onLinux = { skip: process.platform !== 'linux' };
/** The Mac's rules, usable on any system. Checks that need Mac tools have their own tests. */
export const MAC: Platform = onMac ? mac : { ...mac, mounts: async () => [], running: async () => [], lockProblem: async () => undefined, hasTrash: async () => true };

export const check: typeof guard.check = (path, options) => guard.check(path, { platform: MAC, ...options });
export const scan: typeof scanning.scan = options => scanning.scan({ platform: MAC, ...options });
export const sweep: typeof sweeping.sweep = options => sweeping.sweep({ platform: MAC, ...options });
export const plan: typeof planning.plan = options => planning.plan({ platform: MAC, ...options });
export const execute: typeof executing.execute = (items, options) => executing.execute(items, { platform: MAC, ...options });
export const lastReceipt: typeof executing.lastReceipt = (home, platform = MAC) => executing.lastReceipt(home, platform);
export const main: typeof cli.main = (argv, io) => cli.main(argv, { platform: MAC, ...io });

/** Makes everything in this folder belong to a git project that ignores it, as build output usually is. */
export async function inGit(folder: string): Promise<void> {
  await mkdir(folder, { recursive: true });
  execFileSync('git', ['init', '-q', folder]);
  await writeFile(join(folder, '.gitignore'), '*\n');
}
