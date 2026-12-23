import { execFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { lockProblem, parseMounts } from './guard.ts';
import { cacheFolder, movedFolders, networkHome, outsideUnseen, procProcesses, readMounts, receiptNotes, userFolders, xdg } from './linux.ts';
import { systemProcesses } from './processes.ts';
import { RULES } from './rules.ts';
import type { Rule } from './types.ts';
import { windows } from './windows.ts';

const run = promisify(execFile);
const LIMIT = { timeout: 10_000, killSignal: 'SIGKILL' } as const;

/** Everything that differs between systems. Folder names are relative to the home folder. */
export type Platform = {
  id: 'mac' | 'linux' | 'windows';
  /** Whether anything may be removed here, or only reported. */
  cleans: boolean;
  /** Searched only when asked, because they are personal or need permission. */
  private: string[];
  /** Personal folders where only a single file or a build folder may be removed. */
  personal: string[];
  /** Personal folders this user has under other names. Undefined when they cannot be known. */
  userFolders?: (home: string) => Promise<string[] | undefined>;
  /** More folders like those in `never`, where this user moved them. */
  movedFolders?: (home: string) => Promise<string[]>;
  /** Why nothing in this home folder may be removed. */
  homeProblem?: (home: string) => Promise<string | undefined>;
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
  /** Undefined when this user keeps caches somewhere we do not clean. */
  caches: (home: string) => string | undefined;
  dataDir: (home: string) => string;
  mounts: () => Promise<string[]>;
  running: () => Promise<string[]>;
  lockProblem: (path: string) => Promise<string | undefined>;
  trash: (path: string) => Promise<void>;
  /** Whether this computer has a Trash. Left out when it always does. */
  hasTrash?: () => Promise<boolean>;
  /** Extra lines for the receipt. */
  notes?: (home: string) => Promise<{ gap: string[]; always: string[] }>;
  /** How many snapshots may still hold deleted files. */
  snapshots: () => Promise<number>;
};

/** Caches holding edit history, environments, databases, downloaded AI models, or files that cloud tools have not uploaded yet. */
const REAL_DATA = new Set(['JetBrains', 'Google', 'pypoetry', 'deno', 'huggingface', 'torch', 'lm-studio', 'gpt4all', 'whisper', 'kagglehub', 'modelscope', 'llama.cpp', 'rclone', 'onedriver', 'gdfuse']);
const KEYS = ['.ssh', '.gnupg', '.aws', '.kube'];

const MAC_GUARDED = [
  'Pictures', 'Library/Mobile Documents', 'Library/CloudStorage', 'Library/Mail', 'Library/Messages',
  'Library/Containers', 'Library/Group Containers', 'Library/Calendars', 'Library/Reminders', 'Library/Application Support/AddressBook',
];
const MAC_PERSONAL = ['Desktop', 'Documents', 'Downloads', 'Movies', 'Music'];
const MAC_MEDIA = ['Music/Music', 'Music/iTunes', 'Movies/TV'];

export const mac: Platform = {
  id: 'mac',
  cleans: true,
  private: [...MAC_PERSONAL, ...MAC_GUARDED],
  personal: MAC_PERSONAL,
  never: [...MAC_GUARDED, ...KEYS, 'Library/Keychains', 'Library/Photos', 'Library/Application Support/MobileSync', ...MAC_MEDIA],
  systemArea: 'Library',
  unsearched: ['Library', 'Pictures', ...MAC_MEDIA],
  installers: new Set(['.dmg', '.pkg', '.iso', '.xip', '.ipsw']),
  rules: RULES,
  realData: REAL_DATA,
  hasLeftovers: true,
  caches: home => join(home, 'Library/Caches'),
  dataDir: home => join(home, 'Library/Application Support/diskalibi'),
  mounts: async () => parseMounts((await run('/sbin/mount', [], LIMIT)).stdout),
  running: () => systemProcesses(),
  lockProblem: path => lockProblem(path),
  trash: async path => { await run('/usr/bin/trash', [path]); },
  // Came with macOS 15.
  hasTrash: () => access('/usr/bin/trash').then(() => true, () => false),
  snapshots: async () => (await run('/usr/bin/tmutil', ['listlocalsnapshots', '/System/Volumes/Data'], LIMIT)).stdout.split('\n').filter(line => line.startsWith('com.')).length,
};

/** The same rule as on a Mac, with what differs on Linux. */
const adapt = (id: string, changes: Partial<Rule>): Rule => ({ ...RULES.find(rule => rule.id === id)!, ...changes });
const LINUX_RULES = [
  adapt('gradle', { processes: ['gradle', 'org.gradle.launcher.daemon.bootstrap.GradleDaemon', 'android-studio', 'studio', 'studio.sh', 'com.intellij.idea.Main'] }),
  adapt('npm', {}),
  adapt('yarn', { path: '<caches>/yarn', action: { type: 'command', argv: ['yarn', 'cache', 'clean', '--cache-folder', '<caches>/yarn'] } }),
  adapt('homebrew', { path: '<caches>/Homebrew/downloads' }),
  adapt('chrome', { path: '<caches>/google-chrome', processes: ['chrome', 'google-chrome'], source: 'https://chromium.googlesource.com/chromium/src/+/main/docs/user_data_dir.md' }),
];

const LINUX_PERSONAL = ['Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Videos', 'Public', 'Templates'];
const LINUX_GUARDED = ['.var/app', 'snap', '.config', '.local/share', '.local/state', '.mozilla', '.thunderbird', '.password-store', '.wine', '.steam'];

export const linux: Platform = {
  id: 'linux',
  cleans: true,
  private: [...LINUX_PERSONAL, ...LINUX_GUARDED],
  personal: LINUX_PERSONAL,
  userFolders: home => userFolders(home, LINUX_PERSONAL),
  movedFolders: home => movedFolders(home),
  homeProblem: async home => home === '/' ? 'your home folder is the whole disk' : networkHome(home, await readMounts()),
  never: [...LINUX_GUARDED, ...KEYS],
  unsearched: LINUX_GUARDED,
  installers: new Set(['.deb', '.rpm', '.iso']),
  rules: LINUX_RULES,
  realData: REAL_DATA,
  hasLeftovers: false,
  caches: home => cacheFolder(home),
  dataDir: home => join(xdg('XDG_DATA_HOME', home, '.local/share'), 'diskalibi'),
  mounts: async () => (await readMounts()).map(mount => mount.path),
  running: async () => [...await procProcesses(), ...await outsideUnseen()],
  lockProblem: path => lockProblem(path, process.getuid!(), []),
  // A full path always starts with a slash, so it cannot be mistaken for an option.
  trash: async path => { await run('gio', ['trash', path]); },
  hasTrash: () => run('gio', ['version'], LIMIT).then(() => true, () => false),
  notes: async home => receiptNotes(home, await readMounts(), await readFile('/proc/version', 'utf8')),
  snapshots: async () => 0,
};

/** Every personal folder's name, and whether we can be sure that is all of them. */
export async function personalFolders(platform: Platform, home: string): Promise<{ names: string[]; known: boolean }> {
  const own = platform.userFolders ? await platform.userFolders(home) : [];
  return { names: [...platform.personal, ...(own ?? [])], known: own !== undefined };
}

export function thisPlatform(system: string = process.platform): Platform {
  if (system === 'darwin') return mac;
  if (system === 'linux') return linux;
  if (system === 'win32') return windows;
  throw new Error(`diskalibi does not support ${system} yet`);
}
