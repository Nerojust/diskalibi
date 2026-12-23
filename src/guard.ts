import { execFile } from 'node:child_process';
import { access, constants, lstat, readdir, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { inside } from './history.ts';
import { buildFolderKind } from './projects.ts';
import { deviceOfPath, PRIVATE } from './scan.ts';
import type { Identity } from './types.ts';

export type Verdict = { ok: true; identity: Identity } | { ok: false; reason: string };

export type CheckOptions = {
  home: string;
  /** The location the item was found in. It must still be there. */
  within: string;
  expect?: Identity;
  deviceOf?: (path: string) => Promise<number>;
  mounts?: () => Promise<string[]>;
};

/** Personal folders where only a single file or a build folder may be removed. */
const PERSONAL = ['Desktop', 'Documents', 'Downloads', 'Movies', 'Music'];
const NEVER = [
  ...PRIVATE.filter(name => !PERSONAL.includes(name)),
  '.ssh', '.gnupg', '.aws', '.kube', 'Library/Keychains', 'Library/Photos', 'Library/Application Support/MobileSync',
  'Music/Music', 'Music/iTunes', 'Movies/TV',
];

/** Removing something here would remove it from other devices, and perhaps other people. */
const CLOUD = /^(dropbox|onedrive|google ?drive|my drive|icloud ?drive|nextcloud|owncloud|pcloud ?drive|synology ?drive|proton ?drive|yandex\.disk|creative cloud files|box sync|megasync)( .*)?$|(^| )dropbox( |$)/i;
/** Ordinary words, so these only count directly inside the home folder. */
const CLOUD_IN_HOME = /^(box|mega|sync|syncthing|tresorit|seafile)( .*)?$/i;
/** Files that sync programs leave at the top of a synced folder. */
const CLOUD_MARKERS = new Set(['.stfolder', '.dropbox', '.dropbox.cache', '.sync', '.owncloudsync.log', '.nextcloudsync.log']);

export const isCloud = (name: string, inHome: boolean): boolean => CLOUD.test(name) || (inHome && CLOUD_IN_HOME.test(name));
export const hasCloudMarker = (names: string[]): boolean => names.some(name => CLOUD_MARKERS.has(name));

async function isSynced(real: string, home: string): Promise<boolean> {
  const parts = real.slice(home.length + 1).split('/');
  if (parts.some((name, index) => isCloud(name, index === 0))) return true;
  for (let at = dirname(real); at.length > home.length; at = dirname(at)) if (hasCloudMarker(await readdir(at))) return true;
  return false;
}

/** Libraries and virtual disks: files or folders holding things nobody can rebuild. */
const LIBRARY = /\.(photoslibrary|photolibrary|aplibrary|musiclibrary|tvlibrary|imovielibrary|fcpbundle|logicx|band|sparsebundle|sparseimage|lrdata|cocatalog|scriv|screenflow|dtbase2|pvm|vmwarevm|utm|vdi|vmdk|vhdx?|qcow2|hdd)$/i;

/** Folders that Finder shows as one document or app. Removing a piece breaks the whole. */
const PACKAGE = /\.(app|xcarchive|bundle|framework|rtfd|pages|numbers|key)$/i;
export const isPackage = (name: string): boolean => PACKAGE.test(name) || LIBRARY.test(name);

export function parseMounts(text: string): string[] {
  return text.split('\n').filter(Boolean).map(line => {
    const match = /^.*? on (\/.*) \([^()]*\)$/.exec(line);
    if (!match) throw new Error(`Cannot read mount entry: ${line}`);
    return match[1]!;
  });
}

const systemMounts = async (): Promise<string[]> => parseMounts((await promisify(execFile)('/sbin/mount')).stdout);

/**
 * Why removing this would stop halfway, if it would: a folder that is read-only
 * or someone else's, or anything pinned with a lock or a special permission.
 */
export async function lockProblem(path: string, user = process.getuid!()): Promise<string | undefined> {
  try {
    await access(dirname(path), constants.W_OK | constants.X_OK);
    const find = async (...args: string[]) => (await promisify(execFile)('/usr/bin/find', args)).stdout;
    const pinned = ['-flags', '+uchg,schg,uappnd,sappnd'];
    const found = await find(dirname(path), '-maxdepth', '0', ...pinned, '-print') || await find(path,
      '(', ...pinned, '-o', '-acl', '-o', '-type', 'd', '(', '!', '-perm', '-300', '-o', '!', '-user', String(user), ')', ')',
      '-print', '-quit');
    return found ? 'part of it is locked or belongs to someone else' : undefined;
  } catch {
    return 'could not check whether part of it is locked';
  }
}

/** The only gate to removal. Anything unexpected is a refusal. */
export async function check(path: string, options: CheckOptions): Promise<Verdict> {
  try {
    return await decide(path, options);
  } catch (error) {
    return no((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'it no longer exists' : `it could not be checked (${(error as Error).message})`);
  }
}

const no = (reason: string): Verdict => ({ ok: false, reason });

async function decide(path: string, options: CheckOptions): Promise<Verdict> {
  const { expect, deviceOf = deviceOfPath, mounts = systemMounts } = options;
  const info = await lstat(path);
  if (info.isSymbolicLink()) return no('it is a link');
  if (!info.isDirectory() && !info.isFile()) return no('it is not a file or folder');
  const [real, home, within] = await Promise.all([realpath(path), realpath(options.home), realpath(options.within)]);

  // The Mac's disk usually ignores case, so compare without it.
  const has = (child: string, parent: string) => inside(child.toLowerCase(), parent.toLowerCase());
  if (!has(real, within)) return no('it is outside its expected location');
  if (!has(real, home) || has(home, real)) return no('it is not inside your home folder');
  if (dirname(real).toLowerCase() === join(home, 'Library').toLowerCase()) return no('it is a system area');
  for (const name of NEVER) {
    const blocked = join(home, name);
    if (has(real, blocked) || has(blocked, real)) return no('it holds personal data');
  }
  if (await isSynced(real, home)) return no('it is in a cloud-synced folder');
  if (LIBRARY.test(real)) return no('it is a library or virtual machine');
  if (dirname(real).split('/').some(isPackage)) return no('it is part of an app or library');
  for (const name of PERSONAL) {
    const personal = join(home, name);
    if (has(personal, real)) return no('it holds personal data');
    if (!has(real, personal)) continue;
    if (info.isDirectory() && !(await buildFolderKind(real))) return no('it is a personal folder');
  }

  if ((await deviceOf(path)) !== (await deviceOf(home))) return no('it is on another disk or device');
  if ((await mounts()).some(mount => has(mount.replace(/^\/System\/Volumes\/Data(?=\/)/, ''), real))) return no('another disk or device is mounted inside it');
  if (expect && (expect.dev !== info.dev || expect.ino !== info.ino)) return no('it changed after you reviewed it');
  return { ok: true, identity: { dev: info.dev, ino: info.ino } };
}
