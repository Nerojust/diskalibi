import assert from 'node:assert/strict';
import fs, { access, lstat, mkdir, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Tools } from '../src/execute.ts';
import { linux } from '../src/platform.ts';
import type { PlanOptions } from '../src/plan.ts';
import { unknownPackage } from '../src/projects.ts';
import { commandFor } from '../src/rules.ts';
import { measure, projectAge } from '../src/scan.ts';
import type { Item } from '../src/types.ts';
import { check, cleaningTest as test, execute, inGit, MAC, MB, NOW, plan, pretending, put, sweep, tempHome } from './helpers.ts';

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
  for (const [app, name] of [['good', 'react'], ['good', '@scope/lib'], ['bad', 'my-own-lib']]) await put(join(home, app!, 'node_modules', name!, 'index.js'), 2 * MB);
  for (const app of ['good', 'bad']) {
    await put(join(home, app, 'package.json'), 10);
    await writeFile(join(home, app, 'package-lock.json'), '{"node_modules/react":{},"node_modules/@scope/lib":{}}');
  }
  await inGit(home);
  const { items } = await make(home);
  assert.deepEqual(items.map(one => [one.path.includes('/good/'), one.review]).sort(), [[false, true], [true, false]]);
  assert.match(items.find(one => one.review)!.cost, /my-own-lib/);
});

test('a .next folder counts only with something Next.js made, and notes in it need a decision', async t => {
  const home = await tempHome(t);
  await put(join(home, 'a/.next/mine'), 2 * MB);
  await put(join(home, 'b/.next/BUILD_ID'), 2 * MB);
  await put(join(home, 'b/.next/my-notes.txt'), 2 * MB);
  for (const app of ['a', 'b']) await put(join(home, app, 'package.json'), 10);
  await inGit(home);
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
  await put(join(home, 'app/node_modules/notes.md'), 2 * MB);
  for (const file of ['package.json', 'yarn.lock']) await put(join(home, 'app', file), 10);
  await inGit(home);
  assert.match((await make(home)).items[0]!.cost, /notes\.md, which no package/);
});

/** Removes an item while something else acts just before, or just after, it is moved aside. */
async function removeWhile(one: Item, home: string, act: { before?: () => unknown; after?: () => unknown }, signal?: AbortSignal) {
  const real = fs.rename;
  let first = true;
  let outcome;
  const moving = async (from: string, to: string) => {
    if (from !== one.path || !first) return real(from, to);
    first = false;
    await act.before?.();
    await real(from, to);
    await act.after?.();
  };
  await pretending({ rename: moving as typeof real }, async () => {
    outcome = (await execute([one], { home, settleMs: 0, tools: quiet, signal })).outcomes[0]!;
  });
  return outcome! as Awaited<ReturnType<typeof remove>>;
}

test('a folder moved in at the last moment is kept, though its files are old', async t => {
  const home = await tempHome(t);
  await put(join(home, 'thesis/chapter'), 10);
  await new Promise(done => setTimeout(done, 20));
  const one = await item(join(home, 'a/x'));
  await put(join(one.path, 'inner/b'), 10);
  one.newest = (await measure(one.path)).newest;
  await new Promise(done => setTimeout(done, 20));
  const { rename: real } = fs;
  const outcome = await removeWhile(one, home, { before: () => real(join(home, 'thesis'), join(one.path, 'inner/thesis')) });
  assert.equal(outcome.result, 'skipped');
  assert.equal(await exists(join(one.path, 'inner/thesis/chapter')), true);
});

test('a single file saved at the last moment is kept', async t => {
  const home = await tempHome(t);
  const { lstat: real } = fs;
  // The last look at the file before it is moved is found by counting, then used to save something just before it.
  const attempt = async (name: string, strike: number) => {
    const path = await put(join(home, name, 'film.mov'), 2 * MB);
    const { dev, ino } = await real(path);
    const one = { ...await item(join(home, 'b/x')), path, within: dirname(path), identity: { dev, ino }, newest: (await measure(path)).newest };
    await new Promise(done => setTimeout(done, 20));
    let looks = 0;
    let before = 0;
    const looking = async (at: string, options?: object) => {
      if (at === path && ++looks === strike) await writeFile(path, 'new work');
      return real(at, options);
    };
    let outcome: Awaited<ReturnType<typeof remove>>;
    await pretending({ lstat: looking as typeof real }, async () => { outcome = await removeWhile(one, home, { before: () => { before = looks; } }); });
    return { outcome: outcome!, before, path };
  };
  const { outcome: undisturbed, before } = await attempt('a', 0);
  assert.equal(undisturbed.result, 'removed');
  const { outcome, path } = await attempt('c', before);
  assert.equal(outcome.result, 'skipped');
  assert.equal(await exists(path), true);
});

