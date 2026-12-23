import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, link, mkdir, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { type PlanOptions } from '../src/plan.ts';
import { parseProcesses } from '../src/processes.ts';
import { KINDS } from '../src/projects.ts';
import { RULES } from '../src/rules.ts';
import { age, cleaningTest as test, inGit, macOnly, MB, NOW, plan, put, tempHome } from './helpers.ts';

const make = (home: string, extra: Partial<PlanOptions> = {}) =>
  plan({ home, now: NOW, viaNpx: false, running: async () => [], hasTool: async () => true, installedIds: async () => [], ...extra });

test('offers an unused cache as rebuildable, with its cost', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  await age(join(home, '.gradle'), 20);
  const { items } = await make(home);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.ruleId, 'gradle');
  assert.equal(items[0]!.review, false);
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
  assert.deepEqual(items[0]!.action, { type: 'command', argv: ['npm', 'cache', 'clean', '--force', '--no-update-notifier', '--cache', join(home, '.npm')] });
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
    assert.equal(item.review, true);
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
  assert.equal(items[0]!.review, true);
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

test('leaves alone a build folder with files tracked by git', async t => {
  const home = await tempHome(t);
  for (const name of ['tracked', 'ignored']) {
    const project = join(home, name);
    await put(join(project, 'build/tmp/file'), 2 * MB);
    await put(join(project, 'build.gradle'), 10);
    execFileSync('git', ['init', '-q', project]);
    if (name === 'ignored') await writeFile(join(project, '.gitignore'), 'build\n');
    if (name === 'tracked') execFileSync('git', ['-C', project, 'add', '-f', 'build/tmp/file']);
    await age(project, 30);
  }
  const { items, skipped } = await make(home);
  assert.deepEqual(items.map(item => item.path), [join(home, 'ignored/build')]);
  assert.match(skipped[0]!.reason, /tracked by git/);
});

test('Homebrew: only old downloads, never the brew command', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Caches/Homebrew/downloads/old.tar.gz'), 2 * MB);
  await put(join(home, 'Library/Caches/Homebrew/downloads/new.tar.gz'), 2 * MB);
  await age(join(home, 'Library/Caches/Homebrew/downloads/new.tar.gz'), 3);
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

const gradle = async (home: string, project: string, file: string) => {
  await put(join(home, project, 'build', file), 2 * MB);
  await put(join(home, project, 'build.gradle'), 10);
};

test('finished apps and crash-report files make a build folder need a decision', async t => {
  const home = await tempHome(t);
  await inGit(home);
  const files = ['outputs/bundle/release/app.aab', 'outputs/apk/prod/app-prod.apk', 'outputs/mapping/release/mapping.txt', 'outputs/aar/lib-release.aar',
    'compose/binaries/main-release/dmg/App.dmg', 'libs/tool.jar', 'distributions/tool.zip'];
  for (const [index, file] of files.entries()) await gradle(home, `p${index}`, file);
  await gradle(home, 'plain', 'outputs/apk/debug/app-debug.apk');
  await put(join(home, 'rust/target/release/bundle/dmg/App.dmg'), 2 * MB);
  for (const file of ['Cargo.toml', 'Cargo.lock', 'target/CACHEDIR.TAG']) await put(join(home, 'rust', file), 10);
  const { items } = await make(home);
  assert.deepEqual(items.filter(item => !item.review).map(item => item.name), ['Gradle build: plain']);
  assert.equal(items.filter(item => item.review).length, files.length + 1);
  for (const item of items.filter(other => other.review)) assert.match(item.cost, /^Contains /);
});

test('a build folder holding something Gradle does not make needs a decision', async t => {
  const home = await tempHome(t);
  await gradle(home, 'app', 'intermediates/x');
  await put(join(home, 'app/build/handmade.psd'), 10);
  const { items } = await make(home);
  assert.equal(items[0]!.review, true);
  assert.match(items[0]!.cost, /handmade\.psd/);
});

test('leaves alone build folders with files git does not know about', async t => {
  const home = await tempHome(t);
  await gradle(home, 'app', 'intermediates/x');
  execFileSync('git', ['init', '-q', join(home, 'app')]);
  const { items, skipped } = await make(home);
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /git/);
});

test('leaves alone a build folder with a git project cloned inside', async t => {
  const home = await tempHome(t);
  await put(join(home, 'app/node_modules/lib/index.js'), 2 * MB);
  for (const file of ['package.json', 'yarn.lock']) await put(join(home, 'app', file), 10);
  execFileSync('git', ['init', '-q', join(home, 'app/node_modules/lib')]);
  const { items, skipped } = await make(home);
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /git project/);
});

