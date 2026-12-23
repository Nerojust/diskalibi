import { access, readdir, readFile, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { inside } from './history.ts';
import { containerFolders, HIDDEN, parseProcesses, runTool, UNKNOWN } from './processes.ts';

type Env = Record<string, string | undefined>;

/** Where the user moved a standard folder to. Only counts inside home, where the safety checks apply. */
export function xdg(name: string, home: string, usual: string, env: Env = process.env): string {
  const path = env[name] && isAbsolute(env[name]) ? resolve(env[name]) : home;
  return path !== home && inside(path, home) ? path : join(home, usual);
}

/** Where apps keep caches. Undefined when moved somewhere we do not clean. */
export function cacheFolder(home: string, env: Env = process.env): string | undefined {
  if (!env.XDG_CACHE_HOME) return join(home, '.cache');
  const path = xdg('XDG_CACHE_HOME', home, '', env);
  return path === join(home, '') ? undefined : path;
}

/** Folders that apps keep real data and settings in, when the user moved them. Relative to home. */
export async function movedFolders(home: string, env: Env = process.env): Promise<string[]> {
  const names: string[] = [];
  for (const name of ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME']) {
    const path = env[name] && isAbsolute(env[name]) ? await realpath(env[name]).catch(() => home) : home;
    if (path !== home && inside(path, home)) names.push(path.slice(home.length + 1));
  }
  return names;
}

/** Personal folders as the desktop names them, such as Documentos. Undefined when any line is not understood. */
export function parseUserDirs(text: string, home: string): string[] | undefined {
  const paths: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const value = /^\s*XDG_[A-Z]+_DIR\s*=\s*"((?:[^"\\]|\\.)*)"\s*$/.exec(line)?.[1]?.replace(/\\(.)/g, '$1').replace(/^\$HOME(?=\/|$)/, () => home);
    if (!value || !isAbsolute(value)) return undefined;
    paths.push(value);
  }
  return paths;
}

/** The user's own personal folders, relative to home, including where links lead. Undefined when they cannot be known. */
export async function userFolders(home: string, usual: string[], env: Env = process.env): Promise<string[] | undefined> {
  const listed: string[] = [];
  const places = new Set([join(home, '.config'), ...(env.XDG_CONFIG_HOME ? [env.XDG_CONFIG_HOME] : [])]);
  for (const place of places) {
    let text;
    try {
      text = await readFile(join(place, 'user-dirs.dirs'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      return undefined;
    }
    const paths = parseUserDirs(text, home);
    if (!paths) return undefined;
    listed.push(...paths);
  }
  const names = new Set<string>();
  const add = (path: string) => { if (path !== home && inside(path, home)) names.add(path.slice(home.length + 1)); };
  for (const path of listed.map(path => join(path, '.'))) add(path);
  for (const path of [...listed, ...usual.map(name => join(home, name))]) add(await realpath(path).catch(() => home));
  return [...names];
}

export type Mount = { path: string; type: string };

/** Reads /proc/self/mountinfo, where spaces and such are written as \040. */
export function parseMountInfo(text: string): Mount[] {
  return text.split('\n').filter(Boolean).map(line => {
    const match = /^\d+ \d+ \S+ \S+ (\/\S*) .*? - (\S+) /.exec(line);
    if (!match) throw new Error(`Cannot read mount entry: ${line}`);
    return { path: match[1]!.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))), type: match[2]! };
  });
}

export const readMounts = async (): Promise<Mount[]> => parseMountInfo(await readFile('/proc/self/mountinfo', 'utf8'));

/** Disks only this computer uses. Anything unfamiliar may be shared. */
const LOCAL = /^(ext[234]|xfs|btrfs|zfs|f2fs|jfs|reiserfs|nilfs2|bcachefs|overlay|aufs|tmpfs|ramfs|rootfs|ntfs3?|fuseblk|vfat|exfat|hfsplus|ecryptfs|ubifs)$/;

function holderOf(home: string, mounts: Mount[]): Mount | undefined {
  let holder: Mount | undefined;
  for (const mount of mounts) {
    // A later mount covers an earlier one at the same place.
    if ((mount.path === '/' || home === mount.path || inside(home, mount.path)) && mount.path.length >= (holder?.path.length ?? 0)) holder = mount;
  }
  return holder;
}

