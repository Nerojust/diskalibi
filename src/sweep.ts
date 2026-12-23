import { lstat, readdir, realpath } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { hasCloudMarker, isCloud, isPackage } from './guard.ts';
import { personalFolders, thisPlatform, type Platform } from './platform.ts';
import { buildFolderKind, KINDS } from './projects.ts';
import { lastChange } from './scan.ts';
import type { Limits } from './types.ts';

const DAY = 86_400_000;
const FOLDERS = new Set(KINDS.map(kind => kind.folder));

export const LIMITS: Limits = { large: 500_000_000, installer: 50_000_000, cache: 50_000_000 };

export type Found = { ruleId: string; name: string; path: string };
export type SweepOptions = { home: string; platform?: Platform; all?: boolean; now?: number; limits?: Partial<Limits>; signal?: AbortSignal };

/** Looks through the home folder for build folders and forgotten files. */
export async function sweep(options: SweepOptions): Promise<{ projects: Found[]; files: Found[]; blocked: string[] }> {
  const { platform = thisPlatform(), all = false, now = Date.now(), signal } = options;
  const limits = { ...LIMITS, ...options.limits };
  const home = await realpath(options.home);
  const { dev } = await lstat(home);
  const avoid = new Set([...platform.unsearched, ...await platform.movedFolders?.(home) ?? [], ...(all ? [] : [...platform.private, ...(await personalFolders(platform, home)).names])].map(name => join(home, name)));
  const projects: Found[] = [];
  const files: Found[] = [];
  const blocked: string[] = [];

  async function visitFile(path: string): Promise<void> {
    const installer = platform.installers.has(extname(path).toLowerCase());
    const info = await lstat(path);
    const bytes = info.blocks * 512;
    const days = (now - lastChange(info)) / DAY;
    if (installer && bytes >= limits.installer && days >= 14) files.push({ ruleId: 'installers', name: 'Old disk image or installer', path });
    else if (bytes >= limits.large && days >= 90) files.push({ ruleId: 'large-files', name: 'Large old file', path });
  }

  async function visit(folder: string): Promise<string[]> {
    if ((await lstat(folder)).dev !== dev) return [];
    const next: string[] = [];
    const entries = await readdir(folder, { withFileTypes: true });
    const names = new Set(entries.map(entry => entry.name));
    if (folder !== home && hasCloudMarker([...names])) return [];
    // A git repository or a database: losing one piece ruins the whole.
    if ((names.has('HEAD') && names.has('objects')) || ['PG_VERSION', 'ibdata1', 'WiredTiger'].some(name => names.has(name))) return [];
    for (const entry of entries) {
      const path = join(folder, entry.name);
      if (entry.isFile()) {
        if (!isPackage(entry.name)) await visitFile(path).catch(() => {});
      } else if (entry.isDirectory()) {
        const kind = FOLDERS.has(entry.name) && folder !== home ? await buildFolderKind(path) : undefined;
        if (kind) projects.push({ ruleId: kind.id, name: kind.name, path });
        else if (!entry.name.startsWith('.') && entry.name !== 'node_modules' && !isPackage(entry.name) && !avoid.has(path) && !isCloud(entry.name, folder === home)) next.push(path);
      }
    }
    return next;
  }

  const queue = [home];
  while (queue.length && !signal?.aborted) {
    const found = await Promise.all(queue.splice(-32).map(folder => visit(folder).catch(error => {
      if (error.code === 'EPERM' || error.code === 'EACCES') blocked.push(folder);
      return [];
    })));
    // One at a time: spreading a very large list overflows the stack.
    for (const list of found) for (const folder of list) queue.push(folder);
  }
  return { projects, files, blocked };
}
