import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { execute, lastReceipt, type ExecuteOptions } from './execute.ts';
import { compare, dataDir, estimateGrowth, inside, loadScans, pickBaseline, saveScan } from './history.ts';
import { plan, type PlanOptions } from './plan.ts';
import { KINDS } from './projects.ts';
import { RULES } from './rules.ts';
import { scan } from './scan.ts';
import type { Growth, Item, Plan, Receipt } from './types.ts';
import { bar, clear, count, painter, size, total } from './ui.ts';

export type Io = {
  home: string;
  out: (line: string) => void;
  /** Missing when nobody is at the keyboard. */
  ask?: (question: string) => Promise<string>;
  /** Full-screen checklist. Changes `selected`; false means the person left. */
  pick?: (items: Item[], trash: boolean) => Promise<boolean>;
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
  --trash              Move items to the Trash instead of deleting them permanently
  --rule <name>        Only this kind of item (repeat for more)
  --yes                Do not ask; needs --rule. Items that need your decision are never included

Rules: `;

const REVIEW_ONLY = ['app-caches', 'app-leftovers', 'installers', 'large-files', ...RULES.filter(rule => rule.review).map(rule => rule.id)];
const RULE_IDS = [...new Set([...RULES, ...KINDS].map(rule => rule.id).concat(REVIEW_ONLY))];

const DAY = 86_400_000;

const date = (time: number): string => new Date(time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export function show(path: string, home: string): string {
  const short = inside(path, home) ? `~${path.slice(home.length)}` : path;
  return clear(short);
}

export async function main(argv: string[], given: Io): Promise<number> {
  const { progress } = given;
  const io: Io = { ...given, progress: progress && (text => progress(clear(text))) };
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: { all: { type: 'boolean' }, yes: { type: 'boolean' }, trash: { type: 'boolean' }, rule: { type: 'string', multiple: true }, help: { type: 'boolean', short: 'h' } },
    });
  } catch (error) {
    io.out((error as Error).message);
    return 2;
  }
  const { values, positionals } = parsed;
  const paint = painter(io.color ?? false);
  io.out(`${paint.bold('diskalibi')}: every file needs an alibi`);
  io.out(`${paint.dim('by Nerojust')}\n`);
  if (values.help) {
    io.out(HELP + RULE_IDS.join(', '));
    return 0;
  }
  if ((io.uid ?? process.getuid?.()) === 0) {
    io.out('Run diskalibi without sudo. It never needs administrator access.');
    return 2;
  }
  const [command = 'why', ...extra] = positionals;
  if (!['why', 'clean', 'receipt'].includes(command) || extra.length) {
    io.out(`Unknown command: ${positionals.join(' ')}\n\n${HELP}${RULE_IDS.join(', ')}`);
    return 2;
  }
  if (command !== 'clean' && (values.yes || values.rule || values.trash)) {
    io.out('--yes, --rule and --trash only work with: diskalibi clean');
    return 2;
  }
  if (command === 'receipt') {
    const receipt = await lastReceipt(io.home);
    if (receipt) printReceipt(receipt, io);
    else io.out('No cleanup yet. Start with: diskalibi clean');
    return 0;
  }
  if (command === 'clean') return clean({ all: values.all ?? false, yes: values.yes ?? false, trash: values.trash ?? false, only: values.rule ?? [] }, io);
  return why(values.all ?? false, io);
}

const PERSONAL = 'Desktop, Documents, Downloads, Movies and Music';
const isYes = (answer: string): boolean => /^y(es)?$/i.test(answer.trim());

async function clean({ all, yes, trash, only }: { all: boolean; yes: boolean; trash: boolean; only: string[] }, io: Io): Promise<number> {
  const unknown = only.find(id => !RULE_IDS.includes(id));
  if (unknown !== undefined) {
    io.out(`Unknown rule: ${unknown}\nRules: ${RULE_IDS.join(', ')}`);
    return 2;
  }
  if (yes && !only.length) {
    io.out('--yes needs at least one --rule, so nothing is removed by surprise.');
    return 2;
  }
  const review = yes && only.find(id => REVIEW_ONLY.includes(id));
  if (review) {
    io.out(`${review} needs your decision, so it cannot be used with --yes.`);
    return 2;
  }

  if (!all && !yes && io.ask) {
    all = isYes(await io.ask(`Also search ${PERSONAL}? macOS may ask you to allow it. (y/N) `));
  }
  const found = await plan({ home: io.home, all, trash, signal: io.signal, progress: io.progress, ...io.overrides?.plan });
  if (io.signal?.aborted) return stopped(io);
  const paint = painter(io.color ?? false);
  const items = only.length ? found.items.filter(item => only.includes(item.ruleId)) : found.items;
  const picking = Boolean(!yes && io.pick && io.ask && items.length);
  if (picking) printSkipped(found.skipped, 5, io);
  else printPlan(items, found.skipped, io);
  if (!all) io.out(`\n${PERSONAL} were not searched. Add --all to include them.`);
  else io.out('\nIf iCloud syncs your Desktop and Documents, removing items there removes them from your other devices too.');
  if (found.blocked.length) {
    io.out(`\nmacOS did not allow searching: ${found.blocked.slice(0, 5).map(path => show(path, io.home)).join(', ')}${found.blocked.length > 5 ? ` and ${found.blocked.length - 5} more` : ''}`);
    io.out('To include them, give your terminal app Full Disk Access in System Settings, then reopen it and run this again.');
    if (!yes && io.ask && io.openSettings && isYes(await io.ask('Open System Settings there now? (y/N) '))) {
      await io.openSettings().catch(() => io.out('Could not open it. Go to Privacy & Security, then Full Disk Access.'));
    }
  }
  if (!items.length) return 0;

  if (!yes) {
    if (!io.ask) {
      io.out('\nNothing was removed. Run this in a terminal to choose, or use --yes with --rule.');
      return 2;
    }
    const confirm = () => {
      const ticked = items.filter(item => item.selected);
      const what = `${count(ticked)} (${size(total(ticked))})`;
      return trash ? `Move ${what} to the Trash? (y/N) ` : `${paint.red(paint.bold(`Permanently delete ${what}?`))} This cannot be undone. (y/N) `;
    };
    if (picking) {
      const go = await io.pick!(items, trash);
      if (io.signal?.aborted) return stopped(io);
      if (!go) {
        io.out('\nNothing was removed.');
        return 0;
      }
      printChosen(items.filter(item => item.selected), io);
    }
    while (items.some(item => item.selected) || !picking) {
      const hint = picking ? '\n' : '\nNothing has been removed yet. Type a number to tick or untick an item.\n';
      const answer = (await io.ask(hint + confirm())).trim();
      if (io.signal?.aborted) return stopped(io);
      if (isYes(answer)) break;
      if (picking || !/^\d+$/.test(answer)) {
        io.out('Nothing was removed.');
        return 0;
      }
      const item = items[Number(answer) - 1];
      if (item) item.selected = !item.selected;
      io.out(item ? line(item, Number(answer) - 1) : `There is no item ${answer}.`);
    }
  }
  const chosen = items.filter(item => item.selected);
  if (!chosen.length) {
    io.out('Nothing was ticked, so nothing was removed.');
    return 0;
  }
  const receipt = await execute(chosen, { home: io.home, signal: io.signal, progress: io.progress, ...io.overrides?.execute });
  io.out('');
  printReceipt(receipt, io);
  if (io.signal?.aborted) return 130;
  return receipt.outcomes.some(outcome => outcome.result === 'failed') ? 1 : 0;
}

function stopped(io: Io): number {
  io.out('Stopped. Nothing was removed.');
  return 130;
}

/** A last look at the choice. Everything that cannot be rebuilt is always listed in full. */
function printChosen(items: Item[], io: Io): void {
  const paint = painter(io.color ?? false);
  const row = (item: Item) => io.out(`  ${size(item.bytes).padStart(8)}  ${show(item.path, io.home)}`);
  const review = items.filter(item => item.review);
  const safe = items.filter(item => !item.review);
  if (review.length) io.out(`\n${paint.yellow(paint.bold(`You chose ${count(review)} that needed your decision`))}`);
  for (const item of review) {
    row(item);
    io.out(paint.yellow(`            ${clear(item.cost)}`));
  }
  if (safe.length) io.out(`\n${paint.bold(`You chose ${count(safe)} that can be rebuilt`)}`);
  safe.slice(0, 12).forEach(row);
  if (safe.length > 12) {
    const kinds = Map.groupBy(safe.slice(12), item => item.name.split(':')[0]!);
    io.out(paint.dim(`  ...and ${safe.length - 12} more: ${[...kinds].map(([kind, list]) => `${list.length} ${clear(kind)}`).join(', ')}`));
  }
}

function line(item: Item, index: number): string {
  return `${String(index + 1).padStart(3)} [${item.selected ? 'x' : ' '}] ${size(item.bytes).padEnd(9)} ${clear(item.name)}`;
}

function printPlan(items: Item[], skipped: Plan['skipped'], io: Io): void {
  const print = (item: Item) => {
    io.out(`${line(item, items.indexOf(item))}\n        ${show(item.path, io.home)}\n        ${clear(`${item.why}. ${item.cost}.`)}`);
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
  for (const note of receipt.notes) io.out(`  ${note}`);
  for (const { result, path, reason } of receipt.outcomes) {
    if (result === 'failed' || result === 'skipped') io.out(`  ${result === 'failed' ? paint.red('Could not remove') : paint.yellow('Left alone')}: ${show(path, io.home)} (${clear(reason ?? 'unknown reason')})`);
  }
}

async function why(all: boolean, io: Io): Promise<number> {
  const dir = join(dataDir(io.home), 'scans');
  const history = await loadScans(dir);
  const now = await scan({
    home: io.home, all, signal: io.signal,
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
    io.out(`\n${paint.bold('Added in the last 7 days')} ${paint.dim('(estimate, from file creation dates)')}`);
    list(estimateGrowth(now));
  }

  io.out(`\n${paint.bold('Biggest folders')}`);
  const top = biggest(now.folders, now.root);
  for (const [path, bytes] of top) io.out(`  ${size(bytes).padStart(9)}  ${paint.cyan(bar(bytes / top[0]![1], 12))}  ${show(path, now.root)}`);

  const missed = Math.max(0, now.total - now.free - (now.folders[now.root]?.bytes ?? 0));
  const priv = now.skipped.some(skip => skip.reason === 'private');
  io.out(`\nNot examined: ${size(missed)} (system files, folders without permission${priv ? ', private folders: add --all to include them' : ''})`);
  if (now.skipped.some(skip => skip.reason === 'permission')) io.out('To see more, give your terminal app Full Disk Access in System Settings > Privacy & Security.');
  io.out(`\nSee what you can remove: ${paint.bold('diskalibi clean')}`);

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
