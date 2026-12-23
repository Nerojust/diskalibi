import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { plan, type PlanOptions } from '../src/plan.ts';
import { KINDS } from '../src/projects.ts';
import { RULES } from '../src/rules.ts';
import { age, MB, put, tempHome } from './helpers.ts';

const make = (home: string, extra: Partial<PlanOptions> = {}) =>
  plan({ home, running: async () => [], hasTool: async () => true, installedIds: async () => [], ...extra });

test('offers an unused cache, ticked, with its cost', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  await age(join(home, '.gradle'), 20);
  const { items } = await make(home);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.ruleId, 'gradle');
  assert.equal(items[0]!.selected, true);
  assert.deepEqual(items[0]!.action, { type: 'delete' });
  assert.ok(items[0]!.bytes >= 2 * MB && items[0]!.cost);
});

test('skips items changed within 14 days, even deep inside', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/a/b/file'), 2 * MB);
  await age(join(home, '.gradle'), 20);
  await age(join(home, '.gradle/caches/8.1/a/b/file'), 2);
  const { items, skipped } = await make(home);
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /used recently/);
});

test('skips a cache while its tool runs, and says which', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Caches/Google/Chrome/Default/file'), 2 * MB);
  await age(join(home, 'Library'), 20);
  const running = async () => ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
  const { items, skipped } = await make(home, { running });
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /Google Chrome is running/);
});

test('a path that merely contains a tool name is not that tool', async t => {
  const home = await tempHome(t);
  await put(join(home, '.npm/_cacache/file'), 2 * MB);
  await age(join(home, '.npm'), 20);
  const { items } = await make(home, { running: async () => ['node /Users/a/.npm/_npx/123/node_modules/.bin/diskalibi'] });
  assert.equal(items[0]?.ruleId, 'npm');
});

test('skips a command rule when the tool is not installed', async t => {
  const home = await tempHome(t);
  await put(join(home, '.npm/_cacache/file'), 2 * MB);
  await age(join(home, '.npm'), 20);
  const { items, skipped } = await make(home, { hasTool: async () => false });
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /npm is not installed/);
});

test('never offers _npx', async t => {
  const home = await tempHome(t);
  await put(join(home, '.npm/_npx/file'), 2 * MB);
  await put(join(home, '.npm/_cacache/file'), 2 * MB);
  await age(join(home, '.npm'), 20);
  const { items } = await make(home);
  assert.deepEqual(items.map(item => basename(item.path)), ['_cacache']);
  assert.deepEqual(items[0]!.action, { type: 'command', argv: ['npm', 'cache', 'clean', '--force', '--cache', join(home, '.npm')] });
});

test('build folders are judged by the age of their project', async t => {
  const home = await tempHome(t);
  for (const name of ['old', 'active']) {
    await put(join(home, 'work', name, 'node_modules/x/file'), 2 * MB);
    await put(join(home, 'work', name, 'package.json'), 10);
    await put(join(home, 'work', name, 'yarn.lock'), 10);
    await put(join(home, 'work', name, 'src/index.js'), 10);
  }
  await age(join(home, 'work'), 30);
  await age(join(home, 'work/active/src/index.js'), 1);
  const { items } = await make(home);
  assert.deepEqual(items.map(item => item.path), [join(home, 'work/old/node_modules')]);
  assert.deepEqual(items[0]!.action, { type: 'delete' });
});

test('a mounted device inside an item keeps it out of the plan', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  await age(join(home, '.gradle'), 20);
  const { items, skipped } = await make(home, { mounts: async () => [join(home, '.gradle/caches/8.1/phone')] });
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /another disk or device/);
});

test('does nothing in an empty home', async t => {
  const home = await tempHome(t);
  await mkdir(join(home, 'Library'));
  assert.deepEqual(await make(home), { items: [], skipped: [], blocked: [] });
});

test('every rule has a source, reason and cost', () => {
  for (const rule of [...RULES, ...KINDS]) {
    assert.match(rule.source, /^https:\/\//, rule.id);
    assert.ok(rule.cost && rule.name, rule.id);
  }
  for (const rule of RULES) assert.ok(rule.why, rule.id);
});

test('old large files, installers and app caches are offered for review only', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Downloads/film.mov'), 3 * MB);
  await put(join(home, 'Downloads/tool.dmg'), 2 * MB);
  await put(join(home, 'Downloads/new.mov'), 3 * MB);
  await put(join(home, 'Library/Caches/com.acme.app/file'), 2 * MB);
  await put(join(home, 'Library/Caches/com.apple.thing/file'), 2 * MB);
  await age(join(home, 'Downloads'), 100);
  await age(join(home, 'Library'), 100);
  await age(join(home, 'Downloads/new.mov'), 3);
  const limits = { large: 3 * MB, installer: 2 * MB, cache: MB };
  const normal = await make(home, { limits });
  assert.deepEqual(normal.items.map(item => item.ruleId), ['app-caches']);
  const { items } = await make(home, { limits, all: true });
  assert.deepEqual(items.map(item => `${item.ruleId} ${basename(item.path)}`).sort(),
    ['app-caches com.acme.app', 'installers tool.dmg', 'large-files film.mov']);
  for (const item of items) {
    assert.equal(item.review, true);
    assert.equal(item.selected, false);
    assert.deepEqual(item.action, { type: 'delete' });
  }
});

