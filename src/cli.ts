import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { compare, dataDir, estimateGrowth, inside, loadScans, pickBaseline, saveScan } from './history.ts';
import { scan } from './scan.ts';
import type { Growth } from './types.ts';

export type Io = {
  home: string;
  out: (line: string) => void;
  /** Missing when nobody is at the keyboard. */
  ask?: (question: string) => Promise<string>;
  progress?: (text: string) => void;
  signal?: AbortSignal;
};

const HELP = `diskalibi: every file needs an alibi

  diskalibi            Show what grew and what is biggest
  diskalibi --all      Include Desktop, Documents, Downloads and other private folders`;

const DAY = 86_400_000;

export const size = (bytes: number): string =>
  Math.abs(bytes) >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;

const date = (time: number): string => new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** File names can contain terminal control codes; never print them raw. */
export function show(path: string, home: string): string {
  const short = inside(path, home) ? `~${path.slice(home.length)}` : path;
  return short.replace(/\p{Cc}|\p{Cf}/gu, '?');
}

export async function main(argv: string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: { all: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (error) {
    io.out((error as Error).message);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    io.out(HELP);
    return 0;
  }
  const [command = 'why', ...extra] = positionals;
  if (command !== 'why' || extra.length) {
    io.out(`Unknown command: ${positionals.join(' ')}\n\n${HELP}`);
    return 2;
  }
  return why(values.all ?? false, io);
}

async function why(all: boolean, io: Io): Promise<number> {
  const dir = join(dataDir(io.home), 'scans');
  const history = await loadScans(dir);
  const now = await scan({
    home: io.home, all, signal: io.signal,
    onProgress: files => io.progress?.(`Scanning... ${files.toLocaleString('en')} files`),
  });
  io.progress?.('');
  io.out(`Free: ${size(now.free)} of ${size(now.total)}`);

  const list = (growth: Growth[]) => {
    if (!growth.length) io.out('  Nothing grew by 100 MB or more');
    for (const { path, bytes } of growth.slice(0, 10)) io.out(`  +${size(bytes).padEnd(9)} ${show(path, now.root)}`);
  };
  const baseline = pickBaseline(history, now.takenAt);
  if (!now.complete) {
    io.out('Scan stopped early, so these results are incomplete.');
  } else if (baseline) {
    io.out(`\nGrew since ${date(baseline.takenAt)}`);
    list(compare(baseline, now));
  }
  if (!baseline || now.takenAt - baseline.takenAt < DAY) {
    io.out('\nAdded in the last 7 days (estimate, from file creation dates)');
    list(estimateGrowth(now));
  }

  io.out('\nBiggest folders');
  for (const [path, bytes] of biggest(now.folders, now.root)) io.out(`  ${size(bytes).padEnd(10)} ${show(path, now.root)}`);

  const missed = Math.max(0, now.total - now.free - (now.folders[now.root]?.bytes ?? 0));
  const priv = now.skipped.some(skip => skip.reason === 'private');
  io.out(`\nNot examined: ${size(missed)} (system files, folders without permission${priv ? ', private folders: add --all to include them' : ''})`);

  if (!now.complete) return 130;
  await saveScan(dir, now);
  return 0;
}

/** The ten largest folders, naming the deepest one that holds most of each. */
function biggest(folders: Record<string, { bytes: number }>, root: string): [string, number][] {
  const paths = Object.keys(folders).sort((a, b) => folders[b]!.bytes - folders[a]!.bytes);
  const chosen: [string, number][] = [];
  for (const path of paths) {
    if (chosen.length === 10) break;
    const { bytes } = folders[path]!;
    const depth = path.slice(root.length).split('/').length - 1;
    const tooBroad = depth < 2 && paths.some(other => other !== path && inside(other, path));
    const heldByChild = paths.some(other => other !== path && inside(other, path) && folders[other]!.bytes >= 0.8 * bytes);
    if (tooBroad || heldByChild || chosen.some(([done]) => inside(path, done))) continue;
    chosen.push([path, bytes]);
  }
  return chosen;
}