test('leaves alone a Dart folder holding a database', async t => {
  const home = await tempHome(t);
  await put(join(home, 'app/.dart_tool/sqflite_common_ffi/databases/a.db'), 2 * MB);
  for (const file of ['pubspec.yaml', 'pubspec.lock']) await put(join(home, 'app', file), 10);
  const { items, skipped } = await make(home);
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /database/);
});

test('git settings from the environment cannot hide tracked files', async t => {
  const home = await tempHome(t);
  await gradle(home, 'app', 'intermediates/x');
  execFileSync('git', ['init', '-q', join(home, 'app')]);
  execFileSync('git', ['-C', join(home, 'app'), 'add', '-f', 'build']);
  execFileSync('git', ['init', '-q', join(home, 'other')]);
  process.env.GIT_DIR = join(home, 'other/.git');
  t.after(() => { delete process.env.GIT_DIR; });
  assert.deepEqual((await make(home)).items, []);
});

test('a copy made today is recent, whatever its dates say', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  await age(join(home, '.gradle'), 500);
  const { items } = await make(home, { now: Date.now() + 2 * 86_400_000 });
  assert.deepEqual(items, []);
});

test('leaves alone a project that is running', async t => {
  const home = await tempHome(t);
  await put(join(home, 'srv/node_modules/x'), 2 * MB);
  for (const file of ['package.json', 'yarn.lock']) await put(join(home, 'srv', file), 10);
  const { items, skipped } = await make(home, { running: async () => [`node ${home}/srv/index.js`] });
  assert.deepEqual(items, []);
  assert.match(skipped[0]!.reason, /is running/);
});

test('app caches known to hold real data are never offered', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Caches/JetBrains/Idea/x'), 2 * MB);
  await put(join(home, 'Library/Caches/pypoetry/venv/x'), 2 * MB);
  await put(join(home, 'Library/Caches/SomeIde/v1/LocalHistory/x'), 2 * MB);
  await put(join(home, 'Library/Caches/com.acme.app/x'), 2 * MB);
  const { items } = await make(home, { limits: { cache: MB } });
  assert.deepEqual(items.map(item => basename(item.path)), ['com.acme.app']);
  assert.match(items[0]!.cost, /some apps keep real data/);
});

test('CocoaPods deletes the folder shown; there is no pnpm rule', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Caches/CocoaPods/Pods/x'), 2 * MB);
  const { items } = await make(home);
  assert.deepEqual(items.map(item => [item.path, item.action.type]), [[join(home, 'Library/Caches/CocoaPods/Pods'), 'delete']]);
  assert.ok(!RULES.some(rule => rule.id === 'pnpm'));
});

test('"debug" in an app\'s name does not make its release disposable', async t => {
  const home = await tempHome(t);
  await inGit(home);
  await gradle(home, 'a', 'outputs/apk/release/debugger-release.apk');
  await gradle(home, 'b', 'outputs/apk/prod/debug-tool.apk');
  await gradle(home, 'c', 'outputs/apk/demoDebug/x.apk');
  const { items } = await make(home);
  assert.deepEqual(items.map(item => [item.name, !item.review]).sort(), [['Gradle build: a', false], ['Gradle build: b', false], ['Gradle build: c', true]]);
});

test('keys, databases and documents make a build folder need a decision, even in debug', async t => {
  const home = await tempHome(t);
  await inGit(home);
  const rust = ['target/deploy/prog-keypair.json', 'target/debug/app.sqlite', 'target/notes.md', 'target/release/mytool'];
  for (const [index, file] of rust.entries()) {
    await put(join(home, `r${index}`, file), 2 * MB);
    for (const marker of ['Cargo.toml', 'Cargo.lock', 'target/CACHEDIR.TAG']) await put(join(home, `r${index}`, marker), 10);
  }
  for (const [index, file] of ['outputs/release.jks', 'docs/thesis.docx', 'intermediates/debug/.env'].entries()) await gradle(home, `g${index}`, file);
  for (const [index, file] of ['standalone/prod.db', 'standalone/.env.local'].entries()) {
    await put(join(home, `n${index}/.next`, file), 2 * MB);
    for (const name of ['.next/BUILD_ID', 'package.json']) await put(join(home, `n${index}`, name), 10);
  }
  const { items } = await make(home);
  assert.equal(items.length, 9);
  for (const item of items) {
    assert.equal(item.review, true, item.path);
    assert.match(item.cost, /^Contains /, item.path);
  }
});

test('ordinary build output counts as rebuildable', async t => {
  const home = await tempHome(t);
  await inGit(home);
  await gradle(home, 'app', 'intermediates/signing/debug.keystore');
  for (const file of ['debug/app', 'debug/deps/libx.rlib', 'release/deps/libx.rlib', 'aarch64-apple-darwin/debug/app', '.rustc_info.json']) await put(join(home, 'rs/target', file), MB);
  for (const file of ['Cargo.toml', 'Cargo.lock']) await put(join(home, 'rs', file), 10);
  await put(join(home, 'js/node_modules/psl/.env'), 2 * MB);
  await put(join(home, 'js/package.json'), 10);
  await writeFile(join(home, 'js/yarn.lock'), 'psl@1:');
  const { items } = await make(home);
  assert.deepEqual(items.map(item => !item.review), [true, true, true]);
});

