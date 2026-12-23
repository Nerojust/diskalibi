import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { lstat, mkdir, symlink, chmod } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parseMounts, lockProblem } from '../src/guard.ts';
import { check, macOnly, put, tempHome } from './helpers.ts';

const quiet = { mounts: async () => [] };

test('allows an ordinary folder inside its location', async t => {
  const home = await tempHome(t);
  await put(join(home, 'cache/x/file'));
  const { dev, ino } = await lstat(join(home, 'cache/x'));
  assert.deepEqual(await check(join(home, 'cache/x'), { home, within: join(home, 'cache'), ...quiet }), { ok: true, identity: { dev, ino } });
});

test('refuses system, home and parent paths', async t => {
  const home = await tempHome(t);
  for (const path of ['/', '/usr', home, dirname(home)]) {
    assert.equal((await check(path, { home, within: '/', ...quiet })).ok, false, path);
  }
});

test('refuses personal and secret folders, their contents and their parents', async t => {
  const home = await tempHome(t);
  for (const name of ['.ssh', '.gnupg', '.aws', 'Library/Keychains', 'Desktop', 'Documents', 'Downloads', 'Pictures', 'Movies', 'Music',
    'Library/Mobile Documents', 'Library/CloudStorage', 'Library/Mail', 'Library/Messages', 'Library/Containers', 'Library/Group Containers', 'Dropbox']) {
    await put(join(home, name, 'sub/file'), 10);
    for (const path of [name, `${name}/sub`]) {
      assert.equal((await check(join(home, path), { home, within: home, action: 'trash', ...quiet })).ok, false, path);
    }
  }
  assert.equal((await check(join(home, 'Library'), { home, within: home, ...quiet })).ok, false);
});

test('refuses whole system areas of Library', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Caches/x/file'), 10);
  assert.equal((await check(join(home, 'Library/Caches'), { home, within: home, ...quiet })).ok, false);
  assert.equal((await check(join(home, 'Library/Caches/x'), { home, within: home, ...quiet })).ok, true);
});

test('refuses paths outside the location, including look-alike names', async t => {
  const home = await tempHome(t);
  await put(join(home, 'cache-other/x/file'), 10);
  await mkdir(join(home, 'cache'));
  const within = join(home, 'cache');
  assert.equal((await check(join(home, 'cache-other/x'), { home, within, ...quiet })).ok, false);
  assert.equal((await check(`${home}/cache/../cache-other/x`, { home, within, ...quiet })).ok, false);
});

test('refuses links and paths that escape through one', async t => {
  const home = await tempHome(t);
  await put(join(home, 'real/x/file'), 10);
  await mkdir(join(home, 'cache'));
  await symlink(join(home, 'real'), join(home, 'cache/link'));
  const within = join(home, 'cache');
  assert.equal((await check(join(home, 'cache/link'), { home, within, ...quiet })).ok, false);
  assert.equal((await check(join(home, 'cache/link/x'), { home, within, ...quiet })).ok, false);
});

test('refuses changed, missing and other-volume items', async t => {
  const home = await tempHome(t);
  await put(join(home, 'cache/x/file'), 10);
  const path = join(home, 'cache/x');
  const within = join(home, 'cache');
  const { dev, ino } = await lstat(path);
  assert.equal((await check(path, { home, within, expect: { dev, ino: ino + 1 }, ...quiet })).ok, false);
  assert.equal((await check(join(within, 'gone'), { home, within, ...quiet })).ok, false);
  assert.equal((await check(path, { home, within, deviceOf: async p => (p === path ? 2 : 1), ...quiet })).ok, false);
});

test('refuses an item with a phone or disk mounted inside, or an unreadable mount list', async t => {
  const home = await tempHome(t);
  await put(join(home, 'cache/x/file'), 10);
  const path = join(home, 'cache/x');
  const within = join(home, 'cache');
  assert.equal((await check(path, { home, within, mounts: async () => [join(path, 'DeviceFS')] })).ok, false);
  assert.equal((await check(path, { home, within, mounts: async () => { throw new Error('no'); } })).ok, false);
});