test('leftovers from removed apps are offered for review only', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Application Support/com.gone.app/file'), 2 * MB);
  await put(join(home, 'Library/Application Support/com.recent.app/file'), 2 * MB);
  await age(join(home, 'Library'), 30);
  await age(join(home, 'Library/Application Support/com.recent.app/file'), 1);
  const { items } = await make(home, { installedIds: async () => ['com.other.app'] });
  assert.deepEqual(items.map(item => basename(item.path)), ['com.gone.app']);
  assert.equal(items[0]!.ruleId, 'app-leftovers');
  assert.equal(items[0]!.selected, false);
  assert.equal(items[0]!.review, true);
  assert.deepEqual(items[0]!.action, { type: 'delete' });
});

test('caches skipped because a tool is running come first, with their size', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  await put(join(home, 'Library/Caches/Google/Chrome/Default/file'), 9 * MB);
  const { skipped } = await make(home, { running: async () => ['gradle build'] });
  assert.equal(skipped[0]!.name, 'Gradle cache');
  assert.match(skipped[0]!.reason, /is running/);
  assert.ok(skipped[0]!.bytes >= 2 * MB);
});

test('Gradle build folders warn about finished apps inside', () => {
  assert.match(KINDS.find(kind => kind.id === 'gradle-build')!.cost, /APK/);
});

test('trash option sends items to the Trash and leaves out command rules', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  await put(join(home, '.npm/_cacache/file'), 2 * MB);
  await age(home, 20);
  const { items, skipped } = await make(home, { trash: true });
  assert.deepEqual(items.map(item => [item.ruleId, item.action.type]), [['gradle', 'trash']]);
  assert.match(skipped[0]!.reason, /only delete permanently/);
});

test('leaves alone a build folder with files tracked by git', async t => {
  const home = await tempHome(t);
  for (const name of ['tracked', 'ignored']) {
    const project = join(home, name);
    await put(join(project, 'build/file'), 2 * MB);
    await put(join(project, 'build.gradle'), 10);
    execFileSync('git', ['init', '-q', project]);
    if (name === 'tracked') execFileSync('git', ['-C', project, 'add', '-f', 'build/file']);
    await age(project, 30);
  }
  const { items, skipped } = await make(home);
  assert.deepEqual(items.map(item => item.path), [join(home, 'ignored/build')]);
  assert.match(skipped[0]!.reason, /tracked by git/);
});

test('an Android build holding a release app needs a decision', async t => {
  const home = await tempHome(t);
  for (const [name, file] of [['shipped', 'outputs/bundle/release/app-release.aab'], ['plain', 'outputs/apk/debug/app-debug.apk']] as const) {
    await put(join(home, name, 'build', file), 2 * MB);
    await put(join(home, name, 'build.gradle'), 10);
  }
  await age(home, 30);
  const { items } = await make(home);
  assert.deepEqual(items.map(item => [item.name, item.selected]), [['Gradle build: plain', true], ['Gradle build: shipped', false]]);
  assert.match(items[1]!.cost, /release/);
});

test('Homebrew: only old downloads, never the brew command', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Caches/Homebrew/downloads/old.tar.gz'), 2 * MB);
  await put(join(home, 'Library/Caches/Homebrew/downloads/new.tar.gz'), 2 * MB);
  await age(join(home, 'Library/Caches/Homebrew/downloads/old.tar.gz'), 30);
  const { items } = await make(home);
  assert.deepEqual(items.map(item => [item.ruleId, basename(item.path), item.action.type]), [['homebrew', 'old.tar.gz', 'delete']]);
  assert.ok(!RULES.some(rule => rule.action.type === 'command' && rule.action.argv[0] === 'brew'));
});

test('a build made today is left alone even when its sources are old', async t => {
  const home = await tempHome(t);
  await put(join(home, 'app/build/outputs/apk/debug/app.apk'), 2 * MB);
  await put(join(home, 'app/build.gradle'), 10);
  await age(home, 60);
  await age(join(home, 'app/build/outputs/apk/debug/app.apk'), 0);
  const { items, skipped } = await make(home);
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /used recently/);
});

test('recognises real process lines', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  await age(join(home, '.gradle'), 20);
  const { items, skipped } = await make(home, { running: async () => ['/Applications/Android Studio.app/Contents/MacOS/studio'] });
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /Android Studio is running/);
});

test('under npx, says how to clean the npm cache', async t => {
  const home = await tempHome(t);
  await put(join(home, '.npm/_cacache/file'), 2 * MB);
  await age(join(home, '.npm'), 20);
  const { items, skipped } = await make(home, { viaNpx: true, running: async () => ['npm exec diskalibi clean'] });
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /npm install -g diskalibi/);
  assert.doesNotMatch(skipped[0]!.reason, /close it/);
});