test('says that edits inside node_modules and Pods are lost', () => {
  for (const id of ['node-modules', 'pods']) assert.match(KINDS.find(kind => kind.id === id)!.cost, /edits you made inside/);
});

test('other kinds of version control inside are respected too', async t => {
  const home = await tempHome(t);
  await put(join(home, 'app/node_modules/lib/.hg/store'), 2 * MB);
  for (const file of ['package.json', 'yarn.lock']) await put(join(home, 'app', file), 10);
  assert.deepEqual((await make(home)).items, []);
});

test('recent work in a source folder that happens to be called build counts', async t => {
  const home = await tempHome(t);
  await put(join(home, 'app/node_modules/x'), 2 * MB);
  for (const file of ['package.json', 'yarn.lock', 'build/tasks.js']) await put(join(home, 'app', file), 10);
  await age(join(home, 'app/build/tasks.js'), 2);
  assert.deepEqual((await make(home)).items, []);
});

test('notices a project running from its own folder, whatever the letter case', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Srv/node_modules/x'), 2 * MB);
  for (const file of ['package.json', 'yarn.lock']) await put(join(home, 'Srv', file), 10);
  for (const line of [`cwd:${home}/srv/`, `node ${home}/srv/index.js`]) assert.deepEqual((await make(home, { running: async () => [line] })).items, [], line);
});

test('finished apps in Xcode build data need a decision; debug builds do not', async t => {
  const home = await tempHome(t);
  await put(join(home, 'Library/Developer/Xcode/DerivedData/A/Build/Products/Release-iphoneos/A.app/A'), 2 * MB);
  await put(join(home, 'Library/Developer/Xcode/DerivedData/B/Build/Products/Debug-iphonesimulator/B.app/B'), 2 * MB);
  await put(join(home, 'Library/Developer/Xcode/DerivedData/B/SourcePackages/checkouts/lib/.git/x'), 10);
  const { items } = await make(home);
  assert.deepEqual(items.map(item => [basename(item.path), !item.review]).sort(), [['A', false], ['B', true]]);
});

test('nothing starts selected', async t => {
  const home = await tempHome(t);
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  await put(join(home, 'Library/Caches/com.acme.app/file'), 2 * MB);
  const { items } = await make(home, { limits: { cache: MB } });
  assert.deepEqual(items.map(item => item.selected), [false, false]);
});

const nodeProject = async (home: string, project: string, ...files: string[]) => {
  for (const file of files) await put(join(home, project, 'node_modules', file), 2 * MB);
  await put(join(home, project, 'package.json'), 10);
  await writeFile(join(home, project, 'yarn.lock'), 'psl@1: "@scope/lib@1":');
};

test('private files placed in node_modules or Pods outside a package need a decision', async t => {
  const home = await tempHome(t);
  const files = ['.env', 'data.sqlite', '.prisma/client/dev.db', 'thesis.docx', 'signing.p12', 'App.dmg'];
  for (const [index, file] of files.entries()) await nodeProject(home, `n${index}`, file);
  for (const [index, file] of ['key.p12', 'notes.docx'].entries()) {
    await put(join(home, `p${index}/Pods`, file), 2 * MB);
    for (const name of ['Podfile', 'Podfile.lock']) await put(join(home, `p${index}`, name), 10);
  }
  const { items } = await make(home);
  assert.equal(items.length, 8);
  for (const item of items) assert.match(item.cost, /^Contains /, item.path);
});

test('example files that packages and package managers ship are not flagged', async t => {
  const home = await tempHome(t);
  await inGit(home);
  await nodeProject(home, 'app', 'psl/.env', '@scope/lib/test/key.pem', '.pnpm/x@1/node_modules/x/a.pem', '.cache/tool/cache.db', '.bin/tool', '.prisma/client/default.d.ts', '.tool-cache/00938a6b');
  const { items } = await make(home);
  assert.deepEqual(items.map(item => item.review), [false]);
});

test('finished apps in Next.js and Dart build folders need a decision', async t => {
  const home = await tempHome(t);
  await inGit(home);
  await put(join(home, 'a/.next/standalone/App.dmg'), 2 * MB);
  for (const name of ['.next/BUILD_ID', 'package.json']) await put(join(home, 'a', name), 10);
  await put(join(home, 'b/.dart_tool/out/app.apk'), 2 * MB);
  for (const name of ['pubspec.yaml', 'pubspec.lock']) await put(join(home, 'b', name), 10);
  assert.deepEqual((await make(home)).items.map(item => item.review), [true, true]);
});

