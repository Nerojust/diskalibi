import assert from 'node:assert/strict';
import { access, lstat, mkdir, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Tools } from '../src/execute.ts';
import { linux } from '../src/platform.ts';
import type { PlanOptions } from '../src/plan.ts';
import { commandFor } from '../src/rules.ts';
import { measure, projectAge } from '../src/scan.ts';
import type { Item } from '../src/types.ts';
import { check, cleaningTest as test, execute, inGit, MAC, MB, NOW, plan, put, sweep, tempHome } from './helpers.ts';

const exists = (path: string) => access(path).then(() => true, () => false);
const make = (home: string, extra: Partial<PlanOptions> = {}) =>
  plan({ home, now: NOW, viaNpx: false, running: async () => [], hasTool: async () => true, installedIds: async () => [], ...extra });
const quiet: Partial<Tools> = { free: async () => 0, snapshots: async () => 0, running: async () => [], mounts: async () => [] };

async function item(path: string): Promise<Item> {
  await put(join(path, 'file'), 2 * MB);
  const { dev, ino } = await lstat(path);
  return { ruleId: 'r', name: 'n', path, within: dirname(path), bytes: 2 * MB, why: '', cost: '', action: { type: 'delete' }, identity: { dev, ino }, selected: true, review: false, newest: (await measure(path)).newest, processes: [] };
}
const remove = async (one: Item, home: string, tools: Partial<Tools> = {}) =>
  (await execute([one], { home, settleMs: 0, tools: { ...quiet, ...tools } })).outcomes[0]!;

async function gradle(home: string, ...files: string[]) {
  for (const file of files) await put(join(home, 'app/build', file), 2 * MB);
  await put(join(home, 'app/build.gradle'), 10);
}

test('outside git, nothing proves a build folder can be rebuilt, so a person decides', async t => {
  const home = await tempHome(t);
  await gradle(home, 'scripts/deploy.sh');
  const [one] = (await make(home)).items;
  assert.equal(one!.review, true);
  assert.match(one!.cost, /not in git/);
  await inGit(join(home, 'app'));
  assert.equal((await make(home)).items[0]!.review, false);
});

test('projects in other kinds of version control are left alone', async t => {
  for (const kind of ['.hg', '.svn', '.jj']) {
    const home = await tempHome(t);
    await gradle(home, 'tmp/a');
    await mkdir(join(home, 'app', kind));
    const { items, skipped } = await make(home);
    assert.equal(items.length, 0, kind);
    assert.match(skipped.map(skip => skip.reason).join(), /version control/);
  }
});

test('a package the lockfile does not know needs a decision', async t => {
  const home = await tempHome(t);
  await inGit(home);
  for (const [app, name] of [['good', 'react'], ['good', '@scope/lib'], ['bad', 'my-own-lib']]) await put(join(home, app!, 'node_modules', name!, 'index.js'), 2 * MB);
  for (const app of ['good', 'bad']) {
    await put(join(home, app, 'package.json'), 10);
    await writeFile(join(home, app, 'package-lock.json'), '{"node_modules/react":{},"node_modules/@scope/lib":{}}');
  }
  const { items } = await make(home);
  assert.deepEqual(items.map(one => [one.path.includes('/good/'), one.review]).sort(), [[false, true], [true, false]]);
  assert.match(items.find(one => one.review)!.cost, /my-own-lib/);
});

test('a .next folder counts only with something Next.js made, and notes in it need a decision', async t => {
  const home = await tempHome(t);
  await inGit(home);
  await put(join(home, 'a/.next/mine'), 2 * MB);
  await put(join(home, 'b/.next/BUILD_ID'), 2 * MB);
  await put(join(home, 'b/.next/my-notes.txt'), 2 * MB);
  for (const app of ['a', 'b']) await put(join(home, app, 'package.json'), 10);
  const { items } = await make(home);
  assert.deepEqual(items.map(one => one.path), [join(home, 'b/.next')]);
  assert.match(items[0]!.cost, /my-notes/);
});

test('work saved during the last checks is kept, under its own name', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  let asked = 0;
  const mounts = async () => { if (asked++) await put(join(one.path, 'new-work'), 10); return []; };
  const outcome = await remove(one, home, { mounts });
  assert.equal(outcome.result, 'skipped');
  assert.deepEqual((await readdir(one.path)).sort(), ['file', 'new-work']);
  assert.deepEqual(await readdir(join(home, 'a')), ['x']);
});

