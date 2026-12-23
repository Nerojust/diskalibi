import { execFile } from 'node:child_process';
import { access, constants, lstat, readdir, realpath } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { promisify } from 'node:util';
import { inside } from './history.ts';
import { personalFolders, thisPlatform, type Platform } from './platform.ts';
import { buildFolderKind } from './projects.ts';
import { deviceOfPath } from './scan.ts';
import type { Identity } from './types.ts';

export type Verdict = { ok: true; identity: Identity } | { ok: false; reason: string };

export type CheckOptions = {
  home: string;
  platform?: Platform;
  /** The location the item was found in. It must still be there. */
  within: string;
  expect?: Identity;
  deviceOf?: (path: string) => Promise<number>;
  mounts?: () => Promise<string[]>;
  /** The user's number; 0 is the administrator. */
  uid?: number;
  /** The home folder this account really has, whatever HOME says. */
  account?: string;
};

/** Removing something here would remove it from other devices, and perhaps other people. */
const CLOUD = /^(dropbox|onedrive|google ?drive|my drive|icloud ?drive|nextcloud|owncloud|pcloud ?drive|synology ?drive|proton ?drive|yandex\.disk|creative cloud files|box sync|megasync)( .*)?$|(^| )dropbox( |$)/i;
/** Ordinary words, so these only count directly inside the home folder. */
const CLOUD_IN_HOME = /^(box|mega|sync|insync|syncthing|tresorit|seafile)( .*)?$/i;
/** Files that sync programs leave at the top of a synced folder. */
const CLOUD_MARKERS = new Set(['.stfolder', '.dropbox', '.dropbox.cache', '.sync', '.owncloudsync.log', '.nextcloudsync.log']);

export const isCloud = (name: string, inHome: boolean): boolean => CLOUD.test(name) || (inHome && CLOUD_IN_HOME.test(name));
export const hasCloudMarker = (names: string[]): boolean => names.some(name => CLOUD_MARKERS.has(name));

async function isSynced(real: string, home: string): Promise<boolean> {
  const parts = real.slice(home.length + 1).split(sep);
  if (parts.some((name, index) => isCloud(name, index === 0))) return true;
  for (let at = dirname(real); at.length > home.length; at = dirname(at)) if (hasCloudMarker(await readdir(at))) return true;
  return false;
}

/** Libraries and virtual disks: files or folders holding things nobody can rebuild. */
const LIBRARY = /\.(photoslibrary|photolibrary|aplibrary|musiclibrary|tvlibrary|imovielibrary|fcpbundle|logicx|band|sparsebundle|sparseimage|lrdata|cocatalog|scriv|screenflow|dtbase2|pvm|vbvm|vmwarevm|utm|vdi|vmdk|vhdx?|qcow2|hdd)$/i;

/** Folders that Finder shows as one document or app. Removing a piece breaks the whole. */
const PACKAGE = /\.(app|appimage|xcarchive|bundle|framework|rtfd|pages|numbers|key)$/i;
export const isPackage = (name: string): boolean => PACKAGE.test(name) || LIBRARY.test(name);

export function parseMounts(text: string): string[] {
  return text.split('\n').filter(Boolean).map(line => {
    const match = /^.*? on (\/.*) \([^()]*\)$/.exec(line);
    if (!match) throw new Error(`Cannot read mount entry: ${line}`);
    return match[1]!;
  });
}

const MAC_PINS = ['-flags', '+uchg,schg,uappnd,sappnd'];

/**
 * Why removing this would stop halfway, if it would: a folder that is read-only
 * or someone else's, or anything pinned with a lock or a special permission.
 */
export async function lockProblem(path: string, user = process.getuid!(), pins = MAC_PINS): Promise<string | undefined> {
  try {
    await access(dirname(path), constants.W_OK | constants.X_OK);
    const find = async (...args: string[]) => (await promisify(execFile)(pins.length ? '/usr/bin/find' : 'find', args, { timeout: 60_000, killSignal: 'SIGKILL' })).stdout;
    // ponytail: Linux's own lock (chattr +i) is not detected; lsattr could, if anyone meets it.
    const signs = pins.length ? [...pins, '-o', '-acl'] : ['!', '-user', String(user)];
    const found = (pins.length && await find(dirname(path), '-maxdepth', '0', ...pins, '-print')) || await find(path,
      '(', ...signs, '-o', '-type', 'd', '(', '!', '-perm', '-300', '-o', '!', '-user', String(user), ')', ')',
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

function accountHome(): string | undefined {
  try { return userInfo().homedir; } catch { return undefined; } // Some containers have no account.
}

const no = (reason: string): Verdict => ({ ok: false, reason });

async function decide(path: string, options: CheckOptions): Promise<Verdict> {
  const { platform = thisPlatform(), expect, deviceOf = deviceOfPath, mounts = platform.mounts, uid = process.getuid?.(), account = accountHome() } = options;
  if (!platform.cleans) return no('cleaning is not ready on Windows yet');
  if (uid === 0) return no('diskalibi does not remove anything as administrator');
  const info = await lstat(path);
  if (info.isSymbolicLink()) return no('it is a link');
  if (!info.isDirectory() && !info.isFile()) return no('it is not a file or folder');
  const [real, home, within] = await Promise.all([realpath(path), realpath(options.home), realpath(options.within)]);

  // The Mac's disk usually ignores case, so compare without it. On Linux, /home/Ann and /home/ann are
  // different people, but anything that looks protected still is.
  const has = (child: string, parent: string) => inside(child.toLowerCase(), parent.toLowerCase());
  const isIn = platform.id === 'mac' ? has : inside;
  if (!isIn(real, within)) return no('it is outside its expected location');
  if (!isIn(real, home) || has(home, real)) return no('it is not inside your home folder');
  if (platform.systemArea && dirname(real).toLowerCase() === join(home, platform.systemArea).toLowerCase()) return no('it is a system area');
  for (const name of [...platform.never, ...await platform.movedFolders?.(home) ?? []]) {
    const blocked = join(home, name);
    if (has(real, blocked) || has(blocked, real)) return no('it holds personal data');
  }
  const own = account && await realpath(account).catch(() => undefined);
  if (own && home !== own && has(own, home)) return no('the home folder it was given contains your real one');
  const problem = await platform.homeProblem?.(home);
  if (problem) return no(problem);
  const personalNames = await personalFolders(platform, home);
  if (!personalNames.known && !real.slice(home.length + 1).startsWith('.')) return no('your personal folders could not be identified');
  if (await isSynced(real, home)) return no('it is in a cloud-synced folder');
  if (LIBRARY.test(real)) return no('it is a library or virtual machine');
  if (dirname(real).split(sep).some(isPackage)) return no('it is part of an app or library');
  for (const name of personalNames.names) {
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
