import { readdir, readFile, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, join, normalize } from 'node:path';
import { inside } from './history.ts';
import { containerFolders, parseProcesses, runTool } from './processes.ts';

type Env = Record<string, string | undefined>;

/** Where the user moved a standard folder to. Only counts inside home, where the safety checks apply. */
export function xdg(name: string, home: string, usual: string, env: Env = process.env): string {
  const path = env[name];
  return path && isAbsolute(path) && normalize(path) !== home && inside(normalize(path), home) ? normalize(path) : join(home, usual);
}

/** Where apps keep caches. Undefined when moved somewhere we do not clean. */
export function cacheFolder(home: string, env: Env = process.env): string | undefined {
  if (!env.XDG_CACHE_HOME) return join(home, '.cache');
  const path = xdg('XDG_CACHE_HOME', home, '', env);
  return path === join(home, '') ? undefined : path;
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

const NETWORK = /^(nfs\d?|cifs|smb\d?|smbfs|9p|ceph|afs|lustre|glusterfs|gfs2|ocfs2|beegfs|virtiofs|vboxsf|vmhgfs|prl_fs|fuse(\..*)?)$/;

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
  return holder && NETWORK.test(holder.type) ? `your home folder is on a network or shared disk (${holder.type}), where other computers may be using it` : undefined;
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

/** What systemProcesses does on a Mac, read from /proc instead. */
export async function procProcesses(root = '/proc', run = runTool, self = process.pid): Promise<string[]> {
  const programs: string[] = [];
  const folders: string[] = [];
  const containers = new Set<string>();
  const read = (id: string, name: string) => readFile(join(root, id, name), 'utf8').catch(() => '');
  await Promise.all((await readdir(root)).filter(name => /^\d+$/.test(name)).map(async id => {
    const [stat, line, cgroup, cwd] = await Promise.all([read(id, 'stat'), read(id, 'cmdline'), read(id, 'cgroup'), readlink(join(root, id, 'cwd')).catch(() => '')]);
    // Every container tool names a container's group after its 64-character ID.
    const container = /[0-9a-f]{64}/.exec(cgroup)?.[0];
    if (container) containers.add(container);
    const command = line.replace(/\0+$/, '').replace(/[\0\n]/g, ' ');
    const parent = /^\d+ \(.*\) \S (\d+)/s.exec(stat)?.[1];
    if (!command || !parent) return; // Ended meanwhile, or part of the system itself.
    programs.push(`${id} ${parent} ${command}`);
    if (cwd && Number(id) !== self) folders.push(`p${id}\nn${cwd.replace(/ \(deleted\)$/, '')}`);
  }));
  // Some systems hide other people's programs, and with them their containers.
  if (!(await read('1', 'cgroup'))) containers.add('hidden');
  const commands = parseProcesses(programs.join('\n'), self, folders.join('\n'));
  return [...commands, ...await containerFolders(commands, run, containers)];
}
