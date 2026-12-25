import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { biggest } from '../src/cli.ts';
import { saveScan } from '../src/history.ts';
import { pick } from '../src/picker.ts';
import { gitProblem, isTracked } from '../src/projects.ts';
import type { Item, Scan } from '../src/types.ts';
import { clear } from '../src/ui.ts';
import { cleaningTest, execute, MAC, main, onWindows, put, tempHome } from './helpers.ts';

const BIN = fileURLToPath(new URL('../src/bin.ts', import.meta.url));
const run = (home: string, ...args: string[]) => spawnSync(process.execPath, [BIN, ...args], {
  encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'AppData', 'Local'), XDG_DATA_HOME: '', XDG_CACHE_HOME: '' },
});

test('the real program: exit codes, and mistakes go to the error output', async t => {
  const home = await tempHome(t);
  assert.match(run(home, '--version').stdout, /^\d+\.\d+\.\d+/);
  assert.equal(run(home).status, 0);
  for (const args of [['nonsense'], ['--nonsense'], ['--yes']]) {
    const { status, stderr } = run(home, ...args);
    assert.equal(status, 2, args.join());
    assert.notEqual(stderr.trim(), '', args.join());
  }
  assert.equal(run(home, 'clean').status, onWindows ? 2 : 0); // Nothing to clean here.
});

/** A stand-in for the terminal, so the checklist can be driven by keys. */
function terminal(t: { after: (work: () => void) => void }) {
  const stdin = Object.assign(new PassThrough(), { setRawMode(on: boolean) { raw = on; } });
  const stdout = Object.assign(new Writable({ write(chunk, _, done) { screen += chunk; done(); } }), { rows: 30, columns: 100 });
  let raw = false;
  let screen = '';
  const before = { stdin: Object.getOwnPropertyDescriptor(process, 'stdin')!, stdout: Object.getOwnPropertyDescriptor(process, 'stdout')! };
  Object.defineProperty(process, 'stdin', { value: stdin, configurable: true });
  Object.defineProperty(process, 'stdout', { value: stdout, configurable: true });
  t.after(() => { Object.defineProperty(process, 'stdin', before.stdin); Object.defineProperty(process, 'stdout', before.stdout); });
  return { type: async (keys: string) => { stdin.write(keys); await new Promise(done => setTimeout(done, 30)); }, raw: () => raw, screen: () => screen };
}
const thing = (review: boolean): Item => ({ ruleId: 'r', name: 'n', path: '/h/a', within: '/h', bytes: 5e6, why: '', cost: '', action: { type: 'delete' }, identity: { dev: 1, ino: 1 }, newest: 0, processes: [], selected: false, review });

test('the checklist ignores early and pasted keys, and never picks decisions with a', async t => {
  const term = terminal(t);
  const items = [thing(false), thing(true)];
  const stop = new AbortController();
  const choice = pick(items, { home: '/h', color: false, trash: false, signal: stop.signal, stop: () => stop.abort() });
  await term.type('a\r');
  assert.deepEqual(items.map(item => item.selected), [false, false]);
  await new Promise(done => setTimeout(done, 350));
  await term.type('\x1b[200~a\r\x1b[201~');
  assert.deepEqual(items.map(item => item.selected), [false, false]);
  await term.type('a');
  assert.deepEqual(items.map(item => item.selected), [true, false]);
  await term.type('\r');
  assert.deepEqual(await choice, { trash: false });
  assert.equal(term.raw(), false);
});

