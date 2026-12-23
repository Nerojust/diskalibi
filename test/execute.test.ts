import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, chmod, link, lstat, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type Tools } from '../src/execute.ts';
import type { Platform } from '../src/platform.ts';
import { measure, projectAge } from '../src/scan.ts';
import type { Action, Item } from '../src/types.ts';
import { cleaningTest as test, execute, lastReceipt, MAC, macOnly, MB, put, tempHome } from './helpers.ts';

const exists = (path: string) => access(path).then(() => true, () => false);

async function item(path: string, type: Action['type'] = 'delete', bytes = 2 * MB): Promise<Item> {
  await put(join(path, 'file'), bytes);
  const { dev, ino } = await lstat(path);
  const { newest } = await measure(path);
  const action: Action = type === 'command' ? { type, argv: ['tool', 'clean'] } : { type };
  return { ruleId: 'r', name: 'n', path, within: dirname(path), bytes, why: '', cost: '', action, identity: { dev, ino }, selected: true, review: false, upTo: false, newest, processes: [] };
}

const tools = (readings: number[] = [0], extra: Partial<Tools> = {}): Partial<Tools> => ({
  free: async () => (readings.length > 1 ? readings.shift()! : readings[0]!),
  snapshots: async () => 0, running: async () => [], mounts: async () => [],
  trash: path => rm(path, { recursive: true }), run: async () => {}, ...extra,
});

test('deletes, measures, and saves a private receipt', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'cache/x'));
  const receipt = await execute([one], { home, settleMs: 0, tools: tools([100 * MB, 102 * MB]) });
  assert.equal(await exists(one.path), false);
  assert.equal(receipt.outcomes[0]!.result, 'removed');
  assert.equal(receipt.freed, 2 * MB);
  assert.ok(receipt.expected >= 2 * MB);
  assert.deepEqual(await lastReceipt(home), receipt);
  const data = join(home, 'Library/Application Support/diskalibi');
  for (const name of ['receipt.json', 'log.jsonl']) assert.equal((await stat(join(data, name))).mode & 0o777, 0o600);
  assert.match(await readFile(join(data, 'log.jsonl'), 'utf8'), /cache\/x/);
});

test('rechecks identity', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'cache/x'));
  await rename(one.path, join(home, 'moved'));
  await put(join(one.path, 'precious'));
  const receipt = await execute([one], { home, settleMs: 0, tools: tools() });
  assert.equal(receipt.outcomes[0]!.result, 'skipped');
  assert.equal(await exists(join(one.path, 'precious')), true);
});

test('keeps the item when Trash fails, and carries on', async t => {
  const home = await tempHome(t);
  const items = [await item(join(home, 'a/x'), 'trash'), await item(join(home, 'b/x'))];
  const receipt = await execute(items, { home, settleMs: 0, tools: tools([0], { trash: async () => { throw new Error('no trash'); } }) });
  assert.deepEqual(receipt.outcomes.map(outcome => outcome.result), ['failed', 'removed']);
  assert.equal(await exists(items[0]!.path), true);
});

test('a Trash command that silently does nothing is a failure', async t => {
  const home = await tempHome(t);
  const receipt = await execute([await item(join(home, 'a/x'), 'trash')], { home, settleMs: 0, tools: tools([0], { trash: async () => {} }) });
  assert.equal(receipt.outcomes[0]!.result, 'failed');
  assert.equal(receipt.inTrash, 0);
});

test('trashed space is not counted as freed', async t => {
  const home = await tempHome(t);
  const receipt = await execute([await item(join(home, 'a/x'), 'trash')], { home, settleMs: 0, tools: tools() });
  assert.ok(receipt.inTrash >= 2 * MB);
  assert.equal(receipt.expected, 0);
});

/** The Mac, with one extra rule whose command these tests may run. */
const withCommand = (argv = ['tool', 'clean']): Platform => ({ ...MAC, rules: [{ id: 'r', name: 'n', path: 'a/x', items: 'whole', why: '', cost: '', processes: [], action: { type: 'command', argv }, source: '' }] });

test('a command counts only what it really removed', async t => {
  const home = await tempHome(t);
  await put(join(home, 'a/x/keep'), 3 * MB);
  const one = await item(join(home, 'a/x'), 'command');
  const receipt = await execute([one], { home, platform: withCommand(), settleMs: 0, tools: tools([0], { run: () => rm(join(one.path, 'file')) }) });
  assert.equal(receipt.outcomes[0]!.result, 'removed');
  assert.ok(receipt.expected >= 2 * MB && receipt.expected < 3 * MB);
});

test('waits for free space to settle', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'), 'delete', 50 * MB);
  const receipt = await execute([one], { home, settleMs: 0, tools: tools([100, 100, 150, 150, 150].map(n => n * MB)) });
  assert.equal(receipt.freed, 50 * MB);
  assert.deepEqual(receipt.notes, []);
});

