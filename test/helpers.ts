import { lstat, mkdir, mkdtemp, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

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
