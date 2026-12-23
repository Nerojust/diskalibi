import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { lockProblem, parseMounts } from './guard.ts';
import { systemProcesses } from './processes.ts';
import { RULES } from './rules.ts';
import type { Rule } from './types.ts';

const run = promisify(execFile);

/** Everything that differs between systems. Folder names are relative to the home folder. */
export type Platform = {
  id: 'mac' | 'linux';
  /** Searched only when asked, because they are personal or need permission. */
  private: string[];
  /** Personal folders where only a single file or a build folder may be removed. */
  personal: string[];
  /** Nothing here, or around it, may ever be removed. */
  never: string[];
  /** Holds one folder per kind of data; none of those folders may be removed whole. */
  systemArea?: string;
  /** Never searched for projects or forgotten files. */
  unsearched: string[];
  installers: Set<string>;
  rules: Rule[];
  /** Folders among the app caches that hold real data. */
  realData: Set<string>;
  hasLeftovers: boolean;
  caches: (home: string) => string;
  dataDir: (home: string) => string;
  mounts: () => Promise<string[]>;
  running: () => Promise<string[]>;
  lockProblem: (path: string) => Promise<string | undefined>;
  /** Missing when this computer has no Trash. */
  trash?: (path: string) => Promise<void>;
  /** How many snapshots may still hold deleted files. */
  snapshots: () => Promise<number>;
};

const KEYS = ['.ssh', '.gnupg', '.aws', '.kube'];

const MAC_GUARDED = [
  'Pictures', 'Library/Mobile Documents', 'Library/CloudStorage', 'Library/Mail', 'Library/Messages',
  'Library/Containers', 'Library/Group Containers', 'Library/Calendars', 'Library/Reminders', 'Library/Application Support/AddressBook',
];
const MAC_PERSONAL = ['Desktop', 'Documents', 'Downloads', 'Movies', 'Music'];
const MAC_MEDIA = ['Music/Music', 'Music/iTunes', 'Movies/TV'];

export const mac: Platform = {
  id: 'mac',
  private: [...MAC_PERSONAL, ...MAC_GUARDED],
  personal: MAC_PERSONAL,
  never: [...MAC_GUARDED, ...KEYS, 'Library/Keychains', 'Library/Photos', 'Library/Application Support/MobileSync', ...MAC_MEDIA],
  systemArea: 'Library',
  unsearched: ['Library', 'Pictures', ...MAC_MEDIA],
  installers: new Set(['.dmg', '.pkg', '.iso', '.xip', '.ipsw']),
  rules: RULES,
  realData: new Set(['JetBrains', 'pypoetry']),
  hasLeftovers: true,
  caches: home => join(home, 'Library/Caches'),
  dataDir: home => join(home, 'Library/Application Support/diskalibi'),
  mounts: async () => parseMounts((await run('/sbin/mount')).stdout),
  running: () => systemProcesses(),
  lockProblem: path => lockProblem(path),
  trash: async path => { await run('/usr/bin/trash', [path]); },
  snapshots: async () => (await run('/usr/bin/tmutil', ['listlocalsnapshots', '/System/Volumes/Data'])).stdout.split('\n').filter(line => line.startsWith('com.')).length,
};

const LINUX_PERSONAL = ['Desktop', 'Documents', 'Downloads', 'Music', 'Videos', 'Public', 'Templates'];
const LINUX_GUARDED = ['Pictures', '.var/app', 'snap', '.config', '.local/share', '.mozilla', '.thunderbird', '.password-store', '.wine', '.steam'];
/** Its checks are still being built, and until then each one refuses. */
const notYet = async (): Promise<never> => { throw new Error('diskalibi cannot check this on Linux yet'); };

export const linux: Platform = {
  id: 'linux',
  private: [...LINUX_PERSONAL, ...LINUX_GUARDED],
  personal: LINUX_PERSONAL,
  never: [...LINUX_GUARDED, ...KEYS],
  unsearched: ['Pictures', 'snap'],
  installers: new Set(['.deb', '.rpm', '.iso']),
  rules: [],
  realData: new Set(['JetBrains', 'pypoetry', 'huggingface', 'torch']),
  hasLeftovers: false,
  caches: home => join(home, '.cache'),
  dataDir: home => join(home, '.local/share/diskalibi'),
  mounts: notYet,
  running: notYet,
  lockProblem: notYet,
  snapshots: async () => 0,
};

export function thisPlatform(system: string = process.platform): Platform {
  if (system === 'darwin') return mac;
  if (system === 'linux') return linux;
  throw new Error(`diskalibi does not support ${system} yet`);
}
