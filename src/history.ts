import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import type { Folder, Growth, Scan } from './types.ts';

const DAY = 86_400_000;
const KEEP = 30;
const WORTH_REPORTING = 100_000_000;

/** Such as 2026-12-23, by this computer's clock. */
function localDay(time: number): string {
  const day = new Date(time);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

/** One scan is kept per day, so 30 files cover 30 days however often it runs. */
export async function saveScan(dir: string, scan: Scan): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${localDay(scan.takenAt)}.json`);
  const draft = `${file}.${randomUUID()}.tmp`;
  await writeFile(draft, JSON.stringify(scan), { mode: 0o600 });
  await rename(draft, file).catch(async error => { await rm(draft, { force: true }); throw error; });
  const names = (await readdir(dir)).filter(name => /^\d{4}-\d\d-\d\d\.json$/.test(name)).sort();
  await Promise.all(names.slice(0, -KEEP).map(name => rm(join(dir, name), { force: true })));
}

export async function loadScans(dir: string): Promise<Scan[]> {
  const names = await readdir(dir).catch(() => []);
  const scans = await Promise.all(names.filter(name => name.endsWith('.json')).map(async name => {
    try {
      const scan = JSON.parse(await readFile(join(dir, name), 'utf8')) as Scan;
      const valid = scan.version === 1 && typeof scan.takenAt === 'number'
        && Object.values(scan.folders).every(folder => typeof folder.bytes === 'number')
        && scan.skipped.every(skip => typeof skip.path === 'string');
      return valid ? scan : undefined;
    } catch {
      return undefined;
    }
  }));
  return scans.filter(scan => scan !== undefined);
}

export function pickBaseline(scans: Scan[], now: number): Scan | undefined {
  const distance = (scan: Scan) => Math.abs(now - scan.takenAt - 7 * DAY);
  return scans.reduce<Scan | undefined>((best, scan) => (!best || distance(scan) < distance(best) ? scan : best), undefined);
}

export function compare(before: Scan, after: Scan): Growth[] {
  const unseen = new Set(before.skipped.map(skip => skip.path));
  const wasUnseen = (path: string): boolean => {
    for (let at = path; at !== dirname(at); at = dirname(at)) if (unseen.has(at)) return true;
    return false;
  };
  return causes(after, (path, folder) => {
    const old = before.folders[path];
    if (old) return old.complete ? folder.bytes - old.bytes : 0;
    return wasUnseen(path) ? 0 : folder.bytes;
  }, false);
}

export const estimateGrowth = (scan: Scan): Growth[] => causes(scan, (_, folder) => folder.recentBytes, true);

/** Folders that hold a bit of everything, so naming them helps nobody. */
const BROAD = ['.', 'Library', 'AppData', join('AppData', 'Local'), join('AppData', 'Roaming')];
export const isBroad = (path: string, root: string): boolean => BROAD.some(name => path === join(root, name));

/** Names the deepest folder that explains most of each increase. */
function causes(scan: Scan, grew: (path: string, folder: Folder) => number, estimated: boolean): Growth[] {
  const growth = new Map<string, number>();
  for (const [path, folder] of Object.entries(scan.folders)) {
    if (!folder.complete || isBroad(path, scan.root)) continue;
    const bytes = grew(path, folder);
    if (bytes >= WORTH_REPORTING) growth.set(path, bytes);
  }
  const children = new Map<string, string[]>();
  const tops: string[] = [];
  for (const path of growth.keys()) {
    const parent = dirname(path);
    if (growth.has(parent)) children.set(parent, [...(children.get(parent) ?? []), path]);
    else tops.push(path);
  }
  return tops.map(top => {
    let path = top;
    for (;;) {
      const main = children.get(path)?.find(child => growth.get(child)! >= 0.8 * growth.get(path)!);
      if (!main) return { path, bytes: growth.get(path)!, estimated };
      path = main;
    }
  }).sort((a, b) => b.bytes - a.bytes);
}

/** True when `path` is `parent` or sits inside it. */
export const inside = (path: string, parent: string): boolean => path === parent || path.startsWith(parent.endsWith(sep) ? parent : parent + sep);