test('what cannot be put back is a failure that says where it is', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  const outcome = await removeWhile(one, home, { before: () => put(join(one.path, 'work'), 10), after: () => put(join(one.path, 'other'), 10) });
  assert.equal(outcome.result, 'failed');
  const hidden = (await readdir(join(home, 'a'))).find(name => name.startsWith('.diskalibi-'))!;
  assert.ok(outcome.reason!.includes(hidden));
  assert.deepEqual((await readdir(join(home, 'a', hidden))).sort(), ['file', 'work']);
  assert.deepEqual(await readdir(one.path), ['other']);
});

test('stopping after the item was moved aside puts it back', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  const stop = new AbortController();
  const outcome = await removeWhile(one, home, { after: () => stop.abort() }, stop.signal);
  assert.match(outcome.reason!, /you stopped/);
  assert.equal(await exists(join(one.path, 'file')), true);
});

test('space another run freed is not claimed', async t => {
  const home = await tempHome(t);
  const one = await item(join(home, 'a/x'));
  const outcome = await removeWhile(one, home, { before: () => fs.rm(one.path, { recursive: true }) });
  assert.equal(outcome.bytes, 0);
  assert.notEqual(outcome.result, 'removed');
});

test('a home folder in git that ignores everything proves nothing about the projects in it', async t => {
  const home = await tempHome(t);
  await gradle(home, 'scripts/deploy.sh');
  execFileSync('git', ['init', '-q', home]);
  await writeFile(join(home, '.gitignore'), '*\n');
  assert.deepEqual((await make(home)).items.map(one => one.review), [true]);
});

test('a project whose settings point git at another folder is left alone', async t => {
  const home = await tempHome(t);
  await gradle(home, 'tmp/a');
  await mkdir(join(home, 'elsewhere'));
  execFileSync('git', ['init', '-q', join(home, 'app')]);
  execFileSync('git', ['-C', join(home, 'app'), 'config', 'core.worktree', join(home, 'elsewhere')]);
  const { items, skipped } = await make(home);
  assert.equal(items.length, 0);
  assert.match(skipped.map(skip => skip.reason).join(), /could not confirm/);
});

test('package names are matched whole, in every kind of lockfile', async t => {
  const home = await tempHome(t);
  const locks: Record<string, string> = {
    'package-lock.json': '{"packages":{"node_modules/@babel/core":{},"node_modules/react-utils":{},"node_modules/a":{}}}',
    'yarn.lock': '"@babel/core@^7.0.0", "@babel/core@^7.1.0":\n  version "7"\nreact-utils@^1, react-utils@^2:\n\na@1:\n',
    'pnpm-lock.yaml': "packages:\n\n  '@babel/core@7.0.0':\n    x: 1\n  /react-utils@1.0.0:\n  a@1.0.0(b@2.0.0):\n",
    'bun.lock': '{"packages":{"@babel/core":["@babel/core@7"],"react-utils":["react-utils@1"],"a":["a@1"]}}',
  };
  for (const [index, [lock, text]] of Object.entries(locks).entries()) {
    const at = join(home, `p${index}`);
    for (const name of ['@babel/core', 'react-utils', 'a']) await put(join(at, 'node_modules', name, 'index.js'), 10);
    await writeFile(join(at, lock), text);
    assert.equal(await unknownPackage(join(at, 'node_modules')), undefined, lock);
    for (const mine of ['core', 'utils']) {
      await put(join(at, 'node_modules', mine, 'index.js'), 10);
      assert.equal(await unknownPackage(join(at, 'node_modules')), mine, lock);
      await fs.rm(join(at, 'node_modules', mine), { recursive: true });
    }
  }
});

test('a build folder whose project date makes no sense is refused', async t => {
  const home = await tempHome(t);
  await gradle(home, 'tmp/a');
  const one = { ...await item(join(home, 'app/build')), project: join(home, 'app') };
  for (const projectNewest of [undefined, null, NaN, 'later']) {
    const outcome = await remove({ ...one, projectNewest } as Item, home);
    assert.equal(outcome.result, 'skipped', String(projectNewest));
    assert.match(outcome.reason!, /project/);
  }
  assert.equal(await exists(join(one.path, 'file')), true);
});
