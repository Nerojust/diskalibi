import { lstat, readdir, realpath, statfs } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { join } from 'node:path';
import { buildFolderKind } from './projects.ts';
import type { Folder, Scan, Skip } from './types.ts';

/** Folders macOS asks permission for, or that hold personal data. */
export const PRIVATE = [
  'Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Music',
  'Library/Mobile Documents', 'Library/CloudStorage', 'Library/Mail', 'Library/Messages',
  'Library/Containers', 'Library/Group Containers',
  'Library/Calendars', 'Library/Reminders', 'Library/Application Support/AddressBook',
];

const WEEK = 7 * 86_400_000;
const PARALLEL = 32;
const SMALLEST_KEPT = 1_000_000;

export type ScanOptions = {
  home: string;
  all?: boolean;
  signal?: AbortSignal;
  onProgress?: (files: number) => void;
  deviceOf?: (path: string) => Promise<number>;
  /** Folders to leave out. */
  ignore?: (path: string) => Promise<boolean>;
  /** Judge age by files alone, so removing a neighbouring folder does not count as a change. */
  filesOnly?: boolean;
  /** Called for everything found. */
  onEntry?: (path: string, isFolder: boolean) => void;
};

/**
 * Copying or unzipping can give a new file an old date, but not an old change
 * time (ctime), which programs cannot set.
 */
export const lastChange = (info: Stats): number => Math.max(info.mtimeMs, info.birthtimeMs, info.ctimeMs);

type Node = Folder & { path: string; parent?: Node };

export const deviceOfPath = async (path: string): Promise<number> => (await lstat(path)).dev;

export async function scan(options: ScanOptions): Promise<Scan> {
  const { all = false, signal, onProgress, deviceOf = deviceOfPath, ignore, filesOnly = false, onEntry } = options;
  const root = await realpath(options.home);
  const device = await deviceOf(root);
  const hidden = new Set(all ? [] : PRIVATE.map(name => join(root, name)));
  const recentFrom = Date.now() - WEEK;
  const skipped: Skip[] = [];
  const linked = new Set<string>();
  const top: Node = { path: root, bytes: 0, recentBytes: 0, newest: 0, complete: true };
  const nodes = [top];
  const queue = [top];
  let files = 0;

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
      if (!filesOnly) node.newest = lastChange(await lstat(node.path));
      entries = await readdir(node.path, { withFileTypes: true });
    } catch (error) {
      return skip(node, node.path, error);
    }
    for (const entry of entries) {
      const path = join(node.path, entry.name);
      if (entry.isDirectory()) {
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
        if (info.nlink > 1) {
          const id = `${info.dev}:${info.ino}`;
          if (linked.has(id)) continue;
          linked.add(id);
        }
        const bytes = info.blocks * 512;
        node.bytes += bytes;
        if (info.birthtimeMs > recentFrom) node.recentBytes += bytes;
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
    folders, skipped, complete: !signal?.aborted,
  };
}

/** Size and age of one file or folder. */
export async function measure(path: string, options: Omit<ScanOptions, 'home' | 'all'> = {}) {
  const info = await lstat(path);
  if (info.isFile()) return { bytes: info.blocks * 512, newest: lastChange(info), complete: true };
  const result = await scan({ home: path, all: true, ...options });
  const top = result.folders[result.root]!;
  return { ...top, complete: top.complete && result.complete && !result.skipped.some(skip => skip.reason === 'other-volume') };
}

/** When a project's own files last changed, leaving build folders out. Infinity when some cannot be read. */
export async function projectAge(project: string, signal?: AbortSignal): Promise<number> {
  const { newest, complete } = await measure(project, { signal, filesOnly: true, ignore: async path => Boolean(await buildFolderKind(path)) });
  return complete ? newest : Infinity;
}
