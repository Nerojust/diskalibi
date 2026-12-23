import { readFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { execute, lastReceipt, type ExecuteOptions } from './execute.ts';
import { compare, estimateGrowth, inside, isBroad, loadScans, pickBaseline, saveScan } from './history.ts';
import { plan, type PlanOptions } from './plan.ts';
import { KINDS } from './projects.ts';
import { mac, thisPlatform, type Platform } from './platform.ts';
import { scan } from './scan.ts';
import type { Growth, Item, Plan, Receipt } from './types.ts';
import { bar, clear, count, painter, size, total } from './ui.ts';

export type Io = {
  home: string;
  platform?: Platform;
  out: (line: string) => void;
  /** Where mistakes in how it was called are reported. */
  err?: (line: string) => void;
  /** Missing when nobody is at the keyboard. */
  ask?: (question: string) => Promise<string>;
  /** Full-screen checklist. Sets `selected` and says where items go; undefined means the person left. */
  pick?: (items: Item[], trash: boolean, noTrash: boolean) => Promise<{ trash: boolean } | undefined>;
  progress?: (text: string) => void;
  signal?: AbortSignal;
  color?: boolean;
  /** The user's number; 0 is the administrator. */
  uid?: number;
  /** Opens the Full Disk Access page of System Settings. */
  openSettings?: () => Promise<void>;
  overrides?: { plan?: Partial<PlanOptions>; execute?: Partial<ExecuteOptions> };
};

const HELP = `  diskalibi            Show what grew and what is biggest
  diskalibi clean      Sweep for everything you could remove, then ask
  diskalibi receipt    Show what the last cleanup really freed

  --all                Include Desktop, Documents, Downloads and other private folders
  --trash              Move to the Trash instead of deleting permanently (or press t in the list)
  --rule <name>        Only this kind of item (repeat for more)
  --yes                Do not ask; needs --rule. Items that need your decision are never included
  --version            Show the version, for bug reports

Rules: `;

/** Said before anything else, because older versions fail in confusing ways. */
export function nodeProblem(version: string, system: string = process.platform, uv = process.versions.uv): string | undefined {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  // Some versions misread which disk a folder is on, which could hide OneDrive folders: https://github.com/libuv/libuv/pull/4696
  const [uvMajor = 0, uvMinor = 0] = uv.split('.').map(Number);
  if (system === 'win32' && major > 22 && uvMajor === 1 && uvMinor < 51) return `Node ${version} can miss folders on Windows. Get 24.2 or newer from https://nodejs.org`;
  return major > 22 || (major === 22 && minor >= 18) ? undefined : `diskalibi needs Node 22.18 or newer, and this is ${version}. Get a newer one from https://nodejs.org`;
}

const reviewOnly = ({ rules, hasLeftovers }: Platform): string[] => ['app-caches', ...(hasLeftovers ? ['app-leftovers'] : []), 'installers', 'large-files', ...rules.filter(rule => rule.review).map(rule => rule.id)];
const ruleIds = (platform: Platform): string[] => [...new Set([...platform.rules, ...KINDS].map(rule => rule.id).concat(reviewOnly(platform)))];

const NOT_READY = 'Cleaning is not ready on Windows yet.';
const help = (platform: Platform): string => (platform.cleans ? HELP + ruleIds(platform).join(', ') : `  diskalibi            Show what grew and what is biggest

  --all                Include Desktop, Documents, Downloads and other private folders
  --version            Show the version, for bug reports

${NOT_READY}`);

const DAY = 86_400_000;

const date = (time: number): string => new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export function show(path: string, home: string): string {
  const short = inside(path, home) ? `~${path.slice(home.length)}` : path;
  return clear(short);
}

export async function main(argv: string[], given: Io): Promise<number> {
  const { progress } = given;
  const io: Io = { ...given, progress: progress && (text => progress(clear(text))) };
  const fail = io.err ?? io.out;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: { all: { type: 'boolean' }, yes: { type: 'boolean' }, trash: { type: 'boolean' }, rule: { type: 'string', multiple: true }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' } },
    });
  } catch (error) {
    fail(clear((error as Error).message));
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.out(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version);
    return 0;
  }
  let platform: Platform;
  try {
    platform = io.platform ??= thisPlatform();
  } catch (error) {
    fail((error as Error).message);
    return 2;
  }
  const paint = painter(io.color ?? false);
  io.out(`${paint.bold('diskalibi')}: every file needs an alibi`);
  io.out(`${paint.dim('by Nerojust')}\n`);
  if (values.help) {
    io.out(help(platform));
    return 0;
  }
  if ((io.uid ?? process.getuid?.()) === 0) {
    fail('Run diskalibi without sudo. It never needs administrator access.');
    return 2;
  }
  const [command = 'why', ...extra] = positionals;
  if (!['why', 'clean', 'receipt'].includes(command) || extra.length) {
    fail(`Unknown command: ${clear(positionals.join(' '))}\n\n${help(platform)}`);
    return 2;
  }
  if (command !== 'clean' && (values.yes || values.rule || values.trash)) {
    fail(platform.cleans ? '--yes, --rule and --trash only work with: diskalibi clean' : NOT_READY);
    return 2;
  }
  if (command === 'receipt') {
    const receipt = await lastReceipt(io.home, platform);
    if (receipt) printReceipt(receipt, io);
    else io.out(platform.cleans ? 'No cleanup yet, or its receipt cannot be read. Start with: diskalibi clean' : `No cleanup yet. ${NOT_READY}`);
    return 0;
  }
  if (command === 'clean' && !platform.cleans) {
    io.out(`${NOT_READY} Nothing was removed.`);
    return 2;
  }
  if (command === 'clean') return clean({ all: values.all ?? false, yes: values.yes ?? false, trash: values.trash ?? false, only: values.rule ?? [] }, io);
  return why(values.all ?? false, io);
}