test('explains a gap as possible, and mentions snapshots only when there are some', async t => {
  const home = await tempHome(t);
  const without = await execute([await item(join(home, 'a/x'), 'delete', 50 * MB)], { home, settleMs: 0, tools: tools() });
  assert.match(without.notes.join(), /Possible/);
  assert.doesNotMatch(without.notes.join(), /snapshot/);
  const withSome = await execute([await item(join(home, 'a/y'), 'delete', 50 * MB)], { home, settleMs: 0, tools: tools([0], { snapshots: async () => 2 }) });
  assert.match(withSome.notes.join(), /2 snapshots/);
});

test('abort finishes the current item, then stops', async t => {
  const home = await tempHome(t);
  const stop = new AbortController();
  const items = [await item(join(home, 'a/x'), 'trash'), await item(join(home, 'b/x'))];
  const receipt = await execute(items, {
    home, settleMs: 0, signal: stop.signal,
    tools: tools([0], { trash: async path => { stop.abort(); await rm(path, { recursive: true }); } }),
  });
  assert.deepEqual(receipt.outcomes.map(outcome => outcome.result), ['trashed', 'skipped']);
  assert.equal(await exists(items[1]!.path), true);
  assert.ok(await lastReceipt(home));
});

test('no receipt yet', async t => {
  assert.equal(await lastReceipt(await tempHome(t)), undefined);
});

test('leaves an item alone if anything inside changed after the review', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  await new Promise(done => setTimeout(done, 20));
  await put(join(one.path, 'deep/new'), 10);
  const receipt = await execute([one], { home, settleMs: 0, tools: tools() });
  assert.equal(receipt.outcomes[0]!.result, 'skipped');
  assert.match(receipt.outcomes[0]!.reason!, /changed after you reviewed/);
  assert.equal(await exists(join(one.path, 'deep/new')), true);
});

test('leaves an item alone if its tool started after the review', async t => {
  const home = await tempHome(t);
  const one = { ...await item(join(home, 'a/x')), processes: ['Xcode'] };
  const running = async () => ['/Applications/Xcode.app/Contents/MacOS/Xcode'];
  const receipt = await execute([one], { home, settleMs: 0, tools: tools([0], { running }) });
  assert.match(receipt.outcomes[0]!.reason!, /Xcode is running/);
  assert.equal(await exists(one.path), true);
});

test('still finishes and returns a receipt when nothing can be written', async t => {
  const home = await tempHome(t);
  const items = [await item(join(home, 'a/x')), await item(join(home, 'b/x'))];
  await mkdir(join(home, 'Library/Application Support/diskalibi'), { recursive: true });
  await chmod(join(home, 'Library/Application Support/diskalibi'), 0o500);
  const receipt = await execute(items, { home, settleMs: 0, tools: tools() });
  assert.deepEqual(receipt.outcomes.map(outcome => outcome.result), ['removed', 'removed']);
  assert.match(receipt.notes.join(), /could not be saved/);
});

test('a stopped cleanup does not wait long for free space', async t => {
  const home = await tempHome(t);
  const stop = new AbortController();
  let readings = 0;
  const one = await item(join(home, 'a/x'), 'command', 50 * MB);
  await execute([one], { home, settleMs: 0, signal: stop.signal, tools: tools([0], {
    free: async () => { readings++; return 0; },
    run: async () => { stop.abort(); await rm(join(one.path, 'file')); },
  }) });
  assert.ok(readings <= 4, String(readings));
});

test('commands see the home folder they were given', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'), 'command');
  const argv = ['/bin/sh', '-c', 'rm "$HOME/a/x/file"'];
  one.action = { type: 'command', argv };
  const { run: _, ...rest } = tools();
  const receipt = await execute([one], { home, platform: withCommand(argv), settleMs: 0, tools: rest });
  assert.equal(receipt.outcomes[0]!.result, 'removed');
  assert.equal(await exists(join(one.path, 'file')), false);
});

test('a damaged receipt is ignored', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Application Support/diskalibi/receipt.json'), 0);
  const { writeFile } = await import('node:fs/promises');
  for (const text of ['{', '{}', 'null', '{"at":1,"expected":1,"freed":1,"inTrash":0,"outcomes":[null],"notes":[]}']) {
    await writeFile(join(home, 'Library/Application Support/diskalibi/receipt.json'), text);
    assert.equal(await lastReceipt(home), undefined, text);
  }
});

test('never removes an item that is not selected', async t => {
  const home = await tempHome(t);
  const one = { ...await item(join(home, 'a/x')), selected: false };
  const receipt = await execute([one], { home, settleMs: 0, tools: tools() });
  assert.equal(receipt.outcomes[0]!.result, 'skipped');
  assert.equal(await exists(one.path), true);
});

async function projectItem(home: string, name = 'node_modules') {
  const one = await item(join(home, 'app', name));
  for (const file of ['package.json', 'yarn.lock']) await put(join(home, 'app', file), 10);
  const project = join(home, 'app');
  return { ...one, project, projectNewest: await projectAge(project) };
}

test('leaves a build folder alone if its project changed after the review', async t => {
  const home = await tempHome(t);
  const one = await projectItem(home);
  await new Promise(done => setTimeout(done, 20));
  await put(join(home, 'app/src/new.js'), 10);
  const receipt = await execute([one], { home, settleMs: 0, tools: tools() });
  assert.match(receipt.outcomes[0]!.reason!, /project changed/);
  assert.equal(await exists(one.path), true);
});

