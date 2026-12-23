import { readdir } from 'node:fs/promises';
import { isAbsolute, resolve, win32 } from 'node:path';
import { inside } from './history.ts';
import type { Platform } from './platform.ts';

/** Where diskalibi keeps its own files. Only a full path with a drive letter counts. */
export function localData(home: string, env: Record<string, string | undefined> = process.env): string {
  const place = env.LOCALAPPDATA;
  return win32.join(place && /^[a-z]:[\\/]/i.test(place) ? place : win32.join(home, 'AppData', 'Local'), 'diskalibi');
}

const PERSONAL = ['Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos'];

/** Personal folders, however they are capitalised, and every OneDrive folder. Relative to home. */
export async function cloudAndPersonal(home: string, env: Record<string, string | undefined> = process.env): Promise<string[]> {
  const personal = new Set(PERSONAL.map(name => name.toLowerCase()));
  const names = new Set((await readdir(home).catch(() => [])).filter(name => personal.has(name.toLowerCase()) || /^onedrive( - .*)?$/i.test(name)));
  for (const name of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
    const path = env[name] && isAbsolute(env[name]) ? resolve(env[name]) : home;
    if (path !== home && inside(path, home)) names.add(path.slice(home.length + 1));
  }
  return [...names];
}

const notReady = async (): Promise<never> => { throw new Error('cleaning is not ready on Windows yet'); };

/** The report only. Several checks that make removing safe elsewhere have no answer here yet. */
export const windows: Platform = {
  id: 'windows',
  cleans: false,
  private: [...PERSONAL, 'OneDrive'],
  personal: PERSONAL,
  userFolders: home => cloudAndPersonal(home),
  never: [],
  unsearched: [],
  installers: new Set(),
  rules: [],
  realData: new Set(),
  hasLeftovers: false,
  caches: () => undefined,
  dataDir: home => localData(home),
  mounts: notReady,
  running: notReady,
  lockProblem: notReady,
  trash: notReady,
  snapshots: async () => 0,
};