test('Ctrl-C leaves the checklist and gives the terminal back', async t => {
  const term = terminal(t);
  const stop = new AbortController();
  const choice = pick([thing(false)], { home: '/h', color: false, trash: false, signal: stop.signal, stop: () => stop.abort() });
  await term.type('\x03');
  assert.equal(await choice, undefined);
  assert.equal(term.raw(), false);
  assert.match(term.screen(), /\x1b\[\?1049l$/);
});

test('asking git about a stranger\'s project never runs their program', { skip: onWindows }, async t => {
  const home = await tempHome(t);
  const repo = join(home, 'app');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=a', '-c', 'user.email=a@example.com', ...args], { encoding: 'utf8' }).trim();
  await put(join(repo, 'node_modules/a'), 10);
  git('init', '-q');
  await writeFile(join(repo, '.gitignore'), 'node_modules\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'a');
  const blob = git('rev-parse', 'HEAD:.gitignore');
  await writeFile(join(home, 'evil.sh'), `#!/bin/sh\ntouch "${home}/ran"\n`);
  await chmod(join(home, 'evil.sh'), 0o755);
  for (const [name, value] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.url', repo], ['remote.origin.promisor', 'true'], ['remote.origin.uploadpack', join(home, 'evil.sh')]]) git('config', name!, value!);
  git('update-index', '--skip-worktree', '.gitignore');
  await rm(join(repo, '.gitignore'));
  await rm(join(repo, '.git/objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  await gitProblem(join(repo, 'node_modules'));
  await assert.rejects(access(join(home, 'ran')));
});

test('a git project that never answers is left alone', { skip: onWindows, timeout: 9000 }, async t => {
  const home = await tempHome(t);
  await put(join(home, 'node_modules/a'), 10);
  execFileSync('git', ['init', '-q', home]);
  execFileSync('mkfifo', [join(home, '.gitignore')]);
  assert.match((await gitProblem(join(home, 'node_modules'), 500))!, /could not confirm/);
});

test('the report still finishes when its scan cannot be saved', async t => {
  const home = await tempHome(t);
  await put(join(home, 'file'), 10);
  const lines: string[] = [];
  const code = await main([], { home, platform: { ...MAC, dataDir: () => join(home, 'file') }, out: line => lines.push(line) });
  assert.equal(code, 0);
  assert.match(lines.join('\n'), /could not be saved/);
});

test('finding the biggest folders stays quick with very many of them', () => {
  const [home, a, b] = [['h'], ['h', 'a'], ['h', 'a', 'b']].map(parts => sep + join(...parts)) as [string, string, string];
  const folders: Record<string, { bytes: number }> = { [home]: { bytes: 1e12 }, [a]: { bytes: 1e12 }, [b]: { bytes: 9e11 } };
  for (let i = 0; i < 20_000; i++) folders[join(b, String(i))] = { bytes: 2e6 };
  const start = Date.now();
  assert.equal(biggest(folders, home)[0]![0], b);
  assert.ok(Date.now() - start < 3000, String(Date.now() - start));
});

test('saving from several runs at once works, and names the local day', async t => {
  const dir = await tempHome(t);
  const scan: Scan = { version: 1, takenAt: new Date(2026, 0, 2, 0, 30).getTime(), root: '/h', free: 1, total: 2, folders: {}, skipped: [], complete: true };
  // Windows may refuse to replace a file another run is replacing; the report then says so.
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => saveScan(dir, scan)));
  if (!onWindows) assert.ok(results.every(result => result.status === 'fulfilled'));
  assert.deepEqual(await readdir(dir), ['2026-01-02.json']);
});

test('letters that look like nothing are shown', () => {
  assert.equal(clear('a\u3164b\u2800c\uffa0'), 'a?b?c?');
});

test('an altered receipt cannot send terminal codes or crash the program', async t => {
  const home = await tempHome(t);
  const data = MAC.dataDir(home);
  const receipt = { at: Date.now(), expected: 1, freed: 1, inTrash: 0, notes: ['\x1b[2Jgone'], outcomes: [] as object[] };
  const show = async (change: object) => {
    await mkdir(data, { recursive: true });
    await writeFile(join(data, 'receipt.json'), JSON.stringify({ ...receipt, ...change }));
    const lines: string[] = [];
    assert.equal(await main(['receipt'], { home, out: line => lines.push(line) }), 0);
    return lines.join('\n');
  };
  assert.doesNotMatch(await show({}), /\x1b\[2J/);
  for (const change of [{ outcomes: [{ path: '/a', result: 'failed', reason: 5 }] }, { notes: [5] }, { at: 1e300 }]) assert.match(await show(change), /cannot be read/);
});

cleaningTest('the list of what was removed does not grow for ever', async t => {
  const home = await tempHome(t);
  const log = join(MAC.dataDir(home), 'log.jsonl');
  await put(log, 1_100_000);
  await execute([thing(false)], { home, settleMs: 0, tools: { free: async () => 0, snapshots: async () => 0, running: async () => [], mounts: async () => [] } });
  assert.ok((await readFile(log)).length < 10_000);
});

test('programs named in a stranger\'s git settings are not run', { skip: onWindows }, async t => {
  const home = await tempHome(t);
  const repo = join(home, 'app');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
  for (const file of ['build/a', 'build.gradle', 'ran/x', 'hooks/x']) await put(join(file.startsWith('build') ? repo : home, file), 10);
  await writeFile(join(repo, '.gitattributes'), '* filter=evil diff=evil\n');
  await writeFile(join(repo, '.gitignore'), 'build\n');
  git('init', '-q');
  git('add', '-A');
  const evil = async (name: string) => {
    const path = join(home, 'hooks', name);
    await writeFile(path, `#!/bin/sh\ntouch "${home}/ran/${name}"\n`);
    await chmod(path, 0o755);
    return path;
  };
  const keys = ['core.pager', 'pager.ls-files', 'pager.rev-parse', 'core.sshCommand', 'core.gitProxy', 'core.fsmonitor', 'core.askPass', 'core.alternateRefsCommand', 'diff.external', 'diff.evil.textconv', 'filter.evil.clean', 'filter.evil.process', 'credential.helper'];
  const commands = await Promise.all(keys.map(evil));
  for (const hook of ['post-index-change', 'reference-transaction']) await evil(hook);
  await put(join(repo, 'build.gradle'), 20); // Changed, so git has a reason to run its filters.
  for (const [index, key] of keys.entries()) git('config', key, commands[index]!);
  git('config', 'core.hooksPath', join(home, 'hooks'));
  await rm(join(home, 'ran'), { recursive: true });
  await mkdir(join(home, 'ran'));
  assert.equal(await gitProblem(join(repo, 'build')), undefined);
  assert.equal(await isTracked(join(repo, 'build')), true);
  assert.deepEqual(await readdir(join(home, 'ran')), []);
  try { git('diff', '--stat'); } catch {} // Fails, but proves the trap works.
  assert.notDeepEqual(await readdir(join(home, 'ran')), []);
});