/** Other computers may use a network home, and we cannot see what runs there. */
export function networkHome(home: string, mounts: Mount[]): string | undefined {
  const holder = holderOf(home, mounts);
  return holder && !LOCAL.test(holder.type) ? `your home folder is on a network, shared or unfamiliar disk (${holder.type}), where other computers may be using it` : undefined;
}

/** What to say when less space came back than expected, and what to say every time. */
export function receiptNotes(home: string, mounts: Mount[], version: string): { gap: string[]; always: string[] } {
  const type = holderOf(home, mounts)?.type;
  const name = type === 'btrfs' ? 'Btrfs' : type === 'zfs' ? 'ZFS' : undefined;
  return {
    gap: ['a program still has a removed file open', ...(name ? [`${name} snapshots may still hold the deleted files`] : [])],
    always: /microsoft/i.test(version) ? ['Linux has the space back, but Windows does not get it back automatically'] : [],
  };
}

/** Marks projects as possibly running when we are in a container ourselves: programs outside it cannot be seen. */
export async function outsideUnseen(signs = ['/.dockerenv', '/run/.containerenv']): Promise<string[]> {
  const found = await Promise.all(signs.map(path => access(path).then(() => true, () => false)));
  return found.includes(true) ? [UNKNOWN] : [];
}

/** Programs that run or build projects. */
const RUNTIME = /^(\S*\/)?(node|nodejs|npm|npx|yarn|pnpm|bun|deno|next-server|java|gradle|cargo|dart|flutter)( |$)/;
/** Ended meanwhile, or somebody else's. Any other error means we cannot tell. */
const EXPECTED = new Set(['ENOENT', 'ESRCH', 'EACCES', 'EPERM']);
const orEmpty = (error: NodeJS.ErrnoException): string => {
  if (!EXPECTED.has(error.code ?? '')) throw error;
  return '';
};

/** What systemProcesses does on a Mac, read from /proc instead. */
export async function procProcesses(root = '/proc', run = runTool, self = process.pid): Promise<string[]> {
  const programs: string[] = [];
  const folders: string[] = [];
  const containers = new Set<string>();
  const read = (id: string, name: string) => readFile(join(root, id, name), 'utf8').catch(orEmpty);
  let lost = false;
  const look = async (id: string): Promise<void> => {
    const [stat, line, cgroup, cwd] = await Promise.all([read(id, 'stat'), read(id, 'cmdline'), read(id, 'cgroup'), readlink(join(root, id, 'cwd')).catch(orEmpty)]);
    // Docker, Podman and Kubernetes name a container's group after its 64-character ID. Others use words.
    const container = /[0-9a-f]{64}|lxc\.payload|systemd-nspawn/.exec(cgroup)?.[0];
    if (container) containers.add(container);
    const command = line.replace(/\0+$/, '').replace(/[\0\n]/g, ' ');
    const parent = /^\d+ \(.*\) \S (\d+)/s.exec(stat)?.[1];
    if (!command || !parent) return; // Ended meanwhile, or part of the system itself.
    programs.push(`${id} ${parent} ${command}`);
    // Such as `sudo node server.js`. In a container, its folders are known another way.
    if (!cwd && !container && RUNTIME.test(command) && !/ \S*\//.test(command)) lost = true;
    if (cwd && Number(id) !== self) folders.push(`p${id}\nn${cwd.replace(/ \(deleted\)$/, '')}`);
  };
  // A few at a time, because each one opens files.
  const ids = (await readdir(root)).filter(name => /^\d+$/.test(name));
  for (let at = 0; at < ids.length; at += 32) await Promise.all(ids.slice(at, at + 32).map(look));
  // Some systems hide other people's programs, and with them their containers.
  if (!(await read('1', 'cgroup'))) return [...programs.map(line => line.replace(/^\d+ \d+ /, '')), UNKNOWN, HIDDEN];
  const commands = parseProcesses(programs.join('\n'), self, folders.join('\n'));
  return [...commands, ...(lost ? [UNKNOWN] : []), ...await containerFolders(commands, run, containers)];
}
