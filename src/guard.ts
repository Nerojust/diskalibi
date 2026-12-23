import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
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
  'Music/Music', 'Movies/TV',
];

/** Removing something here would remove it from other devices, and perhaps other people. */
const CLOUD = /^(dropbox|onedrive|google ?drive|icloud ?drive|box|box sync|nextcloud|owncloud|pcloud ?drive|mega|megasync|synology ?drive|sync|syncthing|tresorit|proton ?drive|seafile|yandex\.disk|creative cloud files)( .*)?$/i;
export const isCloud = (folderInHome: string): boolean => CLOUD.test(folderInHome);

/** Documents that are folders underneath, and hold things nobody can rebuild. */
const LIBRARY = /\.(photoslibrary|photolibrary|musiclibrary|tvlibrary|imovielibrary|fcpbundle|logicx|band|sparsebundle|lrdata|pvm|vmwarevm|utm)$/i;

/** Folders that Finder shows as one document or app. Removing a piece breaks the whole. */
export const PACKAGE = /\.(app|photoslibrary|photolibrary|musiclibrary|tvlibrary|imovielibrary|fcpbundle|logicx|band|sparsebundle|lrdata|pvm|vmwarevm|utm|xcarchive|bundle|framework|rtfd|pages|numbers|key)$/i;

export function parseMounts(text: string): string[] {
  return text.split('\n').filter(Boolean).map(line => {
    const match = /^.*? on (\/.*) \([^()]*\)$/.exec(line);
    if (!match) throw new Error(`Cannot read mount entry: ${line}`);
    return match[1]!;
  });
}

const systemMounts = async (): Promise<string[]> => parseMounts((await promisify(execFile)('/sbin/mount')).stdout);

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
  if (isCloud(real.slice(home.length + 1).split('/')[0]!)) return no('it is in a cloud-synced folder');
  if (LIBRARY.test(real)) return no('it is a library or virtual machine');
  if (dirname(real).split('/').some(part => PACKAGE.test(part))) return no('it is part of an app or library');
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
