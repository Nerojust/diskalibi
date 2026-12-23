import assert from 'node:assert/strict';
import { chmod, link, lstat, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { measure } from '../src/scan.ts';
import { MB, onWindows, put, scan, tempHome } from './helpers.ts';

test('counts a hard-linked file once', async t => {
  const home = await tempHome(t);
  const file = await put(join(home, 'a/one'));
  await link(file, join(home, 'a/two'));
  const result = await scan({ home });
  assert.equal(result.folders[home]?.bytes, (await lstat(file)).blocks * 512);
});

test('does not follow links', async t => {
  const home = await tempHome(t);
  await put(join(home, 'big/file'), 3 * MB);
  await mkdir(join(home, 'other'));
  await symlink(join(home, 'big'), join(home, 'other/link'));
  const result = await scan({ home });
  assert.equal(result.folders[join(home, 'other')], undefined);
  assert.equal(result.folders[home]?.bytes, result.folders[join(home, 'big')]?.bytes);
});

test('skips another volume', async t => {
  const home = await tempHome(t);
  await put(join(home, 'mac/file'), 2 * MB);
  await put(join(home, 'mounted/file'), 2 * MB);
  const result = await scan({ home, deviceOf: async p => (p.includes('mounted') ? 2 : 1) });
  assert.equal(result.folders[join(home, 'mounted')], undefined);
  assert.deepEqual(result.skipped, [{ path: join(home, 'mounted'), reason: 'other-volume' }]);
  assert.equal(result.folders[home]?.complete, true);
});

test('skips private folders unless all is set', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Documents/a'), 2 * MB);
  await put(join(home, 'work/b'), 2 * MB);
  const normal = await scan({ home });
  assert.equal(normal.folders[join(home, 'Documents')], undefined);
  assert.deepEqual(normal.skipped, [{ path: join(home, 'Documents'), reason: 'private' }]);
  assert.equal(normal.folders[home]?.complete, false);
  const all = await scan({ home, all: true });
  assert.ok((all.folders[join(home, 'Documents')]?.bytes ?? 0) >= 2 * MB);
});

test('unreadable folder marks its parents incomplete', { skip: onWindows && 'Windows has its own test' }, async t => {
  const home = await tempHome(t);
  await put(join(home, 'a/visible'), 2 * MB);
  await put(join(home, 'a/locked/file'));
  await chmod(join(home, 'a/locked'), 0);
  const result = await scan({ home }).finally(() => chmod(join(home, 'a/locked'), 0o700));
  assert.equal(result.folders[join(home, 'a')]?.complete, false);
  assert.equal(result.folders[home]?.complete, false);
  assert.equal(result.skipped[0]?.reason, 'permission');
});

test('abort returns partial results', async t => {
  const home = await tempHome(t);
  await put(join(home, 'a/file'));
  const result = await scan({ home, signal: AbortSignal.abort() });
  assert.equal(result.complete, false);
});

test('an item with another volume inside is not fully measured', async t => {
  const home = await tempHome(t);
  await put(join(home, 'x/mounted/file'));
  const result = await measure(join(home, 'x'), { deviceOf: async p => (p.includes('mounted') ? 2 : 1) });
  assert.equal(result.complete, false);
});

test('does not enter folders that make macOS ask about contacts or calendars', async t => {
  const home = await tempHome(t);
  const places = ['Library/Application Support/AddressBook', 'Library/Calendars', 'Library/Reminders'];
  for (const place of places) await put(join(home, place, 'file'));
  const { skipped } = await scan({ home });
  assert.deepEqual(skipped.map(skip => skip.path).sort(), places.map(place => join(home, place)).sort());
});

test('the overview counts a shared file, but removing one copy is worth nothing', async t => {
  const home = await tempHome(t);
  const file = await put(join(home, 'a/file'), 3 * MB);
  await put(join(home, 'b/own'), 10);
  await link(file, join(home, 'b/copy'));
  assert.ok((await scan({ home, all: true })).folders[home]!.bytes >= 3 * MB);
  assert.ok((await measure(join(home, 'b'))).bytes < MB);
  assert.equal((await measure(file)).bytes, 0);
});

test('says when no file has a creation date, and works through a link to the home folder', async t => {
  const home = await tempHome(t);
  await put(join(home, 'real/a'), MB);
  await symlink(join(home, 'real'), join(home, 'link'));
  const result = await scan({ home: join(home, 'link') });
  assert.equal(result.root, join(home, 'real'));
  assert.ok(!result.undated);
});