test('removing one build folder does not make its neighbour look changed', async t => {
  const home = await tempHome(t);
  const first = await item(join(home, 'app/android/app/build'));
  const second = await projectItem(home);
  await new Promise(done => setTimeout(done, 20));
  const receipt = await execute([first, second], { home, settleMs: 0, tools: tools() });
  assert.deepEqual(receipt.outcomes.map(outcome => outcome.result), ['removed', 'removed']);
});

test('checks git again before removing a build folder', async t => {
  const home = await tempHome(t);
  const one = await projectItem(home);
  execFileSync('git', ['init', '-q', join(home, 'app')]);
  execFileSync('git', ['-C', join(home, 'app'), 'add', '-f', 'node_modules']);
  one.projectNewest = await projectAge(one.project);
  const receipt = await execute([one], { home, settleMs: 0, tools: tools() });
  assert.match(receipt.outcomes[0]!.reason!, /git/);
  assert.equal(await exists(one.path), true);
});

test('writes down what it is about to remove before removing it', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'), 'trash');
  let log = '';
  await execute([one], { home, settleMs: 0, tools: tools([0], {
    trash: async path => { log = await readFile(join(home, 'Library/Application Support/diskalibi/log.jsonl'), 'utf8'); await rm(path, { recursive: true }); },
  }) });
  assert.match(log, /"starting".*a\/x|a\/x.*"starting"/);
});

test('a project that starts while others are being removed is left alone', async t => {
  const home = await tempHome(t);
  const items = [await item(join(home, 'a/node_modules')), await item(join(home, 'b/node_modules'))];
  for (const one of items) Object.assign(one, { project: dirname(one.path), projectNewest: Infinity });
  let asked = 0;
  const running = async () => (asked++ ? [`cwd:${join(home, 'b')}/`] : []);
  const receipt = await execute(items, { home, settleMs: 0, tools: tools([0], { running }) });
  assert.deepEqual(receipt.outcomes.map(outcome => outcome.result), ['removed', 'skipped']);
});

test('an item that reached the Trash counts, even if the Trash command then fails', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'), 'trash');
  const trash = async (path: string) => { await rm(path, { recursive: true }); throw new Error('late'); };
  const receipt = await execute([one], { home, settleMs: 0, tools: tools([0], { trash }) });
  assert.equal(receipt.outcomes[0]!.result, 'trashed');
  assert.ok(receipt.inTrash >= 2 * MB);
});

test('never deletes half of a folder that became locked after the review', macOnly, async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  await put(join(one.path, 'inner/file'));
  one.newest = Infinity;
  await chmod(join(one.path, 'inner'), 0o555);
  const receipt = await execute([one], { home, settleMs: 0, tools: tools() }).finally(() => chmod(join(one.path, 'inner'), 0o755));
  assert.equal(receipt.outcomes[0]!.result, 'skipped');
  assert.match(receipt.outcomes[0]!.reason!, /locked/);
  assert.equal(await exists(join(one.path, 'file')), true);
});

test('leaves a cache alone if a container started using it after the review', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  const receipt = await execute([one], { home, settleMs: 0, tools: tools([0], { running: async () => [`box:${join(home, 'a')}/`] }) });
  assert.match(receipt.outcomes[0]!.reason!, /container/);
});

test('does not claim space for files whose other copy stays', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  await link(await put(join(home, 'store/shared'), 3 * MB), join(one.path, 'shared'));
  one.newest = Infinity;
  const receipt = await execute([one], { home, settleMs: 0, tools: tools([0, 2 * MB]) });
  assert.ok(receipt.expected < 2.5 * MB, String(receipt.expected));
});

test('stopping during the last checks removes nothing', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  const stop = new AbortController();
  const running = async () => { stop.abort(); return []; };
  const receipt = await execute([one], { home, settleMs: 0, signal: stop.signal, tools: tools([0], { running }) });
  assert.match(receipt.outcomes[0]!.reason!, /you stopped/);
  assert.equal(await exists(one.path), true);
});

test('asks a Docker that does not answer only once', async t => {
  const home = await tempHome(t);
  let asked = 0;
  const running = async () => { asked++; return ['box:?']; };
  const receipt = await execute([await item(join(home, 'a/x')), await item(join(home, 'a/y'))], { home, settleMs: 0, tools: tools([0], { running }) });
  assert.deepEqual(receipt.outcomes.map(outcome => outcome.result), ['skipped', 'skipped']);
  assert.equal(asked, 1);
});

test('a removal that fails partway counts what is gone', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'), 'command');
  await put(join(one.path, 'other'), 3 * MB);
  one.newest = Infinity;
  const receipt = await execute([one], { home, platform: withCommand(), settleMs: 0, tools: tools([0, 3 * MB], { run: async () => { await rm(join(one.path, 'other')); throw new Error('stopped'); } }) });
  assert.equal(receipt.outcomes[0]!.result, 'failed');
  assert.ok(Math.abs(receipt.outcomes[0]!.bytes - 3 * MB) < MB / 2);
});