test('reads mount points containing spaces', () => {
  const text = 'devices -- file:///Users/a/Library/Data/ on /Users/a/Library/Developer/CoreDevice/DeviceFS (devicefs, local)\n'
    + '/dev/disk9s1 on /Volumes/My Disk (1) (apfs, local)\n/dev/disk3s5 on /System/Volumes/Data (apfs)\n';
  assert.deepEqual(parseMounts(text), ['/Users/a/Library/Developer/CoreDevice/DeviceFS', '/Volumes/My Disk (1)', '/System/Volumes/Data']);
  assert.throws(() => parseMounts('something else\n'));
});

test('in personal folders allows only build folders and single files', async t => {
  const home = await tempHome(t);
  const within = join(home, 'Documents');
  const modules = join(home, 'Documents/app/node_modules');
  await put(join(modules, 'x/file'), 10);
  await put(join(home, 'Documents/app/package.json'), 10);
  const ok = async (path: string, action: 'trash' | 'delete') => (await check(path, { home, within, action, ...quiet })).ok;
  assert.equal(await ok(modules, 'trash'), false, 'no lockfile');
  await put(join(home, 'Documents/app/package-lock.json'), 10);
  assert.equal(await ok(modules, 'trash'), true);
  assert.equal(await ok(modules, 'delete'), true);
  assert.equal(await ok(join(home, 'Documents/app'), 'trash'), false);
  const file = await put(join(home, 'Documents/film.mov'), 10);
  assert.equal(await ok(file, 'trash'), true);
  assert.equal(await ok(file, 'delete'), true);
  assert.equal(await ok(join(home, 'Documents/app'), 'delete'), false);
  const inLibrary = await put(join(home, 'Documents/My.photoslibrary/originals/a.jpg'), 10);
  assert.equal(await ok(inLibrary, 'trash'), false);
});

test('refuses cloud-synced folders under any of their usual names', async t => {
  const home = await tempHome(t);
  for (const name of ['Dropbox (Personal)', 'OneDrive - Contoso', 'Box', 'Nextcloud', 'Google Drive', 'MEGA', 'Acme Dropbox']) {
    await put(join(home, name, 'x/file'), 10);
    assert.equal((await check(join(home, name, 'x'), { home, within: home, ...quiet })).ok, false, name);
  }
  await put(join(home, 'work/Dropbox/app/x'), 10);
  assert.equal((await check(join(home, 'work/Dropbox/app'), { home, within: home, ...quiet })).ok, false);
  await put(join(home, 'shared/.stfolder/x'), 10);
  await put(join(home, 'shared/app/x'), 10);
  assert.equal((await check(join(home, 'shared/app'), { home, within: home, ...quiet })).ok, false);
  await put(join(home, 'boxing-app/x/file'), 10);
  assert.equal((await check(join(home, 'boxing-app/x'), { home, within: home, ...quiet })).ok, true);
});

test('refuses whole libraries and virtual machines, and anything inside them', async t => {
  const home = await tempHome(t);
  for (const name of ['My.photoslibrary', 'Windows.pvm', 'Linux.utm']) {
    await put(join(home, 'stuff', name, 'disk'), 10);
    for (const path of [name, `${name}/disk`]) assert.equal((await check(join(home, 'stuff', path), { home, within: home, ...quiet })).ok, false, path);
  }
});

test('spots what would stop a removal halfway', macOnly, async t => {
  const home = await tempHome(t);
  const path = join(home, 'a/x');
  await mkdir(path, { recursive: true });
  assert.equal(await lockProblem(path), undefined);
  assert.match((await lockProblem(path, process.getuid!() + 1))!, /someone else/);
  assert.match((await lockProblem(join(home, 'a/missing')))!, /could not check/);
  await chmod(join(home, 'a'), 0o555);
  const closed = await lockProblem(path).finally(() => chmod(join(home, 'a'), 0o755));
  assert.ok(closed);
  execFileSync('/usr/bin/chflags', ['uappnd', join(home, 'a')]);
  const pinned = await lockProblem(path).finally(() => execFileSync('/usr/bin/chflags', ['nouappnd', join(home, 'a')]));
  assert.match(pinned!, /locked/);
});

test('refuses everything when run as administrator', async t => {
  const home = await tempHome(t);
  await put(join(home, 'cache/x/a'), 10);
  const verdict = await check(join(home, 'cache/x'), { home, within: home, uid: 0, ...quiet });
  assert.match((verdict as { reason: string }).reason, /administrator/);
});