const list = (names: string[]): string => `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const isYes = (answer: string): boolean => /^y(es)?$/i.test(answer.trim());

async function clean({ all, yes, trash, only }: { all: boolean; yes: boolean; trash: boolean; only: string[] }, io: Io): Promise<number> {
  const { platform = thisPlatform() } = io;
  const unknown = only.find(id => !ruleIds(platform).includes(id));
  if (unknown !== undefined) {
    const elsewhere = platform.id !== 'mac' && ruleIds(mac).includes(unknown);
    io.out(`${elsewhere ? `${unknown} is not for this system` : `Unknown rule: ${unknown}`}\nRules: ${ruleIds(platform).join(', ')}`);
    return 2;
  }
  if (yes && !only.length) {
    io.out('--yes needs at least one --rule, so nothing is removed by surprise.');
    return 2;
  }
  const review = yes && only.find(id => reviewOnly(platform).includes(id));
  if (review) {
    io.out(`${review} needs your decision, so it cannot be used with --yes.`);
    return 2;
  }

  const problem = await platform.homeProblem?.(io.home);
  if (problem) {
    io.out(`Nothing can be cleaned here: ${problem}.`);
    return 2;
  }

  const noTrash = platform.hasTrash ? !await platform.hasTrash() : false;
  if (trash && noTrash) {
    io.out('This computer has no Trash that diskalibi can use, so nothing was removed. Without --trash, items are deleted permanently.');
    return 2;
  }

  const isMac = platform.id === 'mac';
  const personal = list(platform.personal);
  if (!all && !yes && io.ask) {
    all = isYes(await io.ask(`Also search ${personal}? ${isMac ? 'macOS may ask you to allow it. ' : ''}(y/N) `));
  }
  const found = await plan({ home: io.home, platform, all, signal: io.signal, progress: io.progress, ...io.overrides?.plan });
  if (io.signal?.aborted) return stopped(io);
  const paint = painter(io.color ?? false);
  const items = only.length ? found.items.filter(item => only.includes(item.ruleId)) : found.items;
  const { ask, pick } = io;
  if (!yes && ask && pick && items.length) printSkipped(found.skipped, 5, io);
  else printPlan(items, found.skipped, io);
  if (!all) io.out(`\n${personal} were not searched. Add --all to include them.`);
  else if (isMac) io.out('\nIf iCloud syncs your Desktop and Documents, removing items there removes them from your other devices too.');
  if (found.blocked.length) {
    io.out(`\n${isMac ? 'macOS did not allow searching' : 'You do not have permission to search'}: ${found.blocked.slice(0, 5).map(path => show(path, io.home)).join(', ')}${found.blocked.length > 5 ? ` and ${found.blocked.length - 5} more` : ''}`);
    if (isMac) io.out('To include them, give your terminal app Full Disk Access in System Settings, then reopen it and run this again.');
    if (isMac && !yes && io.ask && io.openSettings && isYes(await io.ask('Open System Settings there now? (y/N) '))) {
      await io.openSettings().catch(() => io.out('Could not open it. Go to Privacy & Security, then Full Disk Access.'));
    }
  }
  if (!items.length) return 0;

  if (yes) {
    for (const item of items) item.selected = !item.review;
  } else {
    if (!ask || !pick) {
      io.out('\nNothing was removed. Run this in a terminal to choose, or use --yes with --rule.');
      return 2;
    }
    const choice = await pick(items, trash, noTrash);
    if (io.signal?.aborted) return stopped(io);
    const ticked = items.filter(item => item.selected);
    if (!choice || !ticked.length) {
      io.out('\nNothing was removed.');
      return 0;
    }
    trash = choice.trash;
    printChosen(ticked, io);
    const what = `${count(ticked)} (${size(total(ticked))})`;
    const answer = await ask(trash
      ? `\n${paint.bold(`Move ${what} to the Trash?`)} The space comes back when you empty it. (y/N) `
      : `\n${paint.red(paint.bold(`Permanently delete ${what}?`))} This cannot be undone. (y/N) `);
    if (io.signal?.aborted) return stopped(io);
    if (!isYes(answer)) {
      io.out('Nothing was removed.');
      return 0;
    }
  }
  const chosen = items.filter(item => item.selected).map((item): Item => (trash ? { ...item, action: { type: 'trash' } } : item));
  if (!chosen.length) {
    io.out('Nothing matched, so nothing was removed.');
    return 0;
  }
  const receipt = await execute(chosen, { home: io.home, platform, signal: io.signal, progress: io.progress, ...io.overrides?.execute });
  io.out('');
  printReceipt(receipt, io);
  if (io.signal?.aborted) return 130;
  return receipt.outcomes.some(outcome => outcome.result === 'failed') ? 1 : 0;
}

function stopped(io: Io): number {
  io.out('Stopped. Nothing was removed.');
  return 130;
}

/** A last look at every chosen item. Those that cannot be rebuilt come last, next to the question. */
function printChosen(items: Item[], io: Io): void {
  const paint = painter(io.color ?? false);
  const row = (item: Item) => io.out(`  ${size(item.bytes).padStart(8)}  ${show(item.path, io.home)}`);
  const review = items.filter(item => item.review);
  const safe = items.filter(item => !item.review);
  if (safe.length) io.out(`\n${paint.bold(`You chose ${count(safe)} that can be rebuilt`)}`);
  safe.forEach(row);
  if (review.length) io.out(`\n${paint.yellow(paint.bold(`You chose ${count(review)} that needed your decision`))}`);
  for (const item of review) {
    row(item);
    io.out(paint.yellow(`            ${clear(item.cost)}`));
  }
}

function line(item: Item, index: number): string {
  return `${String(index + 1).padStart(3)}  ${size(item.bytes).padEnd(9)} ${clear(item.name)}`;
}

function printPlan(items: Item[], skipped: Plan['skipped'], io: Io): void {
  const print = (item: Item) => {
    io.out(`${line(item, items.indexOf(item))}\n     ${show(item.path, io.home)}\n     ${clear(`${item.why}. ${item.cost}.`)}`);
  };
  const safe = items.filter(item => !item.review);
  const review = items.filter(item => item.review);
  if (!items.length) io.out('Found nothing to remove.');
  if (safe.length) io.out(`Can be rebuilt (${size(total(safe))})`);
  safe.forEach(print);
  if (review.length) io.out(`${safe.length ? '\n' : ''}Needs your decision (${size(total(review))})`);
  review.forEach(print);
  printSkipped(skipped, 15, io);
}

function printSkipped(skipped: Plan['skipped'], most: number, io: Io): void {
  const paint = painter(io.color ?? false);
  if (skipped.length) io.out(`\n${paint.bold('Left alone')}`);
  for (const { name, reason, bytes } of skipped.slice(0, most)) io.out(`  ${(bytes ? size(bytes) : '').padStart(8)}  ${clear(name)}: ${paint.dim(clear(reason))}`);
  if (skipped.length > most) io.out(paint.dim(`  ...and ${skipped.length - most} more`));
}

function printReceipt(receipt: Receipt, io: Io): void {
  const paint = painter(io.color ?? false);
  io.out(paint.bold(`Receipt, ${new Date(receipt.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`));
  io.out(paint.green(`  Expected ${size(receipt.expected)}, measured ${size(Math.max(0, receipt.freed))} freed now`));
  if (receipt.inTrash) io.out(`  ${size(receipt.inTrash)} more when you empty the Trash`);
  for (const note of receipt.notes) io.out(`  ${clear(note)}`);
  for (const { result, path, reason } of receipt.outcomes) {
    if (result === 'failed' || result === 'skipped') io.out(`  ${result === 'failed' ? paint.red('Could not remove') : paint.yellow('Left alone')}: ${show(path, io.home)} (${clear(reason ?? 'unknown reason')})`);
  }
}

export async function why(all: boolean, io: Io, look = scan): Promise<number> {
  const { platform = thisPlatform() } = io;
  const dir = join(platform.dataDir(io.home), 'scans');
  const history = await loadScans(dir);
  const now = await look({
    home: io.home, platform, all, signal: io.signal,
    onProgress: files => io.progress?.(`Scanning... ${files.toLocaleString('en')} files`),
  });
  io.progress?.('');
  const paint = painter(io.color ?? false);
  const used = 1 - now.free / now.total;
  const tone = used > 0.9 ? paint.red : used > 0.75 ? paint.yellow : paint.green;
  io.out(`${paint.bold(`Free: ${size(now.free)}`)} of ${size(now.total)}  ${tone(bar(used, 24))} ${Math.round(used * 100)}% full`);

  const list = (growth: Growth[]) => {
    if (!growth.length) io.out('  Nothing grew by 100 MB or more');
    for (const { path, bytes } of growth.slice(0, 10)) io.out(`  ${paint.yellow(`+${size(bytes)}`.padStart(9))}  ${show(path, now.root)}`);
  };
  const baseline = pickBaseline(history, now.takenAt);
  if (!now.complete) {
    io.out('Scan stopped early, so these results are incomplete.');
  } else if (baseline) {
    io.out(`\n${paint.bold(`Grew since ${date(baseline.takenAt)}`)}`);
    list(compare(baseline, now));
  }
  if (!baseline || now.takenAt - baseline.takenAt < DAY) {
    io.out(`\n${paint.bold('Added in the last 7 days')} ${now.undated ? '' : paint.dim('(estimate, from file creation dates)')}`);
    if (now.undated) io.out('  This disk does not record when files were created, so run diskalibi again in a few days to compare.');
    else list(estimateGrowth(now));
  }

  io.out(`\n${paint.bold('Biggest folders')}`);
  const top = biggest(now.folders, now.root);
  for (const [path, bytes] of top) io.out(`  ${size(bytes).padStart(9)}  ${paint.cyan(bar(bytes / top[0]![1], 12))}  ${show(path, now.root)}`);

  const missed = Math.max(0, now.total - now.free - (now.folders[now.root]?.bytes ?? 0));
  const priv = now.skipped.some(skip => skip.reason === 'private');
  io.out(`\nNot examined: ${size(missed)} (system files, folders without permission${priv ? ', private folders: add --all to include them' : ''})`);
  if (platform.id === 'mac' && now.skipped.some(skip => skip.reason === 'permission')) io.out('To see more, give your terminal app Full Disk Access in System Settings > Privacy & Security.');
  io.out(platform.cleans ? `\nSee what you can remove: ${paint.bold('diskalibi clean')}` : `\n${NOT_READY}`);

  if (!now.complete) return 130;
  // A full disk is exactly when people run this.
  await saveScan(dir, now).catch(() => io.out('\nThis scan could not be saved, so the next one cannot be compared with it.'));
  return 0;
}

/** The ten largest folders, naming the deepest one that holds most of each. */
export function biggest(folders: Record<string, { bytes: number }>, root: string): [string, number][] {
  const paths = Object.keys(folders).sort((a, b) => folders[b]!.bytes - folders[a]!.bytes);
  const chosen: [string, number][] = [];
  for (const path of paths) {
    if (chosen.length === 10) break;
    if (chosen.some(([done]) => inside(path, done))) continue; // First, because it is quick.
    const { bytes } = folders[path]!;
    const depth = path.slice(root.length).split(sep).length - 1;
    const tooBroad = (depth < 2 || isBroad(path, root)) && paths.some(other => other !== path && inside(other, path));
    const heldByChild = paths.some(other => other !== path && inside(other, path) && folders[other]!.bytes >= 0.8 * bytes);
    if (tooBroad || heldByChild) continue;
    chosen.push([path, bytes]);
  }
  return chosen;
}
