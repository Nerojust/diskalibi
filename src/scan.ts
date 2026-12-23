import { lstat, readdir, realpath, statfs } from 'node:fs/promises';
import type { Dirent, Stats } from 'node:fs';
import { join } from 'node:path';
import { personalFolders, thisPlatform, type Platform } from './platform.ts';
import { buildFolderKind } from './projects.ts';
import type { Folder, Scan, Skip } from './types.ts';

const WEEK = 7 * 86_400_000;
const PARALLEL = 32;
const SMALLEST_KEPT = 1_000_000;

export type ScanOptions = {
  home: string;
  platform?: Platform;
  all?: boolean;
  signal?: AbortSignal;
  onProgress?: (files: number) => void;
  deviceOf?: (path: string) => Promise<number>;
  /** Folders to leave out. */
  ignore?: (path: string) => Promise<boolean>;
  /** Judge age by files alone, so removing a neighbouring folder does not count as a change. */
  filesOnly?: boolean;
  /** This folder itself was just moved, which changes its ctime, so judge that one by when its contents changed. */
  moved?: boolean;
  /** Leave out files that have another copy (hard link) elsewhere: removing this one frees nothing. */
  ownOnly?: boolean;
  /** Called for everything found. */
  onEntry?: (path: string, isFolder: boolean) => void;
};

/**
 * Copying or unzipping can give a new file an old date, but not an old change
 * time (ctime), which programs cannot set.
 */
export const lastChange = (info: Stats): number => Math.max(info.mtimeMs, info.birthtimeMs, info.ctimeMs);

/** Windows may show folders that OneDrive manages as links, though they are ordinary folders. */
export const isFolder = async (entry: Pick<Dirent, 'isDirectory' | 'isSymbolicLink'>, path: string): Promise<boolean> =>
  entry.isDirectory() || (entry.isSymbolicLink() && await lstat(path).then(info => info.isDirectory(), () => false));

/** Tells files apart. Windows uses numbers too long for JavaScript, which rounds them, so those are read again in full. */
export async function fileId(path: string, info: { dev: number; ino: number }): Promise<string> {
  const { dev, ino } = Number.isSafeInteger(info.ino) ? info : await lstat(path, { bigint: true });
  return `${dev}:${ino}`;
}

type Node = Folder & { path: string; parent?: Node };

export const deviceOfPath = async (path: string): Promise<number> => (await lstat(path)).dev;

export async function scan(options: ScanOptions): Promise<Scan> {
  const { platform = thisPlatform(), all = false, signal, onProgress, deviceOf = deviceOfPath, ignore, filesOnly = false, moved = false, ownOnly = false, onEntry } = options;
  const root = await realpath(options.home);
  const device = await deviceOf(root);
  const hidden = new Set(all ? [] : [...platform.private, ...(await personalFolders(platform, root)).names].map(name => join(root, name)));
  const recentFrom = Date.now() - WEEK;
  const skipped: Skip[] = [];
  const linked = new Map<string, { node: Node; bytes: number; recent: number; unseen: number }>();
  const top: Node = { path: root, bytes: 0, recentBytes: 0, newest: 0, complete: true };
  const nodes = [top];
  const queue = [top];
  let files = 0;
  let dated = false;

  function skip(node: Node, path: string, error: unknown): void {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return; // Removed while we were looking.
    node.complete = false;
    skipped.push({ path, reason: code === 'EACCES' || code === 'EPERM' ? 'permission' : 'error' });
  }

  async function visit(node: Node): Promise<void> {
    let entries;
    try {
      if ((await deviceOf(node.path)) !== device) {
        skipped.push({ path: node.path, reason: 'other-volume' });
        return;
      }
      if (!filesOnly) {
        const info = await lstat(node.path);
        node.newest = moved && node === top ? info.mtimeMs : lastChange(info);
      }
      entries = await readdir(node.path, { withFileTypes: true });
    } catch (error) {
      return skip(node, node.path, error);
    }
    for (const entry of entries) {
      if (entry.name.includes('\uFFFD')) { // Not valid text, so this name leads nowhere.
        skip(node, join(node.path, entry.name), {});
        continue;
      }
      const path = join(node.path, entry.name);
      if (await isFolder(entry, path)) {
        if (await ignore?.(path)) continue;
        onEntry?.(path, true);
        if (hidden.has(path)) {
          node.complete = false;
          skipped.push({ path, reason: 'private' });
          continue;
        }
        const child: Node = { path, parent: node, bytes: 0, recentBytes: 0, newest: 0, complete: true };
        nodes.push(child);
        queue.push(child);
        continue;
      }
      onEntry?.(path, false);
      try {
        const info = await lstat(path);
        node.newest = Math.max(node.newest, lastChange(info));
        const bytes = info.blocks * 512;
        dated ||= info.birthtimeMs > 0;
        const recent = info.birthtimeMs > recentFrom ? bytes : 0;
        if (info.nlink > 1) {
          const id = await fileId(path, info);
          const seen = linked.get(id);
          if (seen) {
            seen.unseen--;
            continue;
          }
          linked.set(id, { node, bytes, recent, unseen: info.nlink - 1 });
        }
        node.bytes += bytes;
        node.recentBytes += recent;
        if (++files % 5000 === 0) onProgress?.(files);
      } catch (error) {
        skip(node, path, error);
      }
    }
  }

  const active = new Set<Promise<void>>();
  while ((queue.length || active.size) && !signal?.aborted) {
    while (queue.length && active.size < PARALLEL) {
      const work: Promise<void> = visit(queue.pop()!).finally(() => active.delete(work));
      active.add(work);
    }
    await Promise.race(active);
  }
  await Promise.all(active);
  for (const node of queue) node.complete = false;

  if (ownOnly) {
    for (const { node, bytes, recent, unseen } of linked.values()) {
      if (unseen <= 0) continue;
      node.bytes -= bytes;
      node.recentBytes -= recent;
    }
  }

  // Children always come after their parents, so walk backwards to add totals up.
  const folders: Record<string, Folder> = {};
  for (const { path, parent, bytes, recentBytes, newest, complete } of nodes.reverse()) {
    if (parent) {
      parent.bytes += bytes;
      parent.recentBytes += recentBytes;
      parent.newest = Math.max(parent.newest, newest);
      parent.complete &&= complete;
    }
    if (bytes >= SMALLEST_KEPT || !parent) folders[path] = { bytes, recentBytes, newest, complete };
  }
  const space = await statfs(root);
  return {
    version: 1, takenAt: Date.now(), root,
    free: space.bavail * space.bsize, total: space.blocks * space.bsize,
    folders, skipped, complete: !signal?.aborted, undated: files > 0 && !dated,
  };
}

/** Age of one file or folder, and the space that removing it would free. */
export async function measure(path: string, options: Omit<ScanOptions, 'home' | 'all'> = {}) {
  const info = await lstat(path);
  if (info.isFile()) return { bytes: info.nlink > 1 ? 0 : info.blocks * 512, newest: lastChange(info), complete: true };
  const result = await scan({ home: path, all: true, ownOnly: true, ...options });
  const top = result.folders[result.root]!;
  return { ...top, complete: top.complete && result.complete && !result.skipped.some(skip => skip.reason === 'other-volume') };
}

/** When a project's own files last changed, leaving build folders out. Infinity when some cannot be read. */
export async function projectAge(project: string, signal?: AbortSignal): Promise<number> {
  const { newest, complete } = await measure(project, { signal, filesOnly: true, ignore: async path => Boolean(await buildFolderKind(path)) });
  return complete ? newest : Infinity;
}