test('more kinds of private file and finished program need a decision', async t => {
  const home = await tempHome(t);
  const rust = ['debug/id_rsa', 'debug/dump.sql', 'debug/backup.zip', 'debug/w.kdbx', 'release/libfoo.dylib', 'release/examples/tool', 'wasm32-wasip1/release/app.wasm', 'my-private-notes/a'];
  for (const [index, file] of rust.entries()) {
    await put(join(home, `r${index}/target`, file), 2 * MB);
    for (const marker of ['Cargo.toml', 'Cargo.lock', 'target/CACHEDIR.TAG']) await put(join(home, `r${index}`, marker), 10);
  }
  for (const [index, file] of ['outputs/dump.sql', 'outputs/id_ed25519', 'packages/tool.zip'].entries()) await gradle(home, `g${index}`, file);
  const { items } = await make(home);
  assert.equal(items.length, 11);
  for (const item of items) assert.equal(item.review, true, item.path);
});

test('SQL and zip files that builds copy or make are not flagged', async t => {
  const home = await tempHome(t);
  await inGit(home);
  await gradle(home, 'a', 'resources/main/db/migration/V1.sql');
  await gradle(home, 'b', 'intermediates/assets/x.zip');
  assert.deepEqual((await make(home)).items.map(item => item.review), [false, false]);
});

test('a program running at the top of a workspace protects the packages inside', async t => {
  const home = await tempHome(t);
  await nodeProject(home, 'mono/packages/a', 'x/y');
  await put(join(home, 'mono/pnpm-workspace.yaml'), 10);
  const at = async (folder: string) => (await make(home, { running: async () => [`cwd:${folder}/`] })).items.length;
  assert.equal(await at(join(home, 'mono')), 0);
  assert.equal(await at(join(home, 'mono/packages')), 0);
  assert.equal(await at(home), 1);
  assert.equal(await at(join(home, 'mono/packages/b')), 1);
});

test('leaves projects alone when it cannot tell where programs are running', async t => {
  const home = await tempHome(t);
  await nodeProject(home, 'app', 'x/y');
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  const { items, skipped } = await make(home, { running: async () => parseProcesses('80 1 node server.js', 70, '') });
  assert.deepEqual(items.map(item => item.ruleId), ['gradle']);
  assert.match(skipped[0]!.reason, /could not check/);
});

test('leaves alone anything that could only be deleted halfway', macOnly, async t => {
  const home = await tempHome(t);
  for (const name of ['readonly', 'pinned', 'rules', 'fine']) await nodeProject(home, name, 'lib/sub/file');
  const inside = (name: string) => join(home, name, 'node_modules/lib/sub');
  await chmod(inside('readonly'), 0o555);
  execFileSync('/usr/bin/chflags', ['uchg', join(inside('pinned'), 'file')]);
  execFileSync('/bin/chmod', ['+a', 'everyone deny delete', join(inside('rules'), 'file')]);
  const { items, skipped } = await make(home).finally(async () => {
    await chmod(inside('readonly'), 0o755);
    execFileSync('/usr/bin/chflags', ['nouchg', join(inside('pinned'), 'file')]);
    execFileSync('/bin/chmod', ['-N', join(inside('rules'), 'file')]);
  });
  assert.deepEqual(items.map(item => item.name), ['node_modules: fine']);
  assert.equal(skipped.filter(skip => /locked/.test(skip.reason)).length, 3);
});

test('files shared with a copy elsewhere are not promised as space', async t => {
  const home = await tempHome(t);
  await nodeProject(home, 'app', 'own/file');
  await put(join(home, 'store/shared'), 3 * MB);
  await link(join(home, 'store/shared'), join(home, 'app/node_modules/own/shared'));
  await link(join(home, 'app/node_modules/own/file'), join(home, 'app/node_modules/own/twin'));
  const [item] = (await make(home)).items;
  assert.ok(item!.bytes >= 2 * MB && item!.bytes < 2.5 * MB, String(item!.bytes));
});

test('leaves alone what a running container uses', async t => {
  const home = await tempHome(t);
  for (const name of ['mono/a', 'b', 'c']) await nodeProject(home, name, 'x/y');
  await put(join(home, '.gradle/caches/8.1/file'), 2 * MB);
  const running = async () => [`box:${join(home, 'mono')}/`, `box:${join(home, 'b/src')}/`, `box:${join(home, '.gradle')}/`];
  const { items, skipped } = await make(home, { running });
  assert.deepEqual(items.map(item => item.name), ['node_modules: c']);
  assert.ok(skipped.every(skip => /container/.test(skip.reason)));
});
