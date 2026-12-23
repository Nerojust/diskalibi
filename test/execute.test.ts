import assert from 'node:assert/strict';
import { access, lstat, readFile, rename, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { execute, lastReceipt, type Tools } from '../src/execute.ts';
import type { Action, Item } from '../src/types.ts';
import { MB, put, tempHome } from './helpers.ts';

const exists = (path: string) => access(path).then(() => true, () => false);

async function item(path: string, type: Action['type'] = 'delete', bytes = 2 * MB): Promise<Item> {
  await put(join(path, 'file'), bytes);
  const { dev, ino } = await lstat(path);
  const action: Action = type === 'command' ? { type, argv: ['tool', 'clean'] } : { type };
  return { ruleId: 'r', name: 'n', path, within: dirname(path), bytes, why: '', cost: '', action, identity: { dev, ino }, selected: true, review: false, upTo: false };
}

const tools = (readings: number[] = [0], extra: Partial<Tools> = {}): Partial<Tools> => ({
  free: async () => (readings.length > 1 ? readings.shift()! : readings[0]!),
  snapshots: async () => 0, mounts: async () => [],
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

test('a command counts only what it really removed', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'), 'command');
  await put(join(one.path, 'keep'), 3 * MB);
  const receipt = await execute([one], { home, settleMs: 0, tools: tools([0], { run: () => rm(join(one.path, 'file')) }) });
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
