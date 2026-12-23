import assert from 'node:assert/strict';
import { readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { compare, estimateGrowth, loadScans, pickBaseline, saveScan } from '../src/history.ts';
import type { Folder, Scan, Skip } from '../src/types.ts';
import { DAY, MB, onWindows, tempHome } from './helpers.ts';

const GB = 1000 * MB;
function make(folders: Record<string, number | Partial<Folder>>, extra: Partial<Scan> = {}): Scan {
  const full: Record<string, Folder> = {};
  for (const [path, value] of Object.entries(folders)) {
    full[path] = { bytes: 0, recentBytes: 0, complete: true, ...(typeof value === 'number' ? { bytes: value } : value) };
  }
  return { version: 1, takenAt: Date.now(), root: '/h', free: 0, total: 0, folders: full, skipped: [], complete: true, ...extra };
}

test('picks the scan closest to 7 days old', () => {
  const now = Date.now();
  const scans = [1, 6, 20].map(days => make({}, { takenAt: now - days * DAY }));
  assert.equal(pickBaseline(scans, now), scans[1]);
  assert.equal(pickBaseline([], now), undefined);
});

test('ignores folders incomplete in either scan', () => {
  const partial = { bytes: 5 * GB, complete: false };
  assert.deepEqual(compare(make({ '/h/a': 0 }), make({ '/h/a': partial })), []);
  assert.deepEqual(compare(make({ '/h/a': { complete: false } }), make({ '/h/a': 5 * GB })), []);
});

test('new folder counts from zero', () => {
  assert.deepEqual(compare(make({}), make({ '/h/new': GB })), [{ path: '/h/new', bytes: GB, estimated: false }]);
});

test('a folder skipped last time is not reported as growth', () => {
  const skipped: Skip[] = [{ path: '/h/Documents', reason: 'private' }];
  assert.deepEqual(compare(make({}, { skipped }), make({ '/h/Documents': GB, '/h/Documents/x': GB })), []);
});

test('reports the deepest cause', () => {
  const before = make({ '/h/a': 0, '/h/a/b': 0 });
  const after = make({ '/h/a': GB, '/h/a/b': 0.9 * GB });
  assert.deepEqual(compare(before, after).map(g => g.path), ['/h/a/b']);
});

test('reports the parent when growth is spread out', () => {
  const after = make({ '/h/a': GB, '/h/a/b': 0.5 * GB, '/h/a/c': 0.5 * GB });
  assert.deepEqual(compare(make({}), after).map(g => g.path), ['/h/a']);
});

test('hides growth under 100 MB', () => {
  assert.deepEqual(compare(make({ '/h/a': 0 }), make({ '/h/a': 99 * MB })), []);
});

test('estimates growth from recent files', () => {
  assert.deepEqual(estimateGrowth(make({ '/h/a': { bytes: 5 * GB, recentBytes: GB } })), [{ path: '/h/a', bytes: GB, estimated: true }]);
});

test('ignores a corrupt saved scan', async t => {
  const dir = join(await tempHome(t), 'scans');
  await saveScan(dir, make({ '/h/a': GB }));
  await writeFile(join(dir, '2020-01-01.json'), '{');
  await writeFile(join(dir, '2020-01-02.json'), '{"version":1}');
  assert.equal((await loadScans(dir)).length, 1);
});

test('saved scans are private and limited to 30', async t => {
  const dir = join(await tempHome(t), 'scans');
  for (let day = 0; day < 33; day++) await saveScan(dir, make({}, { takenAt: Date.now() - day * DAY }));
  const names = await readdir(dir);
  assert.equal(names.length, 30);
  if (onWindows) return; // There, the folder they are in is already private.
  assert.equal((await stat(join(dir, names[0]!))).mode & 0o777, 0o600);
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
});

test('ignores saved scans with the wrong shape', async t => {
  const dir = join(await tempHome(t), 'scans');
  await saveScan(dir, make({}));
  const good = make({ '/h/a': GB });
  await writeFile(join(dir, '2020-01-01.json'), JSON.stringify({ ...good, skipped: [null] }));
  await writeFile(join(dir, '2020-01-02.json'), JSON.stringify({ ...good, folders: { '/h/a': null } }));
  await writeFile(join(dir, '2020-01-03.json'), 'null');
  assert.equal((await loadScans(dir)).length, 1);
});

test('tidying old scans never touches other files', async t => {
  const dir = await tempHome(t);
  for (let i = 0; i < 40; i++) await writeFile(join(dir, `invoice-${i}.json`), '{}');
  for (const name of ['2020-01-01-notes.json', 'x2020-01-01.json']) await writeFile(join(dir, name), '{}');
  for (let day = 0; day < 33; day++) await saveScan(dir, make({}, { takenAt: Date.now() - day * DAY }));
  assert.equal((await readdir(dir)).length, 42 + 30);
});