test('swapping the folder above for a link cannot redirect a removal', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  await put(join(home, 'other/x/precious'), 10);
  let asked = 0;
  const mounts = async () => {
    if (asked++) { await rename(join(home, 'a'), join(home, 'moved')); await symlink(join(home, 'other'), join(home, 'a')); }
    return [];
  };
  assert.notEqual((await remove(one, home, { mounts })).result, 'removed');
  assert.equal(await exists(join(home, 'other/x/precious')), true);
  assert.equal(await exists(join(home, 'moved/x/file')), true);
});

test('items that are incomplete or altered are refused', async t => {
  const home = await tempHome(t);
  const changes: object[] = [{ action: { type: 'Trash' } }, { action: undefined }, { identity: undefined }, { identity: {} }, { newest: undefined }, { newest: NaN }, { within: undefined },
    { action: { type: 'command', argv: ['rm', '-rf', home] } }];
  for (const [index, change] of changes.entries()) {
    const one = { ...await item(join(home, `a${index}/x`)), ...change } as Item;
    let ran = false;
    const outcome = await remove(one, home, { run: async () => { ran = true; } });
    assert.equal(outcome.result, 'skipped', JSON.stringify(change));
    assert.equal(ran, false);
    assert.equal(await exists(join(one.path, 'file')), true);
  }
});

test('a build folder without its project is refused', async t => {
  const home = await tempHome(t);
  await gradle(home, 'tmp/a');
  const one = await item(join(home, 'app/build'));
  assert.equal((await remove(one, home)).result, 'skipped');
  assert.equal((await remove({ ...one, project: join(home, 'app'), projectNewest: await projectAge(join(home, 'app')) }, home)).result, 'removed');
});

test('a command that removes nothing is a failure', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, '.npm/_cacache'));
  const rule = MAC.rules.find(rule => rule.id === 'npm')!;
  one.ruleId = 'npm';
  one.action = { type: 'command', argv: commandFor(rule, home, undefined)! };
  assert.equal((await remove(one, home, { run: async () => {} })).result, 'failed');
});

test('a dollar sign in the home folder name stays as it is', () => {
  const rule = MAC.rules.find(rule => rule.id === 'npm')!;
  assert.equal(commandFor(rule, '/Users/a$$b', undefined)!.at(-1), '/Users/a$$b/.npm');
});

test('caches that hold real data are the same on every system', async t => {
  for (const name of ['rclone', 'deno', 'huggingface', 'JetBrains']) for (const platform of [MAC, linux]) assert.ok(platform.realData.has(name), name);
});

test('pieces of repositories, databases and virtual machines are not offered', async t => {
  const home = await tempHome(t);
  for (const file of ['repo.git/HEAD', 'repo.git/objects/pack/a.pack', 'pg/PG_VERSION', 'pg/base/1/2', 'my/ibdata1', 'my/shop/orders.ibd', 'mongo/WiredTiger', 'mongo/c.wt', 'mac.vbvm/Disk.img', 'film.mov']) await put(join(home, file), 2 * MB);
  assert.deepEqual((await sweep({ home, now: NOW, limits: { large: MB } })).files.map(file => file.path), [join(home, 'film.mov')]);
});

test('data of an app that is running is not called a leftover or offered as a cache', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Application Support/com.zzacme.editor/a'), 2 * MB);
  await put(join(home, 'Library/Caches/org.zzother.tool/a'), 2 * MB);
  const options = { installedIds: async () => ['com.other.app'], limits: { cache: MB } };
  assert.equal((await make(home, options)).items.length, 2);
  const running = async () => ['/Volumes/X/Ed.app/Contents/com.zzacme.editor.helper --x', '/opt/org.zzother.tool'];
  assert.equal((await make(home, { ...options, running })).items.length, 0);
});

test('a home folder that contains the real one is refused', async t => {
  const home = await tempHome(t);
  await put(join(home, 'ann/x/file'), 10);
  const verdict = await check(join(home, 'ann/x'), { home, within: join(home, 'ann'), account: join(home, 'ann'), mounts: async () => [] });
  assert.match((verdict as { reason: string }).reason, /home folder/);
});

test('Xcode test results need a decision', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Developer/Xcode/DerivedData/App-x/Logs/Test/a.xcresult/data'), 2 * MB);
  const [one] = (await make(home)).items;
  assert.equal(one!.review, true);
});

test('a loose file directly in node_modules needs a decision', async t => {
  const home = await tempHome(t);
  await inGit(home);
  await put(join(home, 'app/node_modules/notes.md'), 2 * MB);
  for (const file of ['package.json', 'yarn.lock']) await put(join(home, 'app', file), 10);
  assert.match((await make(home)).items[0]!.cost, /notes\.md, which no package/);
});
