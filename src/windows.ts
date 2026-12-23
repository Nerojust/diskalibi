import { win32 } from 'node:path';
import type { Platform } from './platform.ts';

/** Where diskalibi keeps its own files. Only a full path with a drive letter counts. */
export function localData(home: string, env: Record<string, string | undefined> = process.env): string {
  const place = env.LOCALAPPDATA;
  return win32.join(place && /^[a-z]:[\\/]/i.test(place) ? place : win32.join(home, 'AppData', 'Local'), 'diskalibi');
}

const PERSONAL = ['Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos'];
const notReady = async (): Promise<never> => { throw new Error('cleaning is not ready on Windows yet'); };

/** The report only. Several checks that make removing safe elsewhere have no answer here yet. */
export const windows: Platform = {
  id: 'windows',
  cleans: false,
  private: [...PERSONAL, 'OneDrive'],
  personal: PERSONAL,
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
